import { describe, expect, it, vi } from "vitest";
import { ispExecutor, ispStatusDetail } from "../../supabase/functions/_shared/whatsappIspBridge.ts";
import { checkIspRequest } from "../../services/media-processor/src/isp.mjs";

const env: Record<string, string> = {
  MEDIA_PROCESSOR_URL: "https://visionex.app/internal/media",
  MEDIA_PROCESSOR_TOKEN: "processor-token",
  ISP_BRIDGE_TOKEN: "bridge-token",
};
const read = (name: string) => env[name];
const status = { action: "status", kind: "username", value: "cust1" } as const;
const answer = (body: unknown, code = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status: code }));

describe("the ISP desk's connected executor", () => {
  it("sends only the question, with both tokens, and words the answer", async () => {
    const fetchImpl = answer({ ok: true, found: 1, subscriber: { username: "cust1", status: "ACTIVE", expires: "2027-01-01" } });
    const result = await ispExecutor("ar", { read, fetchImpl: fetchImpl as unknown as typeof fetch })(status);
    expect(result).toEqual({ ok: true, detail: "المستخدم: cust1\nالحالة: شغّال\nبتنتهي: 2027-01-01" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://visionex.app/internal/media/isp/status");
    expect(init.headers).toMatchObject({ authorization: "Bearer processor-token", "x-isp-token": "bridge-token" });
    expect(JSON.parse(String(init.body))).toEqual({ kind: "username", value: "cust1" });
  });

  it("never reaches the network for an action that would change something", async () => {
    const fetchImpl = answer({ ok: true });
    for (const action of ["renew", "disconnect", "inactive", "resetmac", "resetfup", "ping"] as const) {
      const result = await ispExecutor("ar", { read, fetchImpl: fetchImpl as unknown as typeof fetch })({ ...status, action });
      expect(result).toEqual({ ok: false, reason: "unsupported" });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("says not connected without a token, and failed when the bridge refuses", async () => {
    const none = await ispExecutor("ar", { read: (n) => (n === "ISP_BRIDGE_TOKEN" ? undefined : env[n]) })(status);
    expect(none).toEqual({ ok: false, reason: "not_connected" });
    const refused = await ispExecutor("ar", { read, fetchImpl: answer({ ok: false, reason: "unauthorised" }, 401) as unknown as typeof fetch })(status);
    expect(refused).toEqual({ ok: false, reason: "failed" });
  });

  it("words no match and several matches without listing anyone", () => {
    expect(ispStatusDetail({ ok: true, found: 0 }, "en")).toBe("No subscriber matches that.");
    expect(ispStatusDetail({ ok: true, found: 3 }, "ar")).toContain("3");
  });

  it("is bounded again at the processor", () => {
    expect(checkIspRequest({ kind: "username", value: " a " })).toEqual({ ok: true, kind: "username", value: "a" });
    expect(checkIspRequest({ kind: "id", value: "a" }).ok).toBe(false);
    expect(checkIspRequest({ kind: "name", value: "x".repeat(81) }).ok).toBe(false);
  });
});
