import { validateRegistration } from "./registration.js";
import { withRequestTimeout } from "./requestTimeout.js";

function unwrapRpc(result, fallback) {
  if (result.error) throw new Error(result.error.message || fallback);
  return result.data;
}

export async function loadAttendanceWorkspace(client) {
  const [sessionsResult, recordsResult, actionsResult, seasonsResult, recipientsResult] = await Promise.all([
    client.from("attendance_sessions").select("*").order("starts_at", { ascending: false }),
    client.from("attendance_records").select("session_id,attendance_status"),
    client.from("attendance_actions").select("id,session_id,participant_type,registration_id,team_id,action_type,delivery_status,streak,created_at").order("created_at", { ascending: false }),
    client.rpc("list_attendance_seasons"),
    client.from("attendance_notification_recipients").select("id,email,label,is_active,created_at,updated_at").order("created_at", { ascending: true }),
  ]);
  if (sessionsResult.error) throw sessionsResult.error;
  if (recordsResult.error) throw recordsResult.error;
  if (actionsResult.error) throw actionsResult.error;
  if (seasonsResult.error) throw seasonsResult.error;
  if (recipientsResult.error) throw recipientsResult.error;

  const recordsBySession = (recordsResult.data || []).reduce((map, row) => {
    const summary = map.get(row.session_id) || { total: 0, unmarked: 0, present: 0, absent: 0, late: 0, excused: 0 };
    summary.total += 1;
    summary[row.attendance_status] = (summary[row.attendance_status] || 0) + 1;
    map.set(row.session_id, summary);
    return map;
  }, new Map());

  const actionsBySession = (actionsResult.data || []).reduce((map, row) => {
    const list = map.get(row.session_id) || [];
    list.push(row);
    map.set(row.session_id, list);
    return map;
  }, new Map());

  return {
    sessions: (sessionsResult.data || []).map((session) => ({
      ...session,
      attendance: recordsBySession.get(session.id) || { total: 0, unmarked: 0, present: 0, absent: 0, late: 0, excused: 0 },
      action_count: actionsBySession.get(session.id)?.length || 0,
    })),
    actions: actionsResult.data || [],
    seasons: Array.isArray(seasonsResult.data) ? seasonsResult.data : [],
    recipients: recipientsResult.data || [],
  };
}

export async function saveAttendanceNotificationRecipient(client, recipient) {
  return unwrapRpc(await client.rpc("save_attendance_notification_recipient", {
    p_id: recipient.id || null,
    p_email: recipient.email,
    p_label: recipient.label || null,
    p_is_active: recipient.isActive !== false,
  }), "Could not save this notification recipient.");
}

export async function deleteAttendanceNotificationRecipient(client, recipientId) {
  return unwrapRpc(await client.rpc("delete_attendance_notification_recipient", {
    p_id: recipientId,
  }), "Could not delete this notification recipient.");
}

export async function loadAttendanceSession(client, sessionId) {
  return unwrapRpc(await client.rpc("get_attendance_session", { p_session_id: sessionId }), "Could not load this attendance session.");
}

export async function loadTeamIntoAttendance(client, sessionId, season) {
  return unwrapRpc(await client.rpc("load_attendance_team_roster", {
    p_session_id: sessionId,
    p_team_season: season,
  }), "Could not load the Team roster.");
}

export async function loadAttendanceTeamSeasons(client) {
  const result = await client.rpc("list_attendance_team_seasons");
  if (result.error?.code === "PGRST202") {
    throw new Error("Team loading needs the latest attendance roster migration. Run migration_attendance_roster_overview.sql in Supabase, then refresh.");
  }
  return unwrapRpc(result, "Could not load Team seasons.");
}

export function summarizeAttendance(workspace) {
  const saved = workspace.sessions.filter((session) => session.status === "closed");
  const total = saved.reduce((sum, session) => sum + session.attendance.total, 0);
  const present = saved.reduce((sum, session) => sum + session.attendance.present, 0);
  const notified = new Set(workspace.actions
    .filter((action) => action.delivery_status === "sent" && action.action_type !== "group_removal")
    .map((action) => `${action.participant_type}:${action.registration_id ?? action.team_id}`));
  const refused = new Set(workspace.actions
    .filter((action) => action.action_type === "membership_removal" && saved.some((session) => session.id === action.session_id))
    .map((action) => action.registration_id));
  return { sessions: workspace.sessions.length, live: workspace.sessions.length - saved.length,
    attendance: total ? Math.round(present / total * 100) : null,
    notified: notified.size, refused: refused.size };
}

export async function createAttendanceSession(client, draft) {
  return unwrapRpc(await client.rpc("create_attendance_session", {
    p_title: draft.title,
    p_session_type: draft.sessionType,
    p_season: draft.season,
    p_starts_at: new Date(draft.startsAt).toISOString(),
    p_notes: draft.notes || null,
  }), "Could not create the attendance session.");
}

