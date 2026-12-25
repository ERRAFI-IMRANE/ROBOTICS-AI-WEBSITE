-- REVIEW AND RUN ONCE IN THE SUPABASE SQL EDITOR.
-- Shareable polls (Votes tab), choices, votes, validation, and live results.
-- Reuses the existing 'forms' club permission so no Edge Function redeploy is needed.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.polls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'closed')),
  allow_multiple boolean NOT NULL DEFAULT false,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT polls_slug_format CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  CONSTRAINT polls_title_length CHECK (length(trim(title)) BETWEEN 1 AND 160),
  CONSTRAINT polls_description_length CHECK (length(description) <= 2000)
);

CREATE TABLE IF NOT EXISTS public.poll_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id uuid NOT NULL REFERENCES public.polls(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 200),
  position integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 99),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (poll_id, position)
);

CREATE TABLE IF NOT EXISTS public.poll_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id uuid NOT NULL REFERENCES public.polls(id) ON DELETE CASCADE,
  voter_token text NOT NULL CHECK (length(trim(voter_token)) BETWEEN 8 AND 128),
  option_ids jsonb NOT NULL CHECK (jsonb_typeof(option_ids) = 'array' AND jsonb_array_length(option_ids) >= 1),
  voted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (poll_id, voter_token)
);

CREATE INDEX IF NOT EXISTS poll_options_poll_position_idx ON public.poll_options(poll_id, position);
CREATE INDEX IF NOT EXISTS poll_votes_poll_date_idx ON public.poll_votes(poll_id, voted_at DESC);

CREATE OR REPLACE FUNCTION public.touch_poll_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS polls_touch_updated_at ON public.polls;
CREATE TRIGGER polls_touch_updated_at BEFORE UPDATE ON public.polls
FOR EACH ROW EXECUTE FUNCTION public.touch_poll_updated_at();

ALTER TABLE public.polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.poll_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.poll_votes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS polls_public_read ON public.polls;
DROP POLICY IF EXISTS polls_authenticated_read ON public.polls;
DROP POLICY IF EXISTS polls_admin_manage ON public.polls;
CREATE POLICY polls_public_read ON public.polls FOR SELECT TO anon
USING (status IN ('published', 'closed'));
CREATE POLICY polls_authenticated_read ON public.polls FOR SELECT TO authenticated
USING (status IN ('published', 'closed') OR public.has_club_permission('forms'));
CREATE POLICY polls_admin_manage ON public.polls FOR ALL TO authenticated
USING (public.has_club_permission('forms')) WITH CHECK (public.has_club_permission('forms'));

DROP POLICY IF EXISTS poll_options_public_read ON public.poll_options;
DROP POLICY IF EXISTS poll_options_authenticated_read ON public.poll_options;
DROP POLICY IF EXISTS poll_options_admin_manage ON public.poll_options;
CREATE POLICY poll_options_public_read ON public.poll_options FOR SELECT TO anon
USING (EXISTS (SELECT 1 FROM public.polls p WHERE p.id = poll_id AND p.status IN ('published', 'closed')));
CREATE POLICY poll_options_authenticated_read ON public.poll_options FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM public.polls p WHERE p.id = poll_id AND (p.status IN ('published', 'closed') OR public.has_club_permission('forms'))));
CREATE POLICY poll_options_admin_manage ON public.poll_options FOR ALL TO authenticated
USING (public.has_club_permission('forms')) WITH CHECK (public.has_club_permission('forms'));

DROP POLICY IF EXISTS poll_votes_admin_read ON public.poll_votes;
CREATE POLICY poll_votes_admin_read ON public.poll_votes FOR SELECT TO authenticated
USING (public.has_club_permission('forms'));

GRANT SELECT ON public.polls, public.poll_options TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.polls, public.poll_options TO authenticated;
GRANT SELECT ON public.poll_votes TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.polls, public.poll_options FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.poll_votes FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.poll_votes FROM authenticated;

CREATE OR REPLACE FUNCTION public.save_admin_poll(
  p_poll_id uuid,
  p_slug text,
  p_title text,
  p_description text,
  p_status text,
  p_allow_multiple boolean,
  p_options jsonb
) RETURNS public.polls
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  saved public.polls;
  opt jsonb;
  opt_id uuid;
  opt_label text;
  opt_position integer := 0;
