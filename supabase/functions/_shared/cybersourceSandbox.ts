// Cybersource Unified Checkout, TEST environment only.
//
// Off unless the three CYBERSOURCE_TEST_* secrets are all set. The host is a
// constant, not configuration, so these keys cannot be pointed at the live
// gateway and no setting turns this into a real charge. Nothing here writes to
// the database or activates a plan.
//
// Authentication is the shared-secret JWT (HS256). HTTP Signature is being
// retired by Cybersource in March 2027.

export const CYBERSOURCE_TEST_HOST = "apitest.cybersource.com";

/** Fixed on the server: the browser never names the amount. */
export const TEST_AMOUNT = { totalAmount: "1.00", currency: "USD" } as const;

export const TEST_TARGET_ORIGIN = "https://visionex.app";

export interface CybersourceConfig {
  merchantId: string;
  keyId: string;
  secretKey: string;
}

export function cybersourceConfig(env: (name: string) => string | undefined): CybersourceConfig | null {
  const merchantId = env("CYBERSOURCE_TEST_MERCHANT_ID")?.trim();
  const keyId = env("CYBERSOURCE_TEST_KEY_ID")?.trim();
  const secretKey = env("CYBERSOURCE_TEST_SECRET_KEY")?.trim();
  return merchantId && keyId && secretKey ? { merchantId, keyId, secretKey } : null;
}

const encoder = new TextEncoder();

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const base64Url = (bytes: Uint8Array) =>
  base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The bearer token for one POST. Valid for two minutes, the most allowed. */
export async function signRequest(
  config: CybersourceConfig,
  path: string,
  body: string,
  now = Math.floor(Date.now() / 1000),
  jti: string = crypto.randomUUID(),
): Promise<string> {
  const digest = base64(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(body))));
  const header = { alg: "HS256", kid: config.keyId, typ: "JWT" };
  const claims = {
    iss: config.merchantId,
    "v-c-merchant-id": config.merchantId,
    "v-c-jwt-version": "2",
    iat: now,
    exp: now + 120,
    jti,
    "request-host": CYBERSOURCE_TEST_HOST,
    "request-method": "post",
    "request-resource-path": path,
    digest,
    digestAlgorithm: "SHA-256",
  };
  const unsigned = `${base64Url(encoder.encode(JSON.stringify(header)))}.${base64Url(encoder.encode(JSON.stringify(claims)))}`;
  const secret = Uint8Array.from(atob(config.secretKey), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(unsigned)));
  return `${unsigned}.${base64Url(signature)}`;
}

async function post(config: CybersourceConfig, path: string, payload: unknown, fetcher: typeof fetch) {
  const body = JSON.stringify(payload);
  return await fetcher(`https://${CYBERSOURCE_TEST_HOST}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${await signRequest(config, path, body)}`,
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
}

/** The first string under `name`, wherever the capture context nests it. */
function findString(value: unknown, name: string): string | null {
  if (!value || typeof value !== "object") return null;
  for (const [key, child] of Object.entries(value)) {
    if (key === name && typeof child === "string") return child;
    const found = findString(child, name);
    if (found) return found;
  }
  return null;
}

/** The browser runs this script, so it has to be Cybersource's and pinned. */
export function readCaptureContext(jwt: string): { clientLibrary: string; integrity: string } | null {
  try {
    const part = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "=")));
    const clientLibrary = findString(payload, "clientLibrary");
    const integrity = findString(payload, "clientLibraryIntegrity");
    if (!clientLibrary || !integrity) return null;
    const url = new URL(clientLibrary);
    if (url.protocol !== "https:" || !url.hostname.endsWith(".cybersource.com")) return null;
    return { clientLibrary: url.href, integrity };
  } catch {
    return null;
  }
}

export type SessionResult =
  | { ok: true; captureContext: string; clientLibrary: string; integrity: string }
  | { ok: false; error: string };

export async function createTestSession(config: CybersourceConfig, fetcher: typeof fetch = fetch): Promise<SessionResult> {
  const response = await post(config, "/uc/v1/sessions", {
    targetOrigins: [TEST_TARGET_ORIGIN],
    country: "LB",
    locale: "en_US",
    allowedCardNetworks: ["VISA", "MASTERCARD"],
    allowedPaymentTypes: ["PANENTRY"],
    data: { orderInformation: { amountDetails: TEST_AMOUNT } },
  }, fetcher);
  if (!response.ok) return { ok: false, error: `Cybersource refused the session (HTTP ${response.status}).` };
  const captureContext = (await response.text()).trim();
  const library = readCaptureContext(captureContext);
  if (!library) return { ok: false, error: "Cybersource sent a session this code cannot read." };
  return { ok: true, captureContext, ...library };
}

export type AuthorizeResult = { ok: true; status: string; id: string | null } | { ok: false; error: string };

/** Authorization only (`capture: false`): a test that the token can be charged. */
export async function authorizeTestPayment(
  config: CybersourceConfig,
  transientToken: unknown,
  fetcher: typeof fetch = fetch,
): Promise<AuthorizeResult> {
  if (typeof transientToken !== "string" || transientToken.length > 20_000 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(transientToken)) {
    return { ok: false, error: "The card token is missing or malformed." };
  }
  const response = await post(config, "/pts/v2/payments", {
    clientReferenceInformation: { code: `vx-test-${crypto.randomUUID()}` },
    processingInformation: { capture: false },
    tokenInformation: { transientTokenJwt: transientToken },
    orderInformation: { amountDetails: TEST_AMOUNT },
  }, fetcher);
  const result = await response.json().catch(() => null) as { status?: unknown; id?: unknown } | null;
  if (!response.ok || typeof result?.status !== "string") {
    return { ok: false, error: `Cybersource did not process the test payment (HTTP ${response.status}).` };
  }
  return { ok: true, status: result.status, id: typeof result.id === "string" ? result.id : null };
}
