import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { normalizePublishedSeasons, normalizeSeason, shortSeason, saveClubSettings, decideRegistration } from "./clubSettings.js";
import { deleteEvent, eventPayload, eventView, formatDateForDatabase, formatDateForInput, parseEventDate, safeEventUrl, saveEvent, sortEventsNewestFirst } from "./adminEvents.js";
import { saveStaff, deleteStaff } from "./adminStaff.js";
import { readRegistrationSettings } from "./registration.js";
import { loadAdminOverview } from "./adminOverview.js";
import { withRequestTimeout } from "./requestTimeout.js";
import { latestAdminNotifications, searchAdminSections } from "./adminHeader.js";
import { adminLoginActivity } from "./adminLoginActivity.js";
import { formSlug, newFormField, validateFormDraft, validatePublicAnswers } from "./dynamicForms.js";
import { publicTeamSeasons, teamMembersForSeason } from "./publicTeam.js";
import { ADMIN_PERMISSION_OPTIONS, getAdminPermissions, hasAdminPermission, isRootAdmin } from "./adminPermissions.js";
import { normalizeClubWearWorkspace } from "./clubWear.js";
import { createAdminUser, deleteAdminUser, initialTeamPassword, teamAdminCredentials, updateAdminUser } from "./adminUsers.js";
import { assertManageableAccount, normalizePermissions, permissionIds } from "../../supabase/functions/admin-users/policy.js";
import {
  TEAM_POSTS,
  TEAM_SEASONS,
  createTeamAssignment,
  normalizeTeamRole,
} from "../constants/teamPosts.js";
import { ALBUM_PHOTOS, pickRandomAlbumPhotos } from "../data/albumPhotos.js";
import { ALBUM_IMAGE_PATTERN } from "../../scripts/generateAlbumManifest.js";
import {
  canReviewRegistration,
  completeRegistrationReview,
  interviewAnswersFromRegistration,
  saveRegistrationInterview,
  setRegistrationInteresting,
  validateInterviewAnswers,
} from "./registrationInterview.js";
import {
  applicationsTimeline,
  completedInterviewRegistrations,
  countLabels,
  eventsByYear,
  genderDistribution,
  interestingCandidateCount,
  interviewAnswerDistribution,
  registrationDecisionStats,
  teamCellForPost,
  teamStructure,
} from "./adminAnalytics.js";

const form = { title: " Robotics day ", date: "2026-06-13", image_url: "https://media.example.com/EVENTS/event.webp", link: "https://example.com/event" };

test("dynamic forms normalize public URLs and validate configurable questions", () => {
  assert.equal(formSlug("  AI Workshop 2026! "), "ai-workshop-2026");
  const draft = validateFormDraft(
    { title: " Survey ", slug: "survey", status: "draft" },
    [{ id: "field-1", field_type: "radio", label: " Track ", required: true, options: ["AI", "AI", " Robotics "] }],
  );
  assert.equal(draft.form.title, "Survey");
  assert.deepEqual(draft.fields[0].options, ["AI", "Robotics"]);
  assert.throws(() => validateFormDraft({ title: "Test", slug: "test" }, []), /at least one question/);
  assert.throws(() => validateFormDraft({ title: "Test", slug: "test" }, [{ field_type: "select", label: "Choice", options: [] }]), /Add an option/);
  assert.deepEqual(validatePublicAnswers([
    { id: "name", required: true, field_type: "short_text" },
    { id: "email", required: false, field_type: "email" },
  ], { name: "", email: "not-an-email" }), { name: "This question is required.", email: "Enter a valid email address." });
});

test("new form questions always receive a valid stable field type", () => {
  assert.equal(newFormField("email").field_type, "email");
  assert.equal(newFormField("").field_type, "short_text");
  assert.equal(newFormField("unsupported").field_type, "short_text");
  assert.deepEqual(newFormField("checkboxes").options, ["Option 1"]);
});

test("dynamic form migration keeps responses private and validates public submissions through RPC", () => {
  const migration = readFileSync(new URL("../../supabase/migration_dynamic_forms.sql", import.meta.url), "utf8");
  const app = readFileSync(new URL("../App.jsx", import.meta.url), "utf8");
  const permissions = readFileSync(new URL("../../supabase/functions/admin-users/policy.js", import.meta.url), "utf8");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.forms/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.form_fields/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.form_submissions/);
  assert.match(migration, /dynamic_forms_public_read[\s\S]*TO anon USING \(status = 'published'\)/);
  assert.match(migration, /dynamic_forms_authenticated_read[\s\S]*status = 'published' OR public\.has_club_permission\('forms'\)/);
  assert.match(migration, /REVOKE SELECT, INSERT, UPDATE, DELETE ON public\.form_submissions FROM anon/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.submit_public_form/);
  assert.match(migration, /unknown field/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.submit_public_form/);
  assert.match(app, /\^\\\/forms\\\/\(\[a-z0-9-\]\+\)/);
  assert.match(app, /<DynamicFormPage/);
  assert.match(permissions, /"registrations", "forms", "absence", "social_media"/);
});

test("admin login activity ranks real last sign-ins and handles accounts that never signed in", () => {
  const users = [
    { id: 1, display_name: "Never", last_sign_in_at: null },
    { id: 2, last_sign_in_at: "2026-09-15T14:00:00Z" },
    { id: 3, last_sign_in_at: "2026-09-16T10:00:00Z" },
    { id: 4, display_name: "Invalid", last_sign_in_at: "invalid" },
  ];
  const activity = adminLoginActivity(users);
  assert.deepEqual(activity.map((row) => row.user.id), [3, 2, 4, 1]);
  assert.equal(activity[0].lastLogin, "2026-09-16T10:00:00.000Z");
  assert.equal(activity[3].lastLogin, null);
  assert.deepEqual(adminLoginActivity([]), []);
  assert.equal(users[0].id, 1, "source data must not be reordered");
});

