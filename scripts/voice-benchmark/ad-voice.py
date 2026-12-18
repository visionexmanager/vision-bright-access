"""Read advert lines with the server's natural voice, one WAV per line.

Runs on the server itself, where the voice service listens on localhost. The one
argument is the lines as base64 of a JSON array of strings. Nothing that was said
is printed: the workflow log is public.
"""

import base64
import json
import os
import pathlib
import sys
import time
import urllib.error
import urllib.request

URL = "http://127.0.0.1:8091"
OUT = pathlib.Path.home() / "vx-ad-voice"
MAX_LINES = 12


def token():
    for line in (pathlib.Path.home() / ".visionex-natural-tts.env").read_text().splitlines():
        if line.startswith("TTS_TOKEN="):
            return line.split("=", 1)[1].strip()
    sys.exit("No voice token on this server.")


def ask(path, payload=None):
    request = urllib.request.Request(
        URL + path,
        data=None if payload is None else json.dumps(payload).encode("utf-8"),
        headers={"Authorization": "Bearer " + token(), "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=60) as answer:
        return answer.read()


def start(text):
    """The service reads one thing at a time, so a busy answer means wait."""
    for _ in range(60):
        try:
            return json.loads(ask("/jobs", {"pieces": [{"text": text, "pause": 0}]}))["job"]
        except urllib.error.HTTPError as error:
            if error.code != 429:
                sys.exit(f"The voice service refused a line: HTTP {error.code}")
            time.sleep(20)
    sys.exit("The voice service stayed busy.")


def main():
    lines = json.loads(base64.b64decode(sys.argv[1]).decode("utf-8"))
    if not isinstance(lines, list) or not 0 < len(lines) <= MAX_LINES \
            or not all(isinstance(line, str) and 0 < len(line.strip()) <= 120 for line in lines):
        sys.exit(f"Expected 1 to {MAX_LINES} lines of at most 120 characters.")
    OUT.mkdir(exist_ok=True)
    for number, text in enumerate(lines):
        job = start(text)
        began = time.time()
        while True:
            time.sleep(10)
            state = json.loads(ask(f"/jobs/{job}"))["state"]
            if state == "done":
                break
            if state == "failed" or time.time() - began > 1800:
                sys.exit(f"Line {number} was not read ({state}).")
        (OUT / f"line{number}.wav").write_bytes(ask(f"/jobs/{job}/audio"))
        print(f"line {number}: {time.time() - began:.0f}s", flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    main()
