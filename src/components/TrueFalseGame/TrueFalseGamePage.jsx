import { useCallback, useRef, useState } from "react";
import { publicContent } from "../../lib/supabaseClient";
import { getGameVoterId, loadPublicGame, voteInGame } from "../../lib/trueFalseGame";
import { useGameSync } from "./useGameSync";
import VoteBoard from "./VoteBoard";
import "./TrueFalseGame.css";

export default function TrueFalseGamePage({ token, onBack }) {
  const [voterId] = useState(() => {
    let storage;
    try { storage = window.localStorage; } catch { /* Private browsing can block storage. */ }
    return getGameVoterId(storage);
  });
  const load = useCallback(() => loadPublicGame(publicContent, token, voterId), [token, voterId]);
  const { data: game, loading, error, refresh, replace } = useGameSync(load);
  const [saving, setSaving] = useState(false);
  const [voteError, setVoteError] = useState(null);
  const voteLock = useRef(false);
  const round = game?.round;
  const votingOpen = game?.status === "active" && round?.status === "open";

  const vote = async (choice) => {
    if (!votingOpen || voteLock.current || error) return;
    voteLock.current = true;
    setSaving(true);
    setVoteError(null);
    try { replace(await voteInGame(publicContent, token, round.id, voterId, choice)); }
    catch (failure) { setVoteError({ roundId: round.id, message: failure.message }); void refresh(); }
    finally { voteLock.current = false; setSaving(false); }
  };

  return <div className="tf-page">
    <header className="tf-public-header"><a href="/" onClick={(event) => { event.preventDefault(); onBack(); }} aria-label="Robotics & AI Club home"><img src="/RAI/club-icon-light.png" alt="Robotics & AI Club ESTS" /></a><span>Club stories</span><button type="button" className="tf-text-button" onClick={onBack}>Back to website</button></header>
    <main className="tf-public-main">
      <div className="tf-public-intro"><h1>True or False?</h1><p>One story. Two possibilities. You decide.</p></div>
      {error && <div className="tf-notice is-error" role="alert"><span>{error}</span><button type="button" onClick={refresh}>Retry</button></div>}
      {loading ? <div className="tf-empty" role="status">Getting the next story ready…</div> : !game ? <div className="tf-empty"><h2>{error ? "Game unavailable" : "This game link is unavailable"}</h2><p>Ask the host for the session’s voting link.</p></div> : <>
        <section className="tf-story" key={round?.id || "waiting"} aria-labelledby="tf-storyteller">
          <div className="tf-round-meta"><span>{game.session_title}</span><span className={`tf-status${votingOpen ? " is-live" : ""}`}>{game.status === "ended" ? "Game ended" : !round ? "Waiting for the host" : round.status === "open" ? "Voting open" : round.status === "revealed" ? "Answer revealed" : "Voting closed"}</span></div>
          <p className="tf-round-number">{round ? `Round ${round.round_number} · Storyteller` : "Everyone has a story"}</p>
          <h2 id="tf-storyteller" aria-live="polite">{round?.storyteller_name || "Who’s up first?"}</h2>
          <p className="tf-story-instruction">{game.status === "ended" ? "Thanks for playing. The host can start another round here." : !round ? "The host is choosing someone. This page updates automatically." : votingOpen ? "Listen to the story, then choose what you believe." : round.status === "revealed" ? "The storyteller has shared the answer." : "The votes are in. Wait for the host to reveal the answer."}</p>
          {round?.status === "revealed" && <div className={`tf-answer is-${round.answer ? "true" : "false"}`} role="status">The story was <strong>{round.answer ? "TRUE" : "FALSE"}</strong></div>}
          <VoteBoard round={round} interactive={Boolean(votingOpen)} disabled={Boolean(error)} saving={saving} onVote={vote} />
          <div className="tf-vote-feedback" role="status" aria-live="polite">{saving ? "Saving your vote…" : votingOpen && typeof round.my_vote === "boolean" ? `✓ You voted ${round.my_vote ? "True" : "False"}. You can change your choice until voting closes.` : votingOpen ? "Choose True or False. Your choice is saved automatically." : !round ? "Voting begins when the first round starts." : `${round.total_votes || 0} votes received.`}</div>
          {voteError && voteError.roundId === round?.id && <p className="tf-notice is-error" role="alert">{voteError.message}</p>}
        </section>
        <p className="tf-public-note">{votingOpen ? "Results appear when voting closes. " : ""}One vote per browser, per round. No sign-in needed.</p>
      </>}
    </main>
    <footer className="tf-public-footer">Robotics &amp; AI Club <span>EST Safi</span></footer>
  </div>;
}
