-- Narrow the uploads that any caller could make, stop the research-project invite
-- from being an unlimited "is this email registered?" probe, and pin search_path
-- on the functions the database linter still reports.

-- ── 1. Course files: only into the caller's own instructor folder ──────────
-- Paths are <instructor id>/<course id>/..., see AcademyCourseEditor.
-- objects.name is qualified because academy_instructors has a name column too.
DROP POLICY IF EXISTS "academy_course_media_upload" ON storage.objects;
CREATE POLICY "academy_course_media_upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'academy-course-media'
    AND (
      public.has_role(auth.uid(), 'admin')
      OR EXISTS (
        SELECT 1 FROM public.academy_instructors i
        WHERE i.id::text = (storage.foldername(objects.name))[1] AND i.user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "academy_course_files_upload" ON storage.objects;
CREATE POLICY "academy_course_files_upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'academy-course-files'
    AND (
      public.has_role(auth.uid(), 'admin')
      OR EXISTS (
        SELECT 1 FROM public.academy_instructors i
        WHERE i.id::text = (storage.foldername(objects.name))[1] AND i.user_id = auth.uid()
      )
    )
  );

-- ── 2. Book covers and author photos: no browser code uploads these ────────
-- library-import-book writes covers with the service role, which skips RLS.
DROP POLICY IF EXISTS "library_book_covers_upload" ON storage.objects;
CREATE POLICY "library_book_covers_upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'library-book-covers' AND public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "library_author_images_upload" ON storage.objects;
CREATE POLICY "library_author_images_upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'library-author-images' AND public.has_role(auth.uid(), 'admin'));

-- ── 3. Contact attachments: guests still upload, but cannot choose the name ─
DROP POLICY IF EXISTS "contact_attachments_upload" ON storage.objects;
CREATE POLICY "contact_attachments_upload"
  ON storage.objects FOR INSERT TO anon, authenticated
  WITH CHECK (
    bucket_id = 'contact-attachments'
    AND name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|gif|pdf)$'
  );

-- ── 4. Bucket limits ───────────────────────────────────────────────────────
-- The same 2 MB and image types the profile page already asks for.
UPDATE storage.buckets
SET file_size_limit = 2097152,
    allowed_mime_types = ARRAY['image/png','image/jpeg','image/webp']
WHERE id = 'avatars';

-- Coursework: documents, images, audio and video. application/octet-stream stays
-- so braille-ready (.brf) and other files with no registered type still upload;
-- what is refused is anything a browser would run (HTML, SVG, scripts).
UPDATE storage.buckets
SET allowed_mime_types = ARRAY[
  'application/pdf','application/octet-stream','application/zip','application/x-zip-compressed',
  'application/rtf','application/epub+zip','application/msword','application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text','application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'text/plain','text/csv','text/markdown','text/rtf',
  'image/png','image/jpeg','image/webp','image/gif','image/heic','audio/*','video/*'
]
WHERE id = 'library-group-submissions';

-- ── 5. Research project invites ────────────────────────────────────────────
-- Inviting by email necessarily answers whether the address has an account, so
-- the answer is capped at 30 tries a day. The invite could also rewrite the
-- owner's own row, letting an editor demote the project's owner.
CREATE TABLE IF NOT EXISTS public.library_invite_attempts (
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_library_invite_attempts_user
  ON public.library_invite_attempts (user_id, created_at);
ALTER TABLE public.library_invite_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.library_invite_attempts FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.invite_to_library_research_project(
  _project_id uuid, _email text, _role text DEFAULT 'viewer'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _target_user_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_library_research_project_editor(_project_id) THEN
    RAISE EXCEPTION 'Not authorized to invite members';
  END IF;
  IF _role NOT IN ('editor', 'viewer') THEN
    RAISE EXCEPTION 'Invalid role';
  END IF;

  -- One caller's invites are counted one at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended('library_invite:' || auth.uid()::text, 0));
  DELETE FROM public.library_invite_attempts
  WHERE user_id = auth.uid() AND created_at < now() - interval '24 hours';
  IF (SELECT count(*) FROM public.library_invite_attempts WHERE user_id = auth.uid()) >= 30 THEN
    RAISE EXCEPTION 'Daily invitation limit reached. Please try again tomorrow.';
  END IF;
  INSERT INTO public.library_invite_attempts (user_id) VALUES (auth.uid());

  SELECT id INTO _target_user_id FROM auth.users WHERE email = _email;
  IF _target_user_id IS NULL THEN
    RETURN false;
  END IF;

  INSERT INTO public.library_research_project_members AS m (project_id, user_id, role)
  VALUES (_project_id, _target_user_id, _role)
  ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role
  WHERE m.role::text <> 'owner';

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.invite_to_library_research_project(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invite_to_library_research_project(uuid, text, text) TO authenticated, service_role;

-- ── 6. Pin search_path ─────────────────────────────────────────────────────
-- extensions is included because career_encrypt/decrypt call pgcrypto there.
DO $$
DECLARE
  _fn regprocedure;
BEGIN
  FOR _fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = ANY (ARRAY[
      'ams_touch_updated_at','career_decrypt','career_encrypt','career_set_updated_at',
      'check_playlist_limit','kids_level_for_xp','library_immutable_array_to_string',
      'radio_stations_set_updated_at','realtime_session_minutes_used',
      'sync_library_reading_list_is_public','touch_academy_profile',
      'touch_bazaar_dispute_updated_at','touch_bazaar_order_updated_at','touch_updated_at',
      'tv_channels_set_updated_at','update_game_session_ts','update_news_articles_updated_at'
    ])
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions', _fn);
  END LOOP;
END $$;
