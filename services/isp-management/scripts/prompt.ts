// Terminal questions for the owner's own scripts. A secret is not echoed, and
// since pasting into a hidden prompt is awkward, more so with a screen reader,
// callers take an empty Enter as "use the clipboard".
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

export function prompter() {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  let hidden = false;
  const io = rl as unknown as { _writeToOutput: (text: string) => void };
  const write = io._writeToOutput.bind(rl);
  io._writeToOutput = (text) => {
    if (!hidden) write(text);
  };
  const ask = (question: string, secret = false) =>
    new Promise<string>((resolve) => {
      rl.question(question, (answer) => {
        hidden = false;
        if (secret) process.stdout.write("\n");
        resolve(answer);
      });
      hidden = secret;
    });
  return { ask, close: () => rl.close() };
}

export const clipboard = () =>
  process.platform === "win32"
    ? (spawnSync("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], { encoding: "utf8" }).stdout ?? "").replace(/[\r\n]+$/, "")
    : "";

// "غ" is the Y key on an Arabic keyboard layout.
export const isYes = (text: string) => /^\s*(y|غ|نعم|إي|اي)/i.test(text);
