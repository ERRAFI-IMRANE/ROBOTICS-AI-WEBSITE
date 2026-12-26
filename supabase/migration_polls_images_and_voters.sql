-- REVIEW AND RUN ONCE IN THE SUPABASE SQL EDITOR.
-- Upgrades the Votes (polls) feature with:
--   1. Optional image URL per choice (poll_options.image_url)
--   2. Optional allowed-voters list with flexible name matching (order, accents, spacing,
--      compound particles like el/ben/abou/ait, spelling variants, and minor typos)
--   3. Strict one-time vote per allowed voter (enforced server-side regardless of device/spelling)
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1) Schema additions (safe to re-run)
ALTER TABLE public.polls
  ADD COLUMN IF NOT EXISTS restrict_voters boolean NOT NULL DEFAULT false;

ALTER TABLE public.poll_options
  ADD COLUMN IF NOT EXISTS image_url text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'poll_options_image_url_length'
  ) THEN
    ALTER TABLE public.poll_options
      ADD CONSTRAINT poll_options_image_url_length CHECK (length(image_url) <= 1000);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.poll_allowed_voters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id uuid NOT NULL REFERENCES public.polls(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (length(trim(full_name)) BETWEEN 2 AND 160),
  normalized_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (poll_id, normalized_name)
);

CREATE INDEX IF NOT EXISTS poll_allowed_voters_poll_idx ON public.poll_allowed_voters(poll_id);

ALTER TABLE public.poll_votes
  ADD COLUMN IF NOT EXISTS allowed_voter_id uuid REFERENCES public.poll_allowed_voters(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS voter_name text NOT NULL DEFAULT '';

-- Replace blanket UNIQUE(poll_id, voter_token) with two partial unique indexes:
--   * Open polls: one vote per browser token
--   * Restricted polls: one vote per verified person (even on a shared phone)
ALTER TABLE public.poll_votes DROP CONSTRAINT IF EXISTS poll_votes_poll_id_voter_token_key;

CREATE UNIQUE INDEX IF NOT EXISTS poll_votes_unique_open_token_idx
  ON public.poll_votes(poll_id, voter_token)
  WHERE allowed_voter_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS poll_votes_unique_allowed_voter_idx
  ON public.poll_votes(poll_id, allowed_voter_id)
  WHERE allowed_voter_id IS NOT NULL;

-- 2) RLS for allowed voters (admin-only; public checks go through RPC)
ALTER TABLE public.poll_allowed_voters ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS poll_allowed_voters_admin_manage ON public.poll_allowed_voters;
CREATE POLICY poll_allowed_voters_admin_manage ON public.poll_allowed_voters
  FOR ALL TO authenticated
  USING (public.has_club_permission('forms'))
  WITH CHECK (public.has_club_permission('forms'));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.poll_allowed_voters TO authenticated;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.poll_allowed_voters FROM anon;

-- 3) Pure PL/pgSQL Levenshtein distance + flexible Moroccan/Latin name matcher
CREATE OR REPLACE FUNCTION public.poll_levenshtein(a text, b text)
RETURNS integer
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  la integer := length(coalesce(a, ''));
  lb integer := length(coalesce(b, ''));
  prev integer[];
  curr integer[];
  i integer;
  j integer;
  cost integer;
BEGIN
  IF la = 0 THEN RETURN lb; END IF;
  IF lb = 0 THEN RETURN la; END IF;

  prev := array_fill(0, ARRAY[lb + 1]);
  curr := array_fill(0, ARRAY[lb + 1]);
  FOR j IN 0..lb LOOP
    prev[j + 1] := j;
  END LOOP;

  FOR i IN 1..la LOOP
    curr[1] := i;
    FOR j IN 1..lb LOOP
      cost := CASE WHEN substr(a, i, 1) = substr(b, j, 1) THEN 0 ELSE 1 END;
      curr[j + 1] := least(
        prev[j + 1] + 1,
        curr[j] + 1,
        prev[j] + cost
      );
    END LOOP;
    prev := curr;
  END LOOP;

  RETURN prev[lb + 1];
END;
$$;

