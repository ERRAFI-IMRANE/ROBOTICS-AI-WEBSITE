import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  computePollResults,
  deleteAdminPoll,
  listAdminPolls,
  listPollVotes,
  newPollOption,
  pollSlug,
  readAdminPoll,
  saveAdminPoll,
  updateAdminPollStatus,
  validatePollDraft,
} from "../../lib/polls";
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
});

const publicPollUrl = (slug) => `${window.location.origin}/votes/${slug}`;

function PollEditor({ initial, busy, onClose, onSave }) {
  const [poll, setPoll] = useState(initial.poll);
  const [options, setOptions] = useState(initial.options);
  const [error, setError] = useState("");
  const slugEdited = useRef(Boolean(initial.poll.slug));

  const setTitle = (title) => {
    setPoll((current) => ({
      ...current,
      title,
      slug: slugEdited.current ? current.slug : pollSlug(title),
    }));
  };

  const updateOption = (index, label) => {
    setOptions((current) => current.map((item, i) => (i === index ? { ...item, label } : item)));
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

  const save = async (event) => {
    event.preventDefault();
    setError("");
    try {
      await onSave(poll, options);
    } catch (saveError) {
      setError(saveError.message);
    }
  };

  return (
    <div
      className="admin-form-editor-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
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
            <p>Write your question, add choices, and share the generated link with friends.</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close poll editor">×</button>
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
                placeholder="Where should we hold the next workshop?"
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
              <h3>Choices</h3>
              <p>{options.length} choice{options.length === 1 ? "" : "s"} · minimum 2</p>
            </div>
            <button type="button" className="btn-secondary" onClick={addOption} disabled={options.length >= 50}>
              + Add choice
            </button>
          </div>

          <div className="admin-poll-options-list">
            {options.map((option, index) => (
              <div className="admin-poll-option-row" key={option.id}>
                <span className="admin-poll-option-index">{index + 1}</span>
                <input
                  className="form-text-input"
                  value={option.label}
                  maxLength="200"
                  placeholder={`Choice ${index + 1}`}
                  aria-label={`Choice ${index + 1}`}
                  onChange={(event) => updateOption(index, event.target.value)}
                />
                <div className="admin-poll-option-controls">
                  <button
                    type="button"
                    onClick={() => moveOption(index, -1)}
                    disabled={index === 0}
                    aria-label={`Move choice ${index + 1} up`}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    onClick={() => moveOption(index, 1)}
                    disabled={index === options.length - 1}
                    aria-label={`Move choice ${index + 1} down`}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="is-remove"
                    onClick={() => removeOption(index)}
                    disabled={options.length <= 2}
                    aria-label={`Remove choice ${index + 1}`}
                  >
                    ×
                  </button>
                </div>
              </div>
            ))}
          </div>

          {error && <p className="admin-inline-error" role="alert">{error}</p>}
        </div>

        <footer>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>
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
          <strong>{results.totalVoters}</strong>
          Total vote{results.totalVoters === 1 ? "" : "s"}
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
                <div className={`admin-poll-bar-item ${row.isLeader ? "is-leader" : ""}`} key={row.id}>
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
              ))}
            </div>
          </section>

          {votes.length > 0 && (
            <section className="admin-panel admin-poll-activity" aria-label="Recent votes">
              <h3>Recent votes</h3>
              <ul>
                {votes.slice(0, 15).map((vote, index) => {
                  const chosenLabels = (vote.option_ids || [])
                    .map((id) => options.find((opt) => String(opt.id) === String(id))?.label || "Removed choice")
                    .join(", ");
                  return (
                    <li key={vote.id}>
                      <strong>Vote #{votes.length - index}</strong>
                      <span>{chosenLabels}</span>
                      <time dateTime={vote.voted_at}>{new Date(vote.voted_at).toLocaleString()}</time>
                    </li>
                  );
                })}
              </ul>
            </section>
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
      const [{ poll: freshPoll, options }, votes] = await Promise.all([
        readAdminPoll(supabase, poll.id),
        listPollVotes(supabase, poll.id),
      ]);
      setResultsView({ poll: freshPoll, options, votes, loading: false });
    } catch (err) {
      showToast(err.message, "error");
    }
  }, [showToast]);

  // Live updates when new votes arrive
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

  const persist = async (poll, options) => {
    setBusy(true);
    try {
      const saved = await saveAdminPoll(supabase, poll, options);
      setEditor(null);
      showToast(saved.status === "published" ? "Poll saved and ready to share!" : "Poll saved successfully.");
      await load();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const requestSave = async (poll, options) => {
    const clean = validatePollDraft(poll, options);
    setConfirmation({
      title: clean.poll.id ? "Save these poll changes?" : "Create this poll?",
      message: clean.poll.status === "published"
        ? `“${clean.poll.title}” will be live at /votes/${clean.poll.slug}.`
        : `“${clean.poll.title}” will be saved as ${clean.poll.status}.`,
      confirmLabel: clean.poll.id ? "Save poll" : "Create poll",
      action: () => persist(clean.poll, clean.options),
    });
  };

  const openResults = async (poll) => {
    setResultsView({ poll, options: [], votes: [], loading: true });
    try {
      const [{ poll: freshPoll, options }, votes] = await Promise.all([
        readAdminPoll(supabase, poll.id),
        listPollVotes(supabase, poll.id),
      ]);
      setResultsView({ poll: freshPoll, options, votes, loading: false });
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
          <p className="admin-page-desc">Create polls with custom choices, share the link, and see live results here.</p>
        </div>
        <div className="admin-header-actions">
          <button className="btn-secondary" type="button" onClick={load} disabled={loading || busy}>
            Refresh
          </button>
          <button
            className="btn-primary"
            type="button"
            onClick={() => setEditor({ poll: emptyPoll(), options: [newPollOption(""), newPollOption("")] })}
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
                <span>{poll.option_count} choices · {poll.allow_multiple ? "Multiple" : "Single"}</span>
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
            No polls yet. Create your first poll, add your choices, and share the link with your friends.
          </div>
        )}
      </div>

      {editor && (
        <PollEditor
          initial={editor}
          busy={busy}
          onClose={() => !busy && setEditor(null)}
          onSave={requestSave}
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
