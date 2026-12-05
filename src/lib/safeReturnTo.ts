/**
 * Where to send someone after signing in. `returnTo` comes from the address bar,
 * so anyone can write it: only a path on this site is followed.
 *
 * Browsers read "//host", "/\host" and "/<tab>/host" as another site, hence one
 * leading slash, no backslash and no control characters.
 */
export function safeReturnTo(requested: string | null, fallback = "/dashboard"): string {
  if (!requested) return fallback;
  let path: string;
  try {
    path = decodeURIComponent(requested);
  } catch {
    return fallback;
  }
  const unsafe = [...path].some((char) => char === "\\" || char.charCodeAt(0) < 32);
  return path.startsWith("/") && !path.startsWith("//") && !unsafe ? path : fallback;
}
