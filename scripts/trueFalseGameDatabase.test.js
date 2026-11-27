// Optional local database integration tests. No connection to a hosted project.
// Set RAI_GAME_PGLITE_MODULE to an installed @electric-sql/pglite/dist/index.js.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const runtime = process.env.RAI_GAME_PGLITE_MODULE;
const migration = readFileSync(new URL("../supabase/migration_true_false_game.sql", import.meta.url), "utf8");
const permissions = readFileSync(new URL("../supabase/migration_admin_user_permissions.sql", import.meta.url), "utf8");
const session = "11111111-1111-4111-8111-111111111111";
const otherSession = "11111111-1111-4111-8111-111111111112";
const memberRecord = "22222222-2222-4222-8222-222222222221";
const teamRecord = "22222222-2222-4222-8222-222222222222";
const otherRecord = "22222222-2222-4222-8222-222222222223";
const voter = "33333333-3333-4333-8333-333333333331";
const secondVoter = "33333333-3333-4333-8333-333333333332";

test("True or False migration and full game lifecycle against local PostgreSQL", { skip: !runtime && "Set RAI_GAME_PGLITE_MODULE for the optional local PostgreSQL tests." }, async (t) => {
  const { PGlite } = await import(pathToFileURL(runtime).href);
  const db = new PGlite();
  t.after(() => db.close());
  const one = async (sql, args = []) => (await db.query(sql, args)).rows[0]?.value;
  const as = async (role, metadata = {}) => {
    await db.exec(`RESET ROLE; SET ROLE ${role};`);
    await db.query("SELECT set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: voter, app_metadata: metadata })]);
  };
  const host = () => as("authenticated", { club_admin: true, club_permissions: ["absence"] });
  const manage = (action, expected = null, record = null, answer = null) => one("SELECT public.manage_true_false_game($1,$2,$3,$4,$5) AS value", [session, action, record, answer, expected]);
  let token, firstRound, secondRound;

  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    CREATE TABLE public.attendance_sessions(id uuid PRIMARY KEY,title text NOT NULL,status text DEFAULT 'open');
    CREATE TABLE public.registrations(id bigint PRIMARY KEY,full_name text,email text,status text);
    CREATE TABLE public.team(id bigint PRIMARY KEY,full_name text);
    CREATE TABLE public.attendance_records(id uuid PRIMARY KEY,session_id uuid REFERENCES public.attendance_sessions ON DELETE CASCADE,
      participant_type text,registration_id bigint REFERENCES public.registrations,team_id bigint REFERENCES public.team,
      attendance_status text,note text);
    INSERT INTO public.attendance_sessions(id,title) VALUES ('${session}','Club stories'),('${otherSession}','Other session');
    INSERT INTO public.registrations VALUES (1,'Alex Member','private@example.com','accepted'),(2,'Sam Other','other@example.com','accepted');
    INSERT INTO public.team VALUES (1,'Dana Team');
    INSERT INTO public.attendance_records VALUES
      ('${memberRecord}','${session}','registration',1,null,'present','Private attendance note'),
      ('${teamRecord}','${session}','team',null,1,'unmarked',null),
      ('${otherRecord}','${otherSession}','registration',2,null,'present',null);
  `);
  // Exercise the real application's permission function, including SQL NULL cases.
  await db.exec(permissions.slice(permissions.indexOf("CREATE OR REPLACE FUNCTION public.is_club_admin"), permissions.indexOf("DO $$")));

  await t.test("migration installs and can be rerun; RLS and grants lock down tables and host RPCs", async () => {
    await db.exec(migration);
    await db.exec(migration);
    assert.equal(await one("SELECT bool_and(relrowsecurity) AS value FROM pg_class WHERE relname IN ('true_false_games','true_false_rounds','true_false_votes')"), true);
    await as("anon");
    await assert.rejects(one("SELECT public.get_true_false_host($1) AS value", [session]), /permission denied/);
    await assert.rejects(db.query("SELECT * FROM public.true_false_votes"), /permission denied/);
    await as("authenticated", { club_admin: true, club_permissions: ["overview"] });
    await assert.rejects(manage("ensure"), /Absence permission required/);
    await assert.rejects(one("SELECT public.get_true_false_host($1) AS value", [session]), /Absence permission required/);
    await assert.rejects(db.query("INSERT INTO public.true_false_games(session_id) VALUES ($1)", [session]), /permission denied/);
    await as("authenticated", { club_admin: false });
    await assert.rejects(manage("ensure"), /Absence permission required/);
  });

  await t.test("opening a session creates one persistent game and publishes no roster", async () => {
    await host();
    const game = await manage("ensure");
    token = game.public_token;
    assert.equal(game.round, null);
    assert.deepEqual(game.history, []);
    assert.equal((await manage("ensure")).id, game.id);
    assert.equal((await manage("ensure")).public_token, token);
    await as("anon");
    const view = await one("SELECT public.get_true_false_public($1,$2) AS value", [token, voter]);
    assert.deepEqual(Object.keys(view).sort(), ["round", "session_title", "status"]);
    assert.equal(view.round, null);
    assert.equal(await one("SELECT public.get_true_false_public($1) AS value", [secondVoter]), null);
  });

  await t.test("only people from this session can be selected, including Team profiles", async () => {
    await host();
    await assert.rejects(manage("start", null, otherRecord), /session roster/);
    const game = await manage("start", null, memberRecord);
    firstRound = game.round.id;
    assert.equal(game.round.storyteller_name, "Alex Member");
    assert.equal(game.round.round_number, 1);
    assert.equal(game.round.total_votes, 0);
    await assert.rejects(manage("start", firstRound, teamRecord), /Reveal the current story/);
  });

  await t.test("guest voting persists, duplicate submissions update one vote, live results stay private", async () => {
    await as("anon");
    const vote = (choice, id = voter) => one("SELECT public.vote_true_false($1,$2,$3,$4) AS value", [token, firstRound, id, choice]);
    assert.equal((await vote(true)).round.my_vote, true);
    const changed = await vote(false);
    assert.equal(changed.round.my_vote, false);
    assert.equal(changed.round.total_votes, 1);
    assert.equal(changed.round.true_count, null);
    assert.equal(changed.round.false_count, null);
    assert.equal(changed.round.answer, null);
    assert.doesNotMatch(JSON.stringify(changed), /private@example|Private attendance|registration_id|voter_id|storyteller_record_id/);
    await vote(true, secondVoter);
    const refreshed = await one("SELECT public.get_true_false_public($1,$2) AS value", [token, voter]);
    assert.equal(refreshed.round.my_vote, false);
    assert.equal(refreshed.round.total_votes, 2);
    await assert.rejects(vote(null), /choice are required/);
    await assert.rejects(one("SELECT public.vote_true_false($1,$2,$3,true) AS value", [secondVoter, firstRound, voter]), /not accepting votes/);
    await host();
    const counts = (await one("SELECT public.get_true_false_host($1) AS value", [session])).round;
    assert.equal(counts.true_count, 1);
    assert.equal(counts.false_count, 1);
  });

  await t.test("closed rounds reject votes and a revealed False answer remains False", async () => {
    await host();
    await assert.rejects(manage("reveal", firstRound, null, false), /Close voting/);
    await manage("close", firstRound);
    await as("anon");
    await assert.rejects(one("SELECT public.vote_true_false($1,$2,$3,true) AS value", [token, firstRound, voter]), /Voting closed/);
    const closed = await one("SELECT public.get_true_false_public($1,$2) AS value", [token, voter]);
    assert.equal(closed.round.true_count, 1);
    assert.equal(closed.round.false_count, 1);
    assert.equal(closed.round.answer, null);
    await host();
    const revealed = await manage("reveal", firstRound, null, false);
    assert.equal(revealed.round.answer, false);
    await assert.rejects(manage("reveal", firstRound, null, true), /Close voting/);
    await as("anon");
    assert.equal((await one("SELECT public.get_true_false_public($1) AS value", [token])).round.answer, false);
  });

  await t.test("next round resets votes; stale host commands and votes cannot affect it", async () => {
    await host();
    const game = await manage("start", firstRound, teamRecord);
    secondRound = game.round.id;
    assert.equal(game.round.storyteller_name, "Dana Team");
    assert.equal(game.round.round_number, 2);
    assert.equal(game.history.length, 2);
    await assert.rejects(manage("close", firstRound), /round changed/);
    await assert.rejects(manage("end", firstRound), /round changed/);
    await as("anon");
    const next = await one("SELECT public.get_true_false_public($1,$2) AS value", [token, voter]);
    assert.equal(next.round.my_vote, null);
    assert.equal(next.round.total_votes, 0);
    await assert.rejects(one("SELECT public.vote_true_false($1,$2,$3,true) AS value", [token, firstRound, voter]), /new round started/);
  });

  await t.test("ending closes voting, ensure preserves the ended game, restart keeps its link and history", async () => {
    await host();
    const ended = await manage("end", secondRound);
    assert.equal(ended.status, "ended");
    assert.equal(ended.round.status, "closed");
    assert.equal((await manage("ensure")).status, "ended");
    await as("anon");
    await assert.rejects(one("SELECT public.vote_true_false($1,$2,$3,true) AS value", [token, secondRound, voter]), /not accepting votes/);
    await host();
    const resumed = await manage("start", secondRound, memberRecord);
    assert.equal(resumed.status, "active");
    assert.equal(resumed.public_token, token);
    assert.equal(resumed.round.round_number, 3);
    assert.equal(resumed.history.length, 3);
    await db.exec("RESET ROLE");
    await db.exec(migration);
    assert.equal(await one("SELECT count(*)::int AS value FROM public.true_false_rounds"), 3);
    assert.equal(await one("SELECT count(*)::int AS value FROM public.true_false_votes"), 2);
    assert.equal(await one("SELECT status AS value FROM public.registrations WHERE id = 1"), "accepted");
    assert.equal(await one("SELECT attendance_status AS value FROM public.attendance_records WHERE id = $1", [memberRecord]), "present");
    assert.equal(await one("SELECT note AS value FROM public.attendance_records WHERE id = $1", [memberRecord]), "Private attendance note");
  });

  await t.test("deleting the attendance session cascades its game and votes, preserving people", async () => {
    await db.exec("RESET ROLE");
    await db.query("DELETE FROM public.attendance_sessions WHERE id = $1", [session]);
    for (const table of ["true_false_games", "true_false_rounds", "true_false_votes"]) assert.equal(await one(`SELECT count(*)::int AS value FROM public.${table}`), 0);
    assert.equal(await one("SELECT count(*)::int AS value FROM public.registrations"), 2);
    assert.equal(await one("SELECT count(*)::int AS value FROM public.team"), 1);
  });
});