export async function updateAttendanceSession(client, sessionId, draft) {
  return unwrapRpc(await client.rpc("update_attendance_session", {
    p_session_id: sessionId,
    p_title: draft.title,
    p_session_type: draft.sessionType,
    p_starts_at: new Date(draft.startsAt).toISOString(),
    p_notes: draft.notes || null,
  }), "Could not update the attendance session.");
}

export async function reopenAttendanceSession(client, sessionId) {
  return unwrapRpc(await client.rpc("reopen_attendance_session", {
    p_session_id: sessionId,
  }), "Could not reopen the attendance session.");
}

export async function deleteAttendanceSession(client, sessionId) {
  const result = unwrapRpc(await client.rpc("delete_attendance_session", {
    p_session_id: sessionId,
  }), "Could not delete the attendance session.");
  if (!result?.deleted || String(result.session_id) !== String(sessionId)) {
    throw new Error("The attendance session was not deleted. Refresh and try again.");
  }
  return result;
}

export async function saveAttendance(client, sessionId, records) {
  return unwrapRpc(await client.rpc("mark_attendance_records", {
    p_session_id: sessionId,
    p_records: records.map((record) => ({
      record_id: record.id,
      attendance_status: record.attendance_status,
      note: record.note || null,
    })),
  }), "Could not save attendance.");
}

export async function saveAttendanceRecord(client, sessionId, recordId, patch) {
  const updateNote = Object.hasOwn(patch, "note");
  const result = await withRequestTimeout(client.rpc("mark_attendance_record", {
    p_session_id: sessionId,
    p_record_id: recordId,
    p_attendance_status: patch.attendance_status ?? null,
    p_note: updateNote ? patch.note || null : null,
    p_update_note: updateNote,
  }), "Saving this participant");
  if (result.error?.code === "PGRST202") {
    throw new Error("Immediate attendance saving needs migration_attendance_member_autosave.sql. Run it in Supabase, then retry.");
  }
  const saved = unwrapRpc(result, "Could not save this participant.");
  if (String(saved?.id) !== String(recordId) || String(saved?.session_id) !== String(sessionId)
      || (patch.attendance_status !== undefined && saved.attendance_status !== patch.attendance_status)
      || (updateNote && (saved.note || "") !== (patch.note || "").trim())) {
    throw new Error("The attendance change was not confirmed. Refresh before retrying.");
  }
  return saved;
}

// Serialize writes to the same participant, while allowing different people to
// save independently. Only the changed fields are sent, never a roster snapshot.
export function createAttendanceWriter(client) {
  const pending = new Map();
  return {
    hasPending: () => pending.size > 0,
    save(sessionId, recordId, patch) {
      const key = `${sessionId}:${recordId}`;
      const previous = pending.get(key) || Promise.resolve();
      const task = previous.catch(() => {}).then(() => saveAttendanceRecord(client, sessionId, recordId, patch));
      pending.set(key, task);
      const clear = () => { if (pending.get(key) === task) pending.delete(key); };
      void task.then(clear, clear);
      return task;
    },
    async flush() {
      const results = await Promise.allSettled([...pending.values()]);
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    },
  };
}

export async function addAttendanceMember(client, sessionId, draft) {
  if (Object.keys(validateRegistration(draft)).length) throw new Error("Check the member's contact and study details.");
  const result = await withRequestTimeout(client.rpc("add_attendance_member", {
    p_session_id: sessionId,
    p_profile: {
      full_name: draft.full_name.trim(), email: draft.email.trim().toLowerCase(), phone: draft.phone.trim(),
      department: draft.department, filiere: draft.filiere, years_of_study: Number(draft.years_of_study),
      message: draft.message.trim() || null,
    },
  }), "Adding this member");
  if (result.error?.code === "PGRST202") {
    throw new Error("Adding a member needs migration_attendance_member_autosave.sql. Run it in Supabase, then retry.");
  }
  const saved = unwrapRpc(result, "The member could not be added.");
  if (!saved?.registration_id || !saved?.record_id || saved.status !== "accepted" || String(saved.session_id) !== String(sessionId)) {
    throw new Error("Adding the member was not confirmed. Refresh the session before retrying.");
  }
  return saved;
}

async function adminAccessToken(client) {
  const { data, error } = await client.auth.getSession();
  const token = data?.session?.access_token;
  if (error || !token) throw new Error("Your admin session expired. Sign in again.");
  return token;
}

export async function processAttendanceAction(client, payload) {
  const token = await adminAccessToken(client);
  const response = await fetch("/api/attendance/actions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.success) throw new Error(body.error || "The attendance action could not be completed.");
  return body.data;
}

export function closeAttendanceSession(client, sessionId) {
  return processAttendanceAction(client, { mode: "close", sessionId });
}

export function retryAttendanceDelivery(client, actionId) {
  return processAttendanceAction(client, { mode: "retry", actionId });
}
