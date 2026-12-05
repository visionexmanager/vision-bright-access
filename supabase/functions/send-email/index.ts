import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = ["https://visionex.app", "https://www.visionex.app"];

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") || "";
  const allowed =
    ALLOWED_ORIGINS.includes(origin) || origin.startsWith("http://localhost")
      ? origin
      : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type",
  };
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // ── 1. Verify caller is an admin ──────────────────────────────
    const authHeader = req.headers.get("Authorization");
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader || "" } } }
    );

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const serviceClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { data: roleData } = await serviceClient
      .from("user_roles")
      .select("role")
      .eq("user_id", user.id)
      .eq("role", "admin")
      .maybeSingle();

    if (!roleData) {
      return new Response(JSON.stringify({ error: "Admin access required" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── 2. Parse request ──────────────────────────────────────────
    const { type, subject, html, to, topic, from } = await req.json();

    if (!subject || !html) {
      return new Response(
        JSON.stringify({ error: "subject and html are required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // ── 3. Resolve recipients ─────────────────────────────────────
    let recipients: Array<{ email: string; manageToken?: string }> = [];

    if (type === "newsletter") {
      let query = serviceClient
        .from("newsletter_subscribers")
        .select("email, manage_token");
      if (topic && topic !== "all") {
        query = query.contains("topics", [topic]);
      }
      const { data: subs } = await query;
      recipients = (subs ?? []).map((s: { email: string; manage_token?: string }) => ({
        email: s.email,
        manageToken: s.manage_token,
      }));
    } else if (type === "single" && to) {
      recipients = (Array.isArray(to) ? to : [to]).map((email: string) => ({ email }));
    } else {
      return new Response(
        JSON.stringify({ error: "Invalid type or missing recipients" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (recipients.length === 0) {
      return new Response(
        JSON.stringify({ error: "No recipients found", sent: 0 }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // ── 4. Send via Resend API ────────────────────────────────────
    const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");

    if (!RESEND_API_KEY) {
      return new Response(
        JSON.stringify({
          error:
            "Email not configured. Add RESEND_API_KEY to Supabase Edge Function Secrets.",
        }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Allowed sender addresses (all on verified domain visionex.app)
    const ALLOWED_SENDERS: Record<string, string> = {
      "hello":   "Visionex <hello@visionex.app>",
      "news":    "Visionex News <news@visionex.app>",
      "legal":   "Visionex Legal <legal@visionex.app>",
      "support": "Visionex Support <support@visionex.app>",
      "billing": "Visionex Billing <billing@visionex.app>",
      "noreply": "Visionex <no-reply@visionex.app>",
    };

    const DEFAULT_FROM = Deno.env.get("RESEND_FROM") || "Visionex <hello@visionex.app>";
    const FROM = (from && ALLOWED_SENDERS[from]) ? ALLOWED_SENDERS[from] : DEFAULT_FROM;

    // One request per recipient — a shared `to: [...]` array would put every
    // recipient's address in every other recipient's To: header.
    let sent = 0;
    let failed = 0;

    for (const recipient of recipients) {
      const manageUrl = recipient.manageToken
        ? `https://visionex.app/newsletter/preferences?token=${encodeURIComponent(recipient.manageToken)}`
        : null;
      const personalizedHtml = manageUrl
        ? html.replace("</body>", `<div style="padding:18px;text-align:center;font-size:12px;color:#6b7280">
            <a href="${manageUrl}" style="color:#6d28d9">Manage email preferences</a>
            &nbsp;·&nbsp;
            <a href="${manageUrl}&action=unsubscribe" style="color:#6b7280">Unsubscribe</a>
          </div></body>`)
        : html;
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${RESEND_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: FROM,
          to: [recipient.email],
          subject,
          html: personalizedHtml,
          reply_to: "hello@visionex.app",
          headers: manageUrl ? {
            "List-Unsubscribe": `<${manageUrl}&action=unsubscribe>`,
          } : undefined,
        }),
      });

      if (res.ok) {
        sent++;
      } else {
        const err = await res.json().catch(() => ({}));
        console.error("Resend send error:", err);
        failed++;
      }
    }

    // ── 5. Log the admin action ───────────────────────────────────
    // Inserted directly: log_admin_action() records auth.uid(), which is null for
    // the service client, so the entry was never written.
    const { error: logError } = await serviceClient.from("admin_logs").insert({
      admin_id: user.id,
      action: type === "newsletter" ? "send_newsletter" : "send_email",
      target_type: "email",
      details: { subject, sent, failed, topic: topic ?? null },
    });
    if (logError) console.error("send-email audit log failed:", logError.message);

    return new Response(
      JSON.stringify({ sent, failed, total: recipients.length }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (e) {
    console.error("send-email error:", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
