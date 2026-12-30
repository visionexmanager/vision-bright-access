import { describe, expect, it } from "vitest";
import { councilProvider, isHardQuestion } from "../../supabase/functions/_shared/whatsappCouncil.ts";
import type { AskProvider, AskRequest } from "../../supabase/functions/_shared/whatsappAsk.ts";

const request: AskRequest = { system: "rules", messages: [{ role: "user", content: "q" }], maxTokens: 100 };
const says = (text: string): AskProvider => async () => ({ text, provider: "p", model: "m" });
const fails: AskProvider = async () => { throw new Error("down"); };
const hangs: AskProvider = () => new Promise(() => {});

describe("which questions go to the council", () => {
  it.each([
    "فكّر منيح: شو لازم أعمل",
    "قارنلي بين الآيفون والسامسونج",
    "أيهما أفضل للدراسة",
    "Compare these two plans for me",
    "Think hard about this",
    "x".repeat(220),
  ])("takes %s", (q) => expect(isHardQuestion(q)).toBe(true));

  it.each(["مرحبا", "قديش الساعة", "what is paracetamol", "شو الطقس بكرا", "شكرا كتير"])(
    "leaves %s alone",
    (q) => expect(isHardQuestion(q)).toBe(false),
  );
});

describe("the council", () => {
  it("hands every draft to the judge, after the channel's own rules", async () => {
    let seen = "";
    const judge: AskProvider = async (r) => { seen = r.system; return { text: "merged", provider: "j", model: "m" }; };
    const out = await councilProvider({ members: [says("one"), says("two"), says("three")], judge, fallback: fails })(request);
    expect(out.text).toBe("merged");
    expect(seen.startsWith("rules")).toBe(true);
    for (const draft of ["one", "two", "three"]) expect(seen).toContain(draft);
  });

  it("goes on without a member that fails or hangs", async () => {
    const notes: number[] = [];
    const out = await councilProvider({
      members: [fails, hangs, says("only")], judge: fails, fallback: fails,
      memberTimeoutMs: 20, note: (count) => notes.push(count),
    })(request);
    expect(out.text).toBe("only");
    expect(notes).toEqual([1]);
  });

  it("keeps a draft when the judge fails", async () => {
    const out = await councilProvider({ members: [says("one"), says("two")], judge: fails, fallback: fails })(request);
    expect(out.text).toBe("one");
  });

  it("takes the ordinary path when nobody drafts", async () => {
    const out = await councilProvider({ members: [fails], judge: fails, fallback: says("plain") })(request);
    expect(out.text).toBe("plain");
  });
});
