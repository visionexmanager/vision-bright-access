// The second group: state-grid news only. Which group that is gets decided from
// the owner's own chat and is remembered in one small file.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

export class GridChat {
  /** @param {{file?:string, log?:(event:object)=>void}} [options] */
  constructor({ file = "", log = () => {} } = {}) {
    Object.assign(this, { file, log, id: "" });
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (typeof saved?.id === "string") this.id = saved.id;
    } catch {
      // None chosen yet.
    }
  }

  /** "" forgets it. */
  set(id) {
    this.id = String(id);
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ id: this.id }));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (error) {
      this.log({ event: "grid_chat_not_saved", code: error?.code ?? "unknown" });
    }
  }
}
