-- A base of example phrases with their intent, per language, so the assistant
-- can recognise what is asked without a model call. Server-side only.
-- Rows are loaded by scripts/import-massive.mjs; none live in this repository.

create extension if not exists pg_trgm;

create table if not exists public.bot_phrases (
  id bigint generated always as identity primary key,
  locale text not null,
  intent text not null,
  source text not null,
  phrase text not null check (char_length(phrase) <= 500)
);

create index if not exists bot_phrases_phrase_trgm
  on public.bot_phrases using gin (phrase gin_trgm_ops);

alter table public.bot_phrases enable row level security;
revoke all on table public.bot_phrases from public, anon, authenticated;
grant select, insert, delete on table public.bot_phrases to service_role;

create or replace function public.match_bot_phrase(p_locale text, p_text text)
returns table (intent text, source text, score real)
language sql stable
set search_path = public, extensions
as $$
  select b.intent, b.source, similarity(b.phrase, lower(left(p_text, 500))) as score
  from public.bot_phrases b
  where b.locale = p_locale and b.phrase % lower(left(p_text, 500))
  order by score desc
  limit 5
$$;

revoke all on function public.match_bot_phrase(text, text) from public, anon, authenticated;
grant execute on function public.match_bot_phrase(text, text) to service_role;
