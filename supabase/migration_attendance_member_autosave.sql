-- Run after the existing attendance email/roster and member-policy migrations.
-- Does not reopen public registration or grant public status-changing access.
RESET ROLE;
BEGIN;

CREATE OR REPLACE FUNCTION public.mark_attendance_record(
  p_session_id uuid, p_record_id uuid, p_attendance_status text DEFAULT NULL,
  p_note text DEFAULT NULL, p_update_note boolean DEFAULT false
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE saved public.attendance_records%ROWTYPE;
BEGIN
  IF NOT public.has_club_permission('absence') THEN RAISE EXCEPTION 'Absence permission required'; END IF;
  PERFORM id FROM public.attendance_sessions WHERE id = p_session_id AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This attendance session is no longer open'; END IF;
  IF p_attendance_status IS NULL AND NOT coalesce(p_update_note, false) THEN RAISE EXCEPTION 'No attendance change supplied'; END IF;
  IF p_attendance_status IS NOT NULL AND p_attendance_status NOT IN ('unmarked','present','absent','late','excused') THEN
    RAISE EXCEPTION 'Invalid attendance status';
  END IF;
  IF coalesce(p_update_note, false) AND length(coalesce(p_note, '')) > 500 THEN RAISE EXCEPTION 'Note is too long'; END IF;

  UPDATE public.attendance_records
  SET attendance_status = coalesce(p_attendance_status, attendance_status),
      note = CASE WHEN coalesce(p_update_note, false) THEN nullif(trim(p_note), '') ELSE note END,
      marked_by = auth.uid(), marked_at = now()
  WHERE id = p_record_id AND session_id = p_session_id
  RETURNING * INTO saved;
  IF NOT FOUND THEN RAISE EXCEPTION 'Participant not found in this session'; END IF;
  -- This only saves a mark. It never closes the session or processes absence rules.
  RETURN jsonb_build_object('id', saved.id, 'session_id', saved.session_id,
    'attendance_status', saved.attendance_status, 'note', saved.note, 'marked_at', saved.marked_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.add_attendance_member(p_session_id uuid, p_profile jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target_session public.attendance_sessions%ROWTYPE;
  applicant public.registrations%ROWTYPE;
  attendance_row public.attendance_records%ROWTYPE;
  member_name text := trim(coalesce(p_profile->>'full_name', ''));
  member_email text := lower(trim(coalesce(p_profile->>'email', '')));
  member_phone text := trim(coalesce(p_profile->>'phone', ''));
  study_year integer;
  existing_count integer;
  was_created boolean := false;
BEGIN
  IF NOT public.has_club_permission('absence') THEN RAISE EXCEPTION 'Absence permission required'; END IF;
  IF jsonb_typeof(p_profile) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Member details are required'; END IF;
  SELECT * INTO target_session FROM public.attendance_sessions WHERE id = p_session_id AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose an open attendance session'; END IF;
  IF length(member_name) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Enter the full name (up to 120 characters)'; END IF;
  IF length(member_email) > 254 OR member_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN RAISE EXCEPTION 'Enter a valid email'; END IF;
  IF member_phone !~ '^[+0-9[:space:]().-]+$'
    OR length(regexp_replace(member_phone, '[^0-9]', '', 'g')) NOT BETWEEN 8 AND 15 THEN RAISE EXCEPTION 'Enter a valid phone number'; END IF;
  IF length(trim(coalesce(p_profile->>'department', ''))) NOT BETWEEN 1 AND 120
    OR length(trim(coalesce(p_profile->>'filiere', ''))) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'Department and filiere are required'; END IF;
  IF coalesce(p_profile->>'years_of_study', '') !~ '^[1-5]$' THEN RAISE EXCEPTION 'Choose a study year from 1 to 5'; END IF;
  study_year := (p_profile->>'years_of_study')::integer;
  IF length(coalesce(p_profile->>'message', '')) > 2000 THEN RAISE EXCEPTION 'Message is too long'; END IF;

  -- A Team identity must stay on the warning-only Team path, not be duplicated as a member.
  IF EXISTS (
    SELECT 1 FROM public.team AS member JOIN public.team_seasons AS assignment ON assignment.team_id = member.id
    WHERE public.attendance_season_key(assignment.season) = public.attendance_season_key(target_session.season)
      AND lower(regexp_replace(trim(member.full_name), '\s+', ' ', 'g')) = lower(regexp_replace(member_name, '\s+', ' ', 'g'))
  ) THEN RAISE EXCEPTION 'This person has a Team profile for this season. Use Load Team; exempt Team roles are not added.'; END IF;

  -- Serialize repeated/concurrent admin submissions, including from other sessions.
  PERFORM pg_advisory_xact_lock(hashtextextended('attendance-member:' || target_session.season || ':' || member_email, 0));
  SELECT count(*) INTO existing_count FROM public.registrations
  WHERE lower(trim(email)) = member_email AND registration_season = target_session.season;
  IF existing_count > 1 THEN RAISE EXCEPTION 'Multiple registrations already use this email in this season. Resolve them in Registrations first.'; END IF;
  SELECT * INTO applicant FROM public.registrations
  WHERE lower(trim(email)) = member_email AND registration_season = target_session.season FOR UPDATE;
  IF FOUND THEN
    IF applicant.status <> 'accepted' THEN RAISE EXCEPTION 'An application with this email already exists. Review that registration instead of creating a duplicate.'; END IF;
    IF EXISTS (
      SELECT 1 FROM public.team AS member JOIN public.team_seasons AS assignment ON assignment.team_id = member.id
      WHERE public.attendance_season_key(assignment.season) = public.attendance_season_key(target_session.season)
        AND lower(regexp_replace(trim(member.full_name), '\s+', ' ', 'g')) = lower(regexp_replace(trim(applicant.full_name), '\s+', ' ', 'g'))
    ) THEN RAISE EXCEPTION 'This accepted registration belongs to a Team profile. Use Load Team instead.'; END IF;
  ELSE
    INSERT INTO public.registrations(full_name,email,phone,department,filiere,years_of_study,message,
      registration_season,status,refusal_reason,interview_completed,interviewed_at,interesting)
    VALUES (member_name,member_email,member_phone,trim(p_profile->>'department'),trim(p_profile->>'filiere'),study_year,
      nullif(trim(p_profile->>'message'),''),target_session.season,'accepted',NULL,false,NULL,false)
    RETURNING * INTO applicant;
    was_created := true;
  END IF;

  INSERT INTO public.attendance_records(session_id,participant_type,registration_id)
  VALUES (target_session.id,'registration',applicant.id) ON CONFLICT DO NOTHING;
  SELECT * INTO attendance_row FROM public.attendance_records
  WHERE session_id = target_session.id AND participant_type = 'registration' AND registration_id = applicant.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'The member could not be added to the session roster'; END IF;
  -- Existing marks survive a repeated submission. New members start unmarked.
  RETURN jsonb_build_object('registration_id', applicant.id, 'session_id', target_session.id,
    'record_id', attendance_row.id, 'status', applicant.status, 'created', was_created);
END;
$$;

REVOKE ALL ON FUNCTION public.mark_attendance_record(uuid,uuid,text,text,boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.add_attendance_member(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_attendance_record(uuid,uuid,text,text,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_attendance_member(uuid,jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
