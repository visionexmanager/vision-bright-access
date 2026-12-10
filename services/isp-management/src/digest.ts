// Asks the WhatsApp side, on a timer, to send the owner today's list of who is
// ending. It sends nothing itself: the function decides whether it is time and
// whether today's note already went. The log carries a fixed word only.

const WORDS = new Set(["text", "template", "night", "already", "no_list", "nobody", "no_owner", "refused"]);

export async function askDigest(url: string, token: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  try {
    const response = await fetchImpl(`${url.replace(/\/$/, "")}/functions/v1/trial-billing`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-isp-token": token },
      body: JSON.stringify({ task: "isp_owner_digest" }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) return "failed";
    const answer = (await response.json()) as { sent?: unknown; reason?: unknown };
    const word = answer.sent === "none" ? answer.reason : answer.sent;
    return typeof word === "string" && WORDS.has(word) ? word : "failed";
  } catch {
    return "failed";
  }
}

export function startDigest(options: {
  url: string;
  token: string;
  everyMs: number;
  log: (word: string) => void;
  fetchImpl?: typeof fetch;
}): { stop: () => void } {
  let last = "";
  // A word is logged when it changes, so a quiet day is a few lines.
  const tick = async () => {
    const word = await askDigest(options.url, options.token, options.fetchImpl);
    if (word !== last) options.log(word);
    last = word;
  };
  const timer = setInterval(() => void tick(), options.everyMs);
  void tick();
  return { stop: () => clearInterval(timer) };
}
