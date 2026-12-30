import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { sendOwnerReply } from "../../supabase/functions/_shared/ownerReply";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function fakeDb(conversation: Record<string, unknown> | null, lastInbound: string | null) {
  const inserts: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  const db = {
    from(table: string) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({
          data: table.endsWith("conversations")
            ? conversation
            : lastInbound ? { created_at: lastInbound } : null,
        }),
        insert: async (row: Record<string, unknown>) => {
          inserts.push(row);
          return { error: null };
        },
        update: (row: Record<string, unknown>) => {
          updates.push(row);
          return { eq: async () => ({ error: null }) };
        },
      };
      return chain;
    },
  };
  return { db, inserts, updates };
}

const deps = (sent = true) => ({
  sendWhatsApp: vi.fn(async () => sent),
  sendMeta: vi.fn(async () => sent),
  now: () => NOW,
});

const input = { channel: "whatsapp", conversationId: "c-1", text: " مرحبا " };

describe("sendOwnerReply", () => {
  it("sends to the stored number, records it as the owner's and leaves the assistant on", async () => {
    const { db, inserts, updates } = fakeDb({ wa_phone: "96170000000" }, hoursAgo(1));
    const d = deps();
    expect(await sendOwnerReply(db, d, input)).toEqual({ ok: true, recorded: true });
    expect(d.sendWhatsApp).toHaveBeenCalledWith("96170000000", "مرحبا");
    expect(inserts).toEqual([expect.objectContaining({ direction: "outbound", sent_by: "owner", body: "مرحبا" })]);
    expect(updates[0]).not.toHaveProperty("control");
  });

  it.each([hoursAgo(25), null])("refuses outside the 24-hour window (%s)", async (last) => {
    const { db, inserts } = fakeDb({ wa_phone: "96170000000" }, last);
    const d = deps();
    expect(await sendOwnerReply(db, d, input)).toEqual({ ok: false, reason: "window_closed" });
    expect(d.sendWhatsApp).not.toHaveBeenCalled();
    expect(inserts).toEqual([]);
  });

  it("records nothing and keeps the assistant when the send is refused", async () => {
    const { db, inserts, updates } = fakeDb({ wa_phone: "96170000000" }, hoursAgo(1));
    expect(await sendOwnerReply(db, deps(false), input)).toEqual({ ok: false, reason: "send_failed" });
    expect(inserts).toEqual([]);
    expect(updates).toEqual([]);
  });

  it("answers a Messenger thread from the account that received it", async () => {
    const { db } = fakeDb({
      channel: "messenger", external_account_id: "page", external_user_id: "psid",
      account_id: null, last_inbound_at: hoursAgo(2),
    }, null);
    const d = deps();
    await sendOwnerReply(db, d, { ...input, channel: "messenger" });
    expect(d.sendMeta).toHaveBeenCalledWith(expect.objectContaining({ fromAccountId: "page", toUserId: "psid" }));
  });

  it.each([
    { ...input, text: "   " },
    { ...input, text: "x".repeat(4001) },
    { ...input, channel: "sms" },
    { ...input, conversationId: 7 },
  ])("rejects bad input", async (bad) => {
    const { db } = fakeDb({ wa_phone: "96170000000" }, hoursAgo(1));
    expect(await sendOwnerReply(db, deps(), bad)).toEqual({ ok: false, reason: "invalid" });
  });

  it("the screen writes only through owner-control", () => {
    const screen = readFileSync("src/pages/admin/OwnerInbox.tsx", "utf8");
    expect(screen).toContain('functions.invoke("owner-control"');
    expect(screen).not.toMatch(/\.update\(|\.insert\(|\.delete\(|\.upsert\(/);
  });
});
