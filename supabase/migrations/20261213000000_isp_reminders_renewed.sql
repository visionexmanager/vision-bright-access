-- A fourth notice, "your subscription was renewed", and where the reminders'
-- payment number lives: typed by the owner on the WhatsApp desk, never written
-- in the code.
--
-- A renewal is seen as an end date that moved forward, so the last one seen is
-- kept per username. Service role only, like the other two tables.

ALTER TABLE public.isp_reminder_settings
  ADD COLUMN IF NOT EXISTS pay_number text CHECK (pay_number ~ '^\+?[0-9]{7,15}$');

ALTER TABLE public.isp_reminder_sends DROP CONSTRAINT IF EXISTS isp_reminder_sends_stage_check;
ALTER TABLE public.isp_reminder_sends
  ADD CONSTRAINT isp_reminder_sends_stage_check CHECK (stage IN ('soon', 'tomorrow', 'ended', 'renewed'));

CREATE TABLE IF NOT EXISTS public.isp_reminder_ends (
  username  text PRIMARY KEY CHECK (char_length(username) BETWEEN 1 AND 80),
  expires   date NOT NULL
);

ALTER TABLE public.isp_reminder_ends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.isp_reminder_ends FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.isp_reminder_ends TO service_role;

COMMENT ON TABLE public.isp_reminder_ends IS
  'The last end date seen per ISP username, so a renewal can be noticed. RLS on with NO policy on purpose: service role only.';
