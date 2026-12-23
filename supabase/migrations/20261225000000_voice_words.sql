-- Visionex Voice: a free first month for every computer, and the words users send
-- because the voice says them wrong. The owner approves or rejects them; every 100
-- approved words from one computer add a free month. The voice is sold by the
-- month (2 USD) or by the year (20 USD).
--
-- Rollback: re-run voice_request(text) and voice_decide from 20261223000000 (after
--   DROP FUNCTION public.voice_request(text, text)), then DROP FUNCTION public.voice_review_word(uuid, boolean);
--   DROP FUNCTION public.voice_submit_word(text, text, text, text, text, text);
--   DROP FUNCTION public.voice_words_approved(uuid);
--   DROP TABLE public.voice_words;
--   DROP FUNCTION public.voice_trial(text);
--   ALTER TABLE public.voice_licenses DROP COLUMN trial_device_hash;

-- A free month belongs to a computer, not to a phone number.
ALTER TABLE public.voice_licenses ALTER COLUMN wa_phone DROP NOT NULL;
ALTER TABLE public.voice_licenses ADD COLUMN IF NOT EXISTS trial_device_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS voice_licenses_one_trial
  ON public.voice_licenses (trial_device_hash) WHERE trial_device_hash IS NOT NULL;

-- The installer asks for the free month. A computer has one, ever: asking again
-- while it lasts gives a new code for the same licence, afterwards 'used'.
CREATE OR REPLACE FUNCTION public.voice_trial(_device text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.voice_licenses; _raw text; _code text;
  _dev text := encode(sha256(convert_to(_device, 'UTF8')), 'hex');
BEGIN
  SELECT * INTO _row FROM public.voice_licenses WHERE trial_device_hash = _dev FOR UPDATE;
  IF FOUND THEN
    IF _row.status <> 'approved' THEN RETURN jsonb_build_object('status', 'revoked'); END IF;
    IF _row.expires_at <= now() THEN RETURN jsonb_build_object('status', 'used'); END IF;
  -- A bound on made-up computer ids filling the table.
  ELSIF (SELECT count(*) FROM public.voice_licenses
          WHERE trial_device_hash IS NOT NULL AND created_at > now() - interval '1 day') >= 300 THEN
    RETURN jsonb_build_object('status', 'busy');
  END IF;

  _raw := upper(replace(gen_random_uuid()::text, '-', ''));
  _code := 'VX-' || substr(_raw,1,4) || '-' || substr(_raw,5,4) || '-' || substr(_raw,9,4) || '-' || substr(_raw,25,4);
  INSERT INTO public.voice_licenses
    (reference, status, price_usd, code_hash, device_hash, device_code_hash, trial_device_hash, expires_at, decided_at, last_seen_at)
  VALUES ('VT-' || substr(_raw,13,12), 'approved', 0, encode(sha256(convert_to(_code, 'UTF8')), 'hex'), _dev,
          encode(sha256(convert_to(_code, 'UTF8')), 'hex'), _dev, now() + interval '1 month', now(), now())
  ON CONFLICT (trial_device_hash) WHERE trial_device_hash IS NOT NULL DO UPDATE
    SET code_hash = EXCLUDED.code_hash, device_code_hash = EXCLUDED.code_hash,
        device_hash = EXCLUDED.device_hash, last_seen_at = now()
  RETURNING * INTO _row;
  RETURN jsonb_build_object('status', 'ok', 'code', _code, 'reference', _row.reference, 'expires_at', _row.expires_at);
END;
$$;
REVOKE ALL ON FUNCTION public.voice_trial(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voice_trial(text) TO service_role;

CREATE TABLE IF NOT EXISTS public.voice_words (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  license_id uuid NOT NULL REFERENCES public.voice_licenses (id) ON DELETE CASCADE,
  dialect    text NOT NULL CHECK (dialect ~ '^[a-z_]{2,40}$'),
  word       text NOT NULL CHECK (char_length(word) BETWEEN 1 AND 60),
  how        text NOT NULL DEFAULT '' CHECK (char_length(how) <= 300),
  -- A short WAV the buyer chose to record, base64.
  audio      text CHECK (char_length(audio) <= 700000),
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  UNIQUE (license_id, dialect, word)
);
CREATE INDEX IF NOT EXISTS voice_words_queue ON public.voice_words (status, created_at);

ALTER TABLE public.voice_words ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.voice_words FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.voice_words TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.voice_words TO service_role;
DROP POLICY IF EXISTS "admins read voice words" ON public.voice_words;
CREATE POLICY "admins read voice words" ON public.voice_words FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')));

-- Approved words from the computer that holds this licence.
CREATE OR REPLACE FUNCTION public.voice_words_approved(_license uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::integer FROM public.voice_words s
    JOIN public.voice_licenses l ON l.id = s.license_id
    JOIN public.voice_licenses me ON me.id = _license
   WHERE s.status = 'approved' AND (l.id = me.id OR l.device_hash = me.device_hash);
$$;
REVOKE ALL ON FUNCTION public.voice_words_approved(uuid) FROM PUBLIC, anon, authenticated;

-- The add-on sends one word. Only the computer that holds an active code may.
CREATE OR REPLACE FUNCTION public.voice_submit_word(
  _code text, _device text, _dialect text, _word text, _how text, _audio text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.voice_licenses; _status text := 'ok';
BEGIN
  SELECT * INTO _row FROM public.voice_licenses
   WHERE code_hash = encode(sha256(convert_to(upper(btrim(_code)), 'UTF8')), 'hex') FOR UPDATE;
  IF NOT FOUND
     OR _row.status <> 'approved' OR _row.expires_at <= now()
     OR _row.device_hash IS DISTINCT FROM encode(sha256(convert_to(_device, 'UTF8')), 'hex') THEN
    RETURN jsonb_build_object('status', 'not_licensed');
  END IF;
  IF (SELECT count(*) FROM public.voice_words
       WHERE license_id = _row.id AND created_at > now() - interval '1 day') >= 100 THEN
    RETURN jsonb_build_object('status', 'limit');
  END IF;
  INSERT INTO public.voice_words (license_id, dialect, word, how, audio)
  VALUES (_row.id, _dialect, btrim(_word), btrim(coalesce(_how, '')), _audio)
  ON CONFLICT (license_id, dialect, word) DO NOTHING;
  IF NOT FOUND THEN _status := 'duplicate'; END IF;
  RETURN jsonb_build_object('status', _status, 'approved',
    public.voice_words_approved(_row.id));
END;
$$;

-- The owner decides on a word: the answer covers everyone who sent that word in
-- that dialect. Only a pending word can be decided, so a month is given once.
CREATE OR REPLACE FUNCTION public.voice_review_word(_id uuid, _approve boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _word public.voice_words; _each record; _n integer; _months integer := 0; _decided integer := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_admin');
  END IF;
  SELECT * INTO _word FROM public.voice_words WHERE id = _id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  FOR _each IN
    SELECT id, license_id FROM public.voice_words
     WHERE dialect = _word.dialect AND word = _word.word AND status = 'pending'
     ORDER BY license_id FOR UPDATE
  LOOP
    PERFORM 1 FROM public.voice_licenses WHERE id = _each.license_id FOR UPDATE;
    UPDATE public.voice_words
       SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END, decided_at = now(), audio = NULL
     WHERE id = _each.id;
    _decided := _decided + 1;
    IF _approve THEN
      _n := public.voice_words_approved(_each.license_id);
      IF _n % 100 = 0 THEN
        -- The computer's latest licence gets the month: a paid year once it has one.
        UPDATE public.voice_licenses SET expires_at = greatest(expires_at, now()) + interval '1 month'
         WHERE id = (SELECT l.id FROM public.voice_licenses l, public.voice_licenses w
                      WHERE w.id = _each.license_id AND l.status = 'approved'
                        AND (l.id = w.id OR l.device_hash = w.device_hash)
                      ORDER BY l.expires_at DESC LIMIT 1);
        IF FOUND THEN _months := _months + 1; END IF;
      END IF;
    END IF;
  END LOOP;
  IF _decided = 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'already_reviewed'); END IF;
  RETURN jsonb_build_object('ok', true, 'decided', _decided, 'free_months', _months);
END;
$$;

REVOKE ALL ON FUNCTION public.voice_submit_word(text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voice_review_word(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voice_submit_word(text, text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.voice_review_word(uuid, boolean) TO authenticated;

-- Two plans. The price filed with the order is what the owner is asked to
-- collect, and it decides how long the approval lasts.
ALTER TABLE public.voice_licenses ALTER COLUMN price_usd SET DEFAULT 20;

DROP FUNCTION IF EXISTS public.voice_request(text);
CREATE OR REPLACE FUNCTION public.voice_request(_wa_phone text, _plan text DEFAULT 'year')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.voice_licenses; _price numeric := CASE WHEN _plan = 'month' THEN 2 ELSE 20 END;
BEGIN
  SELECT * INTO _row FROM public.voice_licenses WHERE wa_phone = _wa_phone AND status = 'pending' FOR UPDATE;
  IF FOUND THEN
    IF _row.price_usd = _price THEN
      RETURN jsonb_build_object('status', 'pending', 'reference', _row.reference);
    END IF;
    -- The buyer changed plan: the owner has to be told the new amount.
    UPDATE public.voice_licenses SET price_usd = _price WHERE id = _row.id;
    RETURN jsonb_build_object('status', 'new', 'reference', _row.reference);
  END IF;
  INSERT INTO public.voice_licenses (reference, wa_phone, price_usd)
  VALUES ('VV-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)), _wa_phone, _price)
  ON CONFLICT (wa_phone) WHERE status = 'pending' DO UPDATE SET price_usd = EXCLUDED.price_usd
  RETURNING * INTO _row;
  RETURN jsonb_build_object('status', 'new', 'reference', _row.reference);
END;
$$;

-- The owner approves or rejects. A first purchase returns a new code; a buyer who
-- already holds one gets a year added to it and keeps their code.
CREATE OR REPLACE FUNCTION public.voice_decide(_reference text, _approve boolean, _actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.voice_licenses; _held public.voice_licenses; _raw text; _code text; _length interval;
BEGIN
  IF _actor_id IS NULL OR NOT public.has_role(_actor_id, 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_admin');
  END IF;
  SELECT * INTO _row FROM public.voice_licenses WHERE reference = upper(btrim(_reference)) FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  IF _row.status <> 'pending' THEN RETURN jsonb_build_object('ok', false, 'error', 'already_reviewed'); END IF;

  _length := CASE WHEN _row.price_usd = 2 THEN interval '1 month' ELSE interval '1 year' END;

  IF NOT _approve THEN
    UPDATE public.voice_licenses SET status = 'rejected', decided_at = now() WHERE id = _row.id;
    RETURN jsonb_build_object('ok', true, 'approved', false, 'wa_phone', _row.wa_phone);
  END IF;

  SELECT * INTO _held FROM public.voice_licenses
   WHERE wa_phone = _row.wa_phone AND status = 'approved' ORDER BY expires_at DESC LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    UPDATE public.voice_licenses SET expires_at = greatest(expires_at, now()) + _length
     WHERE id = _held.id RETURNING * INTO _held;
    UPDATE public.voice_licenses SET status = 'rejected', decided_at = now() WHERE id = _row.id;
    RETURN jsonb_build_object('ok', true, 'approved', true, 'renewed', true,
      'wa_phone', _row.wa_phone, 'expires_at', _held.expires_at);
  END IF;

  _raw := upper(replace(gen_random_uuid()::text, '-', ''));
  _code := 'VX-' || substr(_raw,1,4) || '-' || substr(_raw,5,4) || '-' || substr(_raw,9,4) || '-' || substr(_raw,25,4);
  UPDATE public.voice_licenses
     SET status = 'approved', decided_at = now(), expires_at = now() + _length,
         code_hash = encode(sha256(convert_to(_code, 'UTF8')), 'hex')
   WHERE id = _row.id RETURNING * INTO _row;
  RETURN jsonb_build_object('ok', true, 'approved', true, 'renewed', false,
    'wa_phone', _row.wa_phone, 'code', _code, 'expires_at', _row.expires_at);
END;
$$;

REVOKE ALL ON FUNCTION public.voice_request(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voice_decide(text, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voice_request(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.voice_decide(text, boolean, uuid) TO service_role;
