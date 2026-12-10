import { describe, expect, it } from "vitest";
import { askDigest } from "../src/digest.js";

const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

describe("asking for the daily note", () => {
  it("returns a fixed word and never what came with it", async () => {
    expect(await askDigest("https://x.test", "t", reply({ sent: "text" }))).toBe("text");
    expect(await askDigest("https://x.test/", "t", reply({ sent: "none", reason: "already" }))).toBe("already");
    expect(await askDigest("https://x.test", "t", reply({ sent: "someone's name" }))).toBe("failed");
    expect(await askDigest("https://x.test", "t", reply({}, 401))).toBe("failed");
  });
});
