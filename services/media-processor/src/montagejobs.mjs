// A montage that outlasts the request that asked for it.
//
// A caller that can come back asks with `job=1`. A render that finishes within
// the answer time is returned as always; a longer one is answered with an id,
// and the finished file waits here to be collected. The id is 128 random bits
// and is the only thing that names a result; the callers that hold it are
// behind the bearer token. Nothing is kept past the TTL or a restart.

import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Past this a render is answered with an id. Under the callers' own 118 s. */
export const MONTAGE_ANSWER_MS = 60_000;
export const MONTAGE_JOB_TTL_MS = 60 * 60_000;
/** Finished files wait on the shared tmpfs, so only the newest few do. */
const KEPT_RESULTS = 8;
const ID = /^[0-9a-f]{32}$/;

export function createMontageJobs({ ttlMs = MONTAGE_JOB_TTL_MS } = {}) {
  const jobs = new Map();

  const drop = (id) => {
    const job = jobs.get(id);
    if (!job) return;
    jobs.delete(id);
    if (job.dir) rm(job.dir, { recursive: true, force: true }).catch(() => {});
  };

  /**
   * `work` resolves to `{ bytes, headers }` or rejects with a coded error. Work
   * that is known to take longer than the usual wait says how long it is kept.
   */
  const keep = (work, keptMs = ttlMs) => {
    const id = randomBytes(16).toString("hex");
    const job = { state: "running", reason: null, dir: null, headers: null };
    jobs.set(id, job);
    setTimeout(() => drop(id), keptMs).unref?.();
    work
      .then(async ({ bytes, headers }) => {
        const dir = await mkdtemp(join(tmpdir(), "montagejob-"));
        await writeFile(join(dir, "result"), bytes);
        // Dropped while it was being made: nobody is coming for it.
        if (!jobs.has(id)) return rm(dir, { recursive: true, force: true });
        Object.assign(job, { dir, headers, state: "done" });
        const done = [...jobs].filter(([, other]) => other.state === "done");
        for (const [old] of done.slice(0, Math.max(done.length - KEPT_RESULTS, 0))) drop(old);
      })
      .catch((error) => Object.assign(job, { state: "failed", reason: error?.code ?? "render_failed" }));
    return id;
  };

  const status = (id) => {
    const job = ID.test(id) ? jobs.get(id) : null;
    return job ? { state: job.state, ...(job.reason ? { reason: job.reason } : {}) } : null;
  };

  /** The finished file, or null while there is none. */
  const result = async (id) => {
    const job = ID.test(id) ? jobs.get(id) : null;
    if (!job || job.state !== "done") return null;
    const bytes = await readFile(join(job.dir, "result")).catch(() => null);
    return bytes ? { bytes, headers: job.headers } : null;
  };

  return { keep, status, result, drop };
}

/** `work`'s outcome if it comes within `ms`, otherwise null and it carries on. */
export function within(work, ms) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  const settled = work.then((made) => ({ made }), (error) => ({ error }));
  return Promise.race([settled, late]).finally(() => clearTimeout(timer));
}