test("review choices have an isolated bounded viewport and login activity reuses the admin dataset", () => {
  const styles = readFileSync(new URL("../components/Admin/AdminRegistrations.css", import.meta.url), "utf8");
  const activity = readFileSync(new URL("../components/Admin/AdminLoginActivity.jsx", import.meta.url), "utf8");
  const users = readFileSync(new URL("../components/Admin/AdminUsers.jsx", import.meta.url), "utf8");
  assert.match(styles, /\.admin-interview-dialog \.admin-interview-viewport \{[^}]*overflow: hidden;/);
  assert.match(styles, /\.admin-interview-dialog \.admin-interview-options \{[^}]*min-height: 0;[^}]*overflow-y: auto;/);
  assert.match(styles, /\.admin-interview-dialog \.admin-interview-track \{\s+height: 100%;/);
  assert.match(users, /<AdminLoginActivity users=\{visibleUsers\}/);
  assert.match(users, /<LastLoginTime value=\{user\.last_sign_in_at\}/);
  assert.match(activity, /Never signed in/);
  assert.doesNotMatch(activity, /supabase|\.from\(|fetch\(/);
});

test("header search matches section labels and captions, including accents", () => {
  const sections = [
    { id: "events", label: "Events", caption: "Club experiences" },
    { id: "social_media", label: "Social Media", caption: "Instagram & TikTok" },
  ];
  assert.deepEqual(searchAdminSections(sections, "  ÉVENTS "), [sections[0]]);
  assert.deepEqual(searchAdminSections(sections, "social tiktok"), [sections[1]]);
  assert.deepEqual(searchAdminSections(sections, "team"), []);
  assert.deepEqual(searchAdminSections(sections, ""), sections);
});

test("header notifications use real timestamps, rank newest first, and respect section access", () => {
  const workspace = {
    registrations: [
      { id: 1, full_name: "Applicant", created_at: "2026-09-10T09:00:00Z", interview_completed: true, interviewed_at: "2026-09-12T10:00:00Z" },
      { id: 2, full_name: "Not interviewed", created_at: "invalid", interview_completed: false, interviewed_at: "2026-09-13T10:00:00Z" },
    ],
    events: [{ id: 3, title: "Robotics day", created_at: "2026-09-11T09:00:00Z" }, { id: 4, title: "Undated", created_at: null }],
  };
  assert.deepEqual(latestAdminNotifications(workspace, ["registrations", "events"]).map((row) => row.id), ["interview-1", "event-3", "application-1"]);
  assert.deepEqual(latestAdminNotifications(workspace, ["events"]).map((row) => row.detail), ["Robotics day"]);
  assert.deepEqual(latestAdminNotifications(workspace, ["overview"]), []);
  assert.equal(latestAdminNotifications(workspace, ["registrations", "events"], 1).length, 1);
  assert.deepEqual(latestAdminNotifications(null, ["registrations", "events"]), []);
});

test("header actions live in the sidebar while topbar tools reuse the workspace without new queries", () => {
  const sidebar = readFileSync(new URL("../components/Admin/AdminSidebar.jsx", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../components/Admin/AdminDashboard.jsx", import.meta.url), "utf8");
  const tools = readFileSync(new URL("../components/Admin/AdminTopbarTools.jsx", import.meta.url), "utf8");
  assert.match(sidebar, /admin-sidebar-bottom-actions/);
  assert.match(sidebar, /label: "Public site"/);
  assert.match(sidebar, /label: "Sign out"/);
  assert.match(dashboard, /<AdminTopbarTools items=\{visibleNavItems\} workspace=\{workspace\}/);
  assert.doesNotMatch(dashboard, /className="topbar-view-site-btn"|className="admin-signout-btn"/);
  assert.match(tools, /role="combobox"/);
  assert.match(tools, /aria-activedescendant/);
  assert.match(tools, /Latest notifications/);
  assert.doesNotMatch(tools, /supabase|\.from\(|fetch\(/);
});

test("public team year tabs always include both requested archive seasons", () => {
  assert.deepEqual(publicTeamSeasons(null), ["2025-2026", "2024-2025"]);
  assert.deepEqual(publicTeamSeasons({ public_staff_season: "25-26" }), ["2025-2026", "2024-2025"]);
  assert.deepEqual(publicTeamSeasons({ public_staff_seasons: ["2026-2027", "24/25", "2025-2026"] }), ["2026-2027", "2025-2026", "2024-2025"]);
});

test("public team switching keeps rosters separate and never substitutes another season", () => {
  const members = [
    { id: 1, team_seasons: [{ season: "24-25" }] },
    { id: 2, team_seasons: [{ season: "2025-2026" }] },
    { id: 3, team_seasons: [{ season: "2024-2025" }, { season: "25/26" }] },
    { id: 4, season_roles: { "24/25": "President" } },
    { id: 5, years: "24-25,25-26" },
  ];
  assert.deepEqual(teamMembersForSeason(members, "2024-2025").map((m) => m.id), [1, 3, 4, 5]);
  assert.deepEqual(teamMembersForSeason(members, "2025-2026").map((m) => m.id), [2, 3, 5]);
  assert.deepEqual(teamMembersForSeason(members, "2026-2027"), []);
  assert.deepEqual(teamMembersForSeason([], "2024-2025"), []);
});

test("album manifest includes every folder image and selects seven unique cards", () => {
  const files = readdirSync(new URL("../../public/album/", import.meta.url))
    .filter((name) => ALBUM_IMAGE_PATTERN.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const manifestFiles = ALBUM_PHOTOS.map((photo) => decodeURIComponent(photo.src.split("/").pop()))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const selection = pickRandomAlbumPhotos(7);
  assert.deepEqual(manifestFiles, files);
  assert.equal(selection.length, 7);
  assert.equal(new Set(selection.map((photo) => photo.src)).size, 7);
});

test("overview analytics normalize team cells and count each member once per group", () => {
  const expectedGroups = {
    PRES: "Leadership / Supervision", VP: "Leadership / Supervision", SUP: "Leadership / Supervision", "CO-SUP": "Leadership / Supervision", ADV: "Leadership / Supervision", MENTOR: "Leadership / Supervision",
    "MED-PRES": "Media", "MED-VP": "Media", SMM: "Media", "VID-EDIT": "Media",
    "HR-PRES": "Human Resources", "HR-VP": "Human Resources",
    "DES-PRES": "Design", "DES-VP": "Design", PHOTO: "Photography", "SEC-PRES": "Secretary", "SEC-VP": "Secretary",
    "ORG-PRES": "Organization", "ORG-VP": "Organization", "EVT-COORD": "Organization",
    "COM-PRES": "Communication", "COM-VP": "Communication", FDBK: "Communication",
    "FIN-PRES": "Financial", "FIN-VP": "Financial", MEM: "Active Members",
  };
  Object.entries(expectedGroups).forEach(([post, group]) => assert.equal(teamCellForPost(post.toLowerCase()), group));
  assert.equal(teamCellForPost("ORG-UNKNOWN"), "");
  const structure = teamStructure([
    { id: 1, team_seasons: [{ season: "2026-2027", post_abbr: "MED-P" }, { season: "2026-2027", post_abbr: "SMM" }] },
    { id: 2, team_seasons: [{ season: "2026-2027", post_abbr: "PHOTO" }, { season: "2025-2026", post_abbr: "MEM" }] },
  ], "2026-2027");
  assert.deepEqual(structure, [{ label: "Media", value: 1 }, { label: "Photography", value: 1 }]);
  assert.deepEqual(genderDistribution([{ sex: "M" }, { sex: " f " }, { sex: null }]), { Male: 1, Female: 1, unknown: 1 });
});

test("team structure uses exact case-insensitive post abbreviations and exposes every cell", () => {
  const structure = teamStructure([
    { id: 3, team_seasons: [{ season: "26-27", post_abbr: "des-pres" }] },
    { id: 4, team_seasons: [{ season: "2026-2027", post_abbr: "EVT-COORD" }] },
    { id: 5, team_seasons: [{ season: "2026-2027", post_abbr: "ORG-UNKNOWN" }] },
  ], "2026-2027", { includeEmpty: true });
  assert.equal(structure.find((cell) => cell.label === "Design").value, 1);
  assert.equal(structure.find((cell) => cell.label === "Organization").value, 1);
  assert.equal(structure.find((cell) => cell.label === "Financial").value, 0);
});

test("registration analytics exclude pending decisions and normalize academic labels", () => {
  const rows = [
    { status: "accepted", department: " Computer Science " },
    { status: "accepted", department: "computer science" },
    { status: "refused", department: "Business" },
    { status: "pending", department: " " },
  ];
  const decisions = registrationDecisionStats(rows);
  assert.deepEqual({ ...decisions, acceptanceRate: Math.round(decisions.acceptanceRate) }, { accepted: 2, refused: 1, pending: 1, decided: 3, acceptanceRate: 67 });
  assert.deepEqual(countLabels(rows, "department"), [{ label: "Computer Science", value: 2 }, { label: "Business", value: 1 }]);
  assert.equal(registrationDecisionStats([{ status: "pending" }]).acceptanceRate, null);
});

test("interview analytics use completed interviews and count multi-select answers once per candidate", () => {
  const options = ["Design", "Coding / Robotics / AI", "Photography / Filming"];
  const rows = [
    { interview_completed: true, interest_type: ["Design", "Coding / Robotics / AI", "Design"], interesting: true },
    { interview_completed: true, interest_type: null, interesting: false },
    { interview_completed: false, interest_type: ["Photography / Filming"], interesting: true },
    { interview_completed: true, interest_type: ["Unknown option"], interesting: null },
  ];
  assert.equal(completedInterviewRegistrations(rows).length, 3);
  assert.deepEqual(interviewAnswerDistribution(rows, "interest_type", options, { multiple: true }), [
    { label: "Design", value: 1 },
    { label: "Coding / Robotics / AI", value: 1 },
    { label: "Photography / Filming", value: 0 },
  ]);
  assert.equal(interestingCandidateCount(rows), 2);
});

test("single-select interview analytics preserve the configured answer order", () => {
  const options = ["Leads the group", "Supports wherever needed"];
  const rows = [
    { interview_completed: true, team_role_style: "Supports wherever needed" },
    { interview_completed: true, team_role_style: "leads the group" },
    { interview_completed: false, team_role_style: "Leads the group" },
  ];
  assert.deepEqual(interviewAnswerDistribution(rows, "team_role_style", options), [
    { label: "Leads the group", value: 1 },
    { label: "Supports wherever needed", value: 1 },
  ]);
});

test("application timelines include quiet UTC days and ignore invalid timestamps", () => {
  const timeline = applicationsTimeline([
    { created_at: "2026-09-01T23:30:00-02:00" },
    { created_at: "2026-09-04T08:00:00Z" },
    { created_at: "not-a-date" },
  ]);
  assert.equal(timeline.granularity, "day");
  assert.deepEqual(timeline.values, [1, 0, 1]);
  assert.equal(timeline.peak.value, 1);
});

test("event analytics safely extract years from mixed text and ignore unusable dates", () => {
  assert.deepEqual(eventsByYear([
    { date: "20/04/2026" },
    { date: "25/02/2026 - 26/02/2026" },
    { date: "Conference 2024" },
    { date: "invalid" },
    { date: null },
  ]), [{ label: "2024", value: 1 }, { label: "2026", value: 2 }]);
});
function rpcMock(result) {
  const calls = [];
  return { calls, async rpc(name, args) { calls.push({ name, args }); return result; } };
}
const completeInterview = {
  interest_type: ["Design", "Coding / Robotics / AI"],
  team_role_style: "Gives creative ideas",
  problem_solving_style: "Discuss it with the team",
  work_environment: "Creative work",
  preferred_activity: ["Graphic Design / Content Creation"],
};
test("interview answers preload safely and require all five responses", () => {
  assert.deepEqual(interviewAnswersFromRegistration({ ...completeInterview, interest_type: ["Design", "Invalid"] }), { ...completeInterview, interest_type: ["Design"] });
  assert.deepEqual(validateInterviewAnswers(completeInterview), completeInterview);
  assert.throws(() => validateInterviewAnswers({ ...completeInterview, preferred_activity: [] }), /Which type of club activity/);
});
test("interview saving updates one registration through the protected RPC", async () => {
  const client = rpcMock({ data: { id: 18, ...completeInterview, interview_completed: true, interviewed_at: "2026-09-13T10:00:00Z" }, error: null });
  await saveRegistrationInterview(client, 18, completeInterview);
  assert.equal(client.calls[0].name, "save_registration_interview");
  assert.equal(client.calls[0].args.p_registration_id, 18);
  assert.deepEqual(client.calls[0].args.p_interest_type, completeInterview.interest_type);
});
test("completed review saves interview, decision, and draft Interesting choice through one atomic RPC", async () => {
  const client = rpcMock({ data: { id: 18, ...completeInterview, interview_completed: true, status: "refused", refusal_reason: "Limited places", interesting: true }, error: null });
  await completeRegistrationReview(client, 18, completeInterview, "refused", "  Limited places  ", true);
  assert.equal(client.calls.length, 1);
  assert.deepEqual({
    name: client.calls[0].name,
    decision: client.calls[0].args.p_decision,
    reason: client.calls[0].args.p_reason,
  }, { name: "complete_registration_review_with_flag", decision: "refused", reason: "Limited places" });
  assert.equal(client.calls[0].args.p_interesting, true);
  assert.equal(client.calls[0].args.p_expected_status, "pending");
  await assert.rejects(completeRegistrationReview(client, 18, completeInterview, "refused", " "), /refusal reason/);
  assert.equal(client.calls.length, 1);
});

test("only pending applicants can open review, and processed reviews never reach Supabase", async () => {
  const client = rpcMock({ data: { id: 18, ...completeInterview, interview_completed: true, status: "accepted", refusal_reason: null, interesting: false }, error: null });
  assert.equal(canReviewRegistration({ status: "pending" }), true);
  assert.equal(canReviewRegistration({ status: " PENDING " }), true);
  for (const status of ["accepted", "refused", "unknown", null]) {
    assert.equal(canReviewRegistration({ status }), false);
    await assert.rejects(completeRegistrationReview(client, 18, completeInterview, "accepted", "", false, status), /Only pending registrations/);
  }
  assert.equal(canReviewRegistration(null), false);
  assert.equal(client.calls.length, 0);
  const members = readFileSync(new URL("../components/Admin/AdminMembers.jsx", import.meta.url), "utf8");
  assert.match(members, /const pending = canReviewRegistration\(app\)/);
  assert.match(members, /\{pending \? <button[^>]*className="btn-secondary admin-interview-action"/);
  assert.match(members, /interviewing && canReviewRegistration\(interviewing\) && <AdminInterviewWizard/);
});

test("review validates the draft and requires flag confirmation from Supabase", async () => {
  const client = rpcMock({ data: { id: 18, interview_completed: true, status: "accepted", interesting: false }, error: null });
  await assert.rejects(completeRegistrationReview(client, 18, completeInterview, "accepted", "", "yes"), /valid Interesting/);
  await assert.rejects(completeRegistrationReview(client, 18, completeInterview, "accepted", "", true, "unknown"), /Refresh the applicant/);
  assert.equal(client.calls.length, 0);
  await assert.rejects(completeRegistrationReview(client, 18, completeInterview, "accepted", "", true), /not confirmed/);
  assert.equal(client.calls.length, 1);
  const missing = rpcMock({ data: null, error: { code: "PGRST202" } });
  await assert.rejects(completeRegistrationReview(missing, 18, completeInterview, "accepted", "", false), /migration_registration_review_decision\.sql/);
});

test("review wizard defers Interesting persistence until a confirmed final decision", () => {
  const wizard = readFileSync(new URL("../components/Admin/AdminInterviewWizard.jsx", import.meta.url), "utf8");
  const members = readFileSync(new URL("../components/Admin/AdminMembers.jsx", import.meta.url), "utf8");
  const migration = readFileSync(new URL("../../supabase/migration_registration_review_decision.sql", import.meta.url), "utf8");
  assert.match(wizard, /useState\(applicant\.interesting === true\)/);
  assert.match(wizard, /onClick=\{\(\) => setIsInteresting/);
  assert.match(wizard, /onDecision\(answers, decision, refusalReason, isInteresting\)/);
  assert.match(wizard, /AdminConfirmDialog confirmation=\{confirmation\}/);
  assert.doesNotMatch(wizard, /Save Interview|onSave|onToggleInteresting/);
  assert.doesNotMatch(members, /setRegistrationInteresting|saveRegistrationInterview/);
  assert.match(migration, /public\.has_club_permission\('registrations'\)/);
  assert.match(migration, /FOR UPDATE;/);
  assert.match(migration, /status IS DISTINCT FROM p_expected_status/);
  assert.match(migration, /PERFORM public\.save_registration_interview[\s\S]*SET status = p_decision,[\s\S]*interesting = p_interesting/);
  assert.match(migration, /'interesting', registration_record\.interesting/);
  assert.match(migration, /REVOKE EXECUTE[\s\S]*FROM PUBLIC, anon/);
  assert.doesNotMatch(migration, /ALTER TABLE|DELETE FROM|INSERT INTO/);
});
test("Interesting candidate flag uses its independent permission-checked RPC", async () => {
  const client = rpcMock({ data: { id: 18, interesting: true }, error: null });
  assert.deepEqual(await setRegistrationInteresting(client, 18, true), { id: 18, interesting: true });
  assert.deepEqual(client.calls, [{ name: "set_registration_interesting", args: { p_registration_id: 18, p_interesting: true } }]);
  await assert.rejects(setRegistrationInteresting(rpcMock({ data: { id: 18, interesting: true }, error: null }), 18, false), /not confirmed/);
});
test("Interesting candidate migration keeps the public flag false and restricts the toggle", () => {
  const migration = readFileSync(new URL("../../supabase/migration_registration_interesting.sql", import.meta.url), "utf8");
  assert.match(migration, /interesting IS FALSE/);
  assert.match(migration, /public\.has_club_permission\('registrations'\)/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.set_registration_interesting/);
  assert.match(migration, /REVOKE EXECUTE[\s\S]*FROM PUBLIC, anon/);
  assert.match(migration, /GRANT EXECUTE[\s\S]*TO authenticated/);
  assert.doesNotMatch(migration, /GRANT UPDATE\s*\(interesting\)/);
});
test("interview migration blocks public answers and preserves the first interview timestamp", () => {
  const migration = readFileSync(new URL("../../supabase/migration_registration_interviews.sql", import.meta.url), "utf8");
  assert.match(migration, /interest_type IS NULL[\s\S]*interview_completed IS FALSE[\s\S]*interviewed_at IS NULL/);
  assert.match(migration, /public\.has_club_permission\('registrations'\)/);
  assert.match(migration, /interviewed_at = coalesce\(registration\.interviewed_at, now\(\)\)/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.complete_registration_review/);
  assert.match(migration, /PERFORM public\.save_registration_interview[\s\S]*SET status = p_decision/);
  assert.doesNotMatch(migration, /GRANT UPDATE\s*\(/);
});
function tableMock(result) {
  const calls = [];
  const query = {
    update(payload) { calls.push(["update", payload]); return query; },
    insert(payload) { calls.push(["insert", payload]); return query; },
    delete() { calls.push(["delete"]); return query; },
    eq(key, value) { calls.push(["eq", key, value]); return query; },
    select() { return query; }, async single() { return result; },
  };
  return { calls, from(table) { calls.push(["table", table]); return query; } };
}
test("season keys normalize and require consecutive years", () => {
  assert.equal(normalizeSeason("26-27"), "2026-2027");
  assert.equal(normalizeSeason("2027/2028"), "2027-2028");
  assert.equal(normalizeSeason("2026-2028"), "");
  assert.equal(shortSeason("2027-2028"), "27-28");
});
test("controlled team posts generate internal metadata and full season keys", () => {
  assert.equal(TEAM_POSTS.length, 26);
  assert.deepEqual(TEAM_SEASONS, ["2023-2024", "2024-2025", "2025-2026", "2026-2027"]);
  assert.deepEqual(createTeamAssignment("2025-2026", "Photographer"), {
    season: "2025-2026",
    role: "Photographer",
    post_abbr: "PHOTO",
    post_order: 15,
  });
  assert.equal(normalizeTeamRole("Media Vice President"), "Vice President of the Media Cell");
  assert.equal(normalizeTeamRole("President of the Oraganization Cell"), "President of the Organization Cell");
  assert.equal(normalizeTeamRole("club co-supervisor"), "Club Co-Supervisor");
  assert.throws(() => createTeamAssignment("25-26", "Photographer"), /YYYY-YYYY/);
  assert.throws(() => createTeamAssignment("2025-2026", "Unknown role"), /post/);
});
test("settings use one atomic RPC with one or many published team seasons", async () => {
  const data = {
    current_season: "2026-2027",
    public_staff_season: "2025-2026",
    public_staff_seasons: ["2025-2026", "2026-2027"],
  };
  const client = rpcMock({ data, error: null });
  assert.deepEqual(await saveClubSettings(client, data), data);
  assert.equal(client.calls.length, 1);
  assert.deepEqual(client.calls[0], {
    name: "save_club_settings_seasons",
    args: {
      p_current_season: "2026-2027",
      p_public_staff_seasons: ["2025-2026", "2026-2027"],
    },
  });
  assert.deepEqual(normalizePublishedSeasons({ public_staff_season: "2024-2025" }), ["2024-2025"]);
  await assert.rejects(saveClubSettings(client, { ...data, current_season: "bad" }));
});
test("multiple public team seasons migration preserves the legacy primary season", () => {
  const migration = readFileSync(new URL("../../supabase/migration_multiple_public_team_seasons.sql", import.meta.url), "utf8");
  assert.match(migration, /ADD COLUMN IF NOT EXISTS public_staff_seasons text\[\]/);
  assert.match(migration, /SET public_staff_seasons = ARRAY\[public_staff_season\]/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.save_club_settings_seasons/);
  assert.match(migration, /public_staff_season = normalized_seasons\[1\]/);
});
test("admissions update the registration through one atomic decision endpoint", async () => {
  const client = rpcMock({ data: { registration_id: 15, decision: "accepted" }, error: null });
  await decideRegistration(client, 15, "accepted");
  assert.deepEqual(client.calls, [{ name: "decide_club_registration", args: { p_registration_id: 15, p_decision: "accepted", p_reason: null } }]);
});
test("refusal requires a reason and never performs a partial fallback", async () => {
  const client = rpcMock({ data: null, error: { code: "PGRST202" } });
  await assert.rejects(decideRegistration(client, 15, "refused", " "), /reason/);
  assert.equal(client.calls.length, 0);
  await assert.rejects(decideRegistration(client, 15, "refused", "Not eligible"), /migration/);
  assert.equal(client.calls.length, 1);
});
test("refusal sends the trimmed reason with no secondary table write", async () => {
  const client = rpcMock({ data: { registration_id: 15, decision: "refused" }, error: null });
  await decideRegistration(client, 15, "refused", "  Incomplete application  ");
  assert.deepEqual(client.calls, [{ name: "decide_club_registration", args: { p_registration_id: 15, p_decision: "refused", p_reason: "Incomplete application" } }]);
});
test("wrong or missing admission confirmation is not a success", async () => {
  await assert.rejects(decideRegistration(rpcMock({ data: null }), 2, "accepted"), /not confirmed/);
  await assert.rejects(decideRegistration(rpcMock({ data: { registration_id: 3, decision: "accepted" } }), 2, "accepted"));
});
test("single-table migration updates registration history without copying or deleting applicants", () => {
  const migration = readFileSync(new URL("../../supabase/migration_registrations_single_table.sql", import.meta.url), "utf8");
  assert.match(migration, /UPDATE public\.registrations[\s\S]*SET status = p_decision/);
  assert.match(migration, /refusal_reason = CASE WHEN p_decision = 'refused'/);
  assert.doesNotMatch(migration, /INSERT INTO public\.(?:members|refused_members)/);
  assert.doesNotMatch(migration, /DELETE FROM public\.registrations/);
  assert.doesNotMatch(migration, /public\.club_settings/);
});
test("team and event migration grants admin CRUD while keeping public users read-only", () => {
  const migration = readFileSync(new URL("../../supabase/migration_admin_team_events_crud.sql", import.meta.url), "utf8");
  assert.match(migration, /CREATE POLICY club_admin_manage[\s\S]*FOR ALL TO authenticated/);
  assert.match(migration, /REVOKE INSERT, UPDATE, DELETE ON public\.%I FROM anon/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.save_club_staff/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.delete_club_staff/);
  assert.doesNotMatch(migration, /service_role/);
});
test("admin permission helpers preserve legacy access and restrict granular accounts", () => {
  const legacy = { app_metadata: { club_admin: true } };
  const eventsOfficer = { app_metadata: { club_admin: true, club_permissions: ["events"] } };
  assert.equal(hasAdminPermission(legacy, "users"), true);
  assert.deepEqual(getAdminPermissions(eventsOfficer), ["overview", "events"]);
  assert.equal(hasAdminPermission(eventsOfficer, "team"), false);
  assert.deepEqual(getAdminPermissions({ app_metadata: {} }), []);
});

test("root and Social Media permissions match between the UI and account service", () => {
  const root = { id: "root", app_metadata: { club_admin: true, club_role: "owner", club_permissions: ["overview"] } };
  assert.equal(isRootAdmin(root), true);
  assert.deepEqual(getAdminPermissions(root), permissionIds);
  assert.deepEqual(ADMIN_PERMISSION_OPTIONS.map((option) => option.id), permissionIds);
  assert.equal(hasAdminPermission(root, "users"), true);
  assert.equal(hasAdminPermission(root, "social_media"), true);
  const social = { app_metadata: { club_admin: true, club_permissions: ["social_media"] } };
  assert.equal(isRootAdmin(social), false);
  assert.equal(hasAdminPermission(social, "social_media"), true);
  assert.equal(hasAdminPermission(social, "events"), false);
  assert.deepEqual(normalizePermissions(["social_media", "social_media", "owner", null]), ["overview", "social_media"]);
});

test("club wear tracks Team clothing per season and excludes senior supervisors", () => {
  const migration = readFileSync(new URL("../../supabase/migration_club_wear.sql", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../components/Admin/AdminDashboard.jsx", import.meta.url), "utf8");
  const workspace = normalizeClubWearWorkspace({
    season: "2026-2027",
    seasons: ["2026-2027"],
    members: [{ id: 7, full_name: "Club Member", tshirt: { status: "issued" }, hoodie: null }],
  });
  assert.equal(workspace.members[0].tshirt.status, "issued");
  assert.equal(workspace.members[0].hoodie.status, "available");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.club_wear_assignments/);
  assert.match(migration, /RESET ROLE;[\s\S]*BEGIN;/);
  assert.match(migration, /FROM public\.team_seasons AS assignment[\s\S]*JOIN public\.team AS member/);
  assert.match(migration, /assignment\.season[\s\S]*= selected_season/);
  assert.match(migration, /NOT IN \('SUP', 'CO-SUP', 'ADV'\)/);
  assert.match(migration, /public\.has_club_permission\('club_wear'\)/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.set_club_wear_item/);
  assert.match(dashboard, /id: "club_wear", permission: "club_wear"/);
});

test("attendance workflow records unchecked people absent and keeps Gmail credentials server-side", () => {
  const baseMigration = readFileSync(new URL("../../supabase/migration_attendance.sql", import.meta.url), "utf8");
  const migration = readFileSync(new URL("../../supabase/migration_attendance_email_notifications.sql", import.meta.url), "utf8");
  const deleteMigration = readFileSync(new URL("../../supabase/migration_attendance_session_delete.sql", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../components/Admin/AdminDashboard.jsx", import.meta.url), "utf8");
  const absence = readFileSync(new URL("../components/Admin/AdminAbsence.jsx", import.meta.url), "utf8");
  const browserService = readFileSync(new URL("./attendance.js", import.meta.url), "utf8");
  const serverService = readFileSync(new URL("../../server/attendance.js", import.meta.url), "utf8");
  assert.match(baseMigration, /NOT IN \('SUP', 'CO-SUP', 'ADV'\)/);
  assert.match(migration, /attendance_status = 'absent'[\s\S]*attendance_status = 'unmarked'/);
  assert.match(migration, /status = 'refused'[\s\S]*5 consecutive absences/);
  assert.match(migration, /participant\.participant_type = 'team'[\s\S]*'team_warning'/);
  assert.match(migration, /participant\.participant_type = 'registration'[\s\S]*'warning_message'/);
  assert.match(migration, /attendance_notification_recipients/);
  assert.match(migration, /team_contact_emails/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.reopen_attendance_session/);
  assert.match(migration, /Already-sent email records are retained/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.update_attendance_session/);
  assert.match(deleteMigration, /RESET ROLE;[\s\S]*CREATE OR REPLACE FUNCTION public\.delete_attendance_session/);
  assert.match(deleteMigration, /public\.has_club_permission\('absence'\)/);
  assert.match(deleteMigration, /DELETE FROM public\.attendance_sessions/);
  assert.doesNotMatch(migration, /public\.members/);
  assert.match(dashboard, /id: "absence", permission: "absence"/);
  assert.match(absence, /Close &amp; send emails/);
  assert.match(absence, /unchecked — these people will be recorded absent/);
  assert.match(absence, /This session is already saved/);
  assert.match(absence, /Search participant by name/);
  assert.match(absence, /Calendar date/);
  assert.match(absence, /Delete session/);
  assert.match(browserService, /deleteAttendanceSession/);
  assert.doesNotMatch(browserService, /GMAIL_APP_PASSWORD|smtp|nodemailer/);
  assert.match(serverService, /GMAIL_APP_PASSWORD/);
  assert.match(serverService, /nodemailer/);
  assert.match(serverService, /requireClubPermission\(request, "absence"\)/);
});


test("Team initial passwords use the stored name order and supplied current year", () => {
  assert.equal(initialTeamPassword(" KACHBAL Ilham ", 2026), "kachbal@ilham//2026");
  assert.equal(initialTeamPassword("Émile El Amrani", 2027), "emile@el-amrani//2027");
  assert.equal(initialTeamPassword("Kachbal Ilham"), `kachbal@ilham//${new Date().getFullYear()}`);
  assert.throws(() => initialTeamPassword("Ilham", 2026), /first name and last name/);
  assert.throws(() => initialTeamPassword("", 2026), /first name and last name/);
});

test("admin login email and password are both generated from the Team profile", () => {
  assert.deepEqual(teamAdminCredentials(" KACHBAL Ilham ", 2026), {
    email: "kachbal.ilham@gmail.com", password: "kachbal@ilham//2026",
  });
  assert.deepEqual(teamAdminCredentials("Émile El Amrani", 2027), {
    email: "emile.elamrani@gmail.com", password: "emile@el-amrani//2027",
  });
  assert.deepEqual(teamAdminCredentials("Kachbal Ilham"), {
    email: "kachbal.ilham@gmail.com", password: `kachbal@ilham//${new Date().getFullYear()}`,
  });
  assert.throws(() => teamAdminCredentials("Ilham"), /first name and last name/);
  assert.throws(() => teamAdminCredentials("عمر علي"), /Latin-letter/);
  assert.throws(() => teamAdminCredentials(`${"a".repeat(40)} ${"b".repeat(40)}`), /too long.*email/);
});

test("events without an external link retain an accessible View preview action", () => {
  const source = readFileSync(new URL("../components/Admin/AdminEvents.jsx", import.meta.url), "utf8");
  assert.match(source, /linkUrl \? <a/);
  assert.match(source, /onClick=\{\(\) => onView\(record\)\}/);
  assert.match(source, /onView=\{setViewing\}/);
  assert.match(source, /className="admin-event-dialog admin-event-view-dialog"/);
  assert.match(source, /aria-labelledby="event-view-title"/);
});

test("dynamic sidebar preserves labeled navigation and accessible mobile controls", () => {
  const sidebar = readFileSync(new URL("../components/Admin/AdminSidebar.jsx", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../components/Admin/AdminDashboard.jsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../components/Admin/AdminSidebar.css", import.meta.url), "utf8");
  assert.match(sidebar, /src="\/RAI\/club-icon-light\.png"/);
  assert.match(sidebar, /aria-expanded=\{!collapsed\}/);
  assert.match(sidebar, /aria-label=\{item\.label\}/);
  assert.match(sidebar, /aria-current=\{activeTab === item\.id \? "page"/);
  assert.match(sidebar, /role="tooltip"/);
  assert.match(sidebar, /event\.key === "Escape"/);
  assert.match(sidebar, /previousFocus\.focus\(\)/);
  assert.match(dashboard, /NAV_ITEMS\.filter\(\(item\) => hasAdminPermission/);
  assert.match(dashboard, /localStorage\.setItem\("rai-admin-sidebar-collapsed"/);
  assert.match(styles, /--admin-sidebar-width: 84px/);
  assert.match(styles, /@media \(max-width: 920px\)/);
  assert.match(styles, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(sidebar, /supabase|\.from\(/);
});

test("light registration UI keeps readable answers, square corners, and independent statuses", () => {
  const styles = readFileSync(new URL("../components/Admin/AdminRegistrations.css", import.meta.url), "utf8");
  const sidebarStyles = readFileSync(new URL("../components/Admin/AdminSidebar.css", import.meta.url), "utf8");
  const members = readFileSync(new URL("../components/Admin/AdminMembers.jsx", import.meta.url), "utf8");
  const interview = readFileSync(new URL("../components/Admin/AdminInterviewWizard.jsx", import.meta.url), "utf8");
  assert.match(sidebarStyles, /color: #172033;\s+background: #ffffff;/);
  assert.match(styles, /dialog\.admin-interview-dialog \*\s*\{\s*border-radius: 0 !important/);
  assert.match(styles, /label \.admin-interview-option-text\s*\{\s*color: #344054/);
  assert.match(styles, /label\.is-selected \.admin-interview-option-text\s*\{\s*color: #174ea6/);
  assert.match(members, /<table className="admin-applicant-table"/);
  assert.match(members, /data-label="Application"/);
  assert.match(members, /data-label="Interview"/);
  assert.match(members, /<details className="admin-applicant-notes"/);
  assert.match(members, /app\.refusal_reason/);
  assert.match(interview, /aria-label="Interview stages"/);
  assert.match(interview, /className="admin-interview-track"/);
});

test("only root can manage officers and current or root accounts remain protected", () => {
  const root = { id: "root", app_metadata: { club_admin: true, club_role: "owner", club_permissions: [] } };
  const officer = { id: "officer", app_metadata: { club_admin: true, club_permissions: ["users"] } };
  assert.doesNotThrow(() => assertManageableAccount(root, officer));
  assert.throws(() => assertManageableAccount(officer, root), /Only the root/);
  assert.throws(() => assertManageableAccount(root, root), /own admin account/);
  assert.throws(() => assertManageableAccount(root, { ...root, id: "another-root" }), /protected/);
  assert.throws(() => assertManageableAccount(root, { id: "legacy", app_metadata: { club_admin: true } }), /protected/);
  assert.throws(() => assertManageableAccount(root, { id: "student", app_metadata: {} }), /not found/);
});

test("admin deletion requires the server to confirm the exact deleted account", async () => {
  const calls = [];
  const client = { functions: { async invoke(name, options) {
    calls.push({ name, body: options.body });
    return { data: { ok: true, deletedUserId: options.body.userId }, error: null };
  } } };
  assert.equal(await deleteAdminUser(client, "officer-id"), "officer-id");
  assert.deepEqual(calls, [{ name: "admin-users", body: { action: "delete", userId: "officer-id" } }]);
  const unconfirmed = { functions: { async invoke() { return { data: { ok: true, deletedUserId: "different-id" }, error: null }; } } };
  await assert.rejects(deleteAdminUser(unconfirmed, "officer-id"), /not confirmed/);
});
test("admin user calls go through the protected Edge Function", async () => {
  const calls = [];
  const client = { functions: { async invoke(name, options) {
    calls.push({ name, body: options.body });
    return { data: options.body.action === "capabilities"
      ? { ok: true, supportedPermissions: permissionIds }
      : { ok: true, user: { id: "admin-id", permissions: normalizePermissions(options.body.permissions) } }, error: null };
  } } };
  await createAdminUser(client, { teamId: "team-profile-id", permissions: ["events", "social_media"] });
  await updateAdminUser(client, "admin-id", { permissions: ["team"] });
  assert.deepEqual(calls.map((call) => call.name), ["admin-users", "admin-users", "admin-users", "admin-users"]);
  assert.deepEqual(calls.map((call) => call.body.action), ["capabilities", "create", "capabilities", "update"]);
  assert.deepEqual(calls[1].body, { action: "create", teamId: "team-profile-id", permissions: ["events", "social_media"] });
});
test("granular permission migration protects writes and the service key remains server-side", () => {
  const migration = readFileSync(new URL("../../supabase/migration_admin_user_permissions.sql", import.meta.url), "utf8");
  const edgeFunction = readFileSync(new URL("../../supabase/functions/admin-users/index.ts", import.meta.url), "utf8");
  const browserClient = readFileSync(new URL("./adminUsers.js", import.meta.url), "utf8");
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.has_club_permission/);
  assert.match(migration, /public\.has_club_permission\('registrations'\)/);
  assert.match(migration, /public\.has_club_permission\('team'\)/);
  assert.match(edgeFunction, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(edgeFunction, /userClient\.auth\.getUser\(\)/);
  assert.match(edgeFunction, /adminClient\.auth\.admin\.(?:listUsers|createUser|updateUserById)/);
  assert.match(edgeFunction, /adminClient\.auth\.admin\.deleteUser\(userId\)/);
  assert.match(edgeFunction, /assertManageableAccount\(caller, target\)/);
  assert.match(edgeFunction, /\.select\("id,full_name"\)\.eq\("id", teamId\)/);
  assert.match(edgeFunction, /teamAdminCredentials\(profile\.full_name\)/);
  const creationSource = edgeFunction.slice(edgeFunction.indexOf('if (body.action === "create")'), edgeFunction.indexOf('if (body.action === "update"'));
  assert.doesNotMatch(creationSource, /body\.(email|password|displayName)/);
  assert.doesNotMatch(edgeFunction, /body\.(?:password|displayName).*\n.*const permissions/);
  assert.ok(edgeFunction.indexOf("body = await request.json()") < edgeFunction.indexOf('["create", "update", "delete"]'));
  assert.doesNotMatch(browserClient, /SERVICE_ROLE/);
});
test("flat event views ignore removed legacy fields", () => {
  const row = { id: 3, title: "Workshop", date: "09/04/2026", image_url: "https://media.example.com/EVENTS/a.webp", link: "https://example.com", created_at: "2026-01-01T00:00:00Z", data: { title: "Wrong" }, status: "Completed" };
  assert.deepEqual(eventView(row), {
    id: 3,
    title: "Workshop",
    date: "09/04/2026",
    image_url: "https://media.example.com/EVENTS/a.webp",
    link: "https://example.com",
    created_at: "2026-01-01T00:00:00Z",
  });
});
test("event payload contains only current database columns", () => {
  assert.deepEqual(eventPayload(form), {
    title: "Robotics day",
    date: "13/06/2026",
    image_url: form.image_url,
    link: form.link,
  });
});
test("event date helpers round-trip and parse legacy ranges", () => {
  assert.equal(formatDateForDatabase("2026-04-09"), "09/04/2026");
  assert.equal(formatDateForInput("09/04/2026"), "2026-04-09");
  assert.equal(formatDateForInput("13-14 Oct 2024"), "");
  assert.equal(parseEventDate("13-14 Oct 2024")?.toISOString(), "2024-10-13T00:00:00.000Z");
  assert.equal(parseEventDate("25/02/2026 - 26/02/2026")?.toISOString(), "2026-02-25T00:00:00.000Z");
  assert.equal(parseEventDate("03/2026")?.toISOString(), "2026-03-01T00:00:00.000Z");
  assert.throws(() => formatDateForDatabase("2026-02-30"), /valid/);
});
test("event chronology puts newest valid event dates first", () => {
  const events = [
    { id: "invalid", date: "To be announced", created_at: "2027-01-01T00:00:00Z" },
    { id: "range", date: "25/02/2026 - 26/02/2026", created_at: null },
    { id: "month", date: "03/2026", created_at: null },
    { id: "old", date: "13-14 Oct 2024", created_at: null },
  ];
  assert.deepEqual(sortEventsNewestFirst(events).map(({ id }) => id), ["month", "range", "old", "invalid"]);
});
test("unsafe links and transient image blobs are rejected", () => {
  assert.equal(safeEventUrl("javascript:alert(1)"), "");
  assert.equal(safeEventUrl("//evil.example", true), "");
  assert.equal(safeEventUrl("blob:https://local/123", true), "");
  assert.throws(() => eventPayload({ ...form, link: "bad" }, null), /URL/);
});
test("event save verifies the database response, with no pretend local fallback", async () => {
  const good = tableMock({ data: { id: 1 }, error: null });
  await saveEvent(good, form, { id: 1 });
  assert.ok(good.calls.some((call) => call[0] === "eq" && call[2] === 1));
  await assert.rejects(saveEvent(tableMock({ error: { message: "denied" } }), form, null), /denied/);
});
test("event delete cannot report success for zero affected rows", async () => {
  await assert.rejects(deleteEvent(tableMock({ data: null }), 1), /not confirmed/);
  await deleteEvent(tableMock({ data: { id: 1 }, error: null }), 1);
});
test("staff save and season-only delete preserve the existing workflow through atomic RPCs", async () => {
  const client = rpcMock({ data: { id: 8 }, error: null });
  await saveStaff(client, 8, { full_name: "Test Staff", sex: "F" }, [{ season: "2026-2027", role: "Photographer", post_abbr: "WRONG", post_order: 99 }]);
  await deleteStaff(client, 8, "2026-2027");
  assert.equal(client.calls[0].name, "save_club_staff");
  assert.deepEqual(client.calls[0].args.p_seasons, [{ season: "2026-2027", role: "Photographer", post_abbr: "PHOTO", post_order: 15 }]);
  assert.deepEqual(client.calls[1], { name: "delete_club_staff", args: { p_team_id: 8, p_season: "2026-2027" } });
  await assert.rejects(
    saveStaff(client, null, { full_name: "Test", sex: "M" }, [{ season: "2026-2027", role: "Unknown role" }]),
    /valid.*post/,
  );
  await assert.rejects(
    saveStaff(client, null, { full_name: "Test", sex: "X" }, [{ season: "2026-2027", role: "Active Member" }]),
    /Male or Female/,
  );
});
test("missing staff RPC falls back to confirmed writes in team and team_seasons", async () => {
  const calls = [];
  let storedAssignments = [];
  const client = {
    async rpc() { return { data: null, error: { code: "PGRST202", message: "Function was not found" } }; },
    from(table) {
      if (table === "team") return {
        insert(payload) {
          calls.push(["team.insert", payload]);
          return { select() { return { async single() { return { data: { id: 42 }, error: null }; } }; } };
        },
        update(payload) {
          calls.push(["team.update", payload]);
          return { eq() { return { select() { return { async single() { return { data: { id: 42 }, error: null }; } }; } }; } };
        },
        delete() { return { async eq() { calls.push(["team.cleanup"]); return { error: null }; } }; },
      };
      return {
        upsert(rows, options) {
          calls.push(["team_seasons.upsert", rows, options]);
          storedAssignments = rows.map((row, index) => ({ id: index + 1, ...row }));
          return { async select() { return { data: storedAssignments, error: null }; } };
        },
        select() {
          return { async eq() { return { data: storedAssignments.map(({ id, season }) => ({ id, season })), error: null }; } };
        },
        delete() { return { async in() { return { error: null }; } }; },
      };
    },
  };
  const result = await saveStaff(client, null, { full_name: "New Staff", sex: "M" }, [{ season: "2026-2027", role: "Photographer" }]);
  assert.equal(result.id, 42);
  assert.equal(result.fallback, true);
  assert.equal(calls[0][0], "team.insert");
  assert.equal(calls[1][0], "team_seasons.upsert");
  assert.equal(calls[1][1][0].team_id, 42);
  assert.equal(calls[1][1][0].post_abbr, "PHOTO");
});
test("controlled Team migration atomically writes and confirms both Team tables", () => {
  const migration = readFileSync(new URL("../../supabase/migration_team_controlled_fields.sql", import.meta.url), "utf8");
  assert.match(migration, /SECURITY DEFINER/);
  assert.match(migration, /INSERT INTO public\.team\(/);
  assert.match(migration, /INSERT INTO public\.team_seasons\(/);
  assert.match(migration, /ON CONFLICT \(team_id, season\) DO UPDATE/);
  assert.match(migration, /season_count/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.club_settings/);
  assert.match(migration, /club_public_event_media_read/);
  assert.match(migration, /NOTIFY pgrst, 'reload schema'/);
});
test("Join follows selected current season rather than latest chronological season", async () => {
  const filters = [];
  const client = { from(table) {
    const query = { select() { return query; }, eq(key, value) { filters.push([table, key, value]); return query; }, async maybeSingle() { return { data: table === "club_settings" ? { current_season: "2025-2026" } : { id: 1, season: "2025-2026", is_open: true }, error: null }; } };
    return query;
  } };
  const settings = await readRegistrationSettings(client);
  assert.equal(settings.season, "2025-2026");
  assert.ok(filters.some(([table, key, value]) => table === "registration_settings" && key === "season" && value === "2025-2026"));
});

function overviewMock(failedTable) {
  return { from(table) {
    const result = table === failedTable ? { error: { code: "PGRST205", message: "Table is not available" }, data: null, count: null }
      : { error: null, count: 12, data: table === "events" ? [{ id: 1, title: "Existing event", date: "09/04/2026", image_url: "/events/workshop.png", link: "", created_at: null }] : { current_season: "2026-2027", public_staff_season: "2025-2026" } };
    const chain = { select() { return chain; }, eq() { return chain; }, order() { return chain; }, single() { return Promise.resolve(result); }, then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); } };
    return chain;
  } };
}
test("missing club_settings never hides existing staff and events", async () => {
  const result = await loadAdminOverview(overviewMock("club_settings"));
  assert.equal(result.staff, 12);
  assert.equal(result.events[0].id, 1);
  assert.equal(result.settings, null);
  assert.ok(result.settingsWarning);
  assert.deepEqual(result.errors, []);
});
test("a failed admissions count does not block staff or events", async () => {
  const result = await loadAdminOverview(overviewMock("registrations"));
  assert.equal(result.pending, null);
  assert.equal(result.staff, 12);
  assert.equal(result.events.length, 1);
  assert.match(result.errors[0], /Applications/);
});
test("failed events query stays unavailable rather than a fake empty list", async () => {
  const result = await loadAdminOverview(overviewMock("events"));
  assert.equal(result.events, null);
  assert.equal(result.staff, 12);
  assert.match(result.errors[0], /Events/);
});

test("overview uses the public reader only for public content", async () => {
  const publicTables = [];
  const privateTables = [];
  const publicMock = overviewMock();
  const privateMock = overviewMock();
  const contentClient = { from(table) { publicTables.push(table); return publicMock.from(table); } };
  const authClient = { from(table) { privateTables.push(table); return privateMock.from(table); } };
  await loadAdminOverview(authClient, contentClient);
  assert.deepEqual(publicTables.sort(), ["club_settings", "events", "team"]);
  assert.deepEqual(privateTables.sort(), ["registrations", "registrations"]);
});
test("stalled requests produce an actionable timeout instead of loading forever", async () => {
  await assert.rejects(withRequestTimeout(new Promise(() => {}), "Events", 5), /Events timed out/);
  assert.equal(await withRequestTimeout(Promise.resolve(18), "Events", 50), 18);
});
