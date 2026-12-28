import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  computePollResults,
  deleteAdminPoll,
  formatVoterLines,
  listAdminPolls,
  listPollVotes,
  newPollOption,
  parseVoterListText,
  pollSlug,
  RAITHON_PRESENCE_VOTERS,
  RAITHON_PROJECTS,
  readAdminPoll,
  saveAdminPoll,
  updateAdminPollStatus,
  validatePollDraft,
} from "../../lib/polls";
import { uploadMedia } from "../../lib/mediaStorage";
import { supabase } from "../../lib/supabaseClient";
import { AdminConfirmDialog, AdminToast } from "./AdminActionFeedback";
import { useAdminToast } from "./useAdminToast";
import "./AdminForms.css";
import "./AdminVotes.css";

const emptyPoll = () => ({
  title: "",
  slug: "",
  description: "",
  status: "published",
  allow_multiple: false,
  restrict_voters: false,
});

const publicPollUrl = (slug) => `${window.location.origin}/votes/${slug}`;

function PollOptionRow({
  option,
  index,
  total,
  uploading,
  onLabelChange,
  onImageUrlChange,
  onUploadFile,
  onMove,
  onRemove,
}) {
  const fileRef = useRef(null);

  return (
    <div className="admin-poll-option-card">
      <div className="admin-poll-option-row">
        <span className="admin-poll-option-index">{index + 1}</span>
        <input
          className="form-text-input"
          value={option.label}
          maxLength="200"
          placeholder={`Choice ${index + 1}`}
          aria-label={`Choice ${index + 1}`}
          onChange={(event) => onLabelChange(index, event.target.value)}
        />
        <div className="admin-poll-option-controls">
          <button
            type="button"
            onClick={() => onMove(index, -1)}
            disabled={index === 0}
            aria-label={`Move choice ${index + 1} up`}
          >
            ↑
          </button>
          <button
            type="button"
            onClick={() => onMove(index, 1)}
            disabled={index === total - 1}
            aria-label={`Move choice ${index + 1} down`}
          >
            ↓
          </button>
          <button
            type="button"
            className="is-remove"
            onClick={() => onRemove(index)}
            disabled={total <= 2}
            aria-label={`Remove choice ${index + 1}`}
          >
            ×
          </button>
        </div>
      </div>

      <div className="admin-poll-option-image">
        {option.image_url ? (
          <div className="admin-poll-option-thumb">
            <img src={option.image_url} alt={option.label || `Choice ${index + 1}`} />
          </div>
        ) : (
          <div className="admin-poll-option-thumb is-empty" aria-hidden="true">No img</div>
        )}

        <input
          className="form-text-input admin-poll-image-url"
          value={option.image_url || ""}
          maxLength="1000"
          placeholder="Optional image URL (https://...) or upload →"
          aria-label={`Image URL for choice ${index + 1}`}
          onChange={(event) => onImageUrlChange(index, event.target.value)}
        />

        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) onUploadFile(index, file);
          }}
        />

        <button
          type="button"
          className="btn-secondary admin-poll-upload-btn"
          disabled={uploading}
          onClick={() => fileRef.current?.click()}
        >
          {uploading ? "Uploading…" : option.image_url ? "Replace" : "Upload img"}
        </button>

        {option.image_url && (
          <button
            type="button"
            className="btn-secondary btn-danger admin-poll-clear-img-btn"
            disabled={uploading}
            onClick={() => onImageUrlChange(index, "")}
            aria-label={`Remove image for choice ${index + 1}`}
          >
            Clear
          </button>
        )}
      </div>
    </div>
  );
}

