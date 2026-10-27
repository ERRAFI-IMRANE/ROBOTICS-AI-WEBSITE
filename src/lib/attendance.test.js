import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addAttendanceMember, createAttendanceWriter, loadAttendanceSession, saveAttendanceRecord, summarizeAttendance, loadAttendanceTeamSeasons, loadTeamIntoAttendance } from "./attendance.js";

test("overview counts people once and computes attendance only from saved sessions", () => {
  const result = summarizeAttendance({
    sessions: [
      { id: "saved", status: "closed", attendance: { total: 4, present: 3 } },
      { id: "live", status: "open", attendance: { total: 20, present: 1 } },
    ],
    actions: [
      { session_id: "saved", participant_type: "registration", registration_id: 1, action_type: "warning_message", delivery_status: "sent" },
      { session_id: "saved", participant_type: "registration", registration_id: 1, action_type: "warning_message", delivery_status: "sent" },
      { session_id: "saved", participant_type: "team", team_id: 1, action_type: "team_warning", delivery_status: "sent" },
      { session_id: "saved", participant_type: "registration", registration_id: 2, action_type: "membership_removal", delivery_status: "failed" },
      { session_id: "live", participant_type: "registration", registration_id: 3, action_type: "membership_removal", delivery_status: "completed" },
    ],
  });
  assert.deepEqual(result, { sessions: 2, live: 1, attendance: 75, notified: 2, refused: 1 });
  assert.equal(summarizeAttendance({ sessions: [], actions: [] }).attendance, null);
});

test("Team setup failures remain actionable instead of reporting an empty roster", async () => {
  await assert.rejects(() => loadAttendanceTeamSeasons({
    rpc: async () => ({ error: { code: "PGRST202" } }),
  }), /migration_attendance_roster_overview.sql/);
  await assert.rejects(() => loadTeamIntoAttendance({
    rpc: async () => ({ error: { message: "No eligible Team profiles exist" } }),
  }, "session", "2025-2026"), /No eligible Team/);
});

function persistentRosterClient() {
  const records = new Map(["one", "two"].map((id) => [id, { id, session_id: "open-session", attendance_status: "unmarked", note: null }]));
  const calls = [];
  return { records, calls, async rpc(name, args) {
    calls.push({ name, args });
    if (name === "get_attendance_session") return { data: { session: { id: "open-session", status: "open" }, records: structuredClone([...records.values()]) }, error: null };
    assert.equal(name, "mark_attendance_record");
    const previous = records.get(args.p_record_id);
    if (!previous || args.p_session_id !== previous.session_id) return { error: { message: "Participant not found in this session" } };
    const saved = { ...previous, attendance_status: args.p_attendance_status ?? previous.attendance_status,
      note: args.p_update_note ? args.p_note?.trim() || null : previous.note };
    records.set(saved.id, saved);
    return { data: saved, error: null };
  } };
}

test("a single presence mark survives reload without saving or closing the session", async () => {
  const client = persistentRosterClient();
  await saveAttendanceRecord(client, "open-session", "one", { attendance_status: "present" });
  const refreshed = await loadAttendanceSession(client, "open-session");
  assert.equal(refreshed.session.status, "open");
  assert.equal(refreshed.records[0].attendance_status, "present");
  assert.equal(refreshed.records[1].attendance_status, "unmarked");
  assert.deepEqual(client.calls.map((call) => call.name), ["mark_attendance_record", "get_attendance_session"]);
  assert.equal(client.calls[0].args.p_update_note, false);
});

test("unmarking and note changes persist independently and do not overwrite another person's status", async () => {
  const client = persistentRosterClient();
  await saveAttendanceRecord(client, "open-session", "one", { attendance_status: "present" });
  await saveAttendanceRecord(client, "open-session", "one", { note: "  Arrived early  " });
  assert.equal(client.records.get("one").attendance_status, "present");
  assert.equal(client.records.get("one").note, "Arrived early");
  await saveAttendanceRecord(client, "open-session", "one", { attendance_status: "unmarked" });
  assert.equal(client.records.get("one").note, "Arrived early");
  assert.equal(client.records.get("two").attendance_status, "unmarked");
});

test("only confirmed writes can report Saved and failures remain actionable", async () => {
  for (const data of [null, { id: "wrong", session_id: "open-session", attendance_status: "present" },
    { id: "one", session_id: "closed-session", attendance_status: "present" },
    { id: "one", session_id: "open-session", attendance_status: "unmarked" }]) {
    await assert.rejects(saveAttendanceRecord({ rpc: async () => ({ data }) }, "open-session", "one", { attendance_status: "present" }), /not confirmed/);
  }
  await assert.rejects(saveAttendanceRecord({ rpc: async () => ({ error: { code: "PGRST202" } }) }, "open-session", "one", { attendance_status: "present" }), /migration_attendance_member_autosave.sql/);
  await assert.rejects(saveAttendanceRecord({ rpc: async () => ({ error: { message: "Session is no longer open" } }) }, "open-session", "one", { attendance_status: "present" }), /no longer open/);
});

