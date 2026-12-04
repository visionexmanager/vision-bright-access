-- The natural voice waits in a line of its own.
--
-- A reading in the natural voice is held `running` for half an hour or more
-- while the server speaks it. The claim takes no montage while another is
-- running, so one such reading would have stopped every montage and quick
-- reading behind it. They are made by different services, so they queue apart:
-- one natural reading at a time, and one of everything else at a time.

CREATE OR REPLACE FUNCTION public.whatsapp_claim_media_job(
  _lease_seconds integer DEFAULT 180,
  _max_attempts  integer DEFAULT 3
)
RETURNS SETOF public.whatsapp_media_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'whatsapp_claim_media_job is service-role only';
  END IF;

  SELECT j.id INTO _id
  FROM public.whatsapp_media_jobs j
  WHERE (j.status = 'queued' OR (j.status = 'running' AND j.lease_until < now()))
    AND j.attempts < GREATEST(_max_attempts, 1)
    AND (j.not_before IS NULL OR j.not_before <= now())
    AND NOT (j.operation = 'montage' AND EXISTS (
      SELECT 1 FROM public.whatsapp_media_jobs r
      WHERE r.operation = 'montage' AND r.status = 'running' AND r.lease_until >= now()
        AND (r.options->>'voice' IS NOT DISTINCT FROM 'natural')
          = (j.options->>'voice' IS NOT DISTINCT FROM 'natural')
    ))
  ORDER BY j.created_at
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF _id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.whatsapp_media_jobs
     SET status      = 'running',
         attempts    = attempts + 1,
         started_at  = COALESCE(started_at, now()),
         lease_until = now() + make_interval(secs => GREATEST(_lease_seconds, 10))
   WHERE id = _id
  RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_claim_media_job(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_claim_media_job(integer, integer) TO service_role;
