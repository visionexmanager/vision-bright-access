import { afterEach, describe, expect, it, vi } from "vitest";
import { formatChannelPost } from "../../supabase/functions/_shared/ownerContent.ts";

// Meta's API cannot post to a WhatsApp Channel, so an approval hands the owner
// one clean message to forward there.

const proposal = {
  proposal_ref: "AB2CD", platform: "facebook", section: "academy_courses", content_type: "post",
  topic: "t", hook: "العنوان", body: "النص", hashtags: ["Visionex", "#vx"], rationale: "سبب داخلي",
  state: "PROPOSED", proposed_publish_at: null,
};

const chain = (single: unknown) => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit"]) q[m] = () => q;
  q.maybeSingle = async () => ({ data: single });
  q.then = (resolve: (v: unknown) => void) => resolve({ data: single ? [single] : [] });
  return q;
};

const fakeDb = (row: Record<string, unknown>) => ({
  from: (table: string) =>
    chain(table === "user_roles" ? { user_id: "admin-1" } : table === "content_proposals" ? row : null),
  rpc: async () => ({ data: { ok: true }, error: null }),
});

async function decide(row: Record<string, unknown>, approve: boolean) {
  vi.doMock("../../supabase/functions/_shared/contentIndex.ts", () => ({ indexSources: vi.fn() }));
  vi.doMock("../../supabase/functions/_shared/contentEngine.ts", () => ({ proposeContent: vi.fn() }));
  const sent: Array<Record<string, { body?: string; caption?: string }> & { type: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ messages: [{ id: "x" }] }));
  }));
  const path = "../../supabase/functions/_shared/ownerContentActions.ts";
  const { decideProposal } = await import(/* @vite-ignore */ path);
  const work: Promise<unknown>[] = [];
  const reply: string = await decideProposal(fakeDb(row), "AB2CD", approve, null, {
    whatsapp: { token: "test-token", phoneNumberId: "1", to: "10000000000" },
    background: (p: Promise<unknown>) => work.push(p),
  });
  await Promise.all(work);
  return { reply, sent };
}

describe("the copy for the WhatsApp Channel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("is the post and nothing internal", () => {
    expect(formatChannelPost(proposal)).toBe("*العنوان*\n\nالنص\n\n#Visionex #vx");
  });

  it("follows an approval as its own message", async () => {
    const { reply, sent } = await decide(proposal, true);
    expect(reply).toContain("قناة الواتساب");
    expect(sent.map((m) => m.text?.body)).toEqual([formatChannelPost(proposal)]);
  });

  it("carries the artwork with the words as its caption", async () => {
    const { sent } = await decide({ ...proposal, media_url: "https://example.com/a.png", media_kind: "image" }, true);
    expect(sent).toHaveLength(1);
    expect(sent[0].image.caption).toBe(formatChannelPost(proposal));
  });

  it("sends the words separately when they are too long for a caption", async () => {
    const long = { ...proposal, body: "ن".repeat(1100), media_url: "https://example.com/a.png", media_kind: "image" };
    const { sent } = await decide(long, true);
    expect(sent.map((m) => m.type)).toEqual(["image", "text"]);
    expect(sent[1].text.body).toBe(formatChannelPost(long));
  });

  it("is not sent for a rejection", async () => {
    const { sent } = await decide(proposal, false);
    expect(sent).toEqual([]);
  });
});
