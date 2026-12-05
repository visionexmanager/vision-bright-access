-- Close three writes that were reachable with nothing but the publishable key,
-- which ships inside the website bundle and is therefore public.
--
-- 1. The five *_public views run as their owner (so they can show safe columns of
--    tables whose rows the caller may not read). Their migrations granted SELECT,
--    but Supabase's default privileges had already granted everything else, and a
--    one-table view is auto-updatable. An anonymous INSERT, UPDATE or DELETE
--    through the view therefore reached the base table with RLS bypassed.
-- 2. cleanup_voice_room only refused a caller who was signed in as somebody else.
--    An anonymous caller passed, and a call naming a non-member still deleted any
--    room that happened to be empty.
-- 3. log_admin_action accepted an audit entry from any signed-in user.

-- ── 1. Views are read-only for the public roles ────────────────────────────
REVOKE ALL ON
  public.tv_channels_public,
  public.radio_stations_public,
  public.mobility_providers_public,
  public.flight_suppliers_public,
  public.hotel_suppliers_public
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON
  public.tv_channels_public,
  public.radio_stations_public,
  public.mobility_providers_public,
  public.flight_suppliers_public,
  public.hotel_suppliers_public
TO anon, authenticated;

-- ── 2. Only the member who is leaving may remove their own membership ──────
CREATE OR REPLACE FUNCTION public.cleanup_voice_room(p_room_id uuid, p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.voice_room_members
  WHERE room_id = p_room_id AND user_id = p_user_id;

  -- Only a departure may empty a room. Without this, a caller who was never
  -- inside could delete any room that currently has nobody in it.
  IF NOT FOUND THEN
    RETURN;
  END IF;

  DELETE FROM public.voice_rooms r
  WHERE r.id = p_room_id
    AND NOT EXISTS (SELECT 1 FROM public.voice_room_members m WHERE m.room_id = p_room_id);
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_voice_room(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cleanup_voice_room(uuid, uuid) TO authenticated, service_role;

-- ── 3. Only moderators and admins write the admin audit log ────────────────
-- is_kids_moderator() is true for admins too. Every database function that logs
-- already requires an admin before it gets here.
CREATE OR REPLACE FUNCTION public.log_admin_action(
  _action text,
  _target_type text DEFAULT NULL,
  _target_id text DEFAULT NULL,
  _details jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_kids_moderator(auth.uid()) THEN
    RAISE EXCEPTION 'Moderator access required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.admin_logs (admin_id, action, target_type, target_id, details)
  VALUES (auth.uid(), _action, _target_type, _target_id, _details);
END;
$$;

REVOKE ALL ON FUNCTION public.log_admin_action(text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_admin_action(text, text, text, jsonb) TO authenticated, service_role;
