import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  asksAboutPlan,
  isUnlimited,
  planLimitNotice,
  planStatusNotice,
  planWarningNotice,
  PLANS_URL,
  readEntitlement,
  shouldWarn,
  UNKNOWN_ENTITLEMENT,
  type Entitlement,
} from "../../supabase/functions/_shared/whatsappEntitlements.ts";
import { SUPPORTED_LANGUAGES } from "../../supabase/functions/_shared/whatsappLanguages.ts";

const webhook = readFileSync("supabase/functions/whatsapp-webhook/index.ts", "utf8");
const transport = readFileSync("supabase/functions/_shared/whatsapp.ts", "utf8");
const ownerControl = readFileSync("supabase/functions/owner-control/index.ts", "utf8");
const migration = readFileSync(
  "supabase/migrations/20261004000000_whatsapp_entitlements.sql",
  "utf8",
);
const exemptions = readFileSync(
  "supabase/migrations/20261020000000_whatsapp_owner_unmetered.sql",
  "utf8",
);
const ownerControl_shared = readFileSync("supabase/functions/_shared/ownerControl.ts", "utf8");

function entitlement(overrides: Partial<Entitlement> = {}): Entitlement {
  return {
    linked: true,
    plan: "basic",
    planName: "Basic",
    dailyLimit: 300,
    usedToday: 10,
    remaining: 290,
    allowed: true,
    ...overrides,
  };
}

describe("reading what the database allowed", () => {
  it("takes only a literal true as permission", () => {
    expect(readEntitlement({ allowed: true }).allowed).toBe(true);
    // Each of these is a shape a broken row or a driver quirk can produce, and
    // every one of them would open the gate under a `Boolean(...)` cast.
    for (const value of ["true", "false", 1, 0, null, undefined, {}]) {
      expect(readEntitlement({ allowed: value }).allowed, String(value)).toBe(false);
    }
  });

  it("survives a malformed answer without inventing an allowance", () => {
    expect(readEntitlement(null)).toEqual(UNKNOWN_ENTITLEMENT);
    expect(readEntitlement("nonsense")).toEqual(UNKNOWN_ENTITLEMENT);
    const partial = readEntitlement({ allowed: true, daily_limit: "not a number" });
    expect(partial.dailyLimit).toBe(0);
    expect(partial.usedToday).toBe(0);
  });

  it("keeps answering when the lookup itself fails", () => {
    // A billing table that is briefly unreachable must not read, to somebody
    // who cannot see a status page, as the assistant having gone away.
    expect(UNKNOWN_ENTITLEMENT.allowed).toBe(true);
    expect(webhook).toContain("UNKNOWN_ENTITLEMENT");
  });

  it("reads a plan, an allowance and what is left", () => {
    const read = readEntitlement({
      linked: true, plan: "pro", plan_name: "Pro",
      daily_limit: 1000, used_today: 4, remaining: 996, allowed: true,
    });
    expect(read).toEqual({
      linked: true, plan: "pro", planName: "Pro",
      dailyLimit: 1000, usedToday: 4, remaining: 996, allowed: true,
    });
  });
});

describe("what a sender is told", () => {
  it("never refuses without saying where to go next", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const notice = planLimitNotice(language, entitlement({ allowed: false, remaining: 0 }));
      expect(notice, language).toContain(PLANS_URL);
      expect(notice, language).not.toMatch(/\{[a-z]+\}/i);
      expect(notice.length, language).toBeGreaterThan(20);
    }
  });

  it("says the plan, the usage and the link, in every language", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const status = planStatusNotice(language, entitlement());
      expect(status, language).toContain("Basic");
      expect(status, language).toContain(PLANS_URL);
      expect(status, language).not.toMatch(/\{[a-z]+\}/i);

      const warning = planWarningNotice(language, entitlement({ remaining: 75 }));
      expect(warning, language).toContain("75");
      expect(warning, language).not.toMatch(/\{[a-z]+\}/i);
    }
  });

  it("does not quote a limit at somebody who has none", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const status = planStatusNotice(
        language,
        entitlement({ plan: "enterprise", planName: "Enterprise", dailyLimit: 0, remaining: -1 }),
      );
      expect(status, language).toContain("Enterprise");
      expect(status, language).not.toMatch(/\{[a-z]+\}/i);
      // No "0 of 0" and no upgrade link: there is nothing to upgrade to.
      expect(status, language).not.toContain(PLANS_URL);
    }
  });
});

