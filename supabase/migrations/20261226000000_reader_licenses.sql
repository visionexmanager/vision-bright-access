-- Visionex Reader (the book reader program) sold by the month or the year: one row
-- per buyer, approved by the owner, two computers per code. Only the service role
-- reaches it.
--
-- Rollback: DROP FUNCTION public.reader_request(text, text);
--   DROP FUNCTION public.reader_decide(text, boolean, uuid);
--   DROP FUNCTION public.reader_manage(text, text, uuid);
--   DROP FUNCTION public.reader_activate(text, text);
--   DROP FUNCTION public.reader_reissue(text);
--   DROP FUNCTION public.reader_new_code();
--   DROP TABLE public.reader_devices, public.reader_licenses;

CREATE TABLE IF NOT EXISTS public.reader_licenses (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference  text NOT NULL UNIQUE,
  wa_phone   text NOT NULL,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','revoked')),
  plan       text NOT NULL CHECK (plan IN ('month','year','blind_year')),
  price_usd  numeric(10,2) NOT NULL,
  -- Only the hash is kept: the code is shown to the buyer once.
  code_hash  text UNIQUE,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS reader_licenses_one_pending
  ON public.reader_licenses (wa_phone) WHERE status = 'pending';

-- The computers a licence is in use on, and the code each one was activated with.
CREATE TABLE IF NOT EXISTS public.reader_devices (
  license_id   uuid NOT NULL REFERENCES public.reader_licenses (id) ON DELETE CASCADE,
  device_hash  text NOT NULL,
  code_hash    text NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (license_id, device_hash)
);

ALTER TABLE public.reader_licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reader_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reader_licenses, public.reader_devices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.reader_licenses TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reader_devices TO service_role;

-- 64 random bits, so guessing one is not a practical attack.
CREATE OR REPLACE FUNCTION public.reader_new_code()
RETURNS text LANGUAGE sql VOLATILE SET search_path = public AS $$
  SELECT 'VR-' || substr(r,1,4) || '-' || substr(r,5,4) || '-' || substr(r,9,4) || '-' || substr(r,25,4)
    FROM (SELECT upper(replace(gen_random_uuid()::text, '-', '')) AS r) x;
$$;

-- A buyer asks. Asking again while one waits keeps the reference; only a new order
-- or a changed plan answers 'new', which is what the owner is told about.
CREATE OR REPLACE FUNCTION public.reader_request(_wa_phone text, _plan text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.reader_licenses; _price numeric;
BEGIN
  _price := CASE _plan WHEN 'month' THEN 5 WHEN 'year' THEN 50 WHEN 'blind_year' THEN 30 END;
  IF _price IS NULL THEN RETURN jsonb_build_object('status', 'invalid'); END IF;
  SELECT * INTO _row FROM public.reader_licenses WHERE wa_phone = _wa_phone AND status = 'pending' AND plan = _plan;
  IF FOUND THEN RETURN jsonb_build_object('status', 'pending', 'reference', _row.reference); END IF;
  INSERT INTO public.reader_licenses (reference, wa_phone, plan, price_usd)
  VALUES ('RR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)), _wa_phone, _plan, _price)
  ON CONFLICT (wa_phone) WHERE status = 'pending' DO UPDATE SET plan = EXCLUDED.plan, price_usd = EXCLUDED.price_usd
  RETURNING * INTO _row;
  RETURN jsonb_build_object('status', 'new', 'reference', _row.reference);
END;
$$;

-- The owner approves or rejects. A first purchase returns a new code; a buyer who
-- already holds one gets the time added to it and keeps their code.
CREATE OR REPLACE FUNCTION public.reader_decide(_reference text, _approve boolean, _actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.reader_licenses; _held public.reader_licenses; _code text; _time interval;
BEGIN
  IF _actor_id IS NULL OR NOT public.has_role(_actor_id, 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_admin');
  END IF;
  SELECT * INTO _row FROM public.reader_licenses WHERE reference = upper(btrim(_reference)) FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  IF _row.status <> 'pending' THEN RETURN jsonb_build_object('ok', false, 'error', 'already_reviewed'); END IF;

  IF NOT _approve THEN
    UPDATE public.reader_licenses SET status = 'rejected', decided_at = now() WHERE id = _row.id;
    RETURN jsonb_build_object('ok', true, 'approved', false, 'wa_phone', _row.wa_phone);
  END IF;

  _time := CASE WHEN _row.plan = 'month' THEN interval '1 month' ELSE interval '1 year' END;
  SELECT * INTO _held FROM public.reader_licenses
   WHERE wa_phone = _row.wa_phone AND status = 'approved' ORDER BY expires_at DESC LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    UPDATE public.reader_licenses SET expires_at = greatest(expires_at, now()) + _time
     WHERE id = _held.id RETURNING * INTO _held;
    UPDATE public.reader_licenses SET status = 'rejected', decided_at = now() WHERE id = _row.id;
    RETURN jsonb_build_object('ok', true, 'approved', true, 'renewed', true,
      'wa_phone', _row.wa_phone, 'expires_at', _held.expires_at);
  END IF;

  _code := public.reader_new_code();
  UPDATE public.reader_licenses
     SET status = 'approved', decided_at = now(), expires_at = now() + _time,
         code_hash = encode(sha256(convert_to(_code, 'UTF8')), 'hex')
   WHERE id = _row.id RETURNING * INTO _row;
  RETURN jsonb_build_object('ok', true, 'approved', true, 'renewed', false,
    'wa_phone', _row.wa_phone, 'code', _code, 'expires_at', _row.expires_at);
END;
$$;

-- The owner frees a code for new computers, or stops it.
CREATE OR REPLACE FUNCTION public.reader_manage(_reference text, _action text, _actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _id uuid;
BEGIN
  IF _actor_id IS NULL OR NOT public.has_role(_actor_id, 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_admin');
  END IF;
  IF _action NOT IN ('release', 'revoke') THEN RETURN jsonb_build_object('ok', false, 'error', 'invalid'); END IF;
  UPDATE public.reader_licenses
     SET status = CASE WHEN _action = 'revoke' THEN 'revoked' ELSE status END
   WHERE reference = upper(btrim(_reference)) AND status = 'approved'
   RETURNING id INTO _id;
  IF _id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  IF _action = 'release' THEN DELETE FROM public.reader_devices WHERE license_id = _id; END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- The program: binds up to two computers, refuses a third. A replaced code stays
-- good on the computers it activated, nowhere else.
CREATE OR REPLACE FUNCTION public.reader_activate(_code text, _device text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _row  public.reader_licenses;
  _dev  text := encode(sha256(convert_to(_device, 'UTF8')), 'hex');
  _hash text := encode(sha256(convert_to(upper(btrim(_code)), 'UTF8')), 'hex');
  _known boolean;
BEGIN
  -- The row lock also keeps two activations from both taking the last place.
  SELECT * INTO _row FROM public.reader_licenses l
   WHERE l.code_hash = _hash OR l.id = (SELECT d.license_id FROM public.reader_devices d
                                         WHERE d.device_hash = _dev AND d.code_hash = _hash LIMIT 1)
   FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'invalid'); END IF;
  IF _row.status <> 'approved' THEN RETURN jsonb_build_object('status', 'revoked'); END IF;
  IF _row.expires_at <= now() THEN RETURN jsonb_build_object('status', 'expired'); END IF;
  _known := EXISTS (SELECT 1 FROM public.reader_devices WHERE license_id = _row.id AND device_hash = _dev);
  IF NOT _known AND (SELECT count(*) FROM public.reader_devices WHERE license_id = _row.id) >= 2 THEN
    RETURN jsonb_build_object('status', 'other_device');
  END IF;
  INSERT INTO public.reader_devices (license_id, device_hash, code_hash) VALUES (_row.id, _dev, _hash)
  ON CONFLICT (license_id, device_hash) DO UPDATE SET last_seen_at = now(),
    code_hash = CASE WHEN EXCLUDED.code_hash = _row.code_hash THEN EXCLUDED.code_hash ELSE reader_devices.code_hash END;
  RETURN jsonb_build_object('status', 'ok', 'reference', _row.reference, 'expires_at', _row.expires_at);
END;
$$;

-- A buyer who lost the code asks for a new one from the number that bought it.
CREATE OR REPLACE FUNCTION public.reader_reissue(_wa_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.reader_licenses; _code text;
BEGIN
  SELECT * INTO _row FROM public.reader_licenses
   WHERE wa_phone = _wa_phone AND status = 'approved' ORDER BY expires_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'none'); END IF;
  _code := public.reader_new_code();
  UPDATE public.reader_licenses SET code_hash = encode(sha256(convert_to(_code, 'UTF8')), 'hex') WHERE id = _row.id;
  RETURN jsonb_build_object('status', 'ok', 'code', _code, 'reference', _row.reference);
END;
$$;

REVOKE ALL ON FUNCTION public.reader_new_code() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reader_request(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reader_decide(text, boolean, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reader_manage(text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reader_activate(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reader_reissue(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reader_new_code() TO service_role;
GRANT EXECUTE ON FUNCTION public.reader_request(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.reader_decide(text, boolean, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reader_manage(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reader_activate(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.reader_reissue(text) TO service_role;
