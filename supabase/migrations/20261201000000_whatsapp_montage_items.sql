-- The files of a WhatsApp montage, one row each.
--
-- They cannot live in the conversation's pending operation. An album arrives as
-- many webhook deliveries in the same second, each of which reads the
-- conversation and writes it back, so all but the last file would be lost. An
-- insert per file loses nothing, and the unique message id makes a redelivery
-- from Meta a no-op.
--
-- A row holds Meta's media id and nothing of the file itself. Rows go with the
-- conversation, and the webhook removes those older than a day whenever a
-- montage is started.
--
-- Service role only: RLS is on and there is deliberately no policy. The webhook
-- is the only reader and writer.
--
-- Re-runnable.

CREATE TABLE IF NOT EXISTS public.whatsapp_montage_items (
  wa_message_id   text PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES public.whatsapp_conversations(id) ON DELETE CASCADE,
  draft_id        uuid NOT NULL,
  role            text NOT NULL CHECK (role IN ('voice', 'music', 'clip')),
  media_id        text NOT NULL,
  media_kind      text NOT NULL CHECK (media_kind IN ('audio', 'video', 'image')),
  sent_at         timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS whatsapp_montage_items_draft_idx
  ON public.whatsapp_montage_items (conversation_id, draft_id, sent_at, created_at);

CREATE INDEX IF NOT EXISTS whatsapp_montage_items_recent_idx
  ON public.whatsapp_montage_items (conversation_id, created_at);

CREATE INDEX IF NOT EXISTS whatsapp_montage_items_age_idx
  ON public.whatsapp_montage_items (created_at);

ALTER TABLE public.whatsapp_montage_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.whatsapp_montage_items FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.whatsapp_montage_items TO service_role;