describe("when the warning fires", () => {
  it("once, at a quarter left — not on every message", () => {
    const near = entitlement({ dailyLimit: 300, remaining: 75 });
    expect(shouldWarn(near)).toBe(true);
    expect(shouldWarn({ ...near, remaining: 76 })).toBe(false);
    expect(shouldWarn({ ...near, remaining: 74 })).toBe(false);
  });

  it("never on an unlimited plan, and never after the limit is reached", () => {
    expect(shouldWarn(entitlement({ dailyLimit: 0, remaining: -1 }))).toBe(false);
    expect(shouldWarn(entitlement({ allowed: false, remaining: 0 }))).toBe(false);
    expect(isUnlimited(entitlement({ dailyLimit: 0 }))).toBe(true);
    expect(isUnlimited(entitlement())).toBe(false);
  });
});

describe("asking about the plan costs nothing", () => {
  it("recognises the question in both languages", () => {
    for (const text of ["باقتي", "شو باقتي", "كم باقي لي", "رصيدي", "my plan", "what's my plan", "usage"]) {
      expect(asksAboutPlan(text), text).toBe(true);
    }
  });

  it("does not mistake an ordinary sentence for it", () => {
    for (const text of ["كيف أفتح متجر", "how much is a subscription?", "شكراً", ""]) {
      expect(asksAboutPlan(text), text).toBe(false);
    }
  });

  it("is answered before the model is ever called", () => {
    // The branch has to sit above the assistant call, or asking how much
    // allowance is left would spend some of it.
    expect(webhook).toContain("asksAboutPlan(questionText)");
    expect(webhook.indexOf("asksAboutPlan(questionText)"))
      .toBeLessThan(webhook.indexOf("const asked = await askAssistant("));
  });
});

