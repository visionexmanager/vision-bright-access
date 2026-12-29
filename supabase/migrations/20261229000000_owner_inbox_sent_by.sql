-- Marks a reply the owner typed in the Control Centre, so it can be told apart
-- from the assistant's. NULL everywhere else. No policy or grant changes.

ALTER TABLE public.whatsapp_messages ADD COLUMN IF NOT EXISTS sent_by text;
ALTER TABLE public.meta_messages ADD COLUMN IF NOT EXISTS sent_by text;
