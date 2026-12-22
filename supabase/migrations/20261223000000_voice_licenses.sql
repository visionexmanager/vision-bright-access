-- Visionex Voice (the NVDA voice) sold by the year: one row per buyer, approved
-- by the owner, one computer per code. Only the service role reaches it.
--
-- Rollback: DROP FUNCTION public.voice_request(text);
--   DROP FUNCTION public.voice_decide(text, boolean, uuid);
--   DROP FUNCTION public.voice_manage(text, text, uuid);
--   DROP FUNCTION public.voice_activate(text, text);
--   DROP TABLE public.voice_licenses;

CREATE TABLE IF NOT EXISTS public.voice_licenses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference    text NOT NULL UNIQUE,
  wa_phone     text NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','revoked')),
  price_usd    numeric(10,2) NOT NULL DEFAULT 15,
  -- Only the hash is kept: the code is shown to the buyer once.
  code_hash    text UNIQUE,
  device_hash  text,
  expires_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz,
  last_seen_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS voice_licenses_one_pending
  ON public.voice_licenses (wa_phone) WHERE status = 'pending';

ALTER TABLE public.voice_licenses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.voice_licenses FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.voice_licenses TO service_role;

-- A buyer asks. Asking again while one waits returns the same reference.
CREATE OR REPLACE FUNCTION public.voice_request(_wa_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.voice_licenses;
BEGIN
  SELECT * INTO _row FROM public.voice_licenses WHERE wa_phone = _wa_phone AND status = 'pending';
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'pending', 'reference', _row.reference);
  END IF;
  INSERT INTO public.voice_licenses (reference, wa_phone)
  VALUES ('VV-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)), _wa_phone)
  ON CONFLICT (wa_phone) WHERE status = 'pending' DO UPDATE SET wa_phone = EXCLUDED.wa_phone
  RETURNING * INTO _row;
  RETURN jsonb_build_object('status', 'new', 'reference', _row.reference);
END;
$$;

-- The owner approves or rejects. A first purchase returns a new code; a buyer who
-- already holds one gets a year added to it and keeps their code.
CREATE OR REPLACE FUNCTION public.voice_decide(_reference text, _approve boolean, _actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.voice_licenses; _held public.voice_licenses; _raw text; _code text;
BEGIN
  IF _actor_id IS NULL OR NOT public.has_role(_actor_id, 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_admin');
  END IF;
  SELECT * INTO _row FROM public.voice_licenses WHERE reference = upper(btrim(_reference)) FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  IF _row.status <> 'pending' THEN RETURN jsonb_build_object('ok', false, 'error', 'already_reviewed'); END IF;

  IF NOT _approve THEN
    UPDATE public.voice_licenses SET status = 'rejected', decided_at = now() WHERE id = _row.id;
    RETURN jsonb_build_object('ok', true, 'approved', false, 'wa_phone', _row.wa_phone);
  END IF;

  SELECT * INTO _held FROM public.voice_licenses
   WHERE wa_phone = _row.wa_phone AND status = 'approved' ORDER BY expires_at DESC LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    UPDATE public.voice_licenses SET expires_at = greatest(expires_at, now()) + interval '1 year'
     WHERE id = _held.id RETURNING * INTO _held;
    UPDATE public.voice_licenses SET status = 'rejected', decided_at = now() WHERE id = _row.id;
    RETURN jsonb_build_object('ok', true, 'approved', true, 'renewed', true,
      'wa_phone', _row.wa_phone, 'expires_at', _held.expires_at);
  END IF;

  _raw := upper(replace(gen_random_uuid()::text, '-', ''));
  _code := 'VX-' || substr(_raw,1,4) || '-' || substr(_raw,5,4) || '-' || substr(_raw,9,4) || '-' || substr(_raw,25,4);
  UPDATE public.voice_licenses
     SET status = 'approved', decided_at = now(), expires_at = now() + interval '1 year',
         code_hash = encode(sha256(convert_to(_code, 'UTF8')), 'hex')
   WHERE id = _row.id RETURNING * INTO _row;
  RETURN jsonb_build_object('ok', true, 'approved', true, 'renewed', false,
    'wa_phone', _row.wa_phone, 'code', _code, 'expires_at', _row.expires_at);
END;
$$;

-- The owner frees a code for a new computer, or stops it.
CREATE OR REPLACE FUNCTION public.voice_manage(_reference text, _action text, _actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF _actor_id IS NULL OR NOT public.has_role(_actor_id, 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_admin');
  END IF;
  IF _action NOT IN ('release', 'revoke') THEN RETURN jsonb_build_object('ok', false, 'error', 'invalid'); END IF;
  UPDATE public.voice_licenses
     SET device_hash = CASE WHEN _action = 'release' THEN NULL ELSE device_hash END,
         status = CASE WHEN _action = 'revoke' THEN 'revoked' ELSE status END
   WHERE reference = upper(btrim(_reference)) AND status = 'approved';
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- The installer and the add-on: binds the first computer, refuses a second.
-- The code carries 64 random bits, so guessing one is not a practical attack.
CREATE OR REPLACE FUNCTION public.voice_activate(_code text, _device text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.voice_licenses; _dev text := encode(sha256(convert_to(_device, 'UTF8')), 'hex');
BEGIN
  SELECT * INTO _row FROM public.voice_licenses
   WHERE code_hash = encode(sha256(convert_to(upper(btrim(_code)), 'UTF8')), 'hex') FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'invalid'); END IF;
  IF _row.status <> 'approved' THEN RETURN jsonb_build_object('status', 'revoked'); END IF;
  IF _row.expires_at <= now() THEN RETURN jsonb_build_object('status', 'expired'); END IF;
  IF _row.device_hash IS NOT NULL AND _row.device_hash <> _dev THEN
    RETURN jsonb_build_object('status', 'other_device');
  END IF;
  UPDATE public.voice_licenses SET device_hash = _dev, last_seen_at = now() WHERE id = _row.id;
  RETURN jsonb_build_object('status', 'ok', 'reference', _row.reference, 'expires_at', _row.expires_at);
END;
$$;

REVOKE ALL ON FUNCTION public.voice_request(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voice_decide(text, boolean, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voice_manage(text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voice_activate(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voice_request(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.voice_decide(text, boolean, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.voice_manage(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.voice_activate(text, text) TO service_role;
