import test from "node:test";
import assert from "node:assert/strict";
import { chooseRandomStoryteller, gameHostPath, gamePublicLink, getGameRoute, getGameVoterId, loadHostGame, loadPublicGame, manageGame, newestGameSnapshot, unplayedStorytellers, voteInGame, votePercentage } from "./trueFalseGame.js";

const session = "11111111-1111-4111-8111-111111111111";
const token = "22222222-2222-4222-8222-222222222222";
const round = "33333333-3333-4333-8333-333333333333";
const voter = "44444444-4444-4444-8444-444444444444";

test("host and public game routes stay distinct and support direct navigation", () => {
  assert.deepEqual(getGameRoute(gameHostPath(session)), { view: "admin", sessionId: session });
  assert.deepEqual(getGameRoute(`/games/true-or-false/${token}/`), { view: "game", token });
  assert.equal(gamePublicLink(token, "https://www.roboticsai-ests.com/#admin"), `https://www.roboticsai-ests.com/games/true-or-false/${token}`);
  for (const path of ["/", "/forms/survey", "/sessions/not-a-session/true-or-false", "/games/true-or-false/invalid", `/games/true-or-false/${token}/edit`]) assert.equal(getGameRoute(path), null);
  assert.throws(() => gameHostPath("bad-id"), /valid attendance session/);
  assert.throws(() => gamePublicLink("bad-id", "https://example.com"), /unavailable/);
});

test("guest identity survives refresh and never requires applicant data", () => {
  const store = new Map();
  const storage = { getItem: (key) => store.get(key), setItem: (key, value) => store.set(key, value) };
  assert.equal(getGameVoterId(storage, () => voter), voter);
  assert.equal(getGameVoterId(storage, () => { throw new Error("must reuse"); }), voter);
  assert.equal(store.size, 1);
  store.set("rai-true-false-voter", "tampered");
  assert.equal(getGameVoterId(storage, () => token), token);
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(getGameVoterId(blocked, () => voter), voter);
});

test("random storyteller selection excludes previous rounds, preserves roster, handles exhaustion", () => {
  const records = [{ id: "member", participant_type: "registration" }, { id: "team", participant_type: "team" }, { id: "other" }];
  const available = unplayedStorytellers(records, [{ storyteller_record_id: "member" }, { storyteller_record_id: null }]);
  assert.deepEqual(available.map((item) => item.id), ["team", "other"]);
  assert.equal(chooseRandomStoryteller(available, () => 1).id, "other");
  assert.equal(chooseRandomStoryteller([], () => { throw new Error("empty"); }), null);
  assert.equal(records.length, 3);
  assert.deepEqual(unplayedStorytellers(records, records.map((record) => ({ storyteller_record_id: record.id }))), []);
});

test("host commands include the expected round and preserve False as an answer", async () => {
  const calls = [];
  const client = { async rpc(name, args) { calls.push({ name, args }); return { data: { id: "game" } }; } };
  await manageGame(client, session, "ensure");
  await manageGame(client, session, "reveal", { answer: false, roundId: round });
  await loadHostGame(client, session);
  assert.deepEqual(calls[0], { name: "manage_true_false_game", args: { p_session_id: session, p_action: "ensure", p_record_id: null, p_answer: null, p_expected_round: null } });
  assert.equal(calls[1].args.p_answer, false);
  assert.equal(calls[1].args.p_expected_round, round);
  assert.equal(calls[2].name, "get_true_false_host");
});

test("public reads and votes use only public token, round, anonymous identity and boolean choice", async () => {
  const calls = [];
  const client = { async rpc(name, args) { calls.push({ name, args }); return { data: { round: { id: round, my_vote: args.p_choice } } }; } };
  await loadPublicGame(client, token, voter);
  const saved = await voteInGame(client, token, round, voter, false);
  assert.equal(saved.round.my_vote, false);
  assert.deepEqual(calls, [
    { name: "get_true_false_public", args: { p_token: token, p_voter_id: voter } },
    { name: "vote_true_false", args: { p_token: token, p_round_id: round, p_voter_id: voter, p_choice: false } },
  ]);
  await assert.rejects(voteInGame(client, token, round, voter, "false"), /Choose True or False/);
  assert.equal(calls.length, 2);
});

test("only confirmed votes are shown as saved; stale round and mismatched choice are rejected", async () => {
  for (const data of [null, { round: { id: token, my_vote: true } }, { round: { id: round, my_vote: false } }]) {
    await assert.rejects(voteInGame({ rpc: async () => ({ data }) }, token, round, voter, true), /round changed/);
  }
  await assert.rejects(voteInGame({ rpc: async () => ({ error: { message: "Voting closed" } }) }, token, round, voter, true), /Voting closed/);
});

test("missing database setup and permission errors are visible rather than empty data", async () => {
  await assert.rejects(loadHostGame({ rpc: async () => ({ error: { code: "PGRST202" } }) }, session), /migration_true_false_game.sql/);
  await assert.rejects(manageGame({ rpc: async () => ({ error: { message: "Absence permission required" } }) }, session, "ensure"), /Absence permission required/);
});

test("RPC requests attach an abort signal so timeouts can cancel the transport", async () => {
  let signal;
  const client = { rpc() { return { abortSignal(value) { signal = value; return Promise.resolve({ data: { status: "active" } }); } }; } };
  assert.equal((await loadHostGame(client, session)).status, "active");
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, true);
});

test("vote percentages handle zero votes and valid splits", () => {
  assert.equal(votePercentage(0, 0), 0);
  assert.equal(votePercentage(null, 10), 0);
  assert.equal(votePercentage(1, 3), 33);
  assert.equal(votePercentage(2, 3), 67);
});

test("late votes and poll responses cannot roll a newer round or closed game backwards", () => {
  const snapshot = (number, status, gameStatus = "active") => ({ status: gameStatus, round: { round_number: number, status } });
  const open = snapshot(1, "open");
  const closed = snapshot(1, "closed");
  const revealed = snapshot(1, "revealed");
  const next = snapshot(2, "open");
  const ended = snapshot(2, "closed", "ended");
  assert.equal(newestGameSnapshot(closed, open), closed);
  assert.equal(newestGameSnapshot(revealed, closed), revealed);
  assert.equal(newestGameSnapshot(next, revealed), next);
  assert.equal(newestGameSnapshot(ended, next), ended);
  assert.equal(newestGameSnapshot(open, closed), closed);
  const restarted = snapshot(3, "open");
  assert.equal(newestGameSnapshot(ended, restarted), restarted);
  assert.equal(newestGameSnapshot(null, open), open);
  assert.equal(newestGameSnapshot(open, null), null);
});
