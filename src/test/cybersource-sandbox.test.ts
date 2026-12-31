import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  authorizeTestPayment,
  createTestSession,
  cybersourceConfig,
  readCaptureContext,
  signRequest,
} from "../../supabase/functions/_shared/cybersourceSandbox";

// Placeholder values, deliberately unlike a real key.
const config = { merchantId: "merchant", keyId: "key", secretKey: Buffer.from("not-a-real-secret").toString("base64") };
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const context = (clientLibrary: string) =>
  `${part({ alg: "RS256" })}.${part({ ctx: [{ data: { clientLibrary, clientLibraryIntegrity: "sha256-x" } }] })}.sig`;

describe("Cybersource sandbox", () => {
  it("stays off unless all three keys are set", () => {
    const env: Record<string, string> = { CYBERSOURCE_TEST_MERCHANT_ID: "m", CYBERSOURCE_TEST_KEY_ID: "k" };
    expect(cybersourceConfig((name) => env[name])).toBeNull();
    env.CYBERSOURCE_TEST_SECRET_KEY = "s";
    expect(cybersourceConfig((name) => env[name])).not.toBeNull();
  });

  it("signs a JWT bound to the test host, the path and the body", async () => {
    const [header, claims, signature] = (await signRequest(config, "/pts/v2/payments", "{}", 100, "id")).split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "HS256", kid: "key", typ: "JWT" });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({
      "request-host": "apitest.cybersource.com",
      "request-resource-path": "/pts/v2/payments",
      exp: 220,
    });
    const expected = createHmac("sha256", Buffer.from(config.secretKey, "base64")).update(`${header}.${claims}`).digest("base64url");
    expect(signature).toBe(expected);
  });

  it("only hands the browser a library served by Cybersource", () => {
    expect(readCaptureContext(context("https://testflex.cybersource.com/lib.js"))?.integrity).toBe("sha256-x");
    expect(readCaptureContext(context("https://cybersource.com.example/lib.js"))).toBeNull();
    expect(readCaptureContext(context("http://testflex.cybersource.com/lib.js"))).toBeNull();
  });

  it("calls only the test host, with the server's own amount and no capture", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "AUTHORIZED", id: "1" }), { status: 201 }));
    await expect(authorizeTestPayment(config, "a.b.c", fetcher)).resolves.toEqual({ ok: true, status: "AUTHORIZED", id: "1" });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://apitest.cybersource.com/pts/v2/payments");
    expect(JSON.parse(init.body)).toMatchObject({
      processingInformation: { capture: false },
      orderInformation: { amountDetails: { totalAmount: "1.00", currency: "USD" } },
    });
  });

  it("refuses a malformed token without calling anyone, and reports a refused session", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("no", { status: 401 }));
    expect((await authorizeTestPayment(config, "nonsense", fetcher)).ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await createTestSession(config, fetcher)).ok).toBe(false);
  });
});
