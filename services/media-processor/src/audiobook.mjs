// A document read aloud: the text is cut where a reader would breathe, each piece
// is spoken by the local voice service, and the pieces become one recording that
// the montage renderer levels and, when asked, lays light music under.
//
// Nothing here is paid for and nothing leaves the server. The text is never
// logged: only how long it was.

export const MAX_AUDIOBOOK_CHARS = 18_000;
export const MAX_AUDIOBOOK_BYTES = MAX_AUDIOBOOK_CHARS * 4;
/** The voice service takes at most 1200 characters at a time. */
export const MAX_PIECE_CHARS = 1100;
export const MUSIC_CHOICES = ["none", "calm", "emotional"];
/** One piece may wait for a slot, load its voice and speak. */
const PIECE_TIMEOUT_MS = 90_000;
const SENTENCE_PAUSE_S = 0.25;
const PARAGRAPH_PAUSE_S = 0.7;
const BUSY_TRIES = 20;

// The natural voice (services/natural-tts): about eleven seconds of work for one
// second of speech, so its limits are its own.
export const NATURAL_MAX_CHARS = 1_800;
/** The model reads about a sentence at a time; longer pieces cost it memory. */
export const NATURAL_PIECE_CHARS = 100;
const NATURAL_LOOK_MS = 15_000;
/** Questions in a row that may go unanswered before the voice is given up on. */
const NATURAL_LOST_LOOKS = 8;

const fail = (code) => Object.assign(new Error(code), { code });

/** Control characters, markup left by a converter and runs of space. */
const tidy = (text) => String(text ?? "")
  .replace(/\r\n?/g, "\n")
  .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f�]/g, " ")
  .replace(/[ \t ]+/g, " ")
  .replace(/ ?\n ?/g, "\n")
  .trim();

/** The longest beginning of `text` that fits and ends where a voice can stop. */
function cut(text, limit) {
  if (text.length <= limit) return text.length;
  const window = text.slice(0, limit);
  for (const ends of [/[.!?…؟۔।](?=\s)/g, /[؛;:](?=\s)/g, /[،,](?=\s)/g, /\s/g]) {
    let at = -1;
    for (const found of window.matchAll(ends)) at = found.index + 1;
    if (at > limit / 3) return at;
  }
  // One unbroken run: cut it, but never through a surrogate pair.
  return /[\ud800-\udbff]$/.test(window) ? limit - 1 : limit;
}

/** `[{ text, pause }]`: pieces for the voice, and the silence after each. */
export function splitForSpeech(text, limit = MAX_PIECE_CHARS) {
  const paragraphs = tidy(text).split(/\n{2,}/).map((p) => p.replace(/\n/g, " ").trim()).filter(Boolean);
  const pieces = [];
  for (const paragraph of paragraphs) {
    let rest = paragraph;
    while (rest) {
      const at = cut(rest, limit);
      const piece = rest.slice(0, at).trim();
      rest = rest.slice(at).trim();
      // A run with no letter or digit has nothing to be said.
      if (/[\p{L}\p{N}]/u.test(piece)) pieces.push({ text: piece, pause: rest ? SENTENCE_PAUSE_S : PARAGRAPH_PAUSE_S });
    }
  }
  return pieces;
}

/** The format and samples of one 16-bit mono WAV, or null. */
export function readWav(bytes) {
  if (bytes.length < 44 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WAVE") return null;
  let rate = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = bytes.toString("latin1", at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === "fmt ") {
      if (bytes.readUInt16LE(at + 10) !== 1 || bytes.readUInt16LE(at + 22) !== 16) return null;
      rate = bytes.readUInt32LE(at + 12);
    } else if (id === "data") {
      return rate ? { rate, data: bytes.subarray(at + 8, Math.min(at + 8 + size, bytes.length)) } : null;
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

export function wavHeader(rate, dataBytes) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

async function speakPiece(text, { language, voice, url, token, fetchImpl, deadline, wait }) {
  for (let tried = 0; ; tried++) {
    const left = deadline - Date.now();
    if (left <= 0) throw fail("timeout");
    let response;
    try {
      response = await fetchImpl(`${url}/speak`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ text, language, ...(voice ? { voice } : {}), skip_unsupported: true }),
        signal: AbortSignal.timeout(Math.min(PIECE_TIMEOUT_MS, left)),
      });
    } catch {
      throw fail(Date.now() >= deadline ? "timeout" : "tts_unavailable");
    }
    // Two syntheses at once is its ceiling; somebody else has them for a moment.
    if (response.status === 429 && tried < BUSY_TRIES) {
      await wait(1500);
      continue;
    }
    if (response.status === 422) {
      const { error } = await response.json().catch(() => ({}));
      // Nothing in this piece that the voice can say.
      if (error === "nothing_to_say") return null;
      // A voice or a language the deployed service does not have.
      throw fail("tts_unavailable");
    }
    if (!response.ok) throw fail("tts_unavailable");
    const wav = readWav(Buffer.from(await response.arrayBuffer()));
    if (!wav) throw fail("tts_unavailable");
    return wav;
  }
}

