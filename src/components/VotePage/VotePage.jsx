import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Footer from "../Footer/Footer";
import { NAV_GALLERY_COLUMN_ONE, NAV_GALLERY_COLUMN_TWO } from "../FullNavMenu/navigationGallery";
import {
  checkPollVoter,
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
  const [nameInput, setNameInput] = useState("");
  const [checkingName, setCheckingName] = useState(false);
  const [nameError, setNameError] = useState("");
  const [verifiedVoter, setVerifiedVoter] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);
  const [selectionError, setSelectionError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [votedIds, setVotedIds] = useState(null);
  const [alreadyVoted, setAlreadyVoted] = useState(false);
  const [justVoted, setJustVoted] = useState(false);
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
    setNameInput("");
    setNameError("");
    setVerifiedVoter(null);
    setSelectedIds([]);
    setSelectionError("");
    setJustVoted(false);
    setAlreadyVoted(false);
    setVotedIds(null);

    readPublicPoll(publicContent, slug)
      .then((data) => {
        if (!active) return;
        setPoll(data);
        // Only use browser-level lock for open polls. Restricted polls always check
        // the entered name against the database so shared phones still work per person.
        if (data && !data.restrict_voters) {
          const localVote = readLocalVote(slug);
          if (localVote) {
            setAlreadyVoted(true);
            setVotedIds(localVote.optionIds);
          }
        }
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
  const excludedSet = useMemo(
    () => new Set((verifiedVoter?.excludedOptionIds || []).map(String)),
    [verifiedVoter],
  );
  const visibleOptions = useMemo(
    () => (excludedSet.size ? options.filter((opt) => !excludedSet.has(String(opt.id))) : options),
    [options, excludedSet],
  );
  const hasAnyImage = useMemo(() => visibleOptions.some((option) => Boolean(option.image_url)), [visibleOptions]);

  const handleCheckName = async (event) => {
    event.preventDefault();
    if (checkingName || !poll?.restrict_voters) return;
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setNameError("Please enter your voting code or full name.");
      return;
    }
    setCheckingName(true);
    setNameError("");
    setLoadError("");
    try {
      const result = await checkPollVoter(publicContent, slug, trimmed);
      if (result?.status === "eligible") {
        setVerifiedVoter({
          rawInput: trimmed,
          matchedName: result.matched_name || trimmed,
          teamName: result.team_name || "",
          excludedOptionIds: Array.isArray(result.excluded_option_ids) ? result.excluded_option_ids.map(String) : [],
          isCode: result.is_code === true,
        });
        setSelectedIds([]);
        setSelectionError("");
      } else if (result?.status === "already_voted") {
        setNameError(
          result.message
            || (result.matched_name
              ? `${result.matched_name} has already voted in this poll.`
              : "You have already voted in this poll."),
        );
      } else if (result?.status === "closed") {
        setPoll((current) => (current ? { ...current, status: "closed" } : current));
      } else {
        setNameError(result?.message || "Your code or name was not found on the allowed voters list.");
      }
    } catch (error) {
      setLoadError(error.message);
    } finally {
      setCheckingName(false);
    }
  };

  const resetToNameCheck = () => {
    setVerifiedVoter(null);
    setNameInput("");
    setNameError("");
    setSelectedIds([]);
    setSelectionError("");
    setAlreadyVoted(false);
    setJustVoted(false);
    setVotedIds(null);
    setLoadError("");
  };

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
    if (poll.restrict_voters && !verifiedVoter) {
      setNameError("Verify your name first before voting.");
      return;
    }
    if (!selectedIds.length) {
      setSelectionError(poll.allow_multiple ? "Select at least one choice." : "Select a choice to vote.");
      return;
    }
    setSubmitting(true);
    setLoadError("");
    try {
      const voterToken = getOrCreateVoterToken(slug);
      await submitPublicVote(
        publicContent,
        slug,
        selectedIds,
        voterToken,
        poll.restrict_voters ? verifiedVoter.rawInput : "",
      );
      if (!poll.restrict_voters) {
        saveLocalVote(slug, selectedIds);
      }
      setVotedIds(selectedIds);
      setJustVoted(true);
      setAlreadyVoted(true);
      requestAnimationFrame(() => successRef.current?.focus());
    } catch (error) {
      if (String(error.message).toLowerCase().includes("already voted")) {
        if (!poll.restrict_voters) saveLocalVote(slug, selectedIds);
        setVerifiedVoter(null);
        setNameError("You have already voted in this poll.");
        if (!poll.restrict_voters) setAlreadyVoted(true);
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
  const needsNameCheck = Boolean(poll?.restrict_voters && !verifiedVoter && !alreadyVoted && !isClosed);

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
                  {alreadyVoted ? "Vote recorded" : isClosed ? "Voting closed" : needsNameCheck ? "Voter verification" : "Voting open"}
                  <span className="reg-season-year">
                    {visibleOptions.length} {visibleOptions.length === 1 ? "choice" : "choices"}
                  </span>
                </div>

                {alreadyVoted ? (
                  <div className="reg-success vote-recorded-box" ref={successRef} tabIndex="-1" role="status">
                    <span className="reg-success-icon" aria-hidden="true">✓</span>
                    <h2>{justVoted && verifiedVoter ? `Thank you, ${verifiedVoter.matchedName}!` : "Thank you for voting!"}</h2>
                    <p>
                      {chosenLabels.length
                        ? `Your vote for “${chosenLabels.join("”, “")}” has been saved.`
                        : "Your vote has already been recorded for this poll."}
                    </p>
                    <div className="vote-success-actions">
                      {poll.restrict_voters && (
                        <button className="reg-retry" type="button" onClick={resetToNameCheck}>
                          Another voter? Check name
                        </button>
                      )}
                      <button className="reg-retry" type="button" onClick={handleClose}>
                        Return to website
                      </button>
                    </div>
                  </div>
                ) : isClosed ? (
                  <div className="dynamic-form-message vote-closed-box" role="status">
                    <h2>This poll is closed.</h2>
                    <p className="reg-intro-copy">Voting has ended. Results are available to the organizer.</p>
                    <button type="button" className="reg-submit" onClick={handleClose}>
                      Return to website
                    </button>
                  </div>
                ) : needsNameCheck ? (
                  <form className="reg-form vote-verify-form" onSubmit={handleCheckName} noValidate aria-busy={checkingName}>
                    <p className="reg-form-hint">
                      Enter your personal voting code (or full name) to continue. Each person can vote once, and your own team&apos;s project will be hidden automatically.
                    </p>
                    <div className="reg-field reg-field-wide">
                      <label htmlFor="vote-voter-name">Your voting code</label>
                      <input
                        id="vote-voter-name"
                        type="text"
                        autoFocus
                        autoComplete="off"
                        maxLength="160"
                        value={nameInput}
                        disabled={checkingName}
                        placeholder="e.g. Hajar_RAI_63861"
                        aria-invalid={Boolean(nameError)}
                        aria-describedby={nameError ? "vote-voter-name-error" : undefined}
                        onChange={(event) => {
                          setNameInput(event.target.value);
                          setNameError("");
                        }}
                      />
                      {nameError && (
                        <span id="vote-voter-name-error" className="reg-field-error" role="alert">
                          {nameError}
                        </span>
                      )}
                    </div>
                    <button className="reg-submit" type="submit" disabled={checkingName}>
                      <span>{checkingName ? "Checking…" : "Verify & continue"}</span>
                      <span aria-hidden="true">↗</span>
                    </button>
                    {loadError && <p className="reg-notice reg-submit-error" role="alert">{loadError}</p>}
                  </form>
                ) : (
                  <form className="reg-form dynamic-public-form" onSubmit={handleSubmit} noValidate aria-busy={submitting}>
                    {verifiedVoter && (
                      <div className="vote-verified-banner">
                        <span>
                          Voting as <strong>{verifiedVoter.matchedName}</strong>
                          {verifiedVoter.teamName && (
                            <small className="vote-excluded-note">
                              Your team&apos;s project ({verifiedVoter.teamName}) is hidden.
                            </small>
                          )}
                        </span>
                        <button type="button" onClick={resetToNameCheck} disabled={submitting}>
                          Change
                        </button>
                      </div>
                    )}
                    <p className="reg-form-hint">
                      {poll.allow_multiple ? "You can select one or more choices." : "Choose one option below."}
                    </p>
                    <fieldset disabled={submitting} className="vote-options-fieldset">
                      <legend className="reg-sr-only">{poll.title} choices</legend>
                      <div className={`dynamic-choice-list vote-choice-list ${hasAnyImage ? "has-images" : ""}`}>
                        {visibleOptions.map((option) => {
                          const checked = selectedIds.includes(option.id);
                          return (
                            <label
                              key={option.id}
                              className={`vote-choice-card ${checked ? "is-selected" : ""} ${option.image_url ? "has-image" : ""}`}
                            >
                              {option.image_url && (
                                <div className="vote-choice-image">
                                  <img src={option.image_url} alt={option.label} loading="lazy" />
                                </div>
                              )}
                              <div className="vote-choice-row">
                                <input
                                  type={poll.allow_multiple ? "checkbox" : "radio"}
                                  name={`poll-${poll.id}`}
                                  checked={checked}
                                  onChange={() => toggleOption(option.id)}
                                />
                                <span>{option.label}</span>
                              </div>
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
