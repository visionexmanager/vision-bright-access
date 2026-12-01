import { createClient } from "npm:@supabase/supabase-js@2";
import { chargeDailyLimit } from "../_shared/aiDailyLimit.ts";
import { subscriptionGate } from "../_shared/subscriptionGate.ts";
import { getCorsHeaders } from "../_shared/cors.ts";
import { getVisionAnalyst, VISION_SCHEMA } from "../_shared/visionAnalysts.ts";
import { structuredCompletionWithFallback, ProviderError } from "../_shared/aiProvider.ts";
import { describeForMontage, MONTAGE_DESCRIBE_ID } from "../_shared/montageDescribeWeb.ts";
import { understandImage } from "../_shared/whatsappUnderstand.ts";
import { installChatAttemptRecording } from "../_shared/chatRecorder.ts";
import { installUsageMetering } from "../_shared/usageMeter.ts";

installUsageMetering("analyze-image");

// Record each chat/vision provider attempt in the registry (Phase 2K-4). Recording only.
installChatAttemptRecording();

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Authorization required" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user }, error: authErr } = await supabase.auth.getUser();
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const serviceClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    // Subscription gate: no AI work, limit, VX charge or provider call without an active paid plan.
    const refused = await subscriptionGate(serviceClient, req, user.id, corsHeaders);
    if (refused) return refused;

    // Per-user daily ceiling, before anything reaches a provider (Phase 2F-2).
    const limited = await chargeDailyLimit(
      serviceClient,
      user.id, "analyze-image", corsHeaders,
    );
    if (limited) return limited;

    const { analystId, image, lang = "en", video = false } = await req.json();

    // A montage's pictures, one sentence each. Behind the same subscription gate
    // and daily limit as every analysis: nothing here is cheaper to reach.
    if (analystId === MONTAGE_DESCRIBE_ID) {
      const { status, body } = await describeForMontage({ image, lang, video: video === true }, understandImage);
      return new Response(JSON.stringify(body), {
        status, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const analyst = getVisionAnalyst(analystId);
    if (!analyst) {
      return new Response(JSON.stringify({ error: "Unknown analyst" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!image || typeof image !== "string") {
      return new Response(JSON.stringify({ error: "Image data is required" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const userText = lang === "ar"
      ? "حلّل هذه الصورة وقدّم تقييماً منظماً."
      : "Analyze this photo and provide a structured assessment.";

    try {
      const { result: analysis } = await structuredCompletionWithFallback({
        targets: analyst.targets,
        system: `${analyst.systemPrompt}\n\nUser's language: ${lang}.`,
        userText,
        image,
        schema: VISION_SCHEMA as unknown as Record<string, unknown>,
        toolName: "vision_analysis",
        maxTokens: 1200,
      });
      return new Response(JSON.stringify({ analysis }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    } catch (e) {
      if (e instanceof ProviderError && e.status === 429) {
        return new Response(JSON.stringify({ error: "Rate limit exceeded. Please try again shortly." }), {
          status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      throw e;
    }
  } catch (e) {
    console.error("analyze-image error:", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
