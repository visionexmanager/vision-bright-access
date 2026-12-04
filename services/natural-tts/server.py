"""The natural Arabic voice (SILMA TTS) for Visionex: slow, and worth the wait.

A second of speech takes about eleven seconds of the server's work, so nothing
here answers while the caller waits. One reading at a time:

  POST /jobs          {"pieces": [{"text", "pause"}]}  -> 202 {"job"}
  GET  /jobs/<id>     {"state": waiting|running|done|failed, "done", "total"}
  GET  /jobs/<id>/audio                                 -> the WAV

The model is not kept loaded. Each reading runs in a process of its own
(worker.py) that gives its memory back when it ends, and does not start until the
server has that much to spare.

What this service will not do:
  * log the text. The repository is public and so are its CI logs; a log line
    carries counts and an outcome, never a word of what was said, and the
    worker's own output is thrown away because the library prints the text;
  * answer an unbounded request: the body, the pieces, the text and the time a
    reading may take are all capped;
  * run as root or write anywhere but a small temporary directory.
"""

import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "8091"))
HOST = os.environ.get("HOST", "0.0.0.0")
VOICE_DIR = os.environ.get("VOICE_DIR", "/opt/models/voice")
WORKER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "worker.py")
TOKEN = os.environ.get("TTS_TOKEN", "")

MAX_BODY_BYTES = 16 * 1024
MAX_PIECES = 60
MAX_PIECE_CHARS = 120
MAX_TEXT_CHARS = 2_000
MAX_PAUSE_S = 2.0
# Memory the host must have to spare before a model is loaded.
MIN_FREE_MB = int(os.environ.get("MIN_FREE_MB", "5000"))
MEMORY_WAIT_S = 2 * 3600
MEMORY_LOOK_S = 30
# Loading and speaking the longest allowed text, with room to spare.
WORK_TIMEOUT_S = 5400
ID = re.compile(r"^[0-9a-f]{32}$")

_lock = threading.Lock()
_job = None  # the one being made, or the last one made


def free_mb():
    try:
        with open("/proc/meminfo", encoding="ascii") as f:
            for line in f:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) // 1024
    except OSError:
        pass
    return MIN_FREE_MB


def read_number(folder, name):
    try:
        with open(os.path.join(folder, name), encoding="ascii") as f:
            return int(f.read().strip() or 0)
    except (OSError, ValueError):
        return 0


def finish(job, state, reason=None):
    job["state"], job["reason"] = state, reason
    # Counts and an outcome, never the text.
    print(f"reading pieces={job['total']} chars={job['chars']} state={state} reason={reason or '-'} "
          f"seconds={time.time() - job['started']:.0f} peak_mb={read_number(job['folder'], 'peak_mb')}", flush=True)


