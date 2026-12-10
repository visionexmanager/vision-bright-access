-- The ISP desk marks a customer once the owner has been handed a reminder to
-- send from their own number, so the lists can say who was already seen to.
-- Its own stage: it never stops an automatic reminder from going out.

ALTER TABLE public.isp_reminder_sends DROP CONSTRAINT IF EXISTS isp_reminder_sends_stage_check;
ALTER TABLE public.isp_reminder_sends
  ADD CONSTRAINT isp_reminder_sends_stage_check CHECK (stage IN ('soon', 'tomorrow', 'ended', 'renewed', 'manual'));
