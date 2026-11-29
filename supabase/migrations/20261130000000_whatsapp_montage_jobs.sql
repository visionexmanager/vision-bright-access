-- The montage studio on the existing media queue.
--
-- A montage is queued for the same reason a conversion is: rendering takes far
-- longer than Meta will wait for a webhook. It uses the same claim, lease,
-- attempt ceiling and sweep. The recitation is `source_media_id`; the music, the
-- picture, the chosen settings and the poem's lines travel in `options`, on a row
-- that only the service role can read and that the sweep deletes after a day.
--
-- The CHECK is replaced rather than dropped, so a mistyped operation is still
-- refused. Re-runnable.

ALTER TABLE public.whatsapp_media_jobs
  DROP CONSTRAINT IF EXISTS whatsapp_media_jobs_operation_check;

ALTER TABLE public.whatsapp_media_jobs
  ADD CONSTRAINT whatsapp_media_jobs_operation_check
  CHECK (operation IN ('convert', 'translate', 'montage'));
