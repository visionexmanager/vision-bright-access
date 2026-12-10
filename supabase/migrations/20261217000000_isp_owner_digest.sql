-- The owner's daily note of who ends today is claimed in the same table as the
-- reminders, once per day, under its own stage.

ALTER TABLE public.isp_reminder_sends DROP CONSTRAINT IF EXISTS isp_reminder_sends_stage_check;
ALTER TABLE public.isp_reminder_sends
  ADD CONSTRAINT isp_reminder_sends_stage_check CHECK (stage IN ('soon', 'tomorrow', 'ended', 'renewed', 'manual', 'digest'));
