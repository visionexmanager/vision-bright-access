-- Daily counters for the free services an unsubscribed WhatsApp sender may use
-- (_shared/whatsappFreeServices.ts). A day is a Beirut day.
--
-- Rollback: DROP FUNCTION public.free_service_take(text, text, integer);
--   DROP FUNCTION public.free_service_release(text, text);
--   DROP FUNCTION public.free_service_used(text);
--   DROP TABLE public.free_service_uses;

CREATE TABLE IF NOT EXISTS public.free_service_uses (
  subject text    NOT NULL,
  service text    NOT NULL,
  day     date    NOT NULL,
  used    integer NOT NULL DEFAULT 0,
  told    boolean NOT NULL DEFAULT false,
  PRIMARY KEY (subject, service)
);
ALTER TABLE public.free_service_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.free_service_uses FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.free_service_uses TO service_role;
COMMENT ON TABLE public.free_service_uses IS
  'Per-day counter of free services for unsubscribed senders. Service role only: no policy, deliberately.';

-- 'ok' takes a turn; 'used_first' the first refusal of the day; 'used_silent' after.
CREATE OR REPLACE FUNCTION public.free_service_take(_subject text, _service text, _limit integer)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _today date := (now() AT TIME ZONE 'Asia/Beirut')::date;
  _row   public.free_service_uses%ROWTYPE;
BEGIN
  IF _subject IS NULL OR btrim(_subject) = '' OR _service IS NULL OR _limit IS NULL OR _limit < 1 THEN
    RETURN 'used_silent';
  END IF;
  INSERT INTO public.free_service_uses (subject, service, day)
  VALUES (_subject, _service, _today)
  ON CONFLICT (subject, service) DO NOTHING;
  SELECT * INTO _row FROM public.free_service_uses
   WHERE subject = _subject AND service = _service FOR UPDATE;
  IF _row.day <> _today THEN
    _row.used := 0;
    _row.told := false;
  END IF;
  IF _row.used < _limit THEN
    UPDATE public.free_service_uses SET day = _today, used = _row.used + 1, told = _row.told
     WHERE subject = _subject AND service = _service;
    RETURN 'ok';
  END IF;
  UPDATE public.free_service_uses SET told = true WHERE subject = _subject AND service = _service;
  RETURN CASE WHEN _row.told THEN 'used_silent' ELSE 'used_first' END;
END;
$$;

CREATE OR REPLACE FUNCTION public.free_service_release(_subject text, _service text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.free_service_uses SET used = greatest(used - 1, 0)
   WHERE subject = _subject AND service = _service
     AND day = (now() AT TIME ZONE 'Asia/Beirut')::date;
$$;

CREATE OR REPLACE FUNCTION public.free_service_used(_subject text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(jsonb_object_agg(service, used), '{}'::jsonb)
    FROM public.free_service_uses
   WHERE subject = _subject AND day = (now() AT TIME ZONE 'Asia/Beirut')::date;
$$;

REVOKE ALL ON FUNCTION public.free_service_take(text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.free_service_release(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.free_service_used(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.free_service_take(text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.free_service_release(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.free_service_used(text) TO service_role;