BEGIN
  IF NOT public.has_club_permission('forms') THEN
    RAISE EXCEPTION 'Forms permission required';
  END IF;

  p_slug := lower(trim(coalesce(p_slug, '')));
  IF p_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'Use lowercase letters, numbers, and hyphens for the poll URL';
  END IF;
  IF length(trim(coalesce(p_title, ''))) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'Poll title is required';
  END IF;
  IF p_status NOT IN ('draft', 'published', 'closed') THEN
    RAISE EXCEPTION 'Invalid poll status';
  END IF;
  IF jsonb_typeof(p_options) <> 'array' OR jsonb_array_length(p_options) NOT BETWEEN 2 AND 50 THEN
    RAISE EXCEPTION 'Add between 2 and 50 choices';
  END IF;

  IF p_poll_id IS NULL THEN
    INSERT INTO public.polls (slug, title, description, status, allow_multiple, created_by)
    VALUES (
      p_slug,
      trim(p_title),
      left(coalesce(p_description, ''), 2000),
      p_status,
      coalesce(p_allow_multiple, false),
      auth.uid()
    )
    RETURNING * INTO saved;
  ELSE
    UPDATE public.polls
    SET
      slug = p_slug,
      title = trim(p_title),
      description = left(coalesce(p_description, ''), 2000),
      status = p_status,
      allow_multiple = coalesce(p_allow_multiple, false)
    WHERE id = p_poll_id
    RETURNING * INTO saved;

    IF saved.id IS NULL THEN
      RAISE EXCEPTION 'Poll not found';
    END IF;

    -- Re-inserting with existing option UUIDs preserves vote counts (option_ids is jsonb).
    DELETE FROM public.poll_options WHERE poll_id = saved.id;
  END IF;

  FOR opt IN SELECT value FROM jsonb_array_elements(p_options) LOOP
    opt_label := trim(coalesce(opt->>'label', ''));
    IF length(opt_label) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'Every choice needs a short non-empty label';
    END IF;
    BEGIN
      opt_id := nullif(opt->>'id', '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      opt_id := gen_random_uuid();
    END;
    opt_id := coalesce(opt_id, gen_random_uuid());

    INSERT INTO public.poll_options (id, poll_id, label, position)
    VALUES (opt_id, saved.id, opt_label, opt_position);
    opt_position := opt_position + 1;
  END LOOP;

  RETURN saved;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_public_vote(
  p_slug text,
  p_option_ids uuid[],
  p_voter_token text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  target public.polls;
  clean_token text;
  clean_ids uuid[];
  valid_count integer;
  vote_id uuid;
BEGIN
  SELECT * INTO target
  FROM public.polls
  WHERE slug = lower(trim(coalesce(p_slug, ''))) AND status = 'published'
  FOR SHARE;

  IF target.id IS NULL THEN
    RAISE EXCEPTION 'This poll is not accepting votes right now.';
  END IF;

  clean_token := trim(coalesce(p_voter_token, ''));
  IF length(clean_token) NOT BETWEEN 8 AND 128 THEN
    RAISE EXCEPTION 'Invalid voter session. Please reload the page and try again.';
  END IF;

  SELECT coalesce(array_agg(DISTINCT x), ARRAY[]::uuid[])
  INTO clean_ids
  FROM unnest(coalesce(p_option_ids, ARRAY[]::uuid[])) AS x
  WHERE x IS NOT NULL;

  IF array_length(clean_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Choose at least one option to vote.';
  END IF;
  IF NOT target.allow_multiple AND array_length(clean_ids, 1) > 1 THEN
    RAISE EXCEPTION 'This poll allows only one choice.';
  END IF;

  SELECT count(*) INTO valid_count
  FROM public.poll_options
  WHERE poll_id = target.id AND id = ANY(clean_ids);

  IF valid_count <> array_length(clean_ids, 1) THEN
    RAISE EXCEPTION 'One or more selected choices are invalid.';
  END IF;

  BEGIN
    INSERT INTO public.poll_votes (poll_id, voter_token, option_ids)
    VALUES (target.id, clean_token, to_jsonb(clean_ids))
    RETURNING id INTO vote_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'You have already voted in this poll.';
  END;

  RETURN vote_id;
END;
$$;

REVOKE ALL ON FUNCTION public.save_admin_poll(uuid, text, text, text, text, boolean, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_admin_poll(uuid, text, text, text, text, boolean, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.submit_public_vote(text, uuid[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_public_vote(text, uuid[], text) TO anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.polls, public.poll_options, public.poll_votes;
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END IF;
END $$;

COMMIT;