test("queued changes to one person save in order while other people save independently", async () => {
  const client = persistentRosterClient();
  const originalRpc = client.rpc.bind(client);
  let release;
  const firstWrite = new Promise((resolve) => { release = resolve; });
  let blocked = false;
  client.rpc = async (name, args) => {
    if (args.p_record_id === "one" && !blocked) { blocked = true; await firstWrite; }
    return originalRpc(name, args);
  };
  const writer = createAttendanceWriter(client);
  const present = writer.save("open-session", "one", { attendance_status: "present" });
  const unmark = writer.save("open-session", "one", { attendance_status: "unmarked" });
  await writer.save("open-session", "two", { attendance_status: "present" });
  assert.equal(writer.hasPending(), true);
  assert.equal(client.records.get("two").attendance_status, "present");
  assert.equal(client.calls.filter((call) => call.args.p_record_id === "one").length, 0);
  release();
  await Promise.all([present, unmark]);
  await writer.flush();
  assert.equal(writer.hasPending(), false);
  assert.deepEqual(client.calls.filter((call) => call.args.p_record_id === "one").map((call) => call.args.p_attendance_status), ["present", "unmarked"]);
  assert.equal(client.records.get("one").attendance_status, "unmarked");
});

test("a failed save does not poison a later retry", async () => {
  const client = persistentRosterClient();
  const originalRpc = client.rpc.bind(client);
  let fail = true;
  client.rpc = async (name, args) => {
    if (fail) { fail = false; return { error: { message: "Connection failed" } }; }
    return originalRpc(name, args);
  };
  const writer = createAttendanceWriter(client);
  await assert.rejects(writer.save("open-session", "one", { attendance_status: "present" }), /Connection failed/);
  await writer.save("open-session", "one", { attendance_status: "present" });
  assert.equal(client.records.get("one").attendance_status, "present");
});

const memberDraft = { full_name: "New Member", email: " STUDENT@example.com ", phone: "+212 600 000 000",
  department: "Informatique", filiere: "Génie Informatique", years_of_study: "2", message: "" };

test("admin member creation uses the absence RPC without checking or reopening public intake", async () => {
  const calls = [];
  const client = { from() { throw new Error("Never use the public registration path"); }, async rpc(name, args) {
    calls.push({ name, args });
    return { data: { registration_id: 12, record_id: "record-12", session_id: "open-session", status: "accepted", created: true } };
  } };
  const result = await addAttendanceMember(client, "open-session", memberDraft);
  assert.equal(result.status, "accepted");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "add_attendance_member");
  assert.equal(calls[0].args.p_profile.email, "student@example.com");
  assert.equal(calls[0].args.p_profile.years_of_study, 2);
  assert.equal(calls[0].args.p_profile.status, undefined);
  assert.equal(calls[0].args.p_profile.registration_season, undefined);
});

test("invalid enrollment and missing permissions cannot masquerade as a saved member", async () => {
  let called = false;
  await assert.rejects(addAttendanceMember({ rpc() { called = true; } }, "open-session", { ...memberDraft, email: "bad" }), /contact and study/);
  assert.equal(called, false);
  await assert.rejects(addAttendanceMember({ rpc: async () => ({ error: { message: "Absence permission required" } }) }, "open-session", memberDraft), /permission required/);
  await assert.rejects(addAttendanceMember({ rpc: async () => ({ data: { registration_id: 12, record_id: "record-12", session_id: "open-session", status: "pending" } }) }, "open-session", memberDraft), /not confirmed/);
});

test("migration protects admin enrollment, reuses accepted members and never weakens public registration", () => {
  const sql = readFileSync(new URL("../../supabase/migration_attendance_member_autosave.sql", import.meta.url), "utf8");
  assert.match(sql, /has_club_permission\('absence'\)/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.add_attendance_member\(uuid,jsonb\) FROM PUBLIC, anon/);
  assert.match(sql, /status = 'open' FOR UPDATE/);
  assert.match(sql, /target_session.season,'accepted',NULL,false,NULL,false/);
  assert.match(sql, /IF applicant.status <> 'accepted' THEN RAISE EXCEPTION/);
  assert.match(sql, /lower\(trim\(email\)\) = member_email AND registration_season = target_session.season/);
  assert.match(sql, /ON CONFLICT DO NOTHING/);
  assert.match(sql, /attendance_season_key\(assignment.season\)/);
  assert.doesNotMatch(sql, /CREATE POLICY|UPDATE public\.registration_settings|INSERT INTO public\.(team|members)\b/);
  const mark = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.mark_attendance_record"), sql.indexOf("CREATE OR REPLACE FUNCTION public.add_attendance_member"));
  assert.match(mark, /WHERE id = p_record_id AND session_id = p_session_id/);
  assert.doesNotMatch(mark, /close_attendance_session|INSERT INTO public\.attendance_actions|UPDATE public\.registrations/);
});

test("the session UI saves per person and shows Saving/Saved/Retry instead of relying on draft commit", () => {
  const source = readFileSync(new URL("../components/Admin/AdminAbsence.jsx", import.meta.url), "utf8");
  assert.match(source, /writer.current.save\(sessionId, recordId, patch\)/);
  assert.match(source, /Saving…/);
  assert.match(source, /✓ Saved/);
  assert.match(source, /Retry save/);
  assert.match(source, /beforeunload/);
  assert.match(source, /sessionStorage.setItem\("rai_attendance_session", selectedId\)/);
  assert.doesNotMatch(source, /saveAttendance\(supabase/);
  assert.match(source, /AdminAttendanceMemberForm/);
  const dashboard = readFileSync(new URL("../components/Admin/AdminDashboard.jsx", import.meta.url), "utf8");
  assert.match(dashboard, /sessionStorage.getItem\("rai-admin-absence-active"\)/);
  assert.match(dashboard, /sessionStorage.setItem\("rai-admin-absence-active", "true"\)/);
  assert.match(dashboard, /!hasAdminPermission\(adminUser, activeTab\)/);
});
