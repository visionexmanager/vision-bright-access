-- The three default voice rooms stay.
--
-- 20260528000000 removed the is_default exception from the leave trigger, and
-- both clean-up functions delete every empty room, so the seeded rooms were gone
-- after their first visit. The guard sits on the table itself, so it covers every
-- delete path, including ones written later.
--
-- To remove a default room on purpose, an administrator first sets
-- is_default = false and then deletes it.

CREATE OR REPLACE FUNCTION public.voice_rooms_keep_default()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- NULL skips this row and lets the rest of the clean-up carry on.
  IF OLD.is_default THEN
    RETURN NULL;
  END IF;
  RETURN OLD;
END;
$$;

-- Now that a default room cannot be deleted, only an administrator may mark one.
-- The insert and update policies check ownership alone, so without this any user
-- could flag their own room and make it permanent and listed with the defaults.
CREATE OR REPLACE FUNCTION public.voice_rooms_guard_default_flag()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _changed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    _changed := NEW.is_default;
  ELSE
    _changed := NEW.is_default IS DISTINCT FROM OLD.is_default;
  END IF;

  -- No auth.uid() means the service role or a migration.
  IF _changed AND auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Only an administrator may change a default room' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.voice_rooms_keep_default() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voice_rooms_guard_default_flag() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS voice_rooms_keep_default ON public.voice_rooms;
CREATE TRIGGER voice_rooms_keep_default
  BEFORE DELETE ON public.voice_rooms
  FOR EACH ROW EXECUTE FUNCTION public.voice_rooms_keep_default();

DROP TRIGGER IF EXISTS voice_rooms_guard_default_flag ON public.voice_rooms;
CREATE TRIGGER voice_rooms_guard_default_flag
  BEFORE INSERT OR UPDATE OF is_default ON public.voice_rooms
  FOR EACH ROW EXECUTE FUNCTION public.voice_rooms_guard_default_flag();

-- Restore the rooms as first seeded (20260507010000), but open: an administrator
-- can still close or schedule each one from the community page.
INSERT INTO public.voice_rooms
  (id, owner_id, room_name, room_type, max_users, cost_vx, join_cost_vx, is_private, is_active, is_default)
VALUES
  ('00000000-0000-4000-a000-000000000001', NULL, 'Main Hall',        'event', 999, 0, 5, false, true, true),
  ('00000000-0000-4000-a000-000000000002', NULL, 'Tech Support',     'event', 999, 0, 5, false, true, true),
  ('00000000-0000-4000-a000-000000000003', NULL, 'Trade & Commerce', 'event', 999, 0, 5, false, true, true)
ON CONFLICT (id) DO UPDATE SET
  is_default = true,
  owner_id   = NULL,
  is_active  = true;
