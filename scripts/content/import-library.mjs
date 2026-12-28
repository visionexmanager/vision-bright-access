/**
 * Fills the library with public-domain books, full text in chapters.
 *   node scripts/content/import-library.mjs --dry-run
 * Without --dry-run it needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
 * Safe to run again: a book that already has chapters is left alone.
 *
 * English texts come from the PGLAF mirror with the distributor's header,
 * footer and trademark removed. Arabic texts come from Arabic Wikisource
 * (CC BY-SA), and their description says so.
 */
import { pathToFileURL } from "node:url";

const UA = { "User-Agent": "generic-library-builder/1.0" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// [gutenberg id, title, author, category, description]
const EN = [
  [11, "Alice's Adventures in Wonderland", "Lewis Carroll", "children-books", "A girl falls down a rabbit hole into a world where nothing behaves as expected."],
  [12, "Through the Looking-Glass", "Lewis Carroll", "children-books", "Alice steps through a mirror and plays her way across a giant chessboard."],
  [16, "Peter Pan", "J. M. Barrie", "children-books", "The boy who would not grow up takes three children to Neverland."],
  [55, "The Wonderful Wizard of Oz", "L. Frank Baum", "children-books", "Dorothy and her friends follow the yellow brick road to the Emerald City."],
  [236, "The Jungle Book", "Rudyard Kipling", "children-books", "Mowgli grows up among wolves, a bear and a panther."],
  [271, "Black Beauty", "Anna Sewell", "children-books", "A horse tells the story of its own life."],
  [21, "Aesop's Fables", "Aesop", "children-books", "Short tales of animals, each with a lesson."],
  [2591, "Grimms' Fairy Tales", "Jacob and Wilhelm Grimm", "children-books", "The classic collection of folk tales."],
  [1342, "Pride and Prejudice", "Jane Austen", "fiction", "Elizabeth Bennet and Mr Darcy misjudge each other, then learn better."],
  [158, "Emma", "Jane Austen", "fiction", "A confident young woman arranges other people's lives."],
  [1260, "Jane Eyre", "Charlotte Brontë", "fiction", "An orphan becomes a governess and insists on her own dignity."],
  [768, "Wuthering Heights", "Emily Brontë", "fiction", "A fierce love and a long revenge on the Yorkshire moors."],
  [98, "A Tale of Two Cities", "Charles Dickens", "history", "London and Paris in the years of the French Revolution."],
  [1400, "Great Expectations", "Charles Dickens", "fiction", "A poor boy comes into money and has to work out what he owes."],
  [46, "A Christmas Carol", "Charles Dickens", "fiction", "A miser is visited by three spirits."],
  [84, "Frankenstein", "Mary Shelley", "sci-fi", "A scientist creates a being and abandons it."],
  [35, "The Time Machine", "H. G. Wells", "sci-fi", "A traveller sees the far future of humanity."],
  [36, "The War of the Worlds", "H. G. Wells", "sci-fi", "Martians land in England."],
  [164, "Twenty Thousand Leagues under the Seas", "Jules Verne", "sci-fi", "A voyage beneath the oceans with Captain Nemo."],
  [103, "Around the World in Eighty Days", "Jules Verne", "fiction", "Phileas Fogg bets that he can circle the globe in eighty days."],
  [1661, "The Adventures of Sherlock Holmes", "Arthur Conan Doyle", "mystery-thriller", "Twelve cases solved from Baker Street."],
  [2852, "The Hound of the Baskervilles", "Arthur Conan Doyle", "mystery-thriller", "Holmes investigates a family curse on the moor."],
  [345, "Dracula", "Bram Stoker", "mystery-thriller", "Letters and diaries track a vampire from Transylvania to London."],
  [120, "Treasure Island", "Robert Louis Stevenson", "fiction", "A boy, a map and a ship full of pirates."],
  [1184, "The Count of Monte Cristo", "Alexandre Dumas", "fiction", "A wronged sailor escapes prison and returns for justice."],
  [2680, "Meditations", "Marcus Aurelius", "philosophy", "A Roman emperor's private notes on how to live."],
  [132, "The Art of War", "Sun Tzu", "philosophy", "Ancient advice on strategy."],
  [1497, "The Republic", "Plato", "philosophy", "A dialogue about justice and the ideal city."],
  [205, "Walden", "Henry David Thoreau", "non-fiction", "Two years of simple living beside a pond."],
  [20203, "Autobiography of Benjamin Franklin", "Benjamin Franklin", "biography", "Franklin tells how he made his own way."],
];

// [wikisource page, author, category, description]
const AR = [
  ["الأجنحة المتكسرة", "جبران خليل جبران", "fiction", "قصة حب في بيروت مطلع القرن العشرين."],
  ["الأرواح المتمردة (1908)", "جبران خليل جبران", "fiction", "قصص عن التمرد على الظلم والتقاليد."],
  ["دمعة وابتسامة (1914)", "جبران خليل جبران", "fiction", "نصوص نثرية وشعرية."],
  ["العبرات", "مصطفى لطفي المنفلوطي", "fiction", "قصص قصيرة مؤثرة."],
  ["كليلة ودمنة", "ابن المقفع", "children-books", "حكايات على ألسنة الحيوان."],
  ["طوق الحمامة", "ابن حزم الأندلسي", "non-fiction", "رسالة في الحب وأحواله."],
  ["البخلاء", "الجاحظ", "non-fiction", "نوادر البخلاء بأسلوب ساخر."],
  ["حي بن يقظان", "ابن طفيل", "philosophy", "قصة إنسان يكتشف الحقيقة وحده في جزيرة."],
];

const slugify = (s) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFC")
  .replace(/\([^)]*\)/g, "").replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 80);

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60_000) });
      const text = await res.text();
      if (res.ok && !text.startsWith("You are making too many")) return text;
      throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      if (attempt === 6) throw error;
      await sleep(attempt * 15000);
    }
  }
}

