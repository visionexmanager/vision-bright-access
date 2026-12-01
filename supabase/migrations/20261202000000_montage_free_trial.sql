-- One free montage of each kind during the free week.
--
-- The owner's decision (2026-12-01): somebody on the free week may try the
-- montage studio once for audio and once for video, on WhatsApp and on the
-- website, and is told to subscribe when they try again.
--
-- What does not change: the free week still has no AI (20261063). A montage is
-- ffmpeg on Visionex's own server: no model and no paid provider. The
-- subscription gate, the sections and every other allowance are untouched.
--
-- The two tries are two more features of the free week's own counter
-- (20261104000300): counted atomically, so two requests arriving together
-- cannot both take the one try, and handed back when the work produced nothing.
-- Only an account whose plan_for_user is exactly 'free_trial' may take one.
--
-- WhatsApp is counted through trial_local_take, which finds the account from
-- the number linked by an emailed code. The website has a verified user id and
-- no number, so it has its own two functions, limited to the montage features.
--
-- Additive and re-runnable.

ALTER TABLE public.trial_local_usage DROP CONSTRAINT IF EXISTS trial_local_usage_feature_check;
ALTER TABLE public.trial_local_usage ADD CONSTRAINT trial_local_usage_feature_check
  CHECK (feature IN ('read_text', 'barcode', 'office', 'montage_audio', 'montage_video'));

CREATE OR REPLACE FUNCTION public.trial_local_limit(_feature text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE _feature
    WHEN 'read_text' THEN 10 WHEN 'barcode' THEN 10 WHEN 'office' THEN 3
    WHEN 'montage_audio' THEN 1 WHEN 'montage_video' THEN 1
    ELSE 0 END
$$;

-- What a free-week number has left of the two tries. 'not_trial' for everybody
-- else, so a caller cannot learn anything about another kind of account.
CREATE OR REPLACE FUNCTION public.montage_trial_state(_wa_phone text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _user uuid;
BEGIN
  IF _wa_phone IS NULL OR btrim(_wa_phone) = '' THEN
    RETURN jsonb_build_object('status', 'not_trial');
  END IF;
  SELECT i.user_id INTO _user FROM public.whatsapp_identities i WHERE i.wa_phone = _wa_phone;
  IF _user IS NULL OR public.plan_for_user(_user) IS DISTINCT FROM 'free_trial' THEN
    RETURN jsonb_build_object('status', 'not_trial');
  END IF;
  RETURN jsonb_build_object(
    'status', 'ok',
    'audio', 1 - least(1, coalesce((SELECT u.used FROM public.trial_local_usage u
                                     WHERE u.user_id = _user AND u.feature = 'montage_audio'), 0)),
    'video', 1 - least(1, coalesce((SELECT u.used FROM public.trial_local_usage u
                                     WHERE u.user_id = _user AND u.feature = 'montage_video'), 0)));
END;
$$;

CREATE OR REPLACE FUNCTION public.montage_trial_take(_user_id uuid, _feature text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _used integer;
BEGIN
  IF _user_id IS NULL OR _feature NOT IN ('montage_audio', 'montage_video')
     OR public.plan_for_user(_user_id) IS DISTINCT FROM 'free_trial' THEN
    RETURN jsonb_build_object('status', 'not_trial');
  END IF;

  INSERT INTO public.trial_local_usage AS t (user_id, feature, used, updated_at)
  VALUES (_user_id, _feature, 1, now())
  ON CONFLICT (user_id, feature) DO UPDATE SET used = t.used + 1, updated_at = now()
    WHERE t.used < public.trial_local_limit(_feature)
  RETURNING t.used INTO _used;

  IF _used IS NULL THEN RETURN jsonb_build_object('status', 'exhausted'); END IF;
  RETURN jsonb_build_object('status', 'ok');
END;
$$;

CREATE OR REPLACE FUNCTION public.montage_trial_release(_user_id uuid, _feature text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.trial_local_usage u
     SET used = greatest(u.used - 1, 0), updated_at = now()
   WHERE u.user_id = _user_id AND u.feature = _feature
     AND _feature IN ('montage_audio', 'montage_video')
$$;

DO $$
DECLARE
  _sig text;
BEGIN
  FOREACH _sig IN ARRAY ARRAY[
    'public.trial_local_limit(text)',
    'public.montage_trial_state(text)',
    'public.montage_trial_take(uuid, text)',
    'public.montage_trial_release(uuid, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', _sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', _sig);
  END LOOP;
END $$;
