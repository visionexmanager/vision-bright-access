-- The ISP desk's waiting step listed the first menu's actions only, so a step for
-- an action added since (plans, sessions, renewal check) was refused, never
-- stored, and the owner's next message had nothing to answer.
--
-- Which actions exist is decided in one place, `_shared/whatsappIspOwner.ts`, and
-- only those reach this table. Here only the shape is checked, so the list cannot
-- fall behind again. The table stays service-role only.

ALTER TABLE public.whatsapp_isp_pending DROP CONSTRAINT IF EXISTS whatsapp_isp_pending_action_check;
ALTER TABLE public.whatsapp_isp_pending
  ADD CONSTRAINT whatsapp_isp_pending_action_check CHECK (action ~ '^[a-z]{2,24}$');
