-- The universities directory lived in each browser's localStorage, so visitors
-- saw it empty. It is public reference data: everyone reads, only admins write.
CREATE TABLE IF NOT EXISTS public.academy_universities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wikidata_id text UNIQUE,
  name text NOT NULL,
  name_en text,
  country text NOT NULL DEFAULT '',
  city text,
  programs text[] NOT NULL DEFAULT '{}',
  website_url text,
  logo_url text,
  image_urls text[] NOT NULL DEFAULT '{}',
  description text,
  ranking_global integer,
  ranking_national integer,
  degrees_offered text[] NOT NULL DEFAULT '{}',
  faculties text[] NOT NULL DEFAULT '{}',
  admission_requirements text,
  tuition_fee_range text,
  has_scholarships boolean NOT NULL DEFAULT false,
  languages_of_instruction text[] NOT NULL DEFAULT '{}',
  international_students_percent numeric,
  student_life_description text,
  facilities text[] NOT NULL DEFAULT '{}',
  rating_avg numeric,
  rating_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.academy_universities ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.academy_universities FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.academy_universities TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.academy_universities TO authenticated;
GRANT ALL ON public.academy_universities TO service_role;

DROP POLICY IF EXISTS "Anyone reads universities" ON public.academy_universities;
CREATE POLICY "Anyone reads universities" ON public.academy_universities
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Admins write universities" ON public.academy_universities;
CREATE POLICY "Admins write universities" ON public.academy_universities
  FOR ALL TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
