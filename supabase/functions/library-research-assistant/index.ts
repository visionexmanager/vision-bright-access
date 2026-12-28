/**
 * library-research-assistant — the genuinely-new "Research Assistant" +
 * "Multi-Source Analysis" capability: every mode here spans MORE THAN ONE
 * book/author, which library-ai-assistant's BOOK_RAG_MODES never do (each
 * of those takes exactly one book_id). Results are persisted into
 * library_research_analyses (unlike Learning Hub's ephemeral single-book
 * timeline/flashcards, a multi-book comparison is expensive enough, and
 * valuable enough to revisit, to be worth saving).
 *
 * Modes:
 *   summarize_multiple   — book_ids[] -> one synthesized summary across sources
 *   compare_books         — book_ids[] (>=2) -> themes/contradictions/agreements
 *   compare_authors       — author_ids[] (>=2) -> style/themes comparison
 *   literature_review     — book_ids[] -> structured literature-review draft
 *   research_outline      — topic (free text) -> a research outline
 *   suggest_references    — topic -> real catalog matches via semantic search (never hallucinated)
 *   external_sources      — topic -> real records from OpenAlex, Open Library and Wikipedia (never hallucinated)
 *   knowledge_gaps        — book_ids[] and/or topic -> gaps not covered by the given sources
 *   content_providers     — the external content provider registry and each provider's state
 *   content_search        — query -> normalised items from every ready provider (images, audio, video, books, data…)
 *   content_item          — item_id -> one item resolved to playable files (NASA video, podcast episodes)
 *   content_file          — item_id -> the file itself (base64), only where the chat channels may deliver it
 *   content_health        — admin only: live check of every provider, saved for the admin panel
 *
 *   content_preview       — no account: a few results from reference and book sources for the home page
 *
 * Auth: user-jwt required, except content_preview. Access to every book_id is checked via
 * can_access_library_book_content() (same paywall rule as reading it).
 * Input: JSON { mode, book_ids?, author_ids?, topic?, title? }
 * Returns: JSON { ok, analysis_id, result }
 */

import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { structuredCompletion, createEmbedding, ProviderError } from "../_shared/aiProvider.ts";
import { ensureBookIndexed, retrieveChunks, formatChunksAsContext } from "../_shared/libraryRag.ts";
import { searchOpenSources } from "../_shared/openResearchSources.ts";
import {
  checkAllProviders, getYouTubeResource, normalizeSearchInput, normalizeYouTubeSearch, previewExternalSearch, resolveExternalItem, searchExternalContent, searchYouTube,
  summarizeProviders, UNSUPPORTED_PROVIDERS, youtubeErrorResponse, youtubeStats,
} from "../_shared/externalContent/index.ts";
import { libraryFileKind, prepareLibraryFile, toBase64 } from "../_shared/libraryFile.ts";
import { installUsageMetering } from "../_shared/usageMeter.ts";
import { subscriptionGate } from "../_shared/subscriptionGate.ts";
import { requireSection } from "../_shared/entitlements.ts";
import { allowCaller } from "../_shared/securityGuard.ts";

installUsageMetering("library-research-assistant");

function json(data: unknown, status: number, cors: Record<string, string>) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

type ContentMode = "content_providers" | "content_search" | "content_item" | "content_file" | "content_health" | "youtube_search" | "youtube_resource" | "youtube_stats";
type Mode = "summarize_multiple" | "compare_books" | "compare_authors" | "literature_review" | "research_outline" | "suggest_references" | "external_sources" | "knowledge_gaps" | "content_preview" | ContentMode;

interface RequestBody {
  mode?: Mode;
  book_ids?: string[];
  author_ids?: string[];
  topic?: string;
  title?: string;
  /** external_sources and content_search: the reader's language. */
  language?: string;
  /** content_search */
  query?: string;
  categories?: string[];
  providers?: string[];
  page?: number;
  limit?: number;
  /** content_item: "<provider>:<providerItemId>" */
  item_id?: string;
  /** youtube_search: type, order, language, region, captions, hd, duration, channelId, pageToken, limit (the query is `query`). */
  youtube?: Record<string, unknown>;
  /** youtube_resource: "video" | "channel" | "playlist" and its id. */
  resource_type?: string;
  resource_id?: string;
}