/**
 * Pieces for the natural voice. It spends as long on the reference recording for
 * a three-word piece as for a full one, so short neighbours are read together.
 */
export function splitForNaturalSpeech(text, limit = NATURAL_PIECE_CHARS) {
  const packed = [];
  for (const piece of splitForSpeech(text, limit)) {
    const last = packed.at(-1);
    const joint = last && /[.!?…؟۔،؛:,;]$/.test(last.text) ? " " : "، ";
    if (last && last.text.length + joint.length + piece.text.length <= limit) {
      last.text += joint + piece.text;
      last.pause = piece.pause;
    } else {
      packed.push({ ...piece });
    }
  }
  return packed;
}

/**
 * The text in the natural voice, as one WAV. The service makes it in its own
 * time: a job is started, asked after, and collected.
 */
export async function speakNaturally(text, {
  url, token, maxSeconds, deadline,
  fetchImpl = fetch, wait = (ms) => new Promise((done) => setTimeout(done, ms)),
}) {
  if (!url) throw fail("not_configured");
  const pieces = splitForNaturalSpeech(text);
  if (!pieces.length) throw fail("empty");
  const headers = { authorization: `Bearer ${token}` };
  const ask = (path, init = {}) => fetchImpl(`${url}${path}`, {
    ...init, headers: { ...headers, ...init.headers }, signal: AbortSignal.timeout(60_000),
  });

  let job;
  try {
    const response = await ask("/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pieces }),
    });
    // One reading at a time, and somebody else's is being made.
    if (response.status === 429) throw fail("busy");
    if (!response.ok) throw fail("tts_unavailable");
    ({ job } = await response.json());
  } catch (error) {
    throw error.code ? error : fail("tts_unavailable");
  }
  if (!/^[0-9a-f]{32}$/.test(job ?? "")) throw fail("tts_unavailable");

  for (let lost = 0; ;) {
    if (Date.now() >= deadline) throw fail("timeout");
    await wait(NATURAL_LOOK_MS);
    let state;
    try {
      const response = await ask(`/jobs/${job}`);
      // A service that restarted has forgotten the job.
      if (response.status === 404) throw fail("tts_unavailable");
      if (!response.ok) throw new Error("unanswered");
      state = await response.json();
      lost = 0;
    } catch (error) {
      if (error.code || ++lost >= NATURAL_LOST_LOOKS) throw fail("tts_unavailable");
      continue;
    }
    if (state.state === "failed") throw fail(state.reason === "timeout" ? "timeout" : "tts_unavailable");
    if (state.state === "done") break;
  }

  let wav;
  try {
    const response = await ask(`/jobs/${job}/audio`);
    wav = response.ok ? readWav(Buffer.from(await response.arrayBuffer())) : null;
  } catch {
    wav = null;
  }
  if (!wav) throw fail("tts_unavailable");
  if (wav.data.length / 2 / wav.rate > maxSeconds) throw fail("too_long");
  return Buffer.concat([wavHeader(wav.rate, wav.data.length), wav.data], 44 + wav.data.length);
}

/**
 * The whole text as one WAV. Stops as soon as it would run past `maxSeconds`,
 * rather than after speaking all of it.
 */
export async function speakText(text, {
  language, voice, url, token, maxSeconds, deadline,
  fetchImpl = fetch, wait = (ms) => new Promise((done) => setTimeout(done, ms)),
}) {
  if (!url) throw fail("not_configured");
  const pieces = splitForSpeech(text);
  if (!pieces.length) throw fail("empty");
  const chunks = [];
  let rate = 0;
  let size = 0;
  let spoken = 0;
  for (const piece of pieces) {
    const wav = await speakPiece(piece.text, { language, voice, url, token, fetchImpl, deadline, wait });
    if (!wav) continue;
    rate ||= wav.rate;
    // One voice, so one rate; anything else would play at the wrong speed.
    if (wav.rate !== rate) throw fail("tts_unavailable");
    const silence = Buffer.alloc(Math.round(rate * piece.pause) * 2);
    chunks.push(wav.data, silence);
    size += wav.data.length + silence.length;
    spoken += piece.text.length;
    if (size / 2 / rate > maxSeconds) throw fail("too_long");
  }
  // Mostly unspoken means the wrong voice was chosen for this text.
  if (spoken < pieces.reduce((sum, p) => sum + p.text.length, 0) / 2) throw fail("wrong_language");
  return Buffer.concat([wavHeader(rate, size), ...chunks], 44 + size);
}
