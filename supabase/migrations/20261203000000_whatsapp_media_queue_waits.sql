-- The media queue waits its turn instead of failing.
--
-- The processor renders one montage at a time and answers `busy` to the next.
-- That answer used to cost one of a job's three attempts, and the claim handed
-- the same job straight back, so a burst of requests failed within seconds.

-- When a job that was told to wait may be taken again.
ALTER TABLE public.whatsapp_media_jobs ADD COLUMN IF NOT EXISTS not_before timestamptz;

-- The claim as before, with two additions: a waiting job is left until its
-- time, and no montage is taken while another one is being rendered. Other
-- kinds of work pass a waiting montage rather than queue behind it.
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

-- The service was busy: back in line, and the claim that found that out is
-- given back. Only a job that is being run can be put back.
CREATE OR REPLACE FUNCTION public.whatsapp_requeue_busy_media_job(
  _id           uuid,
  _wait_seconds integer DEFAULT 20
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'whatsapp_requeue_busy_media_job is service-role only';
  END IF;

  UPDATE public.whatsapp_media_jobs
     SET status      = 'queued',
         attempts    = GREATEST(attempts - 1, 0),
         error_code  = 'busy',
         lease_until = NULL,
         not_before  = now() + make_interval(secs => LEAST(GREATEST(_wait_seconds, 5), 300))
   WHERE id = _id
     AND status = 'running';
END;
$$;

-- A request the processor turned away did no work, so it is not one of the
-- day's allowance. Removes the newest count only, and only a recent one.
CREATE OR REPLACE FUNCTION public.refund_ai_rate_limit(
  _user_id       uuid,
  _function_name text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'refund_ai_rate_limit is service-role only';
  END IF;

  DELETE FROM public.ai_usage_log
   WHERE id = (
     SELECT l.id FROM public.ai_usage_log l
     WHERE l.user_id = _user_id
       AND l.function_name = _function_name
       AND l.created_at >= now() - interval '5 minutes'
     ORDER BY l.created_at DESC
     LIMIT 1
   );
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_requeue_busy_media_job(uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_ai_rate_limit(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_requeue_busy_media_job(uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.refund_ai_rate_limit(uuid, text) TO service_role;
