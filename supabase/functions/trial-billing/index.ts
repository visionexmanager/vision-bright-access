/**
 * trial-billing — Supabase Edge Function
 *
 * Runs daily (via cron or external scheduler).
 * 1. Sends a one-day warning email + in-app notification to users whose free
 *    week ends within 24 hours and who haven't been warned yet. A day is the
 *    notice somebody can act on: long enough to choose a plan, close enough
 *    that it still reads as news rather than as marketing.
 * 2. After the week expires, deducts monthly bazaar shop rent from VX balance.
 *    If insufficient VX → suspends the shop.
 *    Sends expiry email + in-app notification.
 *
 * 0. Every hour as well (subscription-reminders-cron.yml sends
 *    `{"task":"reminders"}`, which runs only this step): tells anybody whose
 *    paid plan — or free week — ends within 24 hours, on WhatsApp at the number
 *    they linked or gave at checkout, and by email and in-app notice.
 *
 * Security: protected by CRON_SECRET env variable checked in Authorization header.
 */

import { createClient } from "npm:@supabase/supabase-js@2";
import { handleOrderNoticeRequest, isOrderNoticeRequest } from "../_shared/subscriptionOrderHttp.ts";
import { getCorsHeaders } from "../_shared/cors.ts";
import { purgeDueAccounts } from "../_shared/accountDeletion.ts";
import { handleAccountDeletionRequest, isAccountDeletionRequest } from "../_shared/accountDeletionHttp.ts";
import { resendEmailSender, sweepOrderNotices } from "../_shared/subscriptionOrderNotify.ts";
import { installUsageMetering } from "../_shared/usageMeter.ts";

installUsageMetering("trial-billing");
import { sendWhatsAppTemplate, sendWhatsAppText } from "../_shared/whatsapp.ts";
import { ispDue } from "../_shared/whatsappIspBridge.ts";
import { ispReminderStore, runIspReminders } from "../_shared/whatsappIspReminder.ts";
import { sendIspDigest } from "../_shared/whatsappIspDigestSend.ts";
import {
  formatEndsAt,
  planLabel,
  PLAN_REMINDER_TEMPLATE,
  REMINDER_NOTICE_TITLE,
  REMINDER_WINDOW_HOURS,
  reminderLanguage,
  reminderNotice,
  reminderText,
  reminderVariables,
  withinServiceWindow,
  type PlanReminderRow,
} from "../_shared/whatsappPlanReminder.ts";

const TIER_RENT: Record<string, number> = {
  kiosk:    1_000,
  boutique: 3_000,
  store:    8_000,
  flagship: 20_000,
};

const PRICING_URL  = "https://visionex.app/pricing";

/** The three tiers, in one line, for a notification that has no room for more. */
const TIER_SUMMARY = "Kids $3, Basic $5, Pro $10 or Business $20 a month";

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const BILLING_FROM   = "Visionex Billing <billing@visionex.app>";

async function sendEmail(to: string, subject: string, html: string) {
  if (!RESEND_API_KEY) return;
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: BILLING_FROM, to: [to], subject, html, reply_to: "hello@visionex.app" }),
  });
}

/** Equal or not, in the same time either way. */
async function sameSecret(offered: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all(
    [offered, expected].map(async (v) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))),
  );
  return a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;
}

