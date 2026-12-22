-- A buyer who lost their Visionex Voice code asks for it again from the number
-- that bought it. Only hashes are kept, so they get a new code; the computer
-- already activated keeps renewing with the code it was activated with.
--
-- Rollback: re-run voice_activate and voice_manage from 20261223000000, then
--   DROP FUNCTION public.voice_reissue(text);
--   ALTER TABLE public.voice_licenses DROP COLUMN device_code_hash;

ALTER TABLE public.voice_licenses ADD COLUMN IF NOT EXISTS device_code_hash text;
-- Computers activated before this migration renew with their current code.
UPDATE public.voice_licenses SET device_code_hash = code_hash WHERE device_hash IS NOT NULL AND device_code_hash IS NULL;

CREATE OR REPLACE FUNCTION public.voice_reissue(_wa_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _row public.voice_licenses; _raw text; _code text;
BEGIN
  SELECT * INTO _row FROM public.voice_licenses
   WHERE wa_phone = _wa_phone AND status = 'approved' ORDER BY expires_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'none'); END IF;
  _raw := upper(replace(gen_random_uuid()::text, '-', ''));
  _code := 'VX-' || substr(_raw,1,4) || '-' || substr(_raw,5,4) || '-' || substr(_raw,9,4) || '-' || substr(_raw,25,4);
  UPDATE public.voice_licenses SET code_hash = encode(sha256(convert_to(_code, 'UTF8')), 'hex') WHERE id = _row.id;
  RETURN jsonb_build_object('status', 'ok', 'code', _code, 'reference', _row.reference);
END;
$$;

CREATE OR REPLACE FUNCTION public.voice_activate(_code text, _device text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _row  public.voice_licenses;
  _dev  text := encode(sha256(convert_to(_device, 'UTF8')), 'hex');
  _hash text := encode(sha256(convert_to(upper(btrim(_code)), 'UTF8')), 'hex');
BEGIN
  -- A replaced code is still good on the one computer it activated, nowhere else.
  SELECT * INTO _row FROM public.voice_licenses
   WHERE code_hash = _hash OR (device_code_hash = _hash AND device_hash = _dev) FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'invalid'); END IF;
  IF _row.status <> 'approved' THEN RETURN jsonb_build_object('status', 'revoked'); END IF;
  IF _row.expires_at <= now() THEN RETURN jsonb_build_object('status', 'expired'); END IF;
  IF _row.device_hash IS NOT NULL AND _row.device_hash <> _dev THEN
    RETURN jsonb_build_object('status', 'other_device');
  END IF;
  UPDATE public.voice_licenses
     SET device_hash = _dev, device_code_hash = CASE WHEN code_hash = _hash THEN _hash ELSE device_code_hash END,
         last_seen_at = now()
   WHERE id = _row.id;
  RETURN jsonb_build_object('status', 'ok', 'reference', _row.reference, 'expires_at', _row.expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.voice_manage(_reference text, _action text, _actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF _actor_id IS NULL OR NOT public.has_role(_actor_id, 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_admin');
  END IF;
  IF _action NOT IN ('release', 'revoke') THEN RETURN jsonb_build_object('ok', false, 'error', 'invalid'); END IF;
  UPDATE public.voice_licenses
     SET device_hash = CASE WHEN _action = 'release' THEN NULL ELSE device_hash END,
         device_code_hash = CASE WHEN _action = 'release' THEN NULL ELSE device_code_hash END,
         status = CASE WHEN _action = 'revoke' THEN 'revoked' ELSE status END
   WHERE reference = upper(btrim(_reference)) AND status = 'approved';
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.voice_reissue(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voice_activate(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voice_manage(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voice_reissue(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.voice_activate(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.voice_manage(text, text, uuid) TO service_role;