const CONTENT_MODES: ReadonlySet<string> = new Set<ContentMode>(["content_providers", "content_search", "content_item", "content_file", "content_health", "youtube_search", "youtube_resource", "youtube_stats"]);
const readEnv = (name: string) => Deno.env.get(name);

/**
 * External content: open catalogues, museums, archives and media APIs (see
 * _shared/externalContent/registry.ts). These modes run no model, so they
 * count against their own daily ceiling ('library-content-search') instead of
 * the research assistant's AI allowance. Provider keys stay in this process;
 * responses carry env var *names* to admins only, never values.
 */
async function handleContentMode(
  body: RequestBody,
  userId: string,
  // deno-lint-ignore no-explicit-any
  serviceClient: any,
  cors: Record<string, string>,
): Promise<Response> {
  const isAdmin = async () => {
    const { data } = await serviceClient.rpc("has_role", { _user_id: userId, _role: "admin" });
    return data === true;
  };

  if (body.mode === "content_providers") {
    const admin = await isAdmin();
    const providers = summarizeProviders(readEnv).map((p) => admin ? p : { ...p, missingEnv: [] });
    return json({ ok: true, providers, unsupported: UNSUPPORTED_PROVIDERS }, 200, cors);
  }

  if (body.mode === "content_health") {
    if (!(await isAdmin())) return json({ error: "Forbidden" }, 403, cors);
    const health = await checkAllProviders({ fetch, env: readEnv });
    const { error } = await serviceClient.from("library_external_provider_health").upsert(
      health.filter((h) => h.state !== "deferred_by_owner").map((h) => ({
        provider_id: h.provider, state: h.state, latency_ms: h.latencyMs, result_count: h.resultCount,
        error_code: h.errorCode, checked_at: h.checkedAt,
      })),
      { onConflict: "provider_id" },
    );
    if (error) console.error("[content_health] could not save:", error.code);
    return json({ ok: true, health, saved: !error }, 200, cors);
  }

  // What this instance has spent of YouTube's quota: counts only, admin only.
  if (body.mode === "youtube_stats") {
    if (!(await isAdmin())) return json({ error: "Forbidden" }, 403, cors);
    return json({ ok: true, stats: youtubeStats() }, 200, cors);
  }

  const { data: allowed } = await serviceClient.rpc("check_ai_rate_limit", { _user_id: userId, _function_name: "library-content-search" });
  if (allowed === false) return json({ error: "Daily limit reached. Try again tomorrow." }, 429, cors);

  // YouTube (official Data API, discovery only). Every failure leaves here as a
  // VisionEX code: nothing Google said, no URL and no key is in an answer or a log.
  if (body.mode === "youtube_search" || body.mode === "youtube_resource") {
    try {
      if (body.mode === "youtube_search") {
        const input = normalizeYouTubeSearch({ ...(body.youtube ?? {}), query: body.query });
        if (!input.ok) return json({ ok: false, error: "youtube_invalid_request", reason: input.reason }, 400, cors);
        const page = await searchYouTube(input.value, { fetch, env: readEnv });
        return json({ ok: true, ...page }, 200, cors);
      }
      const item = await getYouTubeResource(body.resource_type as "video" | "channel" | "playlist", String(body.resource_id ?? ""), { fetch, env: readEnv });
      return json({ ok: true, item }, 200, cors);
    } catch (err) {
      const answer = youtubeErrorResponse(err);
      console.warn(`[${body.mode}] ${answer.body.error}`);
      return json(answer.body, answer.status, cors);
    }
  }

  if (body.mode === "content_item") {
    const item = await resolveExternalItem(String(body.item_id ?? ""), { fetch, env: readEnv });
    return item ? json({ ok: true, item }, 200, cors) : json({ error: "Item not found" }, 404, cors);
  }

  if (body.mode === "content_file") {
    const item = await resolveExternalItem(String(body.item_id ?? ""), { fetch, env: readEnv });
    if (!item) return json({ error: "Item not found" }, 404, cors);
    if (!libraryFileKind(item)) return json({ error: "file_unavailable", reason: "not_deliverable" }, 422, cors);
    const file = await prepareLibraryFile(item, { fetch });
    // A reason code only: the address can carry a key, and the reader needs a label, not a message.
    if (!file.ok) return json({ error: "file_unavailable", reason: file.reason }, 422, cors);
    return json({ ok: true, mimeType: file.mimeType, fileName: file.fileName, data: toBase64(file.bytes) }, 200, cors);
  }

  // content_search
  const input = normalizeSearchInput({
    query: String(body.query ?? ""), categories: body.categories, providers: body.providers,
    language: body.language, page: body.page, limit: body.limit, topic: body.topic,
  });
  if (!input) return json({ error: "query is required" }, 400, cors);
  const result = await searchExternalContent(input, { fetch, env: readEnv }, {
    // Provider id and error code only: the query is the reader's, and URLs can carry keys.
    onProviderError: (provider, code, status) => console.warn(`[content_search] ${provider} ${code}${status ? ` ${status}` : ""}`),
  });
  return json({ ok: true, ...result, page: input.page }, 200, cors);
}