def run(job):
    waited = time.time() + MEMORY_WAIT_S
    while free_mb() < MIN_FREE_MB:
        if time.time() > waited:
            return finish(job, "failed", "no_memory")
        time.sleep(MEMORY_LOOK_S)
    job["state"] = "running"
    try:
        # Low priority: everything else on the server answers somebody who is waiting.
        done = subprocess.run(["nice", "-n", "10", sys.executable, WORKER, job["folder"]],
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              timeout=WORK_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        return finish(job, "failed", "timeout")
    except OSError:  # it could not even be started; a job left "running" would never end
        return finish(job, "failed", "synthesis_failed")
    if done.returncode == 0 and os.path.exists(os.path.join(job["folder"], "result.wav")):
        return finish(job, "done")
    # A negative code is a signal: almost always the memory limit.
    reason = "no_memory" if done.returncode < 0 else "synthesis_failed"
    try:
        with open(os.path.join(job["folder"], "error"), encoding="ascii") as f:
            print(f"reading error={f.read().strip()[:80]}", flush=True)
    except OSError:
        pass
    return finish(job, "failed", reason)


def read_pieces(payload):
    """The pieces to speak, or None when they are not what this service takes."""
    pieces = payload.get("pieces") if isinstance(payload, dict) else None
    if not isinstance(pieces, list) or not 0 < len(pieces) <= MAX_PIECES:
        return None
    clean = []
    for piece in pieces:
        text = piece.get("text") if isinstance(piece, dict) else None
        pause = piece.get("pause", 0.25) if isinstance(piece, dict) else None
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_PIECE_CHARS:
            return None
        if not isinstance(pause, (int, float)) or not 0 <= pause <= MAX_PAUSE_S:
            return None
        clean.append({"text": text.strip(), "pause": float(pause)})
    return clean if sum(len(p["text"]) for p in clean) <= MAX_TEXT_CHARS else None


def start(pieces):
    """A new job's id, or None while another is being made."""
    global _job
    with _lock:
        if _job and _job["state"] in ("waiting", "running"):
            return None
        # Only the latest result is kept; the one before it has been collected.
        if _job:
            shutil.rmtree(_job["folder"], ignore_errors=True)
        folder = tempfile.mkdtemp(prefix="reading-")
        with open(os.path.join(folder, "pieces.json"), "w", encoding="utf-8") as f:
            json.dump(pieces, f, ensure_ascii=False)
        _job = {"id": secrets.token_hex(16), "state": "waiting", "reason": None, "folder": folder,
                "total": len(pieces), "chars": sum(len(p["text"]) for p in pieces), "started": time.time()}
        threading.Thread(target=run, args=(_job,), daemon=True).start()
        return _job["id"]


def find(job_id):
    with _lock:
        return _job if _job and ID.match(job_id) and _job["id"] == job_id else None


def ready():
    return all(os.path.exists(os.path.join(VOICE_DIR, name)) for name in ("reference.wav", "reference.txt"))


class Handler(BaseHTTPRequestHandler):
    server_version = "visionex-natural-tts"
    sys_version = ""

    def log_message(self, fmt, *args):  # silent: a request line is not worth the risk of a log
        pass

    def _send(self, status, body, content_type="application/json"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _authorised(self):
        if not TOKEN:
            return True
        given = self.headers.get("Authorization", "")
        return hmac.compare_digest(given, f"Bearer {TOKEN}")

    def do_GET(self):
        if self.path == "/healthz":
            ok = ready()
            return self._send(200 if ok else 503, {"ok": ok})
        found = re.match(r"^/jobs/([0-9a-f]{32})(/audio)?$", self.path)
        if not found:
            return self._send(404, {"error": "not_found"})
        if not self._authorised():
            return self._send(401, {"error": "unauthorized"})
        job = find(found.group(1))
        if not job:
            return self._send(404, {"error": "unknown_job"})
        if not found.group(2):
            return self._send(200, {"state": job["state"], "reason": job["reason"], "total": job["total"],
                                    "done": read_number(job["folder"], "progress"),
                                    "peak_mb": read_number(job["folder"], "peak_mb")})
        if job["state"] != "done":
            return self._send(409, {"error": "not_ready"})
        with open(os.path.join(job["folder"], "result.wav"), "rb") as f:
            return self._send(200, f.read(), "audio/wav")

    def do_POST(self):
        if self.path != "/jobs":
            return self._send(404, {"error": "not_found"})
        if not self._authorised():
            return self._send(401, {"error": "unauthorized"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if length <= 0 or length > MAX_BODY_BYTES:
            return self._send(413 if length > MAX_BODY_BYTES else 400, {"error": "bad_body"})
        try:
            payload = json.loads(self.rfile.read(length))
        except Exception:
            return self._send(400, {"error": "bad_json"})
        pieces = read_pieces(payload)
        if pieces is None:
            return self._send(400, {"error": "bad_pieces"})
        job_id = start(pieces)
        if job_id is None:
            return self._send(429, {"error": "busy"})
        return self._send(202, {"job": job_id})


def main():
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
