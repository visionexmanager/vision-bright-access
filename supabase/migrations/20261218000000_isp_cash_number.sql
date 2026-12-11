-- The number a customer calls to pay in cash, named in the reminders next to
-- the Whish number.
--
-- It is a member of staff's number, so it is never written in the repository:
-- the first one added to the desk is copied from `isp_desk_staff`, in the local
-- form a customer dials. With no staff there is no number, the line is left out
-- of the owner's own message, and the automatic reminders do not run.

ALTER TABLE public.isp_reminder_settings
  ADD COLUMN IF NOT EXISTS cash_number text CHECK (cash_number ~ '^[0-9]{7,15}$');

UPDATE public.isp_reminder_settings
   SET cash_number = (
     SELECT regexp_replace(regexp_replace(phone, '^961', ''), '^(3[0-9]{6})$', '0\1')
       FROM public.isp_desk_staff
      ORDER BY added_at
      LIMIT 1
   )
 WHERE id AND cash_number IS NULL;
