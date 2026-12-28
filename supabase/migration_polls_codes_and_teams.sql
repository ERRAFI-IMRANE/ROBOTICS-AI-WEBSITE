-- REVIEW AND RUN ONCE IN THE SUPABASE SQL EDITOR.
-- Upgrades Votes (polls) to support personal voting codes linked to a voter's team/project:
--   1. Exact case-insensitive code matching (no fuzzy typos matching someone else's code!)
--   2. Stores optional display_name, team_name, and excluded_option_ids on poll_allowed_voters
--   3. Returns excluded_option_ids from check_poll_voter so the voter's own project is hidden
--   4. Blocks voting for your own team's project server-side inside submit_public_vote
BEGIN;

ALTER TABLE public.poll_allowed_voters
  ADD COLUMN IF NOT EXISTS display_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS team_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS excluded_option_ids jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'poll_allowed_voters_excluded_is_array'
  ) THEN
    ALTER TABLE public.poll_allowed_voters
      ADD CONSTRAINT poll_allowed_voters_excluded_is_array
      CHECK (jsonb_typeof(excluded_option_ids) = 'array');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.poll_code_key(raw_value text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT lower(regexp_replace(trim(coalesce(raw_value, '')), '\s+', '', 'g'));
$$;

CREATE OR REPLACE FUNCTION public.poll_voter_excluded_ids(p_poll_id uuid, p_excluded jsonb, p_team_name text)
RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(array_agg(DISTINCT opt_id), ARRAY[]::uuid[])
  FROM (
    SELECT po.id AS opt_id
    FROM jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(coalesce(p_excluded, '[]'::jsonb)) = 'array'
        THEN coalesce(p_excluded, '[]'::jsonb)
        ELSE '[]'::jsonb
      END
    ) AS raw_id(val)
    JOIN public.poll_options po ON po.poll_id = p_poll_id AND po.id::text = raw_id.val
    UNION
    SELECT po.id AS opt_id
    FROM public.poll_options po
    WHERE po.poll_id = p_poll_id
      AND trim(coalesce(p_team_name, '')) <> ''
      AND lower(trim(po.label)) = lower(trim(p_team_name))
  ) AS merged;
$$;