CREATE OR REPLACE FUNCTION public.normalize_voter_tokens(raw_name text)
RETURNS text[]
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE
  cleaned text;
  raw_tokens text[];
  mapped text[] := ARRAY[]::text[];
  glued text[] := ARRAY[]::text[];
  tok text;
  nxt text;
  nxt2 text;
  prefix_buf text := '';
  i integer;
  len integer;
BEGIN
  cleaned := lower(trim(coalesce(raw_name, '')));
  cleaned := translate(
    cleaned,
    'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ',
    'aaaaaaceeeeiiiinooooouuuuyy'
  );
  cleaned := regexp_replace(cleaned, '[^a-z]+', ' ', 'g');
  cleaned := trim(regexp_replace(cleaned, '\s+', ' ', 'g'));
  IF cleaned = '' THEN
    RETURN ARRAY[]::text[];
  END IF;

  raw_tokens := string_to_array(cleaned, ' ');
  len := array_length(raw_tokens, 1);

  -- Canonicalize common spelling variants and compound first names
  i := 1;
  WHILE i <= len LOOP
    tok := raw_tokens[i];
    nxt := CASE WHEN i + 1 <= len THEN raw_tokens[i + 1] ELSE '' END;
    nxt2 := CASE WHEN i + 2 <= len THEN raw_tokens[i + 2] ELSE '' END;

    IF tok = 'fatima' AND nxt IN ('ez', 'el', 'ezz') AND nxt2 IN ('zahra', 'zohra', 'zahr', 'zahraa') THEN
      mapped := array_append(mapped, 'fatimaezzahra');
      i := i + 3;
      CONTINUE;
    ELSIF tok = 'fatima' AND nxt IN ('ezzahra', 'ezahra', 'zahra', 'zohra', 'ezzohra', 'zahraa') THEN
      mapped := array_append(mapped, 'fatimaezzahra');
      i := i + 2;
      CONTINUE;
    ELSIF tok IN ('fatimaezzahra', 'fatimaezahra', 'fatimazahra', 'fatimazohra', 'fatimaezzohra', 'fatimaezzahraa') THEN
      tok := 'fatimaezzahra';
    ELSIF tok IN ('mohammed', 'muhammad', 'muhammed', 'mouhamed', 'mouhammed', 'mhammed', 'mhamed', 'mohamad') THEN
      tok := 'mohamed';
    ELSIF tok IN ('marwa', 'maroua', 'marwaa', 'marouaa') THEN
      tok := 'maroua';
    ELSIF tok IN ('roumaysae', 'roumaysa', 'romaysae', 'romaysa', 'romaisa', 'roumaisa', 'rumaysa', 'rumaysae') THEN
      tok := 'roumaysae';
    ELSIF tok IN ('yasin', 'yassin', 'yassine', 'yasine') THEN
      tok := 'yassine';
    ELSIF tok IN ('yaser', 'yasser', 'yasir', 'yassir') THEN
      tok := 'yasser';
    ELSIF tok IN ('younes', 'youness', 'younis', 'younous') THEN
      tok := 'youness';
    ELSIF tok IN ('ziad', 'ziyad', 'zyad') THEN
      tok := 'ziyad';
    ELSIF tok IN ('jihan', 'jihane', 'jehane') THEN
      tok := 'jihane';
    ELSIF tok IN ('ismahan', 'ismahane') THEN
      tok := 'ismahane';
    ELSIF tok IN ('noha', 'nouha') THEN
      tok := 'nouha';
    ELSIF tok IN ('nohaila', 'nohayla', 'nouhaila', 'nouhayla') THEN
      tok := 'nouhaila';
    ELSIF tok IN ('omaima', 'omayma', 'oumaima', 'oumayma') THEN
      tok := 'oumaima';
    ELSIF tok IN ('isra', 'israa', 'issra', 'issraa') THEN
      tok := 'israa';
    ELSIF tok IN ('meriem', 'mariam', 'maryam', 'meryam', 'meryem', 'mariem') THEN
      tok := 'meryem';
    ELSIF tok IN ('abdalah', 'abdelah', 'abdoullah', 'abdallah', 'abdellah') THEN
      tok := 'abdellah';
    ELSIF tok IN ('ikrame', 'ikram') THEN
      tok := 'ikram';
    ELSIF tok IN ('saraa', 'sarah', 'sara') THEN
      tok := 'sara';
    ELSIF tok IN ('rida', 'reda', 'redaa') THEN
      tok := 'reda';
    ELSIF tok IN ('amin', 'amine') THEN
      tok := 'amine';
    ELSIF tok IN ('mouaad', 'moad', 'muad', 'mouad') THEN
      tok := 'mouad';
    ELSIF tok IN ('hajer', 'hajar') THEN
      tok := 'hajar';
    ELSIF tok IN ('reem', 'rime', 'rim') THEN
      tok := 'rim';
    ELSIF tok IN ('hinde', 'hind') THEN
      tok := 'hind';
    ELSIF tok IN ('eya', 'aya', 'ayaa') THEN
      tok := 'aya';
    ELSIF tok IN ('al', 'el') THEN
      tok := 'el';
    ELSIF tok IN ('abu', 'abou') THEN
      tok := 'abou';
    ELSIF tok IN ('bin', 'ben') THEN
      tok := 'ben';
    ELSIF tok IN ('bu', 'bou') THEN
      tok := 'bou';
    ELSIF tok IN ('ayit', 'ait') THEN
      tok := 'ait';
    END IF;

    mapped := array_append(mapped, tok);
    i := i + 1;
  END LOOP;

  -- Glue Moroccan surname particles (el, ben, bou, abou, ait) to the following token
  len := array_length(mapped, 1);
  FOR i IN 1..len LOOP
    tok := mapped[i];
    IF tok IN ('el', 'ben', 'bou', 'abou', 'ait') AND i < len THEN
      prefix_buf := prefix_buf || tok;
    ELSE
      glued := array_append(glued, prefix_buf || tok);
      prefix_buf := '';
    END IF;
  END LOOP;
  IF prefix_buf <> '' THEN
    glued := array_append(glued, prefix_buf);
  END IF;

  -- Sort tokens so word order does not matter
  SELECT coalesce(array_agg(t ORDER BY t), ARRAY[]::text[])
  INTO glued
  FROM unnest(glued) AS t
  WHERE t <> '';

  RETURN glued;
