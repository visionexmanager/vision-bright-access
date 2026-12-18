-- Which public comments the reply bot has already handled, so each is answered
-- at most once. Ids and outcomes only: the words people wrote are not stored.

CREATE TABLE IF NOT EXISTS public.social_comment_replies (
  platform   text NOT NULL CHECK (platform IN ('facebook', 'instagram', 'threads', 'youtube')),
  comment_id text NOT NULL,
  outcome    text NOT NULL DEFAULT 'claimed'
             CHECK (outcome IN ('claimed', 'replied', 'ignored', 'owner', 'owner_unsent', 'failed')),
  reply_id   text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (platform, comment_id)
);

CREATE INDEX IF NOT EXISTS social_comment_replies_recent
  ON public.social_comment_replies (created_at);

-- The function's service role only. No policy: no signed-in or anonymous caller
-- has any business here.
ALTER TABLE public.social_comment_replies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.social_comment_replies FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.social_comment_replies TO service_role;
