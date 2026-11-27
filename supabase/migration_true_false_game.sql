-- Run as postgres in the Supabase SQL editor, after the attendance migrations.
-- Games use the existing Absence permission. No attendance or registration is changed.
RESET ROLE;
BEGIN;

CREATE TABLE IF NOT EXISTS public.true_false_games (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL UNIQUE REFERENCES public.attendance_sessions(id) ON DELETE CASCADE,
  public_token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL DEFAULT auth.uid()
);
CREATE TABLE IF NOT EXISTS public.true_false_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES public.true_false_games(id) ON DELETE CASCADE,
  round_number integer NOT NULL CHECK (round_number > 0),
  storyteller_record_id uuid REFERENCES public.attendance_records(id) ON DELETE SET NULL,
  storyteller_name text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','revealed')),
  answer boolean,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (game_id, round_number),
  CHECK ((status = 'revealed' AND answer IS NOT NULL) OR (status <> 'revealed' AND answer IS NULL))
);
CREATE TABLE IF NOT EXISTS public.true_false_votes (
  round_id uuid NOT NULL REFERENCES public.true_false_rounds(id) ON DELETE CASCADE,
  voter_id uuid NOT NULL,
  choice boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, voter_id)
);

ALTER TABLE public.true_false_games ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.true_false_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.true_false_votes ENABLE ROW LEVEL SECURITY;
-- Access is only through the narrowly scoped functions below, including for admins.
REVOKE ALL ON TABLE public.true_false_games, public.true_false_rounds, public.true_false_votes FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_true_false_host(p_session_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE game public.true_false_games%ROWTYPE; rounds jsonb;
BEGIN
  IF public.has_club_permission('absence') IS NOT TRUE THEN RAISE EXCEPTION 'Absence permission required'; END IF;
  SELECT * INTO game FROM public.true_false_games WHERE session_id = p_session_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(jsonb_agg(item ORDER BY round_number DESC), '[]'::jsonb) INTO rounds FROM (
    SELECT r.round_number, jsonb_build_object(
      'id',r.id,'round_number',r.round_number,'storyteller_record_id',r.storyteller_record_id,
      'storyteller_name',r.storyteller_name,'status',r.status,'answer',r.answer,
      'true_count',count(v.round_id) FILTER (WHERE v.choice),
      'false_count',count(v.round_id) FILTER (WHERE NOT v.choice),
      'total_votes',count(v.round_id)) AS item
    FROM public.true_false_rounds r LEFT JOIN public.true_false_votes v ON v.round_id = r.id
    WHERE r.game_id = game.id GROUP BY r.id
  ) history;
  RETURN jsonb_build_object('id',game.id,'session_id',game.session_id,'public_token',game.public_token,
    'status',game.status,'round',rounds->0,'history',rounds);
END;
$$;

CREATE OR REPLACE FUNCTION public.manage_true_false_game(
  p_session_id uuid, p_action text, p_record_id uuid DEFAULT NULL,
  p_answer boolean DEFAULT NULL, p_expected_round uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE game public.true_false_games%ROWTYPE; current_round public.true_false_rounds%ROWTYPE; speaker_name text;
BEGIN
  IF public.has_club_permission('absence') IS NOT TRUE THEN RAISE EXCEPTION 'Absence permission required'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('ensure','start','close','reveal','end') THEN RAISE EXCEPTION 'Unknown game action'; END IF;
  IF p_action = 'ensure' THEN
    -- Safe on refresh, retries and concurrent hosts; does not reset an existing game.
    INSERT INTO public.true_false_games(session_id) VALUES (p_session_id) ON CONFLICT (session_id) DO NOTHING;
  END IF;
  SELECT * INTO game FROM public.true_false_games WHERE session_id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Game not found. Refresh this page.'; END IF;
  SELECT * INTO current_round FROM public.true_false_rounds WHERE game_id = game.id ORDER BY round_number DESC LIMIT 1;
  IF p_action <> 'ensure' AND current_round.id IS DISTINCT FROM p_expected_round THEN
    RAISE EXCEPTION 'The round changed in another host window. Refresh before continuing.';
  END IF;

  IF p_action = 'start' THEN
    IF current_round.status IN ('open','closed') AND game.status = 'active' THEN
      RAISE EXCEPTION 'Reveal the current story before starting the next round.';
    END IF;
    SELECT CASE WHEN r.participant_type = 'team' THEN t.full_name ELSE a.full_name END INTO speaker_name
    FROM public.attendance_records r
    LEFT JOIN public.team t ON t.id = r.team_id
    LEFT JOIN public.registrations a ON a.id = r.registration_id
    WHERE r.id = p_record_id AND r.session_id = p_session_id;
    IF NOT FOUND OR nullif(trim(speaker_name),'') IS NULL THEN RAISE EXCEPTION 'Choose someone from this session roster.'; END IF;
    INSERT INTO public.true_false_rounds(game_id,round_number,storyteller_record_id,storyteller_name)
    VALUES (game.id,coalesce(current_round.round_number,0)+1,p_record_id,speaker_name);
    UPDATE public.true_false_games SET status = 'active' WHERE id = game.id;
  ELSIF p_action = 'close' THEN
    IF game.status <> 'active' OR current_round.status IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'Voting is no longer open.'; END IF;
    UPDATE public.true_false_rounds SET status = 'closed',closed_at = now() WHERE id = current_round.id;
  ELSIF p_action = 'reveal' THEN
    IF game.status <> 'active' OR current_round.status IS DISTINCT FROM 'closed' OR p_answer IS NULL THEN
      RAISE EXCEPTION 'Close voting before revealing True or False.';
    END IF;
    UPDATE public.true_false_rounds SET status = 'revealed',answer = p_answer WHERE id = current_round.id;
  ELSIF p_action = 'end' THEN
    UPDATE public.true_false_rounds SET status = 'closed',closed_at = now() WHERE id = current_round.id AND status = 'open';
    UPDATE public.true_false_games SET status = 'ended' WHERE id = game.id;
  END IF;
  RETURN public.get_true_false_host(p_session_id);
END;
$$;

-- A shared link exposes only the current speaker and game state, never the roster,
-- contact details, attendance notes, voter identities or unrevealed answer.
CREATE OR REPLACE FUNCTION public.get_true_false_public(p_token uuid, p_voter_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE game public.true_false_games%ROWTYPE; current_round public.true_false_rounds%ROWTYPE;
  title text; totals jsonb; own_choice boolean;
BEGIN
  SELECT * INTO game FROM public.true_false_games WHERE public_token = p_token;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT s.title INTO title FROM public.attendance_sessions s WHERE s.id = game.session_id;
  SELECT * INTO current_round FROM public.true_false_rounds WHERE game_id = game.id ORDER BY round_number DESC LIMIT 1;
  IF current_round.id IS NOT NULL THEN
    SELECT choice INTO own_choice FROM public.true_false_votes WHERE round_id = current_round.id AND voter_id = p_voter_id;
    SELECT jsonb_build_object('total_votes',count(*),
      'true_count',CASE WHEN current_round.status <> 'open' THEN count(*) FILTER (WHERE choice) ELSE NULL END,
      'false_count',CASE WHEN current_round.status <> 'open' THEN count(*) FILTER (WHERE NOT choice) ELSE NULL END)
    INTO totals FROM public.true_false_votes WHERE round_id = current_round.id;
  END IF;
  RETURN jsonb_build_object('session_title',title,'status',game.status,
    'round',CASE WHEN current_round.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id',current_round.id,'round_number',current_round.round_number,'storyteller_name',current_round.storyteller_name,
      'status',current_round.status,'answer',CASE WHEN current_round.status = 'revealed' THEN current_round.answer ELSE NULL END,
      'my_vote',own_choice) || totals END);
END;
$$;

CREATE OR REPLACE FUNCTION public.vote_true_false(p_token uuid,p_round_id uuid,p_voter_id uuid,p_choice boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE game public.true_false_games%ROWTYPE; current_round public.true_false_rounds%ROWTYPE;
BEGIN
  -- Same lock as host actions: a vote either commits before closing or is rejected.
  SELECT * INTO game FROM public.true_false_games WHERE public_token = p_token FOR UPDATE;
  IF NOT FOUND OR game.status <> 'active' THEN RAISE EXCEPTION 'This game is not accepting votes.'; END IF;
  SELECT * INTO current_round FROM public.true_false_rounds WHERE game_id = game.id ORDER BY round_number DESC LIMIT 1;
  IF current_round.id IS DISTINCT FROM p_round_id OR current_round.status IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'Voting closed or a new round started. Refresh to continue.';
  END IF;
  IF p_voter_id IS NULL OR p_choice IS NULL THEN RAISE EXCEPTION 'A voter and a True or False choice are required.'; END IF;
  INSERT INTO public.true_false_votes(round_id,voter_id,choice) VALUES (current_round.id,p_voter_id,p_choice)
  ON CONFLICT (round_id,voter_id) DO UPDATE SET choice = EXCLUDED.choice,updated_at = now();
  RETURN public.get_true_false_public(p_token,p_voter_id);
END;
$$;

REVOKE ALL ON FUNCTION public.get_true_false_host(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.manage_true_false_game(uuid,text,uuid,boolean,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_true_false_public(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.vote_true_false(uuid,uuid,uuid,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_true_false_host(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.manage_true_false_game(uuid,text,uuid,boolean,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_true_false_public(uuid,uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vote_true_false(uuid,uuid,uuid,boolean) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