END;
$$;

CREATE OR REPLACE FUNCTION public.normalize_voter_name(raw_name text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT array_to_string(public.normalize_voter_tokens(raw_name), ' ');
$$;

CREATE OR REPLACE FUNCTION public.voter_token_score(input_tokens text[], cand_tokens text[])
RETURNS double precision
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE
  ni integer := coalesce(array_length(input_tokens, 1), 0);
  nc integer := coalesce(array_length(cand_tokens, 1), 0);
  input_sorted text := array_to_string(input_tokens, ' ');
  cand_sorted text := array_to_string(cand_tokens, ' ');
  used boolean[];
  i integer;
  j integer;
  best_j integer;
  best_sim double precision;
  cur_sim double precision;
  alt_sim double precision;
  in_root text;
  cand_root text;
  max_len integer;
  total_sim double precision := 0;
  min_sim double precision := 1.0;
  matched_count integer := 0;
BEGIN
  IF ni < 2 OR nc = 0 THEN
    -- Also allow a single glued compound name like "fatimaezzahramoustarhfir"
    IF ni = 1 AND length(input_tokens[1]) >= 8 THEN
      IF replace(input_sorted, ' ', '') = replace(cand_sorted, ' ', '') THEN
        RETURN 1.0;
      END IF;
      max_len := greatest(length(input_tokens[1]), length(replace(cand_sorted, ' ', '')));
      cur_sim := 1.0 - (public.poll_levenshtein(input_tokens[1], replace(cand_sorted, ' ', ''))::double precision / max_len);
      IF cur_sim >= 0.85 THEN
        RETURN cur_sim;
      END IF;
    END IF;
    RETURN 0;
  END IF;

  -- Fast exact match on normalized glued+sorted tokens
  IF input_sorted = cand_sorted THEN
    RETURN 1.0;
  END IF;

  -- Also exact match when all spaces are stripped (handles unusual splits)
  IF replace(input_sorted, ' ', '') = replace(cand_sorted, ' ', '') THEN
    RETURN 0.99;
  END IF;

  -- Check if input has way more tokens than candidate
  IF ni > nc + 1 THEN
    RETURN 0;
  END IF;

  used := array_fill(false, ARRAY[nc]);
  FOR i IN 1..ni LOOP
    best_j := 0;
    best_sim := 0;
    FOR j IN 1..nc LOOP
      IF NOT used[j] THEN
        max_len := greatest(length(input_tokens[i]), length(cand_tokens[j]));
        IF max_len > 0 THEN
          cur_sim := 1.0 - (public.poll_levenshtein(input_tokens[i], cand_tokens[j])::double precision / max_len);
          in_root := regexp_replace(input_tokens[i], '^(aitel|ait|abou|ben|bou|el)', '');
          cand_root := regexp_replace(cand_tokens[j], '^(aitel|ait|abou|ben|bou|el)', '');
          IF length(in_root) >= 4 AND in_root = cand_root THEN
            alt_sim := 0.94;
            cur_sim := greatest(cur_sim, alt_sim);
          END IF;
          IF cur_sim > best_sim THEN
            best_sim := cur_sim;
            best_j := j;
          END IF;
        END IF;
      END IF;
    END LOOP;

    -- Every input token must reasonably match a distinct candidate token
    IF best_j = 0 OR best_sim < 0.70 THEN
      RETURN 0;
    END IF;

    used[best_j] := true;
    total_sim := total_sim + best_sim;
    min_sim := least(min_sim, best_sim);
    matched_count := matched_count + 1;
  END LOOP;

  -- Require matching full name (or 2+ strong tokens for a 3+ token name)
  IF matched_count < nc AND NOT (nc >= 3 AND matched_count >= 2 AND (total_sim / matched_count) >= 0.86) THEN
    RETURN 0;
  END IF;

  IF matched_count < nc THEN
    -- Slight penalty so an exact full match always wins over a partial 2-of-3 match
    RETURN (total_sim / matched_count) * 0.94;
  END IF;

  RETURN total_sim / matched_count;
END;
$$;

-- 4) Public voter eligibility check (keeps voter list private)
CREATE OR REPLACE FUNCTION public.check_poll_voter(p_slug text, p_name text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  target public.polls;
  input_tokens text[];
  rec record;
  score double precision;
  best_score double precision := 0;
  second_score double precision := 0;
  best_id uuid;
  best_name text;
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
    RETURN jsonb_build_object('status', 'eligible', 'matched_name', trim(coalesce(p_name, '')));
  END IF;

  input_tokens := public.normalize_voter_tokens(p_name);
  IF coalesce(array_length(input_tokens, 1), 0) = 0 THEN
    RETURN jsonb_build_object('status', 'not_found', 'message', 'Please enter your full name.');
  END IF;

  IF coalesce(array_length(input_tokens, 1), 0) = 1 AND length(input_tokens[1]) < 8 THEN
    RETURN jsonb_build_object('status', 'not_found', 'message', 'Please enter both your first and last name.');
  END IF;

  FOR rec IN
    SELECT id, full_name, public.normalize_voter_tokens(full_name) AS tokens
    FROM public.poll_allowed_voters
    WHERE poll_id = target.id
  LOOP
    score := public.voter_token_score(input_tokens, rec.tokens);
    IF score > best_score THEN
      second_score := best_score;
      best_score := score;
      best_id := rec.id;
      best_name := rec.full_name;
    ELSIF score > second_score THEN
      second_score := score;
    END IF;
  END LOOP;

  IF best_id IS NULL OR best_score < 0.78 THEN
    RETURN jsonb_build_object(
      'status', 'not_found',
      'message', 'We could not find your name on the allowed voters list. Check the spelling and include your full name.'
    );
  END IF;

  IF second_score >= 0.78 AND (best_score - second_score) < 0.08 THEN
    RETURN jsonb_build_object(
      'status', 'ambiguous',
      'message', 'More than one name matches. Please enter your exact full name.'
    );
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.poll_votes
    WHERE poll_id = target.id AND allowed_voter_id = best_id
  ) INTO has_voted;

  IF has_voted THEN
    RETURN jsonb_build_object(
      'status', 'already_voted',
      'matched_name', best_name,
      'message', 'You have already voted in this poll.'
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'eligible',
    'allowed_voter_id', best_id,
    'matched_name', best_name
  );