function PollEditor({ initial, busy, onClose, onSave, showToast }) {
  const [poll, setPoll] = useState(initial.poll);
  const [options, setOptions] = useState(initial.options);
  const [allowedVotersText, setAllowedVotersText] = useState(
    formatVoterLines(initial.allowedVoters),
  );
  const [uploadingIndex, setUploadingIndex] = useState(null);
  const [error, setError] = useState("");
  const slugEdited = useRef(Boolean(initial.poll.slug));

  const parsedVoterCount = useMemo(() => parseVoterListText(allowedVotersText).length, [allowedVotersText]);

  const setTitle = (title) => {
    setPoll((current) => ({
      ...current,
      title,
      slug: slugEdited.current ? current.slug : pollSlug(title),
    }));
  };

  const updateOption = (index, patch) => {
    setOptions((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const moveOption = (index, direction) => {
    setOptions((current) => {
      const next = [...current];
      const target = index + direction;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const removeOption = (index) => {
    setOptions((current) => current.filter((_, i) => i !== index));
  };

  const addOption = () => {
    setOptions((current) => [...current, newPollOption("")]);
  };

  const handleUploadImage = async (index, file) => {
    setUploadingIndex(index);
    setError("");
    try {
      const uploaded = await uploadMedia(supabase, file, "PHOTOS");
      if (!uploaded?.url) throw new Error("Upload succeeded but returned no image URL.");
      updateOption(index, { image_url: uploaded.url });
      showToast?.("Choice image uploaded.");
    } catch (uploadError) {
      setError(uploadError.message || "Could not upload image. You can also paste an image URL.");
    } finally {
      setUploadingIndex(null);
    }
  };

  const loadRaithonList = () => {
    setPoll((current) => ({ ...current, restrict_voters: true }));
    setAllowedVotersText(RAITHON_PRESENCE_VOTERS.join("\n"));
    showToast?.(`Loaded ${RAITHON_PRESENCE_VOTERS.length} RAITHON voters.`);
  };

  const loadRaithonProjectsAndCodes = () => {
    setPoll((current) => ({ ...current, restrict_voters: true }));
    setOptions((current) => {
      const existingByLabel = new Map(
        current
          .filter((opt) => String(opt.label || "").trim())
          .map((opt) => [opt.label.trim().toLowerCase(), opt]),
      );
      return RAITHON_PROJECTS.map((project) => {
        const existing = existingByLabel.get(project.name.toLowerCase());
        return existing ? { ...existing, label: project.name } : newPollOption(project.name);
      });
    });
    const lines = RAITHON_PROJECTS.flatMap((project) => (
      project.members.map((member) => `${member.code} — ${member.name} | ${project.name}`)
    ));
    setAllowedVotersText(lines.join("\n"));
    showToast?.(`Loaded ${RAITHON_PROJECTS.length} projects and ${lines.length} team codes.`);
  };

  const save = async (event) => {
    event.preventDefault();
    setError("");
    if (uploadingIndex !== null) {
      setError("Wait for the image upload to finish before saving.");
      return;
    }
    try {
      await onSave(poll, options, allowedVotersText);
    } catch (saveError) {
      setError(saveError.message);
    }
  };

  return (
    <div
      className="admin-form-editor-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy && uploadingIndex === null) onClose();
      }}
    >
      <form
        className="admin-form-editor"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-poll-editor-title"
        onSubmit={save}
      >
        <header>
          <div>
            <h2 id="admin-poll-editor-title">{poll.id ? "Edit poll" : "Create a poll"}</h2>
            <p>Add choices with optional images, optionally restrict voters by name, and share the link.</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy || uploadingIndex !== null} aria-label="Close poll editor">×</button>
        </header>

        <div className="admin-form-editor-scroll">
          <section className="admin-form-basics">
            <label>
              Poll question / title
              <input
                className="form-text-input"
                value={poll.title}
                maxLength="160"
                autoFocus
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Vote for your favorite project"
              />
            </label>
            <label>
              Public link
              <div className="admin-form-slug-input">
                <span>/votes/</span>
                <input
                  value={poll.slug}
                  maxLength="80"
                  onChange={(event) => {
                    slugEdited.current = true;
                    setPoll((current) => ({ ...current, slug: pollSlug(event.target.value) }));
                  }}
                />
              </div>
            </label>
            <label className="admin-form-wide">
              Description <span>(optional)</span>
              <textarea
                className="form-text-input"
                rows="2"
                maxLength="2000"
                value={poll.description || ""}
                onChange={(event) => setPoll((current) => ({ ...current, description: event.target.value }))}
                placeholder="Add any extra context for voters."
              />
            </label>
            <label>
              Status
              <select
                className="form-select-input"
                value={poll.status}
                onChange={(event) => setPoll((current) => ({ ...current, status: event.target.value }))}
              >
                <option value="published">Published — accepting votes</option>
                <option value="draft">Draft — private</option>
                <option value="closed">Closed — voting ended</option>
              </select>
            </label>
            <label>
              Voting mode
              <select
                className="form-select-input"
                value={poll.allow_multiple ? "multiple" : "single"}
                onChange={(event) => setPoll((current) => ({ ...current, allow_multiple: event.target.value === "multiple" }))}
              >
                <option value="single">Single choice (one vote per voter)</option>
                <option value="multiple">Multiple choice (select any)</option>
              </select>
            </label>
          </section>

          <div className="admin-form-question-heading">
            <div>
              <h3>Choices &amp; images</h3>
              <p>{options.length} choice{options.length === 1 ? "" : "s"} · minimum 2 · optional image per choice</p>
            </div>
            <button type="button" className="btn-secondary" onClick={addOption} disabled={options.length >= 50}>
              + Add choice
            </button>
          </div>

          <div className="admin-poll-options-list">
            {options.map((option, index) => (
              <PollOptionRow
                key={option.id}
                option={option}
                index={index}
                total={options.length}
                uploading={uploadingIndex === index}
                onLabelChange={(i, label) => updateOption(i, { label })}
                onImageUrlChange={(i, image_url) => updateOption(i, { image_url })}
                onUploadFile={handleUploadImage}
                onMove={moveOption}
                onRemove={removeOption}
              />
            ))}
          </div>

          <section className="admin-poll-voters-section">
            <div className="admin-poll-voters-header">
              <label className="admin-poll-voters-toggle">
                <input
                  type="checkbox"
                  checked={poll.restrict_voters === true}
                  onChange={(event) => setPoll((current) => ({ ...current, restrict_voters: event.target.checked }))}
                />
                <span>
                  <strong>Restrict to allowed voters (codes or names)</strong>
                  <small>Each code/name can vote once. Add &quot;| Project Name&quot; to hide their own team&apos;s project.</small>
                </span>
              </label>
              <div className="admin-poll-preset-btns">
                <button type="button" className="btn-secondary" onClick={loadRaithonProjectsAndCodes}>
                  + Load RAITHON projects &amp; codes ({RAITHON_PROJECTS.length} / 45)
                </button>
                <button type="button" className="btn-secondary" onClick={loadRaithonList}>
                  + Names only ({RAITHON_PRESENCE_VOTERS.length})
                </button>
              </div>
            </div>

            {poll.restrict_voters && (
              <div className="admin-poll-voters-body">
                <div className="admin-poll-voters-meta">
                  <span>Format: <code>CODE — Name | Project</code> or <code>CODE | Project</code> or plain <code>Name</code></span>
                  <strong>{parsedVoterCount} voter{parsedVoterCount === 1 ? "" : "s"}</strong>
                </div>
                <textarea
                  className="form-text-input admin-poll-voters-textarea"
                  rows="8"
                  value={allowedVotersText}
                  onChange={(event) => setAllowedVotersText(event.target.value)}
                  placeholder={"Hajar_RAI_63861 — Lachhab Hajar | control intelligent\nHind_RAI_94989 — Taifi Hind | DarCheck\n..."}
                />
                <p className="admin-poll-voters-hint">
                  Codes match strictly (case-insensitive) so a typo can never match another person&apos;s code. When a project name is listed after <code>|</code>, that project is automatically hidden from that voter and blocked on the server. Once a code or name votes, it cannot be used again.
                </p>
              </div>
            )}
          </section>

          {error && <p className="admin-inline-error" role="alert">{error}</p>}
        </div>

        <footer>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy || uploadingIndex !== null}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || uploadingIndex !== null}>
            {busy ? "Saving…" : poll.id ? "Save poll" : "Create poll"}
          </button>
        </footer>
      </form>
    </div>
  );
}

function PollResultsView({
  poll,
  options,
  allowedVoters = [],
  votes,
  loading,
  busy,
  onBack,
  onRefresh,
  onCopyLink,
  onToggleStatus,
}) {
  const results = useMemo(() => computePollResults(options, votes), [options, votes]);
  const leaders = results.rows.filter((row) => row.isLeader);

  const votedIds = useMemo(
    () => new Set((votes || []).map((vote) => vote.allowed_voter_id).filter(Boolean).map(String)),
    [votes],
  );
  const remainingVoters = useMemo(
    () => (allowedVoters || []).filter((voter) => !votedIds.has(String(voter.id))),
    [allowedVoters, votedIds],
  );

  return (
    <div className="admin-tab-content admin-forms-page admin-votes-page">
      <div className="admin-view-header">
        <div>
          <h1 className="admin-page-title">{poll.title}</h1>
          <p className="admin-page-desc">
            {poll.description || (poll.allow_multiple ? "Multiple-choice poll" : "Single-choice poll")}
          </p>
        </div>
        <div className="admin-header-actions">
          <button type="button" className="btn-secondary" onClick={onRefresh} disabled={loading || busy}>
            Refresh
          </button>
          {poll.status === "published" && (
            <button type="button" className="btn-secondary" onClick={() => onCopyLink(poll.slug)}>
              Copy link
            </button>
          )}
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => onToggleStatus(poll, poll.status === "published" ? "closed" : "published")}
          >
            {poll.status === "published" ? "Close poll" : "Reopen poll"}
          </button>
          <button type="button" className="btn-secondary" onClick={onBack}>
            ← Back to votes
          </button>
        </div>
      </div>

      <div className="admin-form-stats">
        <span>
          <strong>
            {poll.restrict_voters && allowedVoters.length > 0
              ? `${results.totalVoters} / ${allowedVoters.length}`
              : results.totalVoters}
          </strong>
          {poll.restrict_voters ? "Voters participated" : `Total vote${results.totalVoters === 1 ? "" : "s"}`}
        </span>
        <span>
          <strong>{options.length}</strong>
          Choices
        </span>
        <span>
          <strong className={`admin-poll-status-text is-${poll.status}`}>{poll.status}</strong>
          {leaders.length === 1 ? `Leading: ${leaders[0].label}` : leaders.length > 1 ? "Currently tied" : "Waiting for votes"}
        </span>
      </div>

      {poll.status === "published" && (
        <button
          className="admin-form-copy-link admin-poll-results-link"
          type="button"
          onClick={() => onCopyLink(poll.slug)}
        >
          Share link: {publicPollUrl(poll.slug)}
        </button>
      )}

      {loading ? (
        <div className="admin-panel admin-empty-state">Loading results…</div>
      ) : (
        <>
          <section className="admin-panel admin-poll-results-panel" aria-label="Poll results">
            <div className="admin-poll-results-heading">
              <h2>Results breakdown</h2>
              <span>
                {poll.allow_multiple
                  ? `${results.totalSelections} total selections across ${results.totalVoters} voter${results.totalVoters === 1 ? "" : "s"}`
                  : `${results.totalVoters} total vote${results.totalVoters === 1 ? "" : "s"}`}
              </span>
            </div>

            <div className="admin-poll-bars">
              {results.rows.map((row) => (
                <div className={`admin-poll-bar-item ${row.isLeader ? "is-leader" : ""} ${row.image_url ? "has-image" : ""}`} key={row.id}>
                  {row.image_url && (
                    <div className="admin-poll-result-thumb">
                      <img src={row.image_url} alt={row.label} />
                    </div>
                  )}
                  <div className="admin-poll-bar-content">
                    <div className="admin-poll-bar-meta">
                      <span className="admin-poll-bar-label">
                        {row.label}
                        {row.isLeader && <em>Leading</em>}
                      </span>
                      <span className="admin-poll-bar-count">
                        <strong>{row.count}</strong> vote{row.count === 1 ? "" : "s"} ({row.percent}%)
                      </span>
                    </div>
                    <div className="admin-poll-bar-track" role="progressbar" aria-valuenow={row.percent} aria-valuemin="0" aria-valuemax="100" aria-label={`${row.label}: ${row.percent}%`}>
                      <div className="admin-poll-bar-fill" style={{ width: `${row.percent}%` }} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {votes.length > 0 && (
            <section className="admin-panel admin-poll-activity" aria-label="Votes cast">
              <h3>{poll.restrict_voters ? `People who voted (${votes.length})` : "Recent votes"}</h3>
              <ul>
                {votes.map((vote, index) => {
                  const chosenLabels = (vote.option_ids || [])
                    .map((id) => options.find((opt) => String(opt.id) === String(id))?.label || "Removed choice")
                    .join(", ");
                  return (
                    <li key={vote.id}>
                      <strong>{vote.voter_name || `Vote #${votes.length - index}`}</strong>
                      <span>{chosenLabels}</span>
                      <time dateTime={vote.voted_at}>{new Date(vote.voted_at).toLocaleString()}</time>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {poll.restrict_voters && remainingVoters.length > 0 && (
            <details className="admin-panel admin-poll-remaining">
              <summary>Not voted yet ({remainingVoters.length})</summary>
              <ul>
                {remainingVoters.map((voter) => (
                  <li key={voter.id}>
                    {voter.display_name ? `${voter.display_name} (${voter.full_name})` : voter.full_name}
                    {voter.team_name ? <small className="admin-poll-voter-team"> · {voter.team_name}</small> : null}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}

export default function AdminVotes() {
  const [polls, setPolls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState(null);
  const [resultsView, setResultsView] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const { toast, showToast, clearToast } = useAdminToast();

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setPolls(await listAdminPolls(supabase));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const loadResults = useCallback(async (poll) => {
    try {
      const [{ poll: freshPoll, options, allowedVoters }, votes] = await Promise.all([
        readAdminPoll(supabase, poll.id),
        listPollVotes(supabase, poll.id),
      ]);
      setResultsView({ poll: freshPoll, options, allowedVoters, votes, loading: false });
    } catch (err) {
      showToast(err.message, "error");
    }
  }, [showToast]);

  useEffect(() => {
    const channel = supabase
      .channel("admin-votes-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "poll_votes" }, () => {
        if (resultsView?.poll?.id) {
          loadResults(resultsView.poll);
        } else {
          listAdminPolls(supabase).then(setPolls).catch(() => {});
        }
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadResults, resultsView?.poll]);

  const copyLink = useCallback((slug) => {
    navigator.clipboard.writeText(publicPollUrl(slug)).then(
      () => showToast("Poll link copied. Send it to your friends!"),
      () => showToast("Could not copy the link.", "error"),
    );
  }, [showToast]);

  const openEdit = async (poll) => {
    setBusy(true);
    try {
      setEditor(await readAdminPoll(supabase, poll.id));
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const persist = async (poll, options, allowedVotersText) => {
    setBusy(true);
    try {
      const saved = await saveAdminPoll(supabase, poll, options, allowedVotersText);
      setEditor(null);
      showToast(saved.status === "published" ? "Poll saved and ready to share!" : "Poll saved successfully.");
      await load();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const requestSave = async (poll, options, allowedVotersText) => {
    const clean = validatePollDraft(poll, options, allowedVotersText);
    const voterSummary = clean.poll.restrict_voters
      ? ` Only the ${clean.allowed_voters.length} listed voters can vote once.`
      : "";
    setConfirmation({
      title: clean.poll.id ? "Save these poll changes?" : "Create this poll?",
      message: (clean.poll.status === "published"
        ? `“${clean.poll.title}” will be live at /votes/${clean.poll.slug}.`
        : `“${clean.poll.title}” will be saved as ${clean.poll.status}.`) + voterSummary,
      confirmLabel: clean.poll.id ? "Save poll" : "Create poll",
      action: () => persist(clean.poll, clean.options, allowedVotersText),
    });
  };

  const openResults = async (poll) => {
    setResultsView({ poll, options: [], allowedVoters: [], votes: [], loading: true });
    try {
      const [{ poll: freshPoll, options, allowedVoters }, votes] = await Promise.all([
        readAdminPoll(supabase, poll.id),
        listPollVotes(supabase, poll.id),
      ]);
      setResultsView({ poll: freshPoll, options, allowedVoters, votes, loading: false });
    } catch (err) {
      setResultsView(null);
      showToast(err.message, "error");
    }
  };

  const toggleStatus = async (poll, nextStatus) => {
    setBusy(true);
    try {
      await updateAdminPollStatus(supabase, poll.id, nextStatus);
      showToast(nextStatus === "published" ? "Poll is now open for voting." : "Poll closed.");
      await load();
      if (resultsView?.poll?.id === poll.id) {
        setResultsView((current) => current ? { ...current, poll: { ...current.poll, status: nextStatus } } : current);
      }
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const remove = (poll) => {
    setConfirmation({
      title: "Delete this poll?",
      message: `Delete “${poll.title}” and all of its votes? This cannot be undone.`,
      confirmLabel: "Delete poll",
      tone: "danger",
      action: async () => {
        setBusy(true);
        try {
          await deleteAdminPoll(supabase, poll.id);
          showToast("Poll deleted.");
          await load();
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const counts = useMemo(
    () => ({
      published: polls.filter((poll) => poll.status === "published").length,
      votes: polls.reduce((sum, poll) => sum + poll.vote_count, 0),
    }),
    [polls],
  );

  if (resultsView) {
    return (
      <>
        <AdminToast toast={toast} onClose={clearToast} />
        <PollResultsView
          {...resultsView}
          busy={busy}
          onBack={() => { setResultsView(null); load(); }}
          onRefresh={() => loadResults(resultsView.poll)}
          onCopyLink={copyLink}
          onToggleStatus={toggleStatus}
        />
      </>
    );
  }

  return (
    <div className="admin-tab-content admin-forms-page admin-votes-page">
      <AdminToast toast={toast} onClose={clearToast} />
      <div className="admin-view-header">
        <div>
          <h1 className="admin-page-title">Votes</h1>
          <p className="admin-page-desc">Create polls with images and optional voter lists, share the link, and see live results here.</p>
        </div>
        <div className="admin-header-actions">
          <button className="btn-secondary" type="button" onClick={load} disabled={loading || busy}>
            Refresh
          </button>
          <button
            className="btn-primary"
            type="button"
            onClick={() => setEditor({
              poll: emptyPoll(),
              options: [newPollOption(""), newPollOption("")],
              allowedVoters: [],
            })}
            disabled={busy}
          >
            + Create poll
          </button>
        </div>
      </div>

      <div className="admin-form-stats">
        <span><strong>{polls.length}</strong>Total polls</span>
        <span><strong>{counts.published}</strong>Active</span>
        <span><strong>{counts.votes}</strong>Total votes</span>
      </div>

      {error && <div className="admin-inline-error" role="alert">{error}</div>}

      <div className="admin-forms-grid">
        {loading
          ? [1, 2].map((item) => (
            <div className="admin-panel admin-form-card is-loading" key={item}>
              <span className="skeleton-shimmer skeleton-line" />
            </div>
          ))
          : polls.map((poll) => (
            <article className="admin-panel admin-form-card" key={poll.id}>
              <header>
                <span className={`admin-form-status is-${poll.status}`}>{poll.status}</span>
                <span>
                  {poll.option_count} choices · {poll.allow_multiple ? "Multiple" : "Single"}
                  {poll.restrict_voters ? " · Voter list" : ""}
                </span>
              </header>
              <h2>{poll.title}</h2>
              <p>{poll.description || "No description added."}</p>
              <div className="admin-form-card-meta">
                <strong>{poll.vote_count}</strong>
                <span>vote{poll.vote_count === 1 ? "" : "s"}</span>
                <time dateTime={poll.updated_at}>Updated {new Date(poll.updated_at).toLocaleDateString()}</time>
              </div>
              <div className="admin-form-card-actions">
                <button type="button" className="btn-primary" onClick={() => openResults(poll)} disabled={busy}>
                  Results
                </button>
                <button type="button" className="btn-secondary" onClick={() => openEdit(poll)} disabled={busy}>
                  Edit
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => toggleStatus(poll, poll.status === "published" ? "closed" : "published")}
                >
                  {poll.status === "published" ? "Close" : "Publish"}
                </button>
                {poll.status === "published" && (
                  <a className="btn-secondary" href={`/votes/${poll.slug}`} target="_blank" rel="noreferrer">
                    Open ↗
                  </a>
                )}
                <button type="button" className="btn-secondary btn-danger" onClick={() => remove(poll)} disabled={busy}>
                  Delete
                </button>
              </div>
              {poll.status === "published" && (
                <button className="admin-form-copy-link" type="button" onClick={() => copyLink(poll.slug)}>
                  {publicPollUrl(poll.slug)}
                </button>
              )}
            </article>
          ))}

        {!loading && !polls.length && (
          <div className="admin-panel admin-empty-state">
            No polls yet. Create your first poll, add choices with images, and share the link.
          </div>
        )}
      </div>

      {editor && (
        <PollEditor
          initial={editor}
          busy={busy}
          onClose={() => !busy && setEditor(null)}
          onSave={requestSave}
          showToast={showToast}
        />
      )}

      <AdminConfirmDialog
        confirmation={confirmation}
        busy={busy}
        onCancel={() => setConfirmation(null)}
        onConfirm={async () => {
          const action = confirmation?.action;
          setConfirmation(null);
          await action?.();
        }}
      />
    </div>
  );
}