CREATE OR REPLACE FUNCTION public.check_poll_voter(p_slug text, p_name text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  target public.polls;
  raw_input text := trim(coalesce(p_name, ''));
  input_code text;
  input_tokens text[];
  rec record;
  score double precision;
  best_score double precision := 0;
  second_score double precision := 0;
  best_id uuid;
  best_label text;
  best_team text := '';
  best_excluded uuid[] := ARRAY[]::uuid[];
  best_is_code boolean := false;
  has_codes boolean := false;
  has_voted boolean;
BEGIN
  SELECT * INTO target
  FROM public.polls
  WHERE slug = lower(trim(coalesce(p_slug, ''))) AND status IN ('published', 'closed');

  IF target.id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'message', 'This poll is unavailable.');
  END IF;
  IF target.status = 'closed' THEN
    RETURN jsonb_build_object('status', 'closed', 'message', 'This poll is closed.');
  END IF;
  IF NOT target.restrict_voters THEN
    RETURN jsonb_build_object(
      'status', 'eligible',
      'matched_name', raw_input,
      'team_name', '',
      'excluded_option_ids', '[]'::jsonb
    );
  END IF;

  IF raw_input = '' THEN
    RETURN jsonb_build_object('status', 'not_found', 'message', 'Please enter your code or full name.');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.poll_allowed_voters
    WHERE poll_id = target.id AND full_name ~ '[0-9]'
  ) INTO has_codes;

  -- Exact case-insensitive code match (never use fuzzy matching on codes!)
  IF raw_input ~ '[0-9]' OR has_codes THEN
    input_code := public.poll_code_key(raw_input);
    SELECT id, full_name, display_name, team_name, excluded_option_ids
    INTO rec
    FROM public.poll_allowed_voters
    WHERE poll_id = target.id
      AND public.poll_code_key(full_name) = input_code
    LIMIT 1;

    IF rec.id IS NOT NULL THEN
      best_id := rec.id;
      best_is_code := rec.full_name ~ '[0-9]';
      best_label := CASE
        WHEN trim(coalesce(rec.display_name, '')) <> '' THEN trim(rec.display_name) || ' (' || rec.full_name || ')'
        ELSE rec.full_name
      END;
      best_team := coalesce(rec.team_name, '');
      best_excluded := public.poll_voter_excluded_ids(target.id, rec.excluded_option_ids, rec.team_name);
    ELSIF raw_input ~ '[0-9]' THEN
      RETURN jsonb_build_object(
        'status', 'not_found',
        'message', 'Invalid code. Please check your personal voting code and try again.'
      );
    END IF;
  END IF;

  -- Fallback to flexible name matching only for non-code entries
  IF best_id IS NULL THEN
    input_tokens := public.normalize_voter_tokens(raw_input);
    IF coalesce(array_length(input_tokens, 1), 0) = 0 THEN
      RETURN jsonb_build_object('status', 'not_found', 'message', 'Please enter your code or full name.');
    END IF;
    IF coalesce(array_length(input_tokens, 1), 0) = 1 AND length(input_tokens[1]) < 8 THEN
      RETURN jsonb_build_object(
        'status', 'not_found',
        'message', CASE WHEN has_codes
          THEN 'Please enter your exact voting code (e.g. Hajar_RAI_63861).'
          ELSE 'Please enter both your first and last name.'
        END
      );
    END IF;

    FOR rec IN
      SELECT id, full_name, display_name, team_name, excluded_option_ids,
             public.normalize_voter_tokens(full_name) AS tokens
      FROM public.poll_allowed_voters
      WHERE poll_id = target.id AND full_name !~ '[0-9]'
    LOOP
      score := public.voter_token_score(input_tokens, rec.tokens);
      IF score > best_score THEN
        second_score := best_score;
        best_score := score;
        best_id := rec.id;
        best_label := CASE
          WHEN trim(coalesce(rec.display_name, '')) <> '' THEN trim(rec.display_name)
          ELSE rec.full_name
        END;
        best_team := coalesce(rec.team_name, '');
        best_excluded := public.poll_voter_excluded_ids(target.id, rec.excluded_option_ids, rec.team_name);
      ELSIF score > second_score THEN
        second_score := score;
      END IF;
    END LOOP;

    IF best_id IS NULL OR best_score < 0.78 THEN
      RETURN jsonb_build_object(
        'status', 'not_found',
        'message', CASE WHEN has_codes
          THEN 'Invalid code. Please check your personal voting code and try again.'
          ELSE 'We could not find your name on the allowed voters list. Check the spelling and include your full name.'
        END
      );
    END IF;

    IF second_score >= 0.78 AND (best_score - second_score) < 0.08 THEN
      RETURN jsonb_build_object(
        'status', 'ambiguous',
        'message', 'More than one name matches. Please enter your exact full name.'
      );
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.poll_votes
    WHERE poll_id = target.id AND allowed_voter_id = best_id
  ) INTO has_voted;

  IF has_voted THEN
    RETURN jsonb_build_object(
      'status', 'already_voted',
      'matched_name', best_label,
      'message', CASE WHEN best_is_code
        THEN 'This code has already been used to vote.'
        ELSE 'You have already voted in this poll.'
      END
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'eligible',
    'allowed_voter_id', best_id,
    'matched_name', best_label,
    'team_name', best_team,
    'excluded_option_ids', to_jsonb(best_excluded),
    'is_code', best_is_code
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.save_admin_poll(
  p_poll_id uuid,
  p_slug text,
  p_title text,
  p_description text,
  p_status text,
  p_allow_multiple boolean,
  p_options jsonb,
  p_restrict_voters boolean DEFAULT false,
  p_allowed_voters jsonb DEFAULT '[]'::jsonb
) RETURNS public.polls
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  saved public.polls;
  opt jsonb;
  opt_id uuid;
  opt_label text;
  opt_image text;
  opt_position integer := 0;
  voter_val jsonb;
  voter_name text;
  voter_display text;
  voter_team text;
  voter_excluded jsonb;
  resolved_excluded uuid[];
  voter_norm text;
  keep_voter_norms text[] := ARRAY[]::text[];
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

  IF p_restrict_voters THEN
    IF jsonb_typeof(coalesce(p_allowed_voters, '[]'::jsonb)) <> 'array'
       OR jsonb_array_length(coalesce(p_allowed_voters, '[]'::jsonb)) < 1 THEN
      RAISE EXCEPTION 'Add at least one allowed voter code or name when restricting voters';
    END IF;
  END IF;

  IF p_poll_id IS NULL THEN
    INSERT INTO public.polls (slug, title, description, status, allow_multiple, restrict_voters, created_by)
    VALUES (
      p_slug,
      trim(p_title),
      left(coalesce(p_description, ''), 2000),
      p_status,
      coalesce(p_allow_multiple, false),
      coalesce(p_restrict_voters, false),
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
      allow_multiple = coalesce(p_allow_multiple, false),
      restrict_voters = coalesce(p_restrict_voters, false)
    WHERE id = p_poll_id
    RETURNING * INTO saved;

    IF saved.id IS NULL THEN
      RAISE EXCEPTION 'Poll not found';
    END IF;

    DELETE FROM public.poll_options WHERE poll_id = saved.id;
  END IF;

  FOR opt IN SELECT value FROM jsonb_array_elements(p_options) LOOP
    opt_label := trim(coalesce(opt->>'label', ''));
    opt_image := left(trim(coalesce(opt->>'image_url', '')), 1000);
    IF length(opt_label) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'Every choice needs a short non-empty label';
    END IF;
    IF opt_image <> '' AND opt_image !~ '^(https?://|/)' THEN
      RAISE EXCEPTION 'Choice image URL must start with https://, http://, or /';
    END IF;
    BEGIN
      opt_id := nullif(opt->>'id', '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      opt_id := gen_random_uuid();
    END;
    opt_id := coalesce(opt_id, gen_random_uuid());

    INSERT INTO public.poll_options (id, poll_id, label, image_url, position)
    VALUES (opt_id, saved.id, opt_label, opt_image, opt_position);
    opt_position := opt_position + 1;
  END LOOP;

  -- Upsert allowed voters while preserving existing voter IDs (and vote links!)
  IF jsonb_typeof(coalesce(p_allowed_voters, '[]'::jsonb)) = 'array' THEN
    FOR voter_val IN SELECT value FROM jsonb_array_elements(coalesce(p_allowed_voters, '[]'::jsonb)) LOOP
      IF jsonb_typeof(voter_val) = 'string' THEN
        voter_name := trim(coalesce(voter_val #>> '{}', ''));
        voter_display := '';
        voter_team := '';
        voter_excluded := '[]'::jsonb;
      ELSE
        voter_name := trim(coalesce(voter_val->>'full_name', ''));
        voter_display := left(trim(coalesce(voter_val->>'display_name', '')), 160);
        voter_team := left(trim(coalesce(voter_val->>'team_name', '')), 200);
        voter_excluded := CASE
          WHEN jsonb_typeof(coalesce(voter_val->'excluded_option_ids', '[]'::jsonb)) = 'array'
            THEN coalesce(voter_val->'excluded_option_ids', '[]'::jsonb)
          ELSE '[]'::jsonb
        END;
      END IF;

      IF length(voter_name) BETWEEN 2 AND 160 THEN
        voter_norm := CASE
          WHEN voter_name ~ '[0-9]' THEN 'code:' || public.poll_code_key(voter_name)
          ELSE public.normalize_voter_name(voter_name)
        END;
        IF voter_norm <> '' AND voter_norm <> 'code:' THEN
          resolved_excluded := public.poll_voter_excluded_ids(saved.id, voter_excluded, voter_team);
          keep_voter_norms := array_append(keep_voter_norms, voter_norm);
          INSERT INTO public.poll_allowed_voters (
            poll_id, full_name, normalized_name, display_name, team_name, excluded_option_ids
          )
          VALUES (
            saved.id, voter_name, voter_norm, voter_display, voter_team, to_jsonb(resolved_excluded)
          )
          ON CONFLICT (poll_id, normalized_name)
          DO UPDATE SET
            full_name = EXCLUDED.full_name,
            display_name = EXCLUDED.display_name,
            team_name = EXCLUDED.team_name,
            excluded_option_ids = EXCLUDED.excluded_option_ids;
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF array_length(keep_voter_norms, 1) IS NULL THEN
    DELETE FROM public.poll_allowed_voters WHERE poll_id = saved.id;
  ELSE
    DELETE FROM public.poll_allowed_voters
    WHERE poll_id = saved.id AND NOT (normalized_name = ANY(keep_voter_norms));
  END IF;

  RETURN saved;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_public_vote(
  p_slug text,
  p_option_ids uuid[],
  p_voter_token text,
  p_voter_name text DEFAULT ''
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  target public.polls;
  clean_token text;
  clean_ids uuid[];
  valid_count integer;
  check_res jsonb;
  matched_voter_id uuid := NULL;
  matched_name text := '';
  excluded_ids uuid[] := ARRAY[]::uuid[];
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

  IF target.restrict_voters THEN
    check_res := public.check_poll_voter(target.slug, p_voter_name);
    IF check_res->>'status' = 'already_voted' THEN
      RAISE EXCEPTION '%', coalesce(check_res->>'message', 'You have already voted in this poll.');
    ELSIF check_res->>'status' <> 'eligible' THEN
      RAISE EXCEPTION '%', coalesce(check_res->>'message', 'Your code or name is not on the allowed voters list.');
    END IF;
    matched_voter_id := (check_res->>'allowed_voter_id')::uuid;
    matched_name := coalesce(check_res->>'matched_name', trim(p_voter_name));

    SELECT coalesce(array_agg(val::uuid), ARRAY[]::uuid[])
    INTO excluded_ids
    FROM jsonb_array_elements_text(coalesce(check_res->'excluded_option_ids', '[]'::jsonb)) AS val;

    IF array_length(excluded_ids, 1) IS NOT NULL AND clean_ids && excluded_ids THEN
      RAISE EXCEPTION 'You cannot vote for your own team project.';
    END IF;
  END IF;

  SELECT count(*) INTO valid_count
  FROM public.poll_options
  WHERE poll_id = target.id AND id = ANY(clean_ids);

  IF valid_count <> array_length(clean_ids, 1) THEN
    RAISE EXCEPTION 'One or more selected choices are invalid.';
  END IF;

  BEGIN
    INSERT INTO public.poll_votes (poll_id, voter_token, option_ids, allowed_voter_id, voter_name)
    VALUES (target.id, clean_token, to_jsonb(clean_ids), matched_voter_id, matched_name)
    RETURNING id INTO vote_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'You have already voted in this poll.';
  END;

  RETURN vote_id;
END;
$$;

REVOKE ALL ON FUNCTION public.poll_code_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.poll_code_key(text) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.poll_voter_excluded_ids(uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.poll_voter_excluded_ids(uuid, jsonb, text) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.check_poll_voter(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_poll_voter(text, text) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.save_admin_poll(uuid, text, text, text, text, boolean, jsonb, boolean, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_admin_poll(uuid, text, text, text, text, boolean, jsonb, boolean, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.submit_public_vote(text, uuid[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_public_vote(text, uuid[], text, text) TO anon, authenticated;

COMMIT;
