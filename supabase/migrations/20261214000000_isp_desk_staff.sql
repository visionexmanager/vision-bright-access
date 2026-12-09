-- Members of staff who may read on the owner's ISP desk.
--
-- The owner adds a number from the desk (`/isp staff add <number>`). From that
-- number the desk shows the reads only: status, ping, plans, sessions, the
-- renewal check, the summary and who is expiring. Nothing that renews, suspends
-- or charges is reachable; that is enforced in `_shared/whatsappIspStaff.ts`.
--
-- The numbers are typed on the desk, never written in the repository. RLS is on
-- with NO policy on purpose: service role only, like the waiting step.

CREATE TABLE IF NOT EXISTS public.isp_desk_staff (
  phone      text PRIMARY KEY CHECK (phone ~ '^[0-9]{8,15}$'),
  added_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.isp_desk_staff ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.isp_desk_staff FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.isp_desk_staff TO service_role;

COMMENT ON TABLE public.isp_desk_staff IS
  'Numbers allowed to READ on the owner''s WhatsApp ISP desk. Added and removed by the owner from the desk. RLS on with NO policy on purpose: service role only.';

-- Each member of staff has a waiting step of their own, so one person's answer
-- is never read as another's. The owner keeps the row called `owner`.
ALTER TABLE public.whatsapp_isp_pending DROP CONSTRAINT IF EXISTS whatsapp_isp_pending_key_check;
ALTER TABLE public.whatsapp_isp_pending
  ADD CONSTRAINT whatsapp_isp_pending_key_check CHECK (key = 'owner' OR key ~ '^staff:[0-9]{8,15}$');