const SCHEMAS: Record<string, { toolName: string; system: string; schema: Record<string, unknown> }> = {
  summarize_multiple: {
    toolName: "summarize_multiple_sources",
    system: "You synthesize a single coherent summary across excerpts from MULTIPLE books, clearly attributing which book each point comes from. Note where sources agree or diverge.",
    schema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        per_source_highlights: { type: "array", items: { type: "object", properties: { book_title: { type: "string" }, highlight: { type: "string" } }, required: ["book_title", "highlight"], additionalProperties: false } },
      },
      required: ["summary", "per_source_highlights"],
      additionalProperties: false,
    },
  },
  compare_books: {
    toolName: "compare_books",
    system: "You compare excerpts from multiple books faithfully. Identify common themes, points of agreement, and direct contradictions between the sources. Never invent claims not present in the text.",
    schema: {
      type: "object",
      properties: {
        common_themes: { type: "array", items: { type: "string" } },
        agreements: { type: "array", items: { type: "string" } },
        contradictions: { type: "array", items: { type: "string" } },
        overall_comparison: { type: "string" },
      },
      required: ["common_themes", "agreements", "contradictions", "overall_comparison"],
      additionalProperties: false,
    },
  },
  compare_authors: {
    toolName: "compare_authors",
    system: "You compare the writing style, recurring themes, and perspective of different authors based on excerpts from their books.",
    schema: {
      type: "object",
      properties: {
        authors: { type: "array", items: { type: "object", properties: { author_name: { type: "string" }, style_summary: { type: "string" }, recurring_themes: { type: "array", items: { type: "string" } } }, required: ["author_name", "style_summary", "recurring_themes"], additionalProperties: false } },
        overall_comparison: { type: "string" },
      },
      required: ["authors", "overall_comparison"],
      additionalProperties: false,
    },
  },
  literature_review: {
    toolName: "generate_literature_review",
    system: "You write a structured literature-review draft synthesizing excerpts from multiple books on a related topic: an introduction, thematic sections summarizing what each source contributes, and a conclusion noting open questions.",
    schema: {
      type: "object",
      properties: {
        introduction: { type: "string" },
        thematic_sections: { type: "array", items: { type: "object", properties: { heading: { type: "string" }, content: { type: "string" } }, required: ["heading", "content"], additionalProperties: false } },
        conclusion: { type: "string" },
      },
      required: ["introduction", "thematic_sections", "conclusion"],
      additionalProperties: false,
    },
  },
  research_outline: {
    toolName: "create_research_outline",
    system: "You create a structured research outline for a given topic: a working title, and a hierarchy of sections and sub-points to investigate.",
    schema: {
      type: "object",
      properties: {
        working_title: { type: "string" },
        sections: { type: "array", items: { type: "object", properties: { heading: { type: "string" }, sub_points: { type: "array", items: { type: "string" } } }, required: ["heading", "sub_points"], additionalProperties: false } },
      },
      required: ["working_title", "sections"],
      additionalProperties: false,
    },
  },
  knowledge_gaps: {
    toolName: "identify_knowledge_gaps",
    system: "Given excerpts from a set of books (and/or a stated research topic), identify what important sub-topics or questions are NOT well covered by these sources — genuine gaps a researcher should look elsewhere for.",
    schema: {
      type: "object",
      properties: {
        covered_topics: { type: "array", items: { type: "string" } },
        gaps: { type: "array", items: { type: "object", properties: { gap: { type: "string" }, why_it_matters: { type: "string" } }, required: ["gap", "why_it_matters"], additionalProperties: false } },
      },
      required: ["covered_topics", "gaps"],
      additionalProperties: false,
    },
  },
};

