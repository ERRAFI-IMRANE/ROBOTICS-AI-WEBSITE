import { withRequestTimeout } from "./requestTimeout.js";

export const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function getGameRoute(pathname) {
  const host = pathname.match(/^\/sessions\/([a-f0-9-]+)\/true-or-false\/?$/i);
  if (host && UUID_PATTERN.test(host[1])) return { view: "admin", sessionId: host[1].toLowerCase() };
  const publicGame = pathname.match(/^\/games\/true-or-false\/([a-f0-9-]+)\/?$/i);
  if (publicGame && UUID_PATTERN.test(publicGame[1])) return { view: "game", token: publicGame[1].toLowerCase() };
  return null;
}

export function gameHostPath(sessionId) {
  if (!UUID_PATTERN.test(sessionId || "")) throw new Error("Choose a valid attendance session.");
  return `/sessions/${sessionId}/true-or-false`;
}

export function gamePublicLink(token, origin = window.location.origin) {
  if (!UUID_PATTERN.test(token || "")) throw new Error("The public game link is unavailable.");
  return new URL(`/games/true-or-false/${token}`, origin).href;
}

export function getGameVoterId(storage, createId = () => crypto.randomUUID()) {
  // Anonymous guest identity only. Never store a registration ID or contact details.
  const key = "rai-true-false-voter";
  let saved;
  try { saved = storage?.getItem(key); } catch { /* A blocked store still allows this page's vote. */ }
  if (UUID_PATTERN.test(saved || "")) return saved;
  const id = createId();
  try { storage?.setItem(key, id); } catch { /* The in-memory ID survives until this page closes. */ }
  return id;
}

async function gameRpc(client, name, parameters) {
  const controller = new AbortController();
  const request = client.rpc(name, parameters);
  let result;
  try {
    result = await withRequestTimeout(typeof request.abortSignal === "function" ? request.abortSignal(controller.signal) : request, "Loading the game");
  } finally { controller.abort(); }
  if (result.error?.code === "PGRST202" || result.error?.code === "42P01") {
    throw new Error("The game needs migration_true_false_game.sql. Run it in Supabase, then retry.");
  }
  if (result.error) throw new Error(result.error.message || "The game could not be updated. Try again.");
  return result.data;
}

export function loadHostGame(client, sessionId) {
  return gameRpc(client, "get_true_false_host", { p_session_id: sessionId });
}

export function manageGame(client, sessionId, action, { recordId = null, answer = null, roundId = null } = {}) {
  return gameRpc(client, "manage_true_false_game", {
    p_session_id: sessionId, p_action: action, p_record_id: recordId,
    p_answer: answer, p_expected_round: roundId,
  });
}

export function loadPublicGame(client, token, voterId) {
  return gameRpc(client, "get_true_false_public", { p_token: token, p_voter_id: voterId });
}

export async function voteInGame(client, token, roundId, voterId, choice) {
  if (typeof choice !== "boolean") throw new Error("Choose True or False.");
  const data = await gameRpc(client, "vote_true_false", {
    p_token: token, p_round_id: roundId, p_voter_id: voterId, p_choice: choice,
  });
  if (data?.round?.id !== roundId || data.round.my_vote !== choice) {
    throw new Error("The round changed. Refresh before voting again.");
  }
  return data;
}

export function unplayedStorytellers(records, history = []) {
  const played = new Set(history.map((round) => round.storyteller_record_id).filter(Boolean));
  return records.filter((record) => !played.has(record.id));
}

export function chooseRandomStoryteller(records, randomIndex = (length) => {
  // Rejection sampling avoids modulo bias, including for small rosters.
  const limit = 2 ** 32 - (2 ** 32 % length);
  const sample = new Uint32Array(1);
  do { crypto.getRandomValues(sample); } while (sample[0] >= limit);
  return sample[0] % length;
}) {
  return records.length ? records[randomIndex(records.length)] : null;
}

export function votePercentage(count, total) {
  return total > 0 ? Math.round((count || 0) / total * 100) : 0;
}

export function newestGameSnapshot(current, next) {
  if (!current || !next) return next;
  const previousNumber = current.round?.round_number || 0;
  const nextNumber = next.round?.round_number || 0;
  if (nextNumber !== previousNumber) return nextNumber > previousNumber ? next : current;
  if (current.status === "ended" && next.status !== "ended") return current;
  const phases = { open: 0, closed: 1, revealed: 2 };
  if ((phases[next.round?.status] ?? -1) < (phases[current.round?.status] ?? -1)) return current;
  return next;
}
