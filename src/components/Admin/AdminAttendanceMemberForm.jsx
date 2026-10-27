import { useState } from "react";
import { DEPARTMENT_NAMES, EST_SAFI_DEPARTMENTS } from "../../constants/registrationConstants";
import { REGISTRATION_YEARS, validateRegistration } from "../../lib/registration";

export default function AdminAttendanceMemberForm({ season, saving, onCancel, onSubmit }) {
  const [draft, setDraft] = useState({ full_name: "", email: "", phone: "", department: "", filiere: "", years_of_study: "", message: "" });
  const [errors, setErrors] = useState({});
  const change = (field, value) => {
    setDraft((current) => ({ ...current, [field]: value, ...(field === "department" ? { filiere: "" } : {}) }));
    setErrors((current) => ({ ...current, [field]: "", ...(field === "department" ? { filiere: "" } : {}) }));
  };
  const submit = (event) => {
    event.preventDefault();
    if (saving) return;
    const next = validateRegistration(draft);
    setErrors(next);
    if (!Object.keys(next).length) onSubmit(draft);
  };
  const fieldError = (field) => errors[field] ? <small className="admin-attendance-field-error" role="alert">{errors[field]}</small> : null;
  return (
    <div className="admin-modal-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onCancel(); }}>
      <form className="admin-modal-dialog admin-attendance-editor" role="dialog" aria-modal="true" aria-labelledby="attendance-member-title" onSubmit={submit}>
        <header className="admin-modal-header">
          <div><p className="admin-eyebrow">Admin enrollment · {season}</p><h2 className="admin-modal-title" id="attendance-member-title">Add a member</h2><p>Add an accepted member to this season and session, even while public registration is closed.</p></div>
          <button type="button" className="admin-modal-close-btn" onClick={onCancel} disabled={saving} aria-label="Close">×</button>
        </header>
        <div className="admin-modal-body admin-attendance-form-grid">
          <label className="admin-attendance-field is-wide"><span>Full name</span><input autoFocus required maxLength="120" className="form-text-input" value={draft.full_name} disabled={saving} aria-invalid={Boolean(errors.full_name)} onChange={(event) => change("full_name", event.target.value)} autoComplete="name" />{fieldError("full_name")}</label>
          <label className="admin-attendance-field"><span>Email</span><input required type="email" maxLength="254" className="form-text-input" value={draft.email} disabled={saving} aria-invalid={Boolean(errors.email)} onChange={(event) => change("email", event.target.value)} autoComplete="email" />{fieldError("email")}</label>
          <label className="admin-attendance-field"><span>Phone</span><input required type="tel" maxLength="30" className="form-text-input" value={draft.phone} disabled={saving} aria-invalid={Boolean(errors.phone)} onChange={(event) => change("phone", event.target.value)} autoComplete="tel" placeholder="+212…" />{fieldError("phone")}</label>
          <label className="admin-attendance-field"><span>Department</span><select required className="form-select-input" value={draft.department} disabled={saving} aria-invalid={Boolean(errors.department)} onChange={(event) => change("department", event.target.value)}><option value="">Choose department</option>{DEPARTMENT_NAMES.map((name) => <option key={name}>{name}</option>)}</select>{fieldError("department")}</label>
          <label className="admin-attendance-field"><span>Filière</span><select required className="form-select-input" value={draft.filiere} disabled={saving || !draft.department} aria-invalid={Boolean(errors.filiere)} onChange={(event) => change("filiere", event.target.value)}><option value="">Choose filière</option>{(EST_SAFI_DEPARTMENTS[draft.department] || []).map((name) => <option key={name}>{name}</option>)}</select>{fieldError("filiere")}</label>
          <label className="admin-attendance-field"><span>Year of study</span><select required className="form-select-input" value={draft.years_of_study} disabled={saving} aria-invalid={Boolean(errors.years_of_study)} onChange={(event) => change("years_of_study", event.target.value)}><option value="">Choose year</option>{REGISTRATION_YEARS.map((year) => <option key={year} value={year}>Year {year}</option>)}</select>{fieldError("years_of_study")}</label>
          <label className="admin-attendance-field is-wide"><span>Message / enrollment note (optional)</span><textarea maxLength="2000" className="form-text-input" value={draft.message} disabled={saving} onChange={(event) => change("message", event.target.value)} rows="3" />{fieldError("message")}</label>
          <p className="admin-attendance-member-hint">The member starts unmarked. Mark them present separately. Existing accepted members with the same email and season are reused; pending or refused applications must be handled in Registrations.</p>
        </div>
        <footer className="admin-modal-footer"><button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>Cancel</button><button type="submit" className="btn-primary" disabled={saving}>{saving ? "Adding…" : "Add accepted member"}</button></footer>
      </form>
    </div>
  );
}
