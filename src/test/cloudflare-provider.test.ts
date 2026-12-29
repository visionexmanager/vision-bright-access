import { afterEach, describe, expect, it, vi } from "vitest";
import { completionBudget, providerHasCredential } from "../../supabase/functions/_shared/aiProvider.ts";
import { assistantTargets } from "../../supabase/functions/_shared/assistants.ts";

const withEnv = (env: Record<string, string>) => vi.stubGlobal("Deno", { env: { get: (k: string) => env[k] } });
afterEach(() => vi.unstubAllGlobals());

describe("Cloudflare Workers AI", () => {
  it("needs both the token and the account id", () => {
    withEnv({ CLOUDFLARE_AI_TOKEN: "t" });
    expect(providerHasCredential("cloudflare")).toBe(false);
    withEnv({ CLOUDFLARE_AI_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a" });
    expect(providerHasCredential("cloudflare")).toBe(true);
  });

  it("sits after the other free providers and before the paid one", () => {
    const chain = assistantTargets("whatsapp-support").map((t) => t.provider);
    expect(chain.indexOf("cloudflare")).toBeGreaterThan(chain.indexOf("mistral"));
    expect(chain.indexOf("cloudflare")).toBeLessThan(chain.indexOf("openai"));
  });

  it("gives the reasoning model room for its answer", () => {
    expect(completionBudget("cloudflare", "@cf/openai/gpt-oss-120b", 100)).toEqual({ max_tokens: 612, reasoning_effort: "low" });
  });
});