END;
$$;

-- 5) Updated save_admin_poll (supports image_url per choice + allowed voters list)
DROP FUNCTION IF EXISTS public.save_admin_poll(uuid, text, text, text, text, boolean, jsonb);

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
    IF jsonb_typeof(coalesce(p_allowed_voters, '[]'::jsonb)) <> 'array' OR jsonb_array_length(coalesce(p_allowed_voters, '[]'::jsonb)) < 1 THEN
      RAISE EXCEPTION 'Add at least one allowed voter name when restricting voters';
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

    -- Re-inserting with existing option UUIDs preserves vote counts (option_ids is jsonb).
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

  -- Upsert allowed voters while preserving existing voter IDs (so vote links stay intact)
  IF jsonb_typeof(coalesce(p_allowed_voters, '[]'::jsonb)) = 'array' THEN
    FOR voter_val IN SELECT value FROM jsonb_array_elements(coalesce(p_allowed_voters, '[]'::jsonb)) LOOP
      voter_name := trim(coalesce(
        CASE WHEN jsonb_typeof(voter_val) = 'string' THEN voter_val #>> '{}' ELSE voter_val->>'full_name' END,
        ''
      ));
      IF length(voter_name) BETWEEN 2 AND 160 THEN
        voter_norm := public.normalize_voter_name(voter_name);
        IF voter_norm <> '' THEN
          keep_voter_norms := array_append(keep_voter_norms, voter_norm);
          INSERT INTO public.poll_allowed_voters (poll_id, full_name, normalized_name)
          VALUES (saved.id, voter_name, voter_norm)
          ON CONFLICT (poll_id, normalized_name)
          DO UPDATE SET full_name = EXCLUDED.full_name;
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