describe("the gate is where the money is", () => {
  it("guards the model call and the media branch, and nothing cheap", () => {
    expect(webhook).toContain("if (!(await maySpend())) continue;");
    expect(webhook).toContain("if (!humanOwnsThis && !(await maySpend())) continue;");

    // The rule is not a count. It is that every gate stands in front of
    // something that is actually paid for, and that everything paid for stands
    // behind a gate.
    //
    // The arithmetic used to be `gates === asks + 1`, which held while every
    // ask had a gate of its own. Document translation broke that arithmetic
    // without breaking the rule: it reaches a provider, and it sits inside the
    // document branch — which is already behind the media gate — so it shares
    // one rather than adding one. Asserting positions says what the rule
    // actually is; asserting a sum said what it happened to look like.
    const gates = webhook.match(/await maySpend\(\)/g)?.length ?? 0;
    const asks = webhook.match(/await askAssistant\(/g)?.length ?? 0;
    // Four now. The medicine leaflet is the fourth of each: openFDA and RxNav
    // are free and keyless, but rendering the label into the reader's language
    // is a provider call, so it stands behind a gate of its own like the rest.
    // The fifth gate stands in front of describing a montage's pictures, a
    // vision call for each of them. It asks no assistant, so the asks stay four.
    expect(asks).toBe(4);
    expect(gates).toBe(5);
    expect(webhook.search(
      /if \(!\(await maySpend\(\)\)\) return;\s+await replyWith\(false, montageSay\("describing"/,
    ), "the montage description gate").toBeGreaterThan(-1);

    // And that gate is in front of that ask, which is the rule the numbers are
    // only a proxy for.
    // Searched as a pattern, not as a literal: this file is checked out with
    // CRLF endings on Windows and a hard-coded "\n" between the two lines finds
    // nothing there — an assertion that passes for the wrong reason.
    const medicineGate = webhook.search(
      /if \(!\(await maySpend\(\)\)\) continue;\s+const label = await lookupMedicine/,
    );
    expect(medicineGate, "the medicine gate").toBeGreaterThan(-1);
    expect(webhook.indexOf("systemParts: [renderPrompt(")).toBeGreaterThan(medicineGate);
    // The two free lookups sit behind it too, which costs nothing and keeps the
    // branch readable — but the thing being guarded is the provider call.

    const mediaGate = webhook.indexOf("if (!humanOwnsThis && !(await maySpend())) continue;");
    expect(mediaGate).toBeGreaterThan(-1);
    // Translation is paid for, so it is behind the gate.
    expect(webhook.indexOf('operation: "translate"')).toBeGreaterThan(mediaGate);
    // Conversion is not — it is ffmpeg on a machine Visionex already rents —
    // so it is deliberately in front of it. Charging an allowance for a service
    // with no bill is the thing this position prevents.
    expect(webhook.indexOf("if (convertAsk && convertKind) {")).toBeLessThan(mediaGate);
  });

  it("charges only for work that succeeded", () => {
    // Metering sits after each answer exists, never before the attempt.
    for (const kind of ['spent("ai")', 'spent("image")', 'spent("document")', 'spent("video")', 'spent("voice_in")']) {
      expect(webhook, kind).toContain(kind);
    }
    // Every `spent("ai")` follows the ask it is paying for, and every ask is
    // preceded by a gate. Checked per block rather than by position in the
    // file, because there is more than one place that asks a model now.
    for (const [from, to] of [
      ['if (ivxIntent === "explain") {', 'if (ivxIntent === "start"'],
      ["const asked = await askAssistant(", "const parts = splitAnswer("],
    ] as const) {
      const block = webhook.slice(webhook.indexOf(from), webhook.indexOf(to));
      expect(block.length, from).toBeGreaterThan(100);
      expect(block, from).toContain('spent("ai")');
      expect(block.indexOf('spent("ai")'), from).toBeGreaterThan(block.indexOf("askAssistant("));
    }
    // The gate for the main ask sits above the block, so it is checked here.
    const beforeMainAsk = webhook.slice(0, webhook.indexOf("const asked = await askAssistant("));
    expect(beforeMainAsk).toContain("await maySpend()");
  });

  it("asks the database for an allowance, never for an identity", () => {
    expect(webhook).toContain('db.rpc("whatsapp_entitlements"');
    expect(migration).toContain("Carries no user id, email or name by design");
    // The function must not select anything that identifies the person.
    expect(migration).not.toMatch(/RETURN jsonb_build_object\([^)]*'user_id'/);
    expect(migration).not.toMatch(/'email'/);
  });

  it("keeps the allowances in the database, so a price change is not a deploy", () => {
    expect(migration).toContain("whatsapp_daily_messages");
    expect(migration).toContain("public.whatsapp_free_daily_allowance()");
    expect(webhook).not.toMatch(/daily_limit\s*[:=]\s*\d+/);
  });

  it("forgets a per-person tally rather than keeping it forever", () => {
    expect(migration).toContain("whatsapp_forget_usage");
    expect(migration).toMatch(/GREATEST\(7,/);
    expect(migration).toContain("cron.schedule");
  });

  it("locks the counter and both functions to the service role", () => {
    for (const line of [
      "REVOKE ALL ON TABLE public.whatsapp_usage FROM anon;",
      "REVOKE ALL ON TABLE public.whatsapp_usage FROM authenticated;",
      "GRANT ALL ON TABLE public.whatsapp_usage TO service_role;",
      "GRANT EXECUTE ON FUNCTION public.whatsapp_entitlements(text) TO service_role;",
      "GRANT EXECUTE ON FUNCTION public.whatsapp_meter(text, text) TO service_role;",
    ]) {
      expect(migration, line).toContain(line);
    }
  });
});

// ── The number that runs the service is not a customer of it ────────────────
//
// The owner was metered on the free twenty-a-day floor, so a day of testing
// ended with their own assistant answering "you have used today's allowance"
// to every further question. The abuse limiter had had an owner exemption
// since Phase 4; the allowance never did.

describe("who is never metered", () => {
  it("exempts the configured owner handset and every linked admin", () => {
    expect(exemptions).toContain("public.whatsapp_is_owner_number(_wa_phone)");
    expect(exemptions).toContain("public.has_role(_user_id, 'admin')");
    // The shape an unlimited plan already returns, so no caller needs a new branch.
    expect(exemptions).toMatch(/'plan', 'owner'[\s\S]{0,120}'remaining', -1, 'allowed', true/);
    expect(exemptions).toMatch(/'plan', 'admin'[\s\S]{0,120}'remaining', -1, 'allowed', true/);
    // Read before the plan lookup, or a spent allowance would still refuse.
    expect(exemptions.indexOf("whatsapp_is_owner_number(_wa_phone) THEN"))
      .toBeLessThan(exemptions.indexOf("SELECT s.plan_id INTO _plan_id"));
  });

  it("reads the owner number from settings, never from a constant", () => {
    expect(exemptions).toContain("s.key = 'owner_contact'");
    expect(exemptions).toContain("s.value ->> 'whatsapp_number'");
    expect(exemptions).not.toMatch(/'\+?\d{7,}'/);
  });

  it("compares numbers the way the webhook does, not a new way", () => {
    // isOwner() takes the trailing significant digits, capped at twelve and
    // floored at eight. Two places deciding "is this the owner" differently is
    // the bug this pins.
    expect(ownerControl_shared).toContain("Math.min(sender.length, owner.length, 12)");
    expect(exemptions).toContain("LEAST(length(_left), length(_right), 12)");
    expect(exemptions).toContain("IF _significant < 8 THEN RETURN false; END IF;");
    expect(exemptions).toContain("Mirrors isOwner() in _shared/ownerControl.ts");
  });

  it("still carries no identity, and still locks the functions to the service role", () => {
    expect(exemptions).not.toMatch(/RETURN jsonb_build_object\([^)]*'user_id'/);
    expect(exemptions).not.toMatch(/'email'/);
    for (const line of [
      "GRANT EXECUTE ON FUNCTION public.whatsapp_entitlements(text) TO service_role;",
      "REVOKE ALL ON FUNCTION public.whatsapp_is_owner_number(text) FROM anon;",
      "REVOKE ALL ON FUNCTION public.whatsapp_is_owner_number(text) FROM authenticated;",
      "REVOKE ALL ON FUNCTION public.whatsapp_same_number(text, text) FROM PUBLIC;",
    ]) {
      expect(exemptions, line).toContain(line);
    }
  });

  it("leaves everybody else on the allowance they had", () => {
    // The free floor, the trial week and a paid plan are all still read from
    // the tables rather than restated: a price change stays a row update.
    expect(exemptions).toContain("public.whatsapp_free_daily_allowance()");
    expect(exemptions).toContain("whatsapp_daily_messages");
    expect(exemptions).toContain("p.trial_expires_at");
    expect(exemptions).toMatch(/'allowed',\s+_limit = 0 OR _used < _limit/);
  });
});

describe("handing a conversation back actually hands it back", () => {
  it("clears the automatic flag, not only the manual one", () => {
    // The webhook silences the assistant on either, so setting control back to
    // 'ai' while `escalated` stayed true left a number permanently ignored.
    expect(ownerControl).toContain('...(control === "ai" ? { escalated: false, escalated_at: null } : {})');
    // The webhook reads both through one function now; that it silences on
    // either is asserted where the function's rules are.
    expect(webhook).toContain("const humanOwnsThis = personOwnsConversation(");
  });

  it("does not clear it when a person is taking over", () => {
    // Only the 'ai' direction resets anything: handing a conversation *to* a
    // human must not quietly un-escalate it.
    expect(ownerControl).not.toMatch(/escalated:\s*false[^}]*}\s*\)\s*;?\s*\/\/\s*always/);
    expect(ownerControl).toContain('control === "ai" ?');
  });
});

describe("the page the refusal sends people to", () => {
  const app = readFileSync("src/App.tsx", "utf8");
  const page = readFileSync("src/pages/Pricing.tsx", "utf8");

  it("exists as a route, because a refusal ending in a dead link is worse than none", () => {
    // A single-page app answers 200 for any path, so "the URL loads" proves
    // nothing. The route has to be registered.
    const path = new URL(PLANS_URL).pathname;
    expect(app).toContain(`<Route path="${path}"`);
    expect(path).toBe("/pricing");
  });

  it("reads the plans from the table rather than restating them", () => {
    expect(page).toContain('from("billing_plans")');
    expect(page).toContain("is_active");
    // No price, allowance or plan name written into the page: an admin
    // changing a row changes what a reader sees.
    expect(page).not.toMatch(/\$\s?(9\.99|29\.99|99\.99)/);
    expect(page).not.toMatch(/"(Basic|Pro|Enterprise)"/);
  });

  it("shows the WhatsApp allowance, which is why most readers arrive", () => {
    expect(page).toContain("whatsapp_daily_messages");
    // And says plainly what never counts against it. The sentence moved into
    // the locale catalogue — the page used to hand English literals to
    // translateText(), which returns its input when nothing matches, so this
    // paragraph was English in all twenty languages including Arabic. The
    // promise is still checked, now where it actually lives.
    expect(page).toContain('t("plans.alwaysFree")');
    const english = readFileSync("src/i18n/en.ts", "utf8");
    expect(english).toMatch(/"plans\.alwaysFree": "[^"]*never count against[^"]*"/i);
  });
});

describe("messaging somebody outside the 24-hour window", () => {
  it("has a template sender, because nothing else may leave that window", () => {
    expect(transport).toContain("export async function sendWhatsAppTemplate");
    expect(transport).toContain('type: "template"');
    // The template's own language tag, not the sender's preference: Meta
    // matches the approved translation by that code.
    expect(transport).toContain("language: { code: params.language }");
  });

  it("passes body variables in the order the approved template declares them", () => {
    expect(transport).toContain('{ type: "body", parameters: variables }');
    expect(transport).toContain("slice(0, 1024)");
  });
});
