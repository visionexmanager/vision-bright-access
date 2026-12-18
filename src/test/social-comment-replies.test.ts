import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  type CommentAccount,
  type CommentStore,
  type Decision,
  escalationMessage,
  MAX_PER_DAY,
  readComments,
  runCommentReplies,
  safeReply,
} from "../../supabase/functions/_shared/commentReplies";

const NOW = Date.parse("2026-12-19T12:00:00Z");
const RECENT = "2026-12-19T11:00:00Z";

const account = (platform: CommentAccount["platform"]): CommentAccount => ({
  id: "a", platform, externalId: "PAGE", handle: "@visionexworld", token: "t0ken",
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const facebookFeed = (comments: unknown[]) => ({
  data: [{ permalink_url: "https://facebook.com/p1", comments: { data: comments } }],
});

const fbComment = (id: string, extra: Record<string, unknown> = {}) => ({
  id, message: `question ${id}`, created_time: RECENT, from: { id: "someone" }, ...extra,
});

function memoryStore(rows = new Map<string, string>(), repliedToday = 0): CommentStore & { rows: Map<string, string> } {
  return {
    rows,
    seen: async (_p, ids) => new Map(ids.filter((i) => rows.has(i)).map((i) => [i, rows.get(i)!])),
    claim: async (_p, id) => (rows.has(id) ? false : (rows.set(id, "claimed"), true)),
    finish: async (_p, id, outcome) => void rows.set(id, outcome),
    release: async (_p, id) => void rows.delete(id),
    repliedSince: async () => repliedToday,
  };
}

/** Serves one Facebook feed and records every POST. */
function facebook(comments: unknown[], posted: string[] = []) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posted.push(url);
      return json({ id: "reply-1" });
    }
    return json(facebookFeed(comments));
  });
}

const reply = async (): Promise<Decision> => ({ action: "reply", reply: "أهلاً! التسجيل من visionex.app" });

describe("comment replies", () => {
  it("answers a new comment once, with the token in the header only", async () => {
    const posted: string[] = [];
    const fetchImpl = facebook([fbComment("c1")], posted);
    const store = memoryStore();
    const deps = { accounts: [account("facebook")], store, decide: reply, fetchImpl, now: NOW };
    await runCommentReplies(deps);
    const second = await runCommentReplies(deps);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain("/c1/comments");
    expect(second.reports[0].replied).toBe(0);
    for (const [url] of fetchImpl.mock.calls) expect(url).not.toContain("t0ken");
  });

  it("skips its own comments, answered ones and old ones", async () => {
    const posted: string[] = [];
    const fetchImpl = facebook([
      fbComment("own", { from: { id: "PAGE" } }),
      fbComment("done", { comments: { data: [{ from: { id: "PAGE" } }] } }),
      fbComment("old", { created_time: "2026-12-01T00:00:00Z" }),
    ], posted);
    await runCommentReplies({ accounts: [account("facebook")], store: memoryStore(), decide: reply, fetchImpl, now: NOW });
    expect(posted).toHaveLength(0);
  });

  it("sends an unsafe draft to the owner instead of publishing it", async () => {
    const posted: string[] = [];
    const store = memoryStore();
    const out = await runCommentReplies({
      accounts: [account("facebook")],
      store,
      decide: async () => ({ action: "reply", reply: "It is free at evil.example.com" }),
      fetchImpl: facebook([fbComment("c1")], posted),
      now: NOW,
    });
    expect(posted).toHaveLength(0);
    expect(out.escalations).toHaveLength(1);
    expect(store.rows.get("c1")).toBe("owner_unsent");
  });

  it("repeats an escalation the owner never received, without asking the model again", async () => {
    const decide = vi.fn(reply);
    const out = await runCommentReplies({
      accounts: [account("facebook")],
      store: memoryStore(new Map([["c1", "owner_unsent"]])),
      decide,
      fetchImpl: facebook([fbComment("c1")]),
      now: NOW,
    });
    expect(out.escalations.map((e) => e.commentId)).toEqual(["c1"]);
    expect(decide).not.toHaveBeenCalled();
    expect(escalationMessage(out.escalations)).toContain("https://facebook.com/p1");
  });

  it("gives the comment back when the model fails, and stops at the daily cap", async () => {
    const store = memoryStore();
    const failing = await runCommentReplies({
      accounts: [account("facebook")], store, fetchImpl: facebook([fbComment("c1")]), now: NOW,
      decide: async () => { throw new Error("down"); },
    });
    expect(failing.reports[0].failed).toBe(1);
    expect(store.rows.size).toBe(0);

    const capped = memoryStore(new Map(), MAX_PER_DAY);
    const posted: string[] = [];
    await runCommentReplies({
      accounts: [account("facebook")], store: capped, decide: reply, fetchImpl: facebook([fbComment("c1")], posted), now: NOW,
    });
    expect(posted).toHaveLength(0);
  });

  it("reports a missing permission without claiming anything", async () => {
    for (const response of [json({ error: { code: 10 } }, 400), json({ error: { code: 403 } }, 403)]) {
      const store = memoryStore();
      const out = await runCommentReplies({
        accounts: [account("instagram")], store, decide: reply, fetchImpl: async () => response, now: NOW,
      });
      expect(out.reports[0].read).toBe("permission_missing");
      expect(store.rows.size).toBe(0);
    }
  });

  it("reads YouTube and Threads comments that are not the account's own", async () => {
    const youtube = await readComments(account("youtube"), async (url) =>
      url.includes("/channels") ? json({ items: [{ id: "ME" }] }) : json({
        items: ["ME", "OTHER"].map((who) => ({
          snippet: {
            videoId: "v",
            topLevelComment: { id: who, snippet: { authorChannelId: { value: who }, textDisplay: "hi", publishedAt: RECENT } },
          },
        })),
      }));
    expect(youtube.ok && youtube.comments.map((c) => c.id)).toEqual(["OTHER"]);

    const threads = await readComments(account("threads"), async (url) =>
      url.includes("/replies")
        ? json({ data: [{ id: "r1", username: "visionexworld" }, { id: "r2", username: "x", text: "hi" }] })
        : json({ data: [{ id: "p", permalink: "u" }] }));
    expect(threads.ok && threads.comments.map((c) => c.id)).toEqual(["r2"]);
  });

  it("publishes only its own links and number, and no price or free claim", () => {
    expect(safeReply("سجّل من visionex.app/pricing.")).toBe(true);
    expect(safeReply("راسلنا: +44 7732 729713 أو https://wa.me/447732729713")).toBe(true);
    for (const bad of [
      "visionex.app.evil.com", "see bit.ly/abc", "اتصل على 03 123 456", "التسجيل مجاني", "التسجيل مَجّاناً", "It's only $5",
      "follow @someone", "مناسب للمكفوفين", "", "x".repeat(401),
    ]) expect(safeReply(bad), bad).toBe(false);
  });

  it("the scheduled call cannot publish on an older deployment, and the table is closed to clients", () => {
    const workflow = readFileSync(".github/workflows/social-comment-replies.yml", "utf8");
    expect(workflow).toContain('{"action":"reply_comments","platform":"none"}');
    const sql = readFileSync("supabase/migrations/20261219000000_social_comment_replies.sql", "utf8");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toMatch(/REVOKE ALL ON public\.social_comment_replies FROM PUBLIC, anon, authenticated/);
    expect(sql).not.toMatch(/CREATE POLICY/);
  });
});