/** Unwraps hard line breaks and drops the distributor's header and footer. */
export function cleanGutenberg(raw) {
  const text = raw.replace(/\r/g, "");
  const start = text.search(/\*\*\* ?START OF TH[^\n]*\*\*\*/);
  const end = text.search(/\*\*\* ?END OF TH/);
  if (start < 0 || end < 0) throw new Error("no start/end markers");
  return text.slice(text.indexOf("\n", start) + 1, end)
    .split(/\n{2,}/)
    .filter((p) => !/gutenberg|produced by|transcriber|\[illustration/i.test(p))
    .map((p) => p.replace(/\s*\n\s*/g, " ").replace(/_/g, "").trim())
    .filter(Boolean).join("\n\n");
}

/** Splits on chapter headings; long or unmarked text is cut at paragraphs. */
export function toChapters(text, size = 20000) {
  const sections = [{ title: null, parts: [] }];
  for (const p of text.split("\n\n")) {
    if (p.length < 90 && /^(chapter|book|stave|letter|part)\s+([ivxlc]+|\d+|one|the first)\b/i.test(p)) sections.push({ title: p, parts: [] });
    else sections.at(-1).parts.push(p);
  }
  const chapters = [];
  for (const section of sections) {
    let chunk = [];
    let length = 0;
    let piece = 1;
    const flush = () => {
      // A heading with next to nothing under it is a table of contents line.
      if (length < 600) return;
      const title = section.title && (piece > 1 ? `${section.title} (${piece})` : section.title);
      chapters.push({ title: title ?? `Part ${chapters.length + 1}`, content_text: chunk.join("\n\n") });
      piece++;
      chunk = [];
      length = 0;
    };
    for (const p of section.parts) {
      chunk.push(p);
      length += p.length;
      if (length >= size) flush();
    }
    flush();
  }
  return chapters;
}

const htmlToText = (html) => html
  .replace(/<(style|script|table|sup)[^>]*>[\s\S]*?<\/\1>/gi, "")
  .replace(/<span class="mw-editsection[\s\S]*?<\/span>\s*<\/span>/g, "")
  .replace(/<\/(p|div|h\d|li|dd)>|<br\s*\/?>/gi, "\n\n").replace(/<[^>]+>/g, "")
  .replace(/&nbsp;|&#160;/g, " ").replace(/&quot;/g, '"').replace(/&amp;/g, "&")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).join("\n\n");

async function wikiPage(page) {
  await sleep(4000);
  const params = new URLSearchParams({ action: "parse", page, prop: "text", format: "json", formatversion: "2", redirects: "1" });
  return JSON.parse(await get(`https://ar.wikisource.org/w/api.php?${params}`)).parse?.text ?? "";
}

async function arabicChapters(page) {
  const main = await wikiPage(page);
  // Subpages, in the order the contents page lists them.
  const prefix = `${page}/`;
  const subpages = [...new Set([...main.matchAll(/href="\/wiki\/([^"#?]+)"/g)]
    .map((m) => decodeURIComponent(m[1]).replace(/_/g, " "))
    .filter((title) => title.startsWith(prefix)))];
  const chapters = [];
  for (const sub of subpages.slice(0, 150)) {
    const content_text = htmlToText(await wikiPage(sub));
    if (content_text.length >= 500) chapters.push({ title: sub.slice(sub.lastIndexOf("/") + 1), content_text });
  }
  // Mostly placeholders means the book is not transcribed yet.
  if (chapters.length < subpages.length * 0.8) return [];
  return chapters;
}

// Each book is handed to onBook as soon as it is ready, so a slow source or a
// stopped job cannot lose the ones already downloaded.
async function collect(onBook) {
  const books = [];
  const add = async (book) => {
    const chars = book.chapters.reduce((sum, c) => sum + c.content_text.length, 0);
    if (chars < 8000) return console.log(`skip ${book.title}: only ${chars} characters`);
    books.push(book.title);
    console.log(`ok ${book.title}: ${book.chapters.length} chapters, ${Math.round(chars / 1000)}k`);
    await onBook({ ...book, chars });
  };
  for (const [id, title, author, category, description] of EN) {
    try {
      const raw = await get(`https://gutenberg.pglaf.org/cache/epub/${id}/pg${id}.txt`);
      // The title line guards against a wrong id putting another book under this name.
      const found = raw.match(/^Title: (.+)$/m)?.[1] ?? "";
      const word = title.split(/\s+/).map((w) => w.replace(/['’]s?$/, "")).find((w) => w.length > 3 && !/^(the|adventures)$/i.test(w)) ?? title;
      if (!found.toLowerCase().includes(word.toLowerCase())) throw new Error(`id ${id} is "${found}"`);
      await add({ title, author, category, description, language: "en", chapters: toChapters(cleanGutenberg(raw)) });
    } catch (error) {
      console.log(`skip ${title}: ${error.message}`);
    }
    await sleep(2000);
  }
  for (const [page, author, category, about] of AR) {
    const title = page.replace(/\s*\([^)]*\)/, "");
    try {
      const description = `${about} النص من ويكي مصدر العربي برخصة المشاع الإبداعي CC BY-SA.`;
      await add({ title, author, category, description, language: "ar", chapters: await arabicChapters(page) });
    } catch (error) {
      console.log(`skip ${title}: ${error.message}`);
    }
  }
  return books;
}

function rest(url, key) {
  return async (path, init = {}) => {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      ...init,
      signal: AbortSignal.timeout(60_000),
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=representation" },
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`${path.split("?")[0]} ${res.status} ${body.slice(0, 200)}`);
    return body ? JSON.parse(body) : [];
  };
}

async function save(api, book) {
  const slug = slugify(book.title);
  const authorSlug = slugify(book.author);
  let [author] = await api(`library_authors?slug=eq.${encodeURIComponent(authorSlug)}&select=id`);
  author ??= (await api("library_authors", { method: "POST", body: JSON.stringify({ name: book.author, slug: authorSlug }) }))[0];
  const [category] = await api(`library_categories?slug=eq.${book.category}&select=id`);
  let [row] = await api(`library_books?slug=eq.${encodeURIComponent(slug)}&select=id,library_chapters(count)`);
  const have = row?.library_chapters?.[0]?.count ?? 0;
  if (have >= book.chapters.length) return "already there";
  row ??= (await api("library_books", {
    method: "POST",
    body: JSON.stringify({
      slug, title: book.title, description: book.description, author_id: author.id, category_id: category?.id ?? null,
      language: book.language, is_free: true, book_type: "ebook",
      reading_time_minutes: Math.round(book.chars / (book.language === "ar" ? 900 : 1100)),
    }),
  }))[0];
  // A half-written draft is rewritten whole. Small batches: a long book in one
  // insert runs into the database's statement timeout.
  if (have) await api(`library_chapters?book_id=eq.${row.id}`, { method: "DELETE" });
  const chapters = book.chapters.map((c, i) => ({
    book_id: row.id, chapter_number: i + 1, order_index: i, title: c.title.slice(0, 200), content_text: c.content_text,
  }));
  for (let i = 0; i < chapters.length; i += 8) {
    await api("library_chapters", { method: "POST", body: JSON.stringify(chapters.slice(i, i + 8)) });
  }
  // Publishing is guarded to owners and admins, so the importer leaves a draft.
  return "added as draft";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dry = process.argv.includes("--dry-run");
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!dry && (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY)) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  const api = dry ? null : rest(SUPABASE_URL.replace(/\/$/, ""), SUPABASE_SERVICE_ROLE_KEY);
  let failed = 0;
  const books = await collect(async (book) => {
    if (!api) return;
    try {
      console.log(`${book.title}: ${await save(api, book)}`);
    } catch (error) {
      failed++;
      console.log(`::error::${book.title}: ${error.message}`);
    }
  });
  console.log(`${books.length} books ready`);
  if (books.length < 20) throw new Error("Too few books, something is wrong with a source");
  if (failed) process.exit(1);
}
