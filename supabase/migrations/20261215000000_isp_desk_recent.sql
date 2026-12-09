-- The last customers the owner worked on from the ISP desk, to open them in one tap.
--
-- Usernames only: no name, no phone, no address. At most five, newest first.
-- One row, called `owner`. RLS is on with NO policy on purpose: service role
-- only, like the waiting step and the staff list.

CREATE TABLE IF NOT EXISTS public.isp_desk_recent (
  key        text PRIMARY KEY CHECK (key = 'owner'),
  usernames  text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(usernames) <= 5 AND octet_length(array_to_string(usernames, ',')) <= 330 AND array_to_string(usernames, ',') ~ '^[A-Za-z0-9._@,-]*$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.isp_desk_recent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.isp_desk_recent FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.isp_desk_recent TO service_role;

COMMENT ON TABLE public.isp_desk_recent IS
  'The owner''s last customers on the WhatsApp ISP desk: usernames only, five at most. RLS on with NO policy on purpose: service role only.';
