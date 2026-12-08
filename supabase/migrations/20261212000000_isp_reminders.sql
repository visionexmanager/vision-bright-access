-- Reminders to the owner's ISP customers that their internet is ending.
--
-- One switch, off until the owner turns it on from the WhatsApp desk, and what
-- has been sent: a username, the end date it was about and which notice, so the
-- same one is never sent twice. No phone number and no name is kept.
--
-- Both tables are service role only.

CREATE TABLE IF NOT EXISTS public.isp_reminder_settings (
  id          boolean     PRIMARY KEY DEFAULT true CHECK (id),
  enabled     boolean     NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.isp_reminder_sends (
  username  text        NOT NULL CHECK (char_length(username) BETWEEN 1 AND 80),
  expires   date        NOT NULL,
  stage     text        NOT NULL CHECK (stage IN ('soon', 'tomorrow', 'ended')),
  sent_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (username, expires, stage)
);

ALTER TABLE public.isp_reminder_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.isp_reminder_sends ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.isp_reminder_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.isp_reminder_sends FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.isp_reminder_settings TO service_role;
GRANT ALL ON TABLE public.isp_reminder_sends TO service_role;

COMMENT ON TABLE public.isp_reminder_settings IS
  'Whether ISP customers are reminded that their internet is ending. RLS on with NO policy on purpose: service role only.';
COMMENT ON TABLE public.isp_reminder_sends IS
  'Which ISP reminder was sent, so it is not sent twice. RLS on with NO policy on purpose: service role only.';
