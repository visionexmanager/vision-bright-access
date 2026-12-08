-- The ISP desk's "new user" asks several things one by one (name, then plan), so
-- the one waiting step needs somewhere to keep the answers so far. The password
-- is never one of them: it goes straight to the bridge and is written nowhere.
-- The table stays service-role only.

ALTER TABLE public.whatsapp_isp_pending ADD COLUMN IF NOT EXISTS extra jsonb;
ALTER TABLE public.whatsapp_isp_pending DROP CONSTRAINT IF EXISTS whatsapp_isp_pending_extra_check;
ALTER TABLE public.whatsapp_isp_pending
  ADD CONSTRAINT whatsapp_isp_pending_extra_check CHECK (
    extra IS NULL OR (jsonb_typeof(extra) = 'object' AND octet_length(extra::text) <= 500 AND NOT extra ? 'password')
  );