Deno.serve(async (req) => {
  // Subscription-order notices come from the browser (a buyer, an admin), not
  // the cron, and check their own caller. Everything below is the cron's.
  if (req.method === "OPTIONS") return new Response(null, { headers: getCorsHeaders(req) });
  let parsed: { task?: unknown; action?: unknown; reference?: unknown } | null = null;
  try { parsed = await req.json(); } catch { /* no body */ }
  if (isOrderNoticeRequest(parsed)) return await handleOrderNoticeRequest(req, parsed!);
  if (isAccountDeletionRequest(parsed)) return await handleAccountDeletionRequest(req, parsed as Record<string, unknown>);

  // ── Security: only accept requests with the correct cron secret ──
  // Fails closed: with the secret unset, nobody may start a billing run.
  // The server's ISP bridge may ask for one thing, the owner's daily note, with
  // the token it already shares with these functions. It runs on a timer there
  // because GitHub's schedule is often hours late.
  const bridgeToken = Deno.env.get("ISP_BRIDGE_TOKEN") ?? "";
  const fromBridge = parsed?.task === "isp_owner_digest" && bridgeToken.length >= 32 &&
    await sameSecret(req.headers.get("x-isp-token") ?? "", bridgeToken);

  const secret = Deno.env.get("CRON_SECRET");
  const auth = req.headers.get("Authorization") ?? "";
  if (!fromBridge && (!secret || auth !== `Bearer ${secret}`)) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  // The hourly run asks for the reminders only; the daily run sends no body.
  const task = typeof parsed?.task === "string" ? parsed.task : "";

  // The owner's ISP customers whose internet is ending. Off unless the owner
  // turned it on; the answer is counts only.
  if (task === "isp_reminders") {
    const token = Deno.env.get("WHATSAPP_TOKEN") ?? "";
    const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? "";
    const run = await runIspReminders({
      store: ispReminderStore(supabase),
      fetchDue: ispDue,
      send: (to, template, variables) =>
        token && phoneNumberId
          ? sendWhatsAppTemplate({ phoneNumberId, token, to, template, language: "ar", variables, attempts: 1 })
          : Promise.resolve(false),
    });
    return new Response(JSON.stringify(run), { headers: { "Content-Type": "application/json" } });
  }

  // Who ends today, to the owner. The answer says only whether it went.
  if (task === "isp_owner_digest") {
    const run = await sendIspDigest(supabase);
    return new Response(JSON.stringify(run), { headers: { "Content-Type": "application/json" } });
  }

  // The sweep for subscription-order notices that did not go out the first time.
  if (task === "order_notices") {
    const swept = await sweepOrderNotices(
      supabase,
      { token: Deno.env.get("WHATSAPP_TOKEN"), phoneNumberId: Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") },
      resendEmailSender(),
    );
    return new Response(JSON.stringify(swept), { status: 200, headers: { "Content-Type": "application/json" } });
  }

  // Accounts whose 14-day deletion window is over. Counts only, in the response.
  if (task === "purge_account_deletions") {
    const purged = await purgeDueAccounts(supabase);
    return new Response(JSON.stringify(purged), { status: 200, headers: { "Content-Type": "application/json" } });
  }

  const results = {
    warned: 0, billed: 0, suspended: 0,
    reminded: 0, whatsapp: 0, whatsappFailed: 0,
    errors: [] as string[],
  };

  // ── 0. The day before a plan ends ────────────────────────────────────
  //
  // The database decides who is inside the last 24 hours and who has not been
  // told yet, per channel: the email and the in-app notice go once, and a
  // WhatsApp message that could not be delivered — the template still in
  // Meta's review, or a number that bounced — is tried again on the next run.
  const waToken = Deno.env.get("WHATSAPP_TOKEN") ?? "";
  const waPhoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? "";
  const { data: ending, error: endingErr } = await supabase
    .rpc("plan_expiry_reminders", { _hours: REMINDER_WINDOW_HOURS });
  if (endingErr) results.errors.push("reminder-query");

  for (const row of (ending ?? []) as PlanReminderRow[]) {
    try {
      if (row.kind === "subscription" && row.needs_notice && row.subscription_id) {
        await supabase.rpc("system_insert_notification", {
          _user_id: row.user_id,
          _title:   REMINDER_NOTICE_TITLE,
          _body:    reminderNotice(row),
          _type:    "warning",
        });

        const { data: authUser } = await supabase.auth.admin.getUserById(row.user_id);
        if (authUser?.user?.email) {
          await sendEmail(
            authUser.user.email,
            "Your Visionex plan ends within 24 hours",
            `<!DOCTYPE html><html><body style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;">
<h2 style="color:#f59e0b;">⏳ Your ${planLabel(row.plan_id, row.plan_name, "en")} ends soon</h2>
<p>Your ${planLabel(row.plan_id, row.plan_name, "en")} ends on <strong>${formatEndsAt(row.ends_at, "en")}</strong> (Beirut time).</p>
<p>To keep it, renew it — or choose another plan: ${TIER_SUMMARY}. Pay by OMT, Whish to Whish or card, and it continues from the day it would have ended.</p>
<p><a href="${PRICING_URL}" style="display:inline-block;padding:10px 18px;background:#10b981;color:#fff;border-radius:8px;text-decoration:none;">Renew or change your plan</a></p>
<p style="color:#6b7280;font-size:0.85em;">Visionex · <a href="https://visionex.app">visionex.app</a></p>
</body></html>`,
          );
        }

        await supabase
          .from("user_subscriptions")
          .update({ expiry_notified_at: new Date().toISOString() })
          .eq("id", row.subscription_id);
        results.reminded++;
      }

      if (row.needs_whatsapp && row.wa_phone && waToken && waPhoneNumberId) {
        const language = reminderLanguage(row.wa_language);
        let sent = await sendWhatsAppTemplate({
          phoneNumberId: waPhoneNumberId,
          token: waToken,
          to: row.wa_phone,
          template: PLAN_REMINDER_TEMPLATE.name,
          language,
          variables: reminderVariables(row, language),
          attempts: 2,
        });
        // Inside the service window free text is accepted too, so a template
        // still in review does not cost somebody who wrote recently the warning.
        if (!sent && withinServiceWindow(row.wa_last_message_at, Date.now())) {
          sent = await sendWhatsAppText({
            phoneNumberId: waPhoneNumberId,
            token: waToken,
            to: row.wa_phone,
            body: reminderText(row, language),
            attempts: 2,
          });
        }

        if (sent) {
          const now = new Date().toISOString();
          if (row.kind === "subscription" && row.subscription_id) {
            await supabase.from("user_subscriptions").update({ expiry_whatsapp_at: now }).eq("id", row.subscription_id);
          } else {
            await supabase.from("profiles").update({ trial_whatsapp_warned_at: now }).eq("user_id", row.user_id);
          }
          results.whatsapp++;
        } else {
          results.whatsappFailed++;
        }
      }
    } catch {
      // A code, never the row: the hourly workflow's log is public.
      results.errors.push("reminder-send");
    }
  }

  if (task === "reminders") {
    return new Response(JSON.stringify(results), {
      headers: { "Content-Type": "application/json" },
    });
  }

  // ── 1. One-day warning ───────────────────────────────────────────────
  //
  // Who to warn is a question about a column, so the database answers it:
  // `trial_ending_soon` applies the window and the "not already warned" rule
  // in one place, instead of this function assembling a range query that has
  // to agree with the column's meaning.
  const { data: warnUsers, error: warnErr } = await supabase
    .rpc("trial_ending_soon", { _hours: 24 });

  if (warnErr) results.errors.push(`warn-query: ${warnErr.message}`);

  for (const profile of warnUsers ?? []) {
    try {
      const expiresDate = new Date(profile.trial_expires_at).toLocaleDateString("en-US", {
        year: "numeric", month: "long", day: "numeric",
      });

      // In-app notification
      await supabase.rpc("system_insert_notification", {
        _user_id: profile.user_id,
        _title:   "⏳ Your free week ends tomorrow",
        _body:    `Your free week of Visionex ends on ${expiresDate}. To unlock AI services and every section, choose a plan: ${TIER_SUMMARY}. Without one you keep the news, the community and the assistive-product catalogue.`,
        _type:    "warning",
      });

      // Email (best-effort)
      const { data: authUser } = await supabase.auth.admin.getUserById(profile.user_id);
      if (authUser?.user?.email) {
        await sendEmail(
          authUser.user.email,
          "Your Visionex free week ends tomorrow",
          `<!DOCTYPE html><html><body style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;">
<h2 style="color:#f59e0b;">⏳ Your free week ends tomorrow</h2>
<p>Hi ${profile.display_name ?? "there"},</p>
<p>Your free week of Visionex ends on <strong>${expiresDate}</strong>. Until then you have the news, the community and the assistive-product catalogue; AI services and the other sections need a plan.</p>
<h3>Choose a plan to unlock them</h3>
<ul>
  <li><strong>Kids — $3/month, 3,000 VX:</strong> VisionKids only — its lessons, stories and learning games, made for children.</li>
  <li><strong>Basic — $5/month, 5,000 VX:</strong> the Visionex assistant, Academy, Library, Arcade and VXBazaar.</li>
  <li><strong>Pro — $10/month, 11,000 VX:</strong> everything in Basic, plus VisionKids, Career Hub, TV, Radio, messages and simulations.</li>
  <li><strong>Business — $20/month, 24,000 VX:</strong> everything in Pro, plus the AI Media Studio, Library Studio, professional tools and the Finance Hub — with no daily limit on the assistant.</li>
</ul>
<p>Without a plan your account stays open: the news, the community and the assistive-product catalogue never need one, and the assistant keeps a small free daily allowance on WhatsApp.</p>
<p><a href="${PRICING_URL}" style="display:inline-block;padding:10px 18px;background:#10b981;color:#fff;border-radius:8px;text-decoration:none;">See the plans</a></p>
<p style="color:#6b7280;font-size:0.85em;">Visionex · <a href="https://visionex.app">visionex.app</a></p>
</body></html>`
        );
      }

      // Mark warned
      await supabase
        .from("profiles")
        .update({ trial_billing_warned_at: new Date().toISOString() })
        .eq("user_id", profile.user_id);

      results.warned++;
    } catch (e: any) {
      results.errors.push(`warn-${profile.user_id}: ${e.message}`);
    }
  }

  // ── 2. Post-expiry billing ────────────────────────────────────────────
  const billingWindowStart = new Date(Date.now() - 25 * 60 * 60 * 1000);
  const billingWindowEnd   = new Date(); // now

  const { data: expiredUsers, error: expiredErr } = await supabase
    .from("profiles")
    .select("user_id, display_name, trial_expires_at")
    .gte("trial_expires_at", billingWindowStart.toISOString())
    .lte("trial_expires_at", billingWindowEnd.toISOString())
    .is("trial_billing_processed_at", null);

  if (expiredErr) results.errors.push(`expired-query: ${expiredErr.message}`);

  for (const profile of expiredUsers ?? []) {
    try {
      // Get user's active bazaar shops
      const { data: shops } = await supabase
        .from("bazaar_shops")
        .select("id, tier, name, is_active")
        .eq("owner_id", profile.user_id)
        .eq("is_active", true);

      const shopSummaries: string[] = [];

      for (const shop of shops ?? []) {
        const rent = TIER_RENT[shop.tier] ?? 1_000;
        const { data: deducted } = await supabase.rpc("system_deduct_vx", {
          _user_id: profile.user_id,
          _amount:  rent,
          _reason:  `Trial billing: ${shop.name} (${shop.tier}) monthly rent`,
        });

        if (deducted) {
          shopSummaries.push(`✅ ${shop.name} (${shop.tier}): ${rent.toLocaleString()} VX deducted`);
          results.billed++;
          // Update last_rent_paid
          await supabase
            .from("bazaar_shops")
            .update({ last_rent_paid: new Date().toISOString() })
            .eq("id", shop.id);
        } else {
          // Insufficient VX — suspend shop
          await supabase
            .from("bazaar_shops")
            .update({ is_active: false })
            .eq("id", shop.id);
          shopSummaries.push(`⚠️ ${shop.name} (${shop.tier}): suspended (insufficient VX)`);
          results.suspended++;
          // Notify about suspension
          await supabase.rpc("system_insert_notification", {
            _user_id: profile.user_id,
            _title:   `🔴 ${shop.name} shop suspended`,
            _body:    `Your free week ended and your VX balance was insufficient to cover the ${shop.tier} monthly rent of ${rent.toLocaleString()} VX. Top up your VX to reactivate the shop.`,
            _type:    "error",
          });
        }
      }

      // General expiry notification
      const hasShops = (shops ?? []).length > 0;
      await supabase.rpc("system_insert_notification", {
        _user_id: profile.user_id,
        _title:   "Your free week has ended",
        _body:    hasShops
          ? `Your free week has ended and Bazaar shop billing has been processed. Choose a plan — ${TIER_SUMMARY} — to unlock AI services and every section. The news, the community and assistive products stay open either way.`
          : `Your free week has ended. Choose a plan — ${TIER_SUMMARY} — to unlock AI services and every section. The news, the community and assistive products stay open either way.`,
        _type:    "info",
      });

      // Email
      const { data: authUser } = await supabase.auth.admin.getUserById(profile.user_id);
      if (authUser?.user?.email) {
        const shopRows = shopSummaries.length > 0
          ? `<h3>Bazaar Shop Billing</h3><ul>${shopSummaries.map(s => `<li>${s}</li>`).join("")}</ul>`
          : "";
        await sendEmail(
          authUser.user.email,
          "Your Visionex free week has ended",
          `<!DOCTYPE html><html><body style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;">
<h2 style="color:#10b981;">Your free week has ended</h2>
<p>Hi ${profile.display_name ?? "there"},</p>
<p>Your free week on Visionex has ended. The news, the community and the assistive-product catalogue stay open, and the assistant keeps a small free daily allowance on WhatsApp.</p>
<p>To unlock AI services and every section, choose <strong>Kids $3</strong> (VisionKids only), <strong>Basic $5</strong>, <strong>Pro $10</strong> or <strong>Business $20</strong> a month — <a href="${PRICING_URL}">see what each one opens</a>.</p>
${shopRows}
<p>Visit <a href="https://visionex.app/dashboard">your dashboard</a> to manage your account.</p>
<p style="color:#6b7280;font-size:0.85em;">Questions? Contact us at <a href="mailto:hello@visionex.app">hello@visionex.app</a></p>
<p style="color:#6b7280;font-size:0.85em;">Visionex · <a href="https://visionex.app">visionex.app</a></p>
</body></html>`
        );
      }

      // Mark processed
      await supabase
        .from("profiles")
        .update({ trial_billing_processed_at: new Date().toISOString() })
        .eq("user_id", profile.user_id);

    } catch (e: any) {
      results.errors.push(`bill-${profile.user_id}: ${e.message}`);
    }
  }

  return new Response(JSON.stringify(results), {
    headers: { "Content-Type": "application/json" },
  });
});
