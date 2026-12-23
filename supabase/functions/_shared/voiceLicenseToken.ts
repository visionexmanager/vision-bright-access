// The activation the Visionex Voice add-on keeps on the buyer's computer. Signed
// with a private key that only this server holds; the add-on carries the public
// half, so nobody can write an activation of their own.

export const CHECK_DAYS = 30;

export interface Activation {
  reference: string;
  device: string;
  /** Seconds since 1970. */
  expires: number;
  /** The add-on asks again before this, so a stopped code stops. */
  recheck: number;
}

export function activation(reference: string, device: string, expiresAt: string, now: Date): Activation {
  const expires = Math.floor(Date.parse(expiresAt) / 1000);
  const recheck = Math.min(expires, Math.floor(now.getTime() / 1000) + CHECK_DAYS * 86400);
  return { reference, device, expires, recheck };
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** `base64(json).base64(RSA-SHA256 signature of that first part)` */
export async function signActivation(value: Activation, privateKeyPem: string): Promise<string> {
  const der = Uint8Array.from(atob(privateKeyPem.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const payload = b64(new TextEncoder().encode(JSON.stringify(value)));
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(payload));
  return `${payload}.${b64(new Uint8Array(signature))}`;
}

/** Null for anything that is not exactly a code and a computer's id. */
export function readRequest(body: unknown): { code: string; device: string } | null {
  const { code, device } = (body ?? {}) as { code?: unknown; device?: unknown };
  if (typeof code !== "string" || typeof device !== "string") return null;
  if (!/^VX(-[0-9A-F]{4}){4}$/i.test(code.trim()) || !/^[0-9a-f]{64}$/.test(device)) return null;
  return { code: code.trim().toUpperCase(), device };
}

export interface WordReport {
  code: string;
  device: string;
  dialect: string;
  word: string;
  how: string;
  audio: string | null;
}

/** A word the voice says wrong, with how it should sound. Null for anything else. */
export function readWordReport(body: unknown): WordReport | null {
  const request = readRequest(body);
  const { dialect, word, how = "", audio = null } = (body ?? {}) as Record<string, unknown>;
  if (!request || typeof dialect !== "string" || typeof word !== "string" || typeof how !== "string") return null;
  if (!/^[a-z_]{2,40}$/.test(dialect) || !word.trim() || word.trim().length > 60 || how.trim().length > 300) return null;
  // A WAV file starts with "RIFF", which is "UklGR" in base64.
  if (audio !== null && (typeof audio !== "string" || audio.length > 700_000 || !/^UklGR[A-Za-z0-9+/]+={0,2}$/.test(audio))) return null;
  if (!how.trim() && audio === null) return null;
  return { ...request, dialect, word: word.trim(), how: how.trim(), audio: audio as string | null };
}

/** A computer asking for its free month. Null for anything else. */
export function readTrialRequest(body: unknown): { device: string } | null {
  const { device } = (body ?? {}) as { device?: unknown };
  return typeof device === "string" && /^[0-9a-f]{64}$/.test(device) ? { device } : null;
}
