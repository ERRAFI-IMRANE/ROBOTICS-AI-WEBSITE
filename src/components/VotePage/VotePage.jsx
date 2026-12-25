import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Footer from "../Footer/Footer";
import { NAV_GALLERY_COLUMN_ONE, NAV_GALLERY_COLUMN_TWO } from "../FullNavMenu/navigationGallery";
import {
  getOrCreateVoterToken,
  readLocalVote,
  readPublicPoll,
  saveLocalVote,
  submitPublicVote,
} from "../../lib/polls";
import { publicContent } from "../../lib/supabaseClient";
import "../RegistrationPage/RegistrationPage.css";
import "../DynamicFormPage/DynamicFormPage.css";
import "./VotePage.css";

export default function VotePage({ slug, onBack, onOpenAdmin, onNavigateRegister }) {
  const [poll, setPoll] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selectedIds, setSelectedIds] = useState([]);
  const [selectionError, setSelectionError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [votedIds, setVotedIds] = useState(null);
  const [alreadyVoted, setAlreadyVoted] = useState(false);
  const successRef = useRef(null);
  const [animateIn, setAnimateIn] = useState(false);
  const closeTimer = useRef(null);

  const handleClose = useCallback(() => {
    if (closeTimer.current) return;
    setAnimateIn(false);
    closeTimer.current = setTimeout(onBack, 380);
  }, [onBack]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
    const raf = requestAnimationFrame(() => setAnimateIn(true));
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(closeTimer.current);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape" && !["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) {
        handleClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleClose]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    const localVote = readLocalVote(slug);
    if (localVote) {
      setAlreadyVoted(true);
      setVotedIds(localVote.optionIds);
    } else {
      setAlreadyVoted(false);
      setVotedIds(null);
    }
    readPublicPoll(publicContent, slug)
      .then((data) => {
        if (!active) return;
        setPoll(data);
      })
      .catch((error) => {
        if (active) setLoadError(error.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug]);

  const options = useMemo(() => poll?.poll_options || [], [poll]);

  const toggleOption = (optionId) => {
    setSelectionError("");
    if (poll?.allow_multiple) {
      setSelectedIds((current) => (
        current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId]
      ));
    } else {
      setSelectedIds([optionId]);
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (submitting || alreadyVoted || poll?.status !== "published") return;
    if (!selectedIds.length) {
      setSelectionError(poll.allow_multiple ? "Select at least one choice." : "Select a choice to vote.");
      return;
    }
    setSubmitting(true);
    setLoadError("");
    try {
      const voterToken = getOrCreateVoterToken(slug);
      await submitPublicVote(publicContent, slug, selectedIds, voterToken);
      saveLocalVote(slug, selectedIds);
      setVotedIds(selectedIds);
      setAlreadyVoted(true);
      requestAnimationFrame(() => successRef.current?.focus());
    } catch (error) {
      if (String(error.message).toLowerCase().includes("already voted")) {
        saveLocalVote(slug, selectedIds);
        setAlreadyVoted(true);
      } else {
        setLoadError(error.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const chosenLabels = useMemo(() => {
    if (!votedIds?.length || !options.length) return [];
    return votedIds
      .map((id) => options.find((opt) => String(opt.id) === String(id))?.label)
      .filter(Boolean);
  }, [votedIds, options]);

  const isClosed = poll?.status === "closed";

  return (
    <div className={`reg-nav-overlay ${animateIn ? "is-visible" : ""} dynamic-form-page vote-public-page`}>
      <div className="reg-nav-topography" aria-hidden="true">
        <svg viewBox="0 0 1440 900" fill="none" preserveAspectRatio="xMidYMid slice">
          <path d="M-100 200 C 200 150 400 350 700 250 C1000 150 1200 400 1600 300" stroke="rgba(37,99,235,.12)" strokeWidth="1.5" />
          <path d="M-80 320 C250 260 450 480 800 360 C1100 240 1300 520 1650 420" stroke="rgba(15,23,42,.06)" strokeWidth="1.5" />
          <path d="M-50 450 C300 380 500 600 850 480 C1150 360 1350 640 1700 550" stroke="rgba(37,99,235,.10)" strokeWidth="1.5" />
        </svg>
      </div>

      <header className="reg-nav-header-bar">
        <div className="header-left">
          <a href="/" onClick={(event) => { event.preventDefault(); handleClose(); }} className="nav-brand-link" aria-label="RAI Robotics home">
            <img src="/RAI/club-icon-light.png" alt="RAI Robotics Logo" height="70" className="nav-brand-logo" />
          </a>
        </div>
        <div className="header-right">
          <button type="button" className="reg-btn-header-close" onClick={handleClose} aria-label="Return to website">
            <span className="dash-bar close-bar-1" />
            <span className="dash-bar close-bar-2" />
          </button>
        </div>
      </header>

      <main className="reg-nav-body">
        <div className="reg-nav-left-content">
          <section className="reg-application dynamic-form-shell" aria-labelledby={poll ? "public-poll-title" : undefined}>
            {loading ? (
              <div className="dynamic-form-message" role="status">Loading poll…</div>
            ) : !poll ? (
              <div className="dynamic-form-message reg-intro">
                <h1>Poll unavailable</h1>
                <p className="reg-intro-copy">
                  {loadError || "This poll does not exist or is still a draft."}
                </p>
                <button type="button" className="reg-submit" onClick={handleClose}>
                  Return to website
                </button>
              </div>
            ) : (
              <>
                <div className="reg-intro">
                  <p className="reg-eyebrow">EST SAFI / ROBOTICS &amp; AI CLUB</p>
                  <h1 id="public-poll-title">{poll.title}</h1>
                  {poll.description && <p className="reg-intro-copy">{poll.description}</p>}
                </div>

                <div className="reg-season" role="status">
                  <span className={`reg-status-dot ${isClosed ? "is-closed" : "is-open"}`} />
                  {alreadyVoted ? "Vote recorded" : isClosed ? "Voting closed" : "Voting open"}
                  <span className="reg-season-year">
                    {options.length} {options.length === 1 ? "choice" : "choices"}
                  </span>
                </div>

                {alreadyVoted ? (
                  <div className="reg-success vote-recorded-box" ref={successRef} tabIndex="-1" role="status">
                    <span className="reg-success-icon" aria-hidden="true">✓</span>
                    <h2>Thank you for voting!</h2>
                    <p>
                      {chosenLabels.length
                        ? `Your vote for “${chosenLabels.join("”, “")}” has been saved.`
                        : "Your vote has already been recorded for this poll."}
                    </p>
                    <button className="reg-retry" type="button" onClick={handleClose}>
                      Return to website
                    </button>
                  </div>
                ) : isClosed ? (
                  <div className="dynamic-form-message vote-closed-box" role="status">
                    <h2>This poll is closed.</h2>
                    <p className="reg-intro-copy">Voting has ended. Results are available to the organizer.</p>
                    <button type="button" className="reg-submit" onClick={handleClose}>
                      Return to website
                    </button>
                  </div>
                ) : (
                  <form className="reg-form dynamic-public-form" onSubmit={handleSubmit} noValidate aria-busy={submitting}>
                    <p className="reg-form-hint">
                      {poll.allow_multiple ? "You can select one or more choices." : "Choose one option below."}
                    </p>
                    <fieldset disabled={submitting} className="vote-options-fieldset">
                      <legend className="reg-sr-only">{poll.title} choices</legend>
                      <div className="dynamic-choice-list vote-choice-list">
                        {options.map((option) => {
                          const checked = selectedIds.includes(option.id);
                          return (
                            <label key={option.id} className={`vote-choice-card ${checked ? "is-selected" : ""}`}>
                              <input
                                type={poll.allow_multiple ? "checkbox" : "radio"}
                                name={`poll-${poll.id}`}
                                checked={checked}
                                onChange={() => toggleOption(option.id)}
                              />
                              <span>{option.label}</span>
                            </label>
                          );
                        })}
                      </div>
                      {selectionError && <span className="reg-field-error vote-selection-error" role="alert">{selectionError}</span>}
                      <button className="reg-submit" type="submit">
                        <span>{submitting ? "Submitting vote…" : "Submit vote"}</span>
                        <span aria-hidden="true">↗</span>
                      </button>
                    </fieldset>
                    {loadError && <p className="reg-notice reg-submit-error" role="alert">{loadError}</p>}
                  </form>
                )}
              </>
            )}
          </section>
        </div>

        <div className="reg-nav-right-gallery">
          <div className="reg-nav-infinite-columns">
            {[[...NAV_GALLERY_COLUMN_ONE, ...NAV_GALLERY_COLUMN_ONE], [...NAV_GALLERY_COLUMN_TWO, ...NAV_GALLERY_COLUMN_TWO]].map((images, column) => (
              <div className={`infinite-col ${column ? "col-down" : "col-up"}`} key={column}>
                <div className="infinite-col-track">
                  {images.map((image, index) => (
                    <div className="reg-nav-img-card" key={`${image.src}-${index}`}>
                      <div className="reg-nav-img-wrapper">
                        <img src={image.src} alt={image.alt} loading="lazy" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </main>

      <Footer onOpenAdmin={onOpenAdmin} onNavigateRegister={onNavigateRegister} />
    </div>
  );
}
