// The comment replies against the database and the model. The rules are in
// commentReplies.ts.

import { structuredCompletionWithFallback } from "./aiProvider.ts";
import {
  COMMENT_PLATFORMS,
  type CommentAccount,
  type CommentFetch,
  type CommentStore,
  type Decision,
  ESCALATIONS_PER_MESSAGE,
  escalationMessage,
  REPLY_SCHEMA,
  REPLY_SYSTEM,
  runCommentReplies,
} from "./commentReplies.ts";
import { generatorTargets } from "./generators.ts";
import { ownerWindowOpen } from "./ownerContent.ts";
import type { ownerTarget } from "./ownerContentActions.ts";
import { sendWhatsAppText } from "./whatsapp.ts";

// deno-lint-ignore no-explicit-any
type Db = any;

const TABLE = "social_comment_replies";

function store(db: Db): CommentStore {
  const must = <T extends { error: unknown }>(result: T): T => {
    if (result.error) throw new Error("comment_store_failed");
    return result;
  };
  return {
    async seen(platform, ids) {
      const { data } = must(
        await db.from(TABLE).select("comment_id, outcome").eq("platform", platform).in("comment_id", ids),
      );
      return new Map(
        ((data ?? []) as Array<{ comment_id: string; outcome: string }>).map((r) => [r.comment_id, r.outcome]),
      );
    },
    async claim(platform, commentId) {
      const { error } = await db.from(TABLE).insert({ platform, comment_id: commentId });
      if (error && error.code !== "23505") throw new Error("comment_store_failed");
      return !error;
    },
    async finish(platform, commentId, outcome, replyId) {
      must(
        await db.from(TABLE).update({ outcome, reply_id: replyId ?? null })
          .eq("platform", platform).eq("comment_id", commentId),
      );
    },
    async release(platform, commentId) {
      must(await db.from(TABLE).delete().eq("platform", platform).eq("comment_id", commentId));
    },
    async repliedSince(isoTime) {
      const { count } = must(
        await db.from(TABLE).select("comment_id", { count: "exact", head: true })
          .eq("outcome", "replied").gte("created_at", isoTime),
      );
      return count ?? 0;
    },
  };
}

async function decide(text: string): Promise<Decision> {
  const { result } = await structuredCompletionWithFallback({
    targets: generatorTargets("comment-reply"),
    system: REPLY_SYSTEM,
    userText: `Comment:\n"""\n${text}\n"""`,
    schema: REPLY_SCHEMA,
    toolName: "comment_reply",
    maxTokens: 600,
  });
  const answer = result as { action?: unknown; reply?: unknown };
  if (answer.action === "reply") return { action: "reply", reply: String(answer.reply ?? "") };
  return { action: answer.action === "ignore" ? "ignore" : "owner" };
}

export async function answerComments(
  db: Db,
  tokens: Map<string, string>,
  whatsapp: { token: string | undefined; phoneNumberId: string | undefined },
  owner: () => ReturnType<typeof ownerTarget>,
  fetchImpl: CommentFetch = fetch,
) {
  const { data, error } = await db
    .from("social_accounts")
    .select("id, platform, handle, external_account_id")
    .eq("status", "active")
    .in("platform", [...COMMENT_PLATFORMS]);
  if (error) throw new Error("accounts_unreadable");

  const accounts: CommentAccount[] = [];
  for (const row of data ?? []) {
    const token = tokens.get(row.id);
    if (token) {
      accounts.push({ id: row.id, platform: row.platform, externalId: row.external_account_id, handle: row.handle, token });
    }
  }

  const records = store(db);
  const { reports, escalations } = await runCommentReplies({ accounts, store: records, decide, fetchImpl });

  let ownerNotified = false;
  if (escalations.length > 0 && whatsapp.token && whatsapp.phoneNumberId) {
    const target = await owner();
    if (target.ok && ownerWindowOpen(target.lastInboundAt, new Date())) {
      ownerNotified = Boolean(
        await sendWhatsAppText({
          phoneNumberId: whatsapp.phoneNumberId,
          token: whatsapp.token,
          to: target.to,
          body: escalationMessage(escalations),
        }),
      );
    }
  }
  if (ownerNotified) {
    for (const item of escalations.slice(0, ESCALATIONS_PER_MESSAGE)) {
      await records.finish(item.platform, item.commentId, "owner");
    }
  }

  return { reports, owner_notified: ownerNotified };
}
