// Makes an Echo speak through Voice Monkey (https://voicemonkey.io/docs/api/announcement.html).
// Amazon gives a skill no way to speak unprompted. Only the sentence and the
// speaker's id leave the server; the token travels in a header, never in a URL.
const ENDPOINT = "https://api-v3.voicemonkey.io/announce";

export function voiceMonkey({ token, device, fetchImpl = fetch }) {
  return async function announce(speech) {
    let response;
    try {
      response = await fetchImpl(ENDPOINT, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ device, speech }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new Error(`Voice Monkey unreachable (${error?.name ?? "error"})`);
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.success === false) throw new Error(`Voice Monkey refused (HTTP ${response.status})`);
  };
}
