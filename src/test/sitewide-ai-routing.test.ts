import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const source = (path: string) => readFileSync(path, "utf8");

describe("site-wide AI provider routing", () => {
  it("routes fast, multilingual, multimodal, and safety-sensitive assistants by specialty", () => {
    const assistants = source("supabase/functions/_shared/assistants.ts");

    expect(assistants).toContain('"legal-advisor", "medical-support"');
    expect(assistants).toContain('"travel-agency", "educational-empire", "music-conservatory", "tech-consulting"');
    expect(assistants).toContain('if (OPENAI_FIRST.has(id)) return [OPENAI, LUNA, GEMINI, GEMINI_LITE, MISTRAL, GROQ, CLOUDFLARE]');
    expect(assistants).toContain('if (GEMINI_FIRST.has(id)) return [GEMINI, GROQ, CEREBRAS, MISTRAL, CLOUDFLARE, OPENAI, LUNA]');
    expect(assistants).toContain('if (MISTRAL_FIRST.has(id)) return [MISTRAL, GEMINI, GEMINI_LITE, GROQ, CEREBRAS, CLOUDFLARE, OPENAI, LUNA]');
    expect(assistants).toContain('return [GROQ, CEREBRAS, GEMINI, GEMINI_LITE, MISTRAL, CLOUDFLARE, OPENAI, LUNA]');
    expect(assistants).toContain('model: "gemini-flash-latest"');
    expect(assistants).toContain('model: "openai/gpt-oss-20b"');
    expect(assistants).toContain('model: "ministral-14b-latest"');
  });

  it("routes research plans to Gemini, writing to Mistral, and operational work to Groq", () => {
    const generators = source("supabase/functions/_shared/generators.ts");

    expect(generators).toContain('"travel-itinerary", "career-roadmap", "tech-troubleshooting-plan"');
    expect(generators).toContain('if (GEMINI_GENERATORS.has(id)) return [GEMINI, GROQ_120, GEMINI_LITE, GROQ, MISTRAL, OPENAI, LUNA]');
    expect(generators).toContain('if (MISTRAL_GENERATORS.has(id)) return [MISTRAL, GEMINI, GEMINI_LITE, GROQ_120, GROQ, OPENAI, LUNA]');
    expect(generators).toContain('return [GROQ_120, GROQ, GEMINI, GEMINI_LITE, MISTRAL, OPENAI, LUNA]');
  });

  it("uses Gemini first for image analysis with OpenAI fallback", () => {
    const analysts = source("supabase/functions/_shared/visionAnalysts.ts");
    const analyzeImage = source("supabase/functions/analyze-image/index.ts");

    expect(analysts).toContain('{ provider: "gemini", model: "gemini-flash-latest" }');
    expect(analysts).toContain('{ provider: "openai", model: "gpt-4o" }');
    expect(analyzeImage).toContain("structuredCompletionWithFallback");
    expect(analyzeImage).toContain("targets: analyst.targets");
    // The fallback returns { provider, model, result }. Reading `value` made
    // every analysis an empty 200 from 2026-08-13 until this was pinned.
    expect(analyzeImage).toContain("const { result: analysis } = await structuredCompletionWithFallback(");
  });

  it("uses automatic fallback in chat, generation, content, and WhatsApp", () => {
    const provider = source("supabase/functions/_shared/aiProvider.ts");
    const consumers = [
      "supabase/functions/ai-chat/index.ts",
      "supabase/functions/ai-voice-chat/index.ts",
      "supabase/functions/ai-generate/index.ts",
      "supabase/functions/_shared/contentEngine.ts",
      "supabase/functions/whatsapp-webhook/index.ts",
    ].map(source).join("\n");

    expect(provider).toContain("streamChatCompletionWithFallback");
    expect(provider).toContain("structuredCompletionWithFallback");
    // Both loops walk the targets in policy order, reordered only by health —
    // never filtered (provider audit 2026-09-26; see provider-health-ordering.test.ts).
    expect(provider.match(/for \(const \[index, target\] of orderTargets\(params\.targets, (?:"chat", "stream"|kind, "structured")\)\.entries\(\)\)/g)).toHaveLength(2);
    expect(consumers).toContain("streamChatCompletionWithFallback");
    expect(consumers).toContain("structuredCompletionWithFallback");
  });

  it("keeps embeddings on OpenAI to preserve vector dimensions", () => {
    const provider = source("supabase/functions/_shared/aiProvider.ts");
    expect(provider).toContain('export const EMBEDDING_MODEL = "text-embedding-3-small"');
    expect(provider).toContain('fetch("https://api.openai.com/v1/embeddings"');
  });
});

describe("fallback results are read by the field the fallback returns", () => {
  it("no Edge Function destructures `value` from a *WithFallback call", async () => {
    const { readdirSync, statSync } = await import("node:fs");
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = `${dir}/${name}`;
      return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") ? [path] : [];
    });
    const offenders = walk("supabase/functions").filter((file) =>
      /\{\s*value\b[^}]*\}\s*=\s*await\s+\w*WithFallback\s*\(/.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