-- 6) Updated submit_public_vote (enforces allowed voter list + one-time vote per name)
DROP FUNCTION IF EXISTS public.submit_public_vote(text, uuid[], text);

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

  IF target.restrict_voters THEN
    check_res := public.check_poll_voter(target.slug, p_voter_name);
    IF check_res->>'status' = 'already_voted' THEN
      RAISE EXCEPTION 'You have already voted in this poll.';
    ELSIF check_res->>'status' <> 'eligible' THEN
      RAISE EXCEPTION '%', coalesce(check_res->>'message', 'Your name is not on the allowed voters list.');
    END IF;
    matched_voter_id := (check_res->>'allowed_voter_id')::uuid;
    matched_name := coalesce(check_res->>'matched_name', trim(p_voter_name));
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
    INSERT INTO public.poll_votes (poll_id, voter_token, option_ids, allowed_voter_id, voter_name)
    VALUES (target.id, clean_token, to_jsonb(clean_ids), matched_voter_id, matched_name)
    RETURNING id INTO vote_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'You have already voted in this poll.';
  END;

  RETURN vote_id;
END;
$$;

-- 7) Grants
REVOKE ALL ON FUNCTION public.save_admin_poll(uuid, text, text, text, text, boolean, jsonb, boolean, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_admin_poll(uuid, text, text, text, text, boolean, jsonb, boolean, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.check_poll_voter(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_poll_voter(text, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.submit_public_vote(text, uuid[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_public_vote(text, uuid[], text, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.poll_levenshtein(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.poll_levenshtein(text, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.normalize_voter_tokens(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.normalize_voter_tokens(text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.normalize_voter_name(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.normalize_voter_name(text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.voter_token_score(text[], text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.voter_token_score(text[], text[]) TO anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.poll_allowed_voters;
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END IF;
END $$;

COMMIT;
