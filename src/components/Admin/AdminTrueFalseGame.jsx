import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "../../lib/supabaseClient";
import { loadAttendanceSession } from "../../lib/attendance";
import { chooseRandomStoryteller, gamePublicLink, loadHostGame, manageGame, unplayedStorytellers } from "../../lib/trueFalseGame";
import { useGameSync } from "../TrueFalseGame/useGameSync";
import VoteBoard from "../TrueFalseGame/VoteBoard";
import { AdminConfirmDialog, AdminToast } from "./AdminActionFeedback";
import { useAdminToast } from "./useAdminToast";
import "../TrueFalseGame/TrueFalseGame.css";

export default function AdminTrueFalseGame({ sessionId, onBack }) {
  const [detail, setDetail] = useState(null);
  const [ready, setReady] = useState(false);
  const [setupError, setSetupError] = useState("");
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [recordId, setRecordId] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const commandLock = useRef(false);
  const shareInput = useRef(null);
  const { toast, showToast, clearToast } = useAdminToast();
  const load = useCallback(() => loadHostGame(supabase, sessionId), [sessionId]);
  const { data: game, loading, error, refresh, replace } = useGameSync(load, ready);

  useEffect(() => {
    let active = true;
    setSetupError("");
    setReady(false);
    Promise.all([loadAttendanceSession(supabase, sessionId), manageGame(supabase, sessionId, "ensure")])
      .then(([session]) => { if (active) { setDetail(session); setReady(true); } })
      .catch((failure) => { if (active) setSetupError(failure.message || "The game could not be opened."); });
    return () => { active = false; };
  }, [sessionId, setupAttempt]);

  const round = game?.round;
  const records = detail?.records || [];
  const history = game?.history || [];
  const available = useMemo(() => unplayedStorytellers(detail?.records || [], game?.history || []), [detail, game]);
  const selected = records.find((record) => record.id === recordId);
  const filtered = records.filter((record) => `${record.full_name} ${record.subtitle || ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  const canStart = Boolean(game && (game.status === "ended" || !round || round.status === "revealed"));
  const publicLink = game?.public_token ? gamePublicLink(game.public_token) : "";

  const run = async (action, options = {}) => {
    if (commandLock.current) return;
    commandLock.current = true;
    setBusy(true);
    try {
      replace(await manageGame(supabase, sessionId, action, { roundId: round?.id || null, ...options }));
      if (action === "start") setRecordId("");
      showToast({ start: "Round started. The public link is ready for votes.", close: "Voting closed. Reveal the story’s answer when you’re ready.", reveal: "Answer revealed to everyone.", end: "Game ended. Voting is closed." }[action]);
      setConfirmation(null);
    } catch (failure) { showToast(failure.message, "error"); void refresh(); }
    finally { commandLock.current = false; setBusy(false); }
  };

  const copyLink = async () => {
    try { await navigator.clipboard.writeText(publicLink); showToast("Voting link copied."); }
    catch { shareInput.current?.focus(); shareInput.current?.select(); showToast("Copy the selected voting link from the field.", "error"); }
  };

  const pickRandom = () => {
    const person = chooseRandomStoryteller(available);
    if (!person) return showToast("Everyone has already been selected. Choose a name manually to play again.", "error");
    setSearch("");
    setRecordId(person.id);
  };

  return <div className="admin-tab-content tf-host" aria-busy={busy || (!setupError && !ready)}>
    <AdminToast toast={toast} onClose={clearToast} />
    <div className="admin-view-header"><div><h1 className="admin-page-title">True or False</h1><p className="admin-page-desc">{detail?.session?.title || "Session game"} · Choose a storyteller. Let the room decide.</p></div><button type="button" className="btn-secondary" disabled={busy} onClick={onBack}>← Back to session</button></div>
    {(setupError || error) && <div className="tf-notice is-error" role="alert"><span>{setupError || error}</span><button type="button" onClick={() => setupError ? setSetupAttempt((value) => value + 1) : refresh()}>Retry</button></div>}
    {!setupError && (!ready || loading) && <div className="tf-empty" role="status">Preparing the session game…</div>}
    {ready && !loading && !game && !error && <div className="tf-empty"><h2>This game is no longer available</h2><p>The session may have been deleted. Go back to your sessions to continue.</p></div>}
    {ready && !loading && game && <>
      <div className="tf-host-layout">
        <section className="tf-stage" aria-labelledby="tf-host-speaker">
          <div className="tf-round-meta"><span>{round ? `Round ${round.round_number}` : "Ready when you are"}</span><span className={`tf-status${game.status === "active" && round?.status === "open" ? " is-live" : ""}`}>{game.status === "ended" ? "Game ended" : !round ? "No round yet" : round.status === "open" ? "Voting open" : round.status === "closed" ? "Voting closed" : "Answer revealed"}</span></div>
          <div className="tf-stage-heading"><p>{round ? "On the microphone" : "Your next storyteller"}</p><h2 id="tf-host-speaker">{round?.storyteller_name || "Every story starts with someone."}</h2><p>{round ? `${round.total_votes} audience ${round.total_votes === 1 ? "vote" : "votes"}` : "Choose a person from this session to start the first round."}</p></div>
          {round?.status === "revealed" && <div className="tf-answer" role="status">The story was <strong>{round.answer ? "TRUE" : "FALSE"}</strong></div>}
          <VoteBoard round={round} />
          <div className="tf-host-round-controls">
            {game.status === "active" && round?.status === "open" && <button type="button" className="btn-primary" disabled={busy || Boolean(error)} onClick={() => run("close")}>Close voting</button>}
            {game.status === "active" && round?.status === "closed" && <><p>What really happened?</p>{[true, false].map((answer) => <button key={String(answer)} type="button" className="btn-secondary" disabled={busy || Boolean(error)} onClick={() => setConfirmation({ title: `Reveal the story as ${answer ? "True" : "False"}?`, message: "The answer will appear on everyone’s voting page. It cannot be changed for this round.", confirmLabel: `Reveal ${answer ? "True" : "False"}`, action: () => run("reveal", { answer }) })}>Reveal {answer ? "True" : "False"}</button>)}</>}
            {round?.status === "revealed" && <p>Choose the next storyteller to keep playing.</p>}
          </div>
        </section>
        <aside className="tf-host-tools" aria-label="Game controls">
          <section className="tf-tool-section"><h2>Choose a storyteller</h2><p>Everyone on this session’s roster is available. Random picks skip people already selected.</p>
            <label className="tf-field"><span>Search the session roster</span><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by name…" disabled={busy || !canStart} /></label>
            <label className="tf-field"><span>Storyteller</span><select value={recordId} onChange={(event) => setRecordId(event.target.value)} disabled={busy || !canStart}><option value="">Choose a person</option>{selected && !filtered.some((record) => record.id === selected.id) && <option value={selected.id}>{selected.full_name}</option>}{filtered.map((record) => <option key={record.id} value={record.id}>{record.full_name} · {record.participant_type === "team" ? "Team" : "Member"}{record.attendance_status === "present" ? " · Present" : ""}</option>)}</select></label>
            {!records.length && <p className="tf-notice">This session has no participants. Go back and add members or load the Team roster.</p>}
            <button type="button" className="btn-secondary tf-full-button" disabled={busy || !canStart || !available.length} onClick={pickRandom}>⇄ Choose randomly <span>{available.length} left</span></button>
            {selected && <p className="tf-selection" role="status">Up next: <strong>{selected.full_name}</strong></p>}
            <button type="button" className="btn-primary tf-full-button" disabled={busy || !canStart || !selected || Boolean(error)} onClick={() => run("start", { recordId })}>{busy ? "Working…" : game.status === "ended" ? "Start another round" : "Start round"}</button>
            {!canStart && <small>Close voting and reveal the answer before starting the next story.</small>}
          </section>
          <section className="tf-tool-section"><h2>Invite the room</h2><p>Share this link once. Everyone stays on the same page for every round.</p><label className="tf-field"><span>Public voting link</span><input ref={shareInput} readOnly value={publicLink} onFocus={(event) => event.target.select()} /></label><div className="tf-share-actions"><button type="button" className="btn-secondary" onClick={copyLink}>Copy link</button><a href={publicLink} target="_blank" rel="noopener noreferrer">Open voting page ↗</a></div></section>
          <section className="tf-tool-section tf-end-section"><p>The game never changes attendance.</p><button type="button" className="btn-secondary btn-danger" disabled={busy || game.status === "ended" || Boolean(error)} onClick={() => setConfirmation({ title: "End this game?", message: "Voting will close for everyone. Completed rounds stay saved. You can start another round later with the same link.", confirmLabel: "End game", tone: "danger", action: () => run("end") })}>End game</button></section>
        </aside>
      </div>
      {!!history.length && <section className="tf-history"><h2>Round history <span>{history.length}</span></h2><div className="tf-history-scroll"><table><thead><tr><th scope="col">Round</th><th scope="col">Storyteller</th><th scope="col">True</th><th scope="col">False</th><th scope="col">Answer</th></tr></thead><tbody>{history.map((item) => <tr key={item.id}><td>{item.round_number}</td><th scope="row">{item.storyteller_name}</th><td>{item.true_count}</td><td>{item.false_count}</td><td>{item.status === "revealed" ? item.answer ? "True" : "False" : item.status === "open" ? "Voting open" : "Not revealed"}</td></tr>)}</tbody></table></div></section>}
    </>}
    <AdminConfirmDialog confirmation={confirmation} busy={busy} onCancel={() => setConfirmation(null)} onConfirm={() => confirmation?.action()} />
  </div>;
}
