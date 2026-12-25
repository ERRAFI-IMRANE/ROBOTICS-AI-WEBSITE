-- ONE-OFF ADMIN CORRECTION. Run the ENTIRE file in SQL Editor as postgres.
-- Latest closed session in the configured season; registration members only.
-- Keeps 20 random attendance refusals. The others become accepted with streak 2.
-- Team, manual refusals, other seasons, and delivered email history are preserved.
RESET ROLE;
BEGIN;

DO $$
DECLARE
  target_season text := '2026-2027';
  keep_refused integer := 20;
  target_session public.attendance_sessions%ROWTYPE;
  eligible_count integer;
  changed_count integer;
BEGIN
  -- Coordinate with the existing close/reopen attendance functions.
  PERFORM pg_advisory_xact_lock(hashtextextended('attendance-policy:' || target_season, 0));

  SELECT * INTO target_session
  FROM public.attendance_sessions
  WHERE season = target_season AND status = 'closed'
  ORDER BY starts_at DESC, created_at DESC, id DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No closed attendance session found for season %', target_season;
  END IF;

  -- Materialize the random draw ONCE so all updates use the same 20 people.
  CREATE TEMP TABLE rai_second_chance_draw ON COMMIT DROP AS
  SELECT applicant.id, applicant.full_name, applicant.email,
    applicant.refusal_reason AS previous_refusal_reason,
    history.record_ids[3] AS excused_record_id,
    row_number() OVER (ORDER BY random(), applicant.id) AS draw_position
  FROM public.registrations AS applicant
  JOIN public.attendance_actions AS removal
    ON removal.registration_id = applicant.id
    AND removal.session_id = target_session.id
    AND removal.participant_type = 'registration'
    AND removal.action_type = 'membership_removal'
    AND removal.streak = 3
  CROSS JOIN LATERAL (
    SELECT array_agg(recent.id ORDER BY recent.starts_at DESC, recent.created_at DESC, recent.session_id DESC) AS record_ids,
      array_agg(recent.attendance_status ORDER BY recent.starts_at DESC, recent.created_at DESC, recent.session_id DESC) AS statuses
    FROM (
      SELECT attendance.id, attendance.attendance_status,
        session_history.id AS session_id, session_history.starts_at, session_history.created_at
      FROM public.attendance_records AS attendance
      JOIN public.attendance_sessions AS session_history ON session_history.id = attendance.session_id
      WHERE attendance.registration_id = applicant.id
        AND attendance.participant_type = 'registration'
        AND session_history.season = target_season
        AND session_history.status = 'closed'
      ORDER BY session_history.starts_at DESC, session_history.created_at DESC, session_history.id DESC
      LIMIT 4
    ) AS recent
  ) AS history
  WHERE applicant.status = 'refused'
    AND applicant.registration_season = target_season
    AND applicant.refusal_reason LIKE 'Removed after 3 consecutive absences. Recorded streak: 3.%'
    AND history.statuses[1:3] = ARRAY['absent','absent','absent']::text[]
    AND coalesce(history.statuses[4], '') <> 'absent';

  SELECT count(*) INTO eligible_count FROM rai_second_chance_draw;
  IF eligible_count < keep_refused THEN
    RAISE EXCEPTION 'Only % eligible attendance refusals in session "%". Expected at least %. Nothing changed.',
      eligible_count, target_session.title, keep_refused;
  END IF;

  -- Excuse the OLDEST of the three, leaving the two latest absences in place.
  -- Never mark an absent person present or edit anyone outside this draw.
  UPDATE public.attendance_records AS attendance
  SET attendance_status = 'excused',
      note = CASE
        WHEN length(concat_ws(E'\n', nullif(attendance.note, ''),
          '[Admin second chance ' || current_date::text || '] Oldest absence excused; two consecutive absences remain.')) <= 500
        THEN concat_ws(E'\n', nullif(attendance.note, ''),
          '[Admin second chance ' || current_date::text || '] Oldest absence excused; two consecutive absences remain.')
        ELSE attendance.note -- Preserve existing notes in full if no space remains.
      END,
      marked_at = now()
  FROM rai_second_chance_draw AS draw
  WHERE draw.draw_position > keep_refused
    AND attendance.id = draw.excused_record_id
    AND attendance.registration_id = draw.id
    AND attendance.participant_type = 'registration'
    AND attendance.attendance_status = 'absent';
  GET DIAGNOSTICS changed_count = ROW_COUNT;
  IF changed_count <> eligible_count - keep_refused THEN
    RAISE EXCEPTION 'Attendance changed during this correction. Transaction cancelled; retry.';
  END IF;

  UPDATE public.registrations AS applicant
  SET status = 'accepted', refusal_reason = NULL
  FROM rai_second_chance_draw AS draw
  WHERE draw.draw_position > keep_refused AND applicant.id = draw.id
    AND applicant.status = 'refused'
    AND applicant.refusal_reason = draw.previous_refusal_reason;
  GET DIAGNOSTICS changed_count = ROW_COUNT;
  IF changed_count <> eligible_count - keep_refused THEN
    RAISE EXCEPTION 'Registration changed during this correction. Transaction cancelled; retry.';
  END IF;

  -- Retire unsent removal emails for restored members; retain sent audit rows.
  UPDATE public.attendance_actions AS action
  SET delivery_status = 'skipped',
      last_error = 'Cancelled: member restored by the admin second-chance correction.',
      processed_at = now()
  FROM rai_second_chance_draw AS draw, public.attendance_sessions AS session_history
  WHERE draw.draw_position > keep_refused
    AND action.registration_id = draw.id
    AND action.participant_type = 'registration'
    AND action.session_id = session_history.id
    AND session_history.season = target_season
    AND action.action_type IN ('membership_removal', 'group_removal')
    AND action.delivery_status IN ('pending','failed','not_configured');

  RAISE NOTICE 'Session "%": % stay refused; % restored to accepted with two consecutive absences.',
    target_session.title, keep_refused, eligible_count - keep_refused;
END;
$$;

-- Results show the exact saved draw. Refresh Registrations and Absence afterwards.
SELECT draw.id, draw.full_name, draw.email, applicant.status,
  CASE WHEN applicant.status = 'refused' THEN 'Kept refused (3 absences)'
    ELSE 'Second chance (2 consecutive absences)' END AS decision
FROM rai_second_chance_draw AS draw
JOIN public.registrations AS applicant ON applicant.id = draw.id
ORDER BY draw.draw_position;

COMMIT;