/**
 * The home page's visitor search, the one mode with no account and no plan
 * (owner decision, 2026-12-28). It runs no model and charges nothing; it is
 * held to a daily ceiling per caller and one for the whole platform.
 */
async function handlePreview(req: Request, body: RequestBody, cors: Record<string, string>): Promise<Response> {
  const serviceClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  if (!(await allowCaller(serviceClient, req, "library-content-preview"))) {
    return json({ error: "Daily limit reached. Try again tomorrow." }, 429, cors);
  }
  try {
    const result = await previewExternalSearch(body, { fetch, env: readEnv });
    return result ? json({ ok: true, ...result }, 200, cors) : json({ error: "query is required" }, 400, cors);
  } catch (err) {
    console.error("[content_preview] failed:", err instanceof Error ? err.name : typeof err);
    return json({ error: "External sources are unavailable right now." }, 502, cors);
  }
}

Deno.serve(async (req: Request) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, cors);

  // Read a copy: the signed-in modes below read the body themselves.
  const open = await req.clone().json().catch(() => null) as RequestBody | null;
  if (open?.mode === ("content_preview" as Mode)) return await handlePreview(req, open, cors);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Unauthorized" }, 401, cors);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const userClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
  const serviceClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const { data: { user }, error: authErr } = await userClient.auth.getUser();
  if (authErr || !user) return json({ error: "Unauthorized" }, 401, cors);

  // Subscription gate: no AI work, limit, VX charge or provider call without an active paid plan.
  const refused = await subscriptionGate(serviceClient, req, user.id, cors);
  if (refused) return refused;
  // Section entitlement (cost-aware access policy): the gate proves a paying account, this proves its plan includes library.
  const sectionRefused = await requireSection(serviceClient, user.id, "library", cors);
  if (sectionRefused) return sectionRefused;

  let body: RequestBody;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400, cors);
  }
  if (!body.mode) return json({ error: "mode is required" }, 400, cors);

  if (CONTENT_MODES.has(body.mode)) {
    try {
      return await handleContentMode(body, user.id, serviceClient, cors);
    } catch (err) {
      // Provider errors are already codes; anything else is logged by type only.
      console.error(`[${body.mode}] failed:`, err instanceof Error ? err.name : typeof err);
      return json({ error: "External sources are unavailable right now." }, 502, cors);
    }
  }

  const { data: allowed } = await serviceClient.rpc("check_ai_rate_limit", { _user_id: user.id, _function_name: "library-research-assistant" });
  if (allowed === false) return json({ error: "Daily limit reached. Try again tomorrow." }, 429, cors);

  try {
    if (body.mode === "external_sources") {
      if (!body.topic?.trim()) return json({ error: "topic is required" }, 400, cors);
      // Records the open catalogues returned, not a model's answer. Like
      // suggest_references it is a lookup, so nothing is persisted.
      const result = await searchOpenSources(fetch, body.topic, body.language);
      return json({ ok: true, analysis_id: null, result }, 200, cors);
    }

    if (body.mode === "suggest_references") {
      if (!body.topic?.trim()) return json({ error: "topic is required" }, 400, cors);
      const [embedding] = await createEmbedding([body.topic.slice(0, 2000)]);
      const { data: matches, error } = await userClient.rpc("match_library_books_semantic", { _query_embedding: embedding, _match_count: 8 });
      if (error) throw error;
      const bookIds = (matches ?? []).map((m: { book_id: string }) => m.book_id);
      const { data: books } = await userClient.from("library_books").select("id, title, author_id, published_date, library_authors(name)").in("id", bookIds);
      const result = { references: books ?? [] };

      // suggest_references has no matching analysis_type in the CHECK constraint by design —
      // it's a lightweight catalog lookup, not a deep analysis worth persisting/revisiting.
      return json({ ok: true, analysis_id: null, result }, 200, cors);
    }

    if (body.mode === "research_outline") {
      if (!body.topic?.trim()) return json({ error: "topic is required" }, 400, cors);
      const cfg = SCHEMAS.research_outline;
      const result = await structuredCompletion({
        provider: "openai", model: "gpt-4o-mini", system: cfg.system, userText: body.topic,
        schema: cfg.schema, toolName: cfg.toolName, maxTokens: 1200,
      });
      const { data: saved, error: saveErr } = await userClient
        .from("library_research_analyses")
        .insert({ user_id: user.id, analysis_type: "research_outline", title: body.title || (result as { working_title: string }).working_title, topic: body.topic, result })
        .select("id").single();
      if (saveErr) throw saveErr;
      return json({ ok: true, analysis_id: saved.id, result }, 200, cors);
    }

    if (body.mode === "compare_authors") {
      const authorIds = body.author_ids ?? [];
      if (authorIds.length < 2) return json({ error: "At least 2 author_ids are required" }, 400, cors);

      const { data: authors, error: authorsErr } = await userClient.from("library_authors").select("id, name").in("id", authorIds);
      if (authorsErr) throw authorsErr;

      const sections: string[] = [];
      for (const author of authors ?? []) {
        const { data: authorBooks } = await userClient.from("library_books").select("id").eq("author_id", author.id).eq("publish_status", "published").limit(3);
        let authorText = "";
        for (const b of authorBooks ?? []) {
          await ensureBookIndexed(serviceClient, b.id);
          const chunks = await retrieveChunks(userClient, b.id, "writing style, recurring themes, perspective", { matchCount: 4 });
          authorText += formatChunksAsContext(chunks) + "\n";
        }
        sections.push(`Author: ${author.name}\n${authorText.slice(0, 4000)}`);
      }

      const cfg = SCHEMAS.compare_authors;
      const result = await structuredCompletion({
        provider: "openai", model: "gpt-4o-mini", system: cfg.system, userText: sections.join("\n\n---\n\n"),
        schema: cfg.schema, toolName: cfg.toolName, maxTokens: 1500,
      });
      const { data: saved, error: saveErr } = await userClient
        .from("library_research_analyses")
        .insert({ user_id: user.id, analysis_type: "compare_authors", title: body.title || `Comparing ${(authors ?? []).map((a) => a.name).join(" vs. ")}`, author_ids: authorIds, result })
        .select("id").single();
      if (saveErr) throw saveErr;
      return json({ ok: true, analysis_id: saved.id, result }, 200, cors);
    }

    // summarize_multiple, compare_books, literature_review, knowledge_gaps — all book_ids[]-driven.
    const bookIds = body.book_ids ?? [];
    if (bookIds.length === 0) return json({ error: "book_ids is required" }, 400, cors);
    if ((body.mode === "compare_books") && bookIds.length < 2) {
      return json({ error: "At least 2 book_ids are required to compare" }, 400, cors);
    }

    for (const bookId of bookIds) {
      const { data: canAccess } = await userClient.rpc("can_access_library_book_content", { _book_id: bookId });
      if (!canAccess) return json({ error: "You don't have access to one or more of these books" }, 403, cors);
    }

    const { data: books } = await userClient.from("library_books").select("id, title").in("id", bookIds);
    const bookTitleById = new Map((books ?? []).map((b) => [b.id, b.title]));

    let combinedText = "";
    for (const bookId of bookIds) {
      await ensureBookIndexed(serviceClient, bookId);
      const chunks = await retrieveChunks(userClient, bookId, body.topic || "key ideas, themes, and arguments", { matchCount: 8 });
      combinedText += `\n\n=== ${bookTitleById.get(bookId) ?? bookId} ===\n${formatChunksAsContext(chunks)}`;
    }
    combinedText = combinedText.slice(0, 20000);

    const cfg = SCHEMAS[body.mode as string];
    if (!cfg) return json({ error: "Invalid mode" }, 400, cors);

    const result = await structuredCompletion({
      provider: "openai", model: "gpt-4o-mini", system: cfg.system, userText: combinedText,
      schema: cfg.schema, toolName: cfg.toolName, maxTokens: 2000,
    });

    const { data: saved, error: saveErr } = await userClient
      .from("library_research_analyses")
      .insert({
        user_id: user.id, analysis_type: body.mode, book_ids: bookIds, topic: body.topic ?? null,
        title: body.title || `${body.mode.replace(/_/g, " ")}: ${[...bookTitleById.values()].join(", ")}`,
        result,
      })
      .select("id").single();
    if (saveErr) throw saveErr;

    return json({ ok: true, analysis_id: saved.id, result }, 200, cors);
  } catch (err) {
    const msg = err instanceof ProviderError ? err.message : err instanceof Error ? err.message : String(err);
    console.error("library-research-assistant error:", msg);
    return json({ error: msg }, 500, cors);
  }
});
