"use client";
import { usePreferences } from "./Preferences";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Eye, EyeOff, KeyRound, Trash2, Link2, Loader2, Mail, ShieldCheck, Stethoscope, UserCog, UserPlus, Search, RefreshCw, X, ChevronDown } from "lucide-react";
import { api } from "../lib/api";

type Staff = { id: string; email: string; role: string; doctor: string | null };

/** A "new password" box the browser will not autofill with the admin's own saved password, with show/hide. */
function NewPassword({ name, value, onChange }: { name: string; value?: string; onChange?: (v: string) => void }) {
  const { t } = usePreferences();
  const [show, setShow] = useState(false), [ready, setReady] = useState(false);
  return <span className="tm-pass">
    <input name={name} type={show ? "text" : "password"} minLength={8} required autoComplete="new-password" data-lpignore="true" data-1p-ignore="true"
      readOnly={!ready} onFocus={() => setReady(true)} value={value} onChange={e => onChange?.(e.target.value)} placeholder={t("at least 8 characters")} />
    <button type="button" onClick={() => setShow(v => !v)} aria-label={show ? t("Hide password") : t("Show password")}>{show ? <EyeOff size={15} /> : <Eye size={15} />}</button>
  </span>;
}

/** Owner only: create staff logins and link every doctor login to exactly one doctor. */
export default function TeamPage({ onMessage }: { onMessage: (m: string) => void }) {
  const { t } = usePreferences();
  const [staff, setStaff] = useState<Staff[]>([]), [doctors, setDoctors] = useState<string[]>([]), [role, setRole] = useState("doctor"), [busy, setBusy] = useState(""), [error, setError] = useState(""), [loading, setLoading] = useState(true);
  const [query, setQuery] = useState(""), [filter, setFilter] = useState("all"), [adding, setAdding] = useState(false), [open, setOpen] = useState("");
  const [resetFor, setResetFor] = useState(""), [newPass, setNewPass] = useState(""), [removeFor, setRemoveFor] = useState(""), [links, setLinks] = useState<Record<string,string>>({});
  const [createDoctor, setCreateDoctor] = useState("");
  const createForm = useRef<HTMLFormElement>(null);
  useEffect(() => { if(adding) createForm.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [adding, createDoctor]);
  async function load() {
    setLoading(true); setError("");
    try { const d = await api("/staff"); setStaff(d.staff); setDoctors(d.doctors); }
    catch(e) { setError(e instanceof Error ? e.message : "Could not load the team"); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const form=e.currentTarget, f=new FormData(form); setBusy("create"); setError("");
    try {
      const r = await api("/staff", { email:f.get("staff_email"), password:f.get("staff_new_password"), role, ...(role === "doctor" ? {doctor:createDoctor} : {}) });
      form.reset(); setRole("doctor"); setCreateDoctor(""); setAdding(false); await load();
      onMessage(r.role === "doctor" ? `Login created for ${r.doctor}. They will see only their own appointments and patients.` : "Receptionist login created.");
    } catch(e) { setError(e instanceof Error ? e.message : "Could not create the login"); } finally { setBusy(""); }
  }
  async function link(s: Staff) {
    const doctor=links[s.id]; if(!doctor || doctor === s.doctor) return;
    setBusy(s.id); setError("");
    try { await api(`/staff/${s.id}/doctor`, {doctor}); await load(); setLinks(previous => { const next={...previous}; delete next[s.id]; return next; }); onMessage(`Doctor link updated to ${doctor}.`); }
    catch(e) { setError(e instanceof Error ? e.message : "Could not update the doctor link"); } finally { setBusy(""); }
  }
  async function remove(s: Staff) {
    setBusy(s.id); setError("");
    try { await api(`/staff/${s.id}/remove`, {confirmed:true}); setRemoveFor(""); setOpen(""); await load(); onMessage(`Access removed for ${s.email}. Clinical records are retained.`); }
    catch(e) { setError(e instanceof Error ? e.message : "Could not remove access"); } finally { setBusy(""); }
  }
  async function resetPassword(s: Staff) {
    if(newPass.length < 8) return; setBusy(s.id); setError("");
    try { await api(`/staff/${s.id}/password`, {password:newPass}); setResetFor(""); setNewPass(""); onMessage(`Password updated for ${s.email}. Existing sessions have been signed out.`); }
    catch(e) { setError(e instanceof Error ? e.message : "Could not update the password"); } finally { setBusy(""); }
  }
  const taken = new Set(staff.filter(s => s.role === "doctor" && s.doctor).map(s => s.doctor));
  const missing = doctors.filter(d => !taken.has(d));
  const unlinked = staff.filter(s => s.role === "doctor" && !s.doctor).length;
  const filtered = staff.filter(s => (filter === "all" || (filter === "unlinked" ? s.role === "doctor" && !s.doctor : s.role === filter)) && `${s.email} ${s.doctor || ""} ${s.role === "owner" ? "administrator" : s.role}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b) => Number(a.role !== "owner")-Number(b.role !== "owner") || Number(!!a.doctor)-Number(!!b.doctor) || a.email.localeCompare(b.email));
  function toggle(s: Staff) { setOpen(open === s.id ? "" : s.id); setResetFor(""); setNewPass(""); setRemoveFor(""); }
  return <div className="team-workspace">
    <section className="team-banner"><div><span className="team-icon"><UserCog size={24}/></span><span><h2>{t("Your clinic team")}</h2><p>{t("Manage staff logins, doctor links and access from one place.")}</p></span></div><div><button type="button" className="btn secondary" disabled={loading || !!busy} onClick={load}><RefreshCw size={15}/>{t("Refresh")}</button><button type="button" className="btn primary" disabled={loading || !!busy} onClick={() => setAdding(v => !v)}>{adding ? <X size={16}/> : <UserPlus size={16}/>} {adding ? t("Close form") : t("Add team member")}</button></div></section>
    <div className="team-stats"><div><span>{t("Clinic logins")}</span><strong>{staff.length}</strong></div><div><span>{t("Doctors with a login")}</span><strong>{taken.size} / {doctors.length}</strong></div><div><span>{t("Doctor links needed")}</span><strong>{unlinked}</strong></div></div>
    {error && <p role="alert" className="api-error">{error}</p>}
    <div className={`team-columns ${adding ? "with-form" : ""}`}>
      <section className="team-directory" aria-busy={loading}><div className="team-tools"><label className="team-search"><Search size={17}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder={t("Search email, doctor or role…")} aria-label={t("Search team")}/>{query && <button type="button" aria-label={t("Clear team search")} onClick={() => setQuery("")}><X size={14}/></button>}</label><select aria-label={t("Filter staff role")} value={filter} onChange={e => setFilter(e.target.value)}><option value="all">{t("All roles")}</option><option value="doctor">{t("Doctors")}</option><option value="receptionist">{t("Receptionists")}</option><option value="owner">{t("Administrators")}</option><option value="unlinked">{t("Doctor link needed")}</option></select></div>
        <div className="team-results"><span>{loading ? t("Loading team…") : t("{v0} accounts", { v0: filtered.length })}</span><span><ShieldCheck size={13}/>{t("Administrator controls")}</span></div>
        <ul className="team-members">{filtered.map(s => <li key={s.id} className={!s.doctor && s.role === "doctor" ? "needs-link" : ""}>
          <button type="button" className="team-member-head" aria-expanded={open === s.id} onClick={() => toggle(s)}><span className={`tm-role ${s.role}`}>{s.role === "owner" ? <ShieldCheck size={19}/> : s.role === "doctor" ? <Stethoscope size={19}/> : <UserCog size={19}/>}</span><span className="team-who"><strong>{s.role === "doctor" ? s.doctor || t("Doctor link needed") : s.role === "owner" ? t("Clinic administrator") : t("Receptionist")}</strong><small>{s.email}</small></span><span className="team-role-label">{s.role === "owner" ? t("Admin") : t(s.role)}</span><ChevronDown size={16} className={open === s.id ? "is-open" : ""}/></button>
          <div className="team-member-detail" hidden={open !== s.id}><p className="team-scope"><ShieldCheck size={16}/>{s.role === "owner" ? t("Administrator access across this clinic. This account cannot be removed here.") : s.role === "doctor" ? s.doctor ? t("Access is limited to this doctor's appointments and patients.") : t("This doctor cannot access the workspace until linked to a doctor.") : t("Front-desk access. This role does not use the doctor/patient sign-in page.")}</p>
            {s.role === "doctor" && <div className="team-link"><label className="field"><span>{t("Linked doctor")}</span><select value={links[s.id] ?? s.doctor ?? ""} disabled={!!busy} onChange={e => setLinks(previous => ({...previous,[s.id]:e.target.value}))}><option value="" disabled>{t("Choose a doctor…")}</option>{doctors.map(d => <option key={d} value={d}>{d}{taken.has(d) && d !== s.doctor ? t(" (has a login)") : ""}</option>)}</select></label><button type="button" className="btn secondary" disabled={!!busy || !links[s.id] || links[s.id] === s.doctor} onClick={() => link(s)}><Link2 size={14}/>{busy === s.id ? t("Saving…") : t("Save doctor link")}</button>{links[s.id] && links[s.id] !== s.doctor && <p>{t("Saving will switch this login to")} {links[s.id]}{t("'s patients and appointments.")}</p>}</div>}
            {s.role !== "owner" && <div className="team-account-actions"><button type="button" className="btn secondary" disabled={!!busy} onClick={() => { setResetFor(resetFor === s.id ? "" : s.id); setNewPass(""); setRemoveFor(""); }}><KeyRound size={14}/>{t("Set new password")}</button><button type="button" className="text-btn tm-remove" disabled={!!busy} onClick={() => { setRemoveFor(s.id); setResetFor(""); setNewPass(""); }}><Trash2 size={14}/>{t("Remove access")}</button></div>}
            {resetFor === s.id && <form className="team-password-form" onSubmit={e => { e.preventDefault(); void resetPassword(s); }}><label className="field"><span>{t("New password for")} {s.email}</span><NewPassword name={`reset_${s.id}`} value={newPass} onChange={setNewPass}/></label><p>{t("Use at least 8 characters. Saving signs this account out of existing sessions.")}</p><button className="btn primary" disabled={!!busy || newPass.length < 8}>{busy === s.id ? t("Saving…") : t("Save new password")}</button><button type="button" className="text-btn" disabled={!!busy} onClick={() => { setResetFor(""); setNewPass(""); }}>{t("Cancel")}</button></form>}
            {removeFor === s.id && <div className="team-remove-confirm"><p>{t("Remove login access for")} <strong>{s.email}</strong>{t("? Existing sessions will end. Patient and clinical records remain.")}</p><button type="button" className="btn danger" disabled={!!busy} onClick={() => remove(s)}><Trash2 size={14}/>{busy === s.id ? t("Removing…") : t("Confirm removal")}</button><button type="button" className="btn secondary" disabled={!!busy} onClick={() => setRemoveFor("")}>{t("Keep account")}</button></div>}
          </div>
        </li>)}</ul>
        {!loading && !filtered.length && <div className="team-empty"><UserCog size={30}/><h3>{staff.length ? t("No matching team members") : t("No staff accounts loaded")}</h3><p>{staff.length ? t("Try another search or role filter.") : t("Refresh the list or add a team member.")}</p></div>}
      </section>
      <form ref={createForm} className="portal-card portal-form tm-new team-create" hidden={!adding} onSubmit={create}><div className="team-form-head"><h2><UserPlus size={19}/>{t("Create a staff login")}</h2><button type="button" className="text-btn" aria-label={t("Close create login")} disabled={!!busy} onClick={() => setAdding(false)}><X size={18}/></button></div><p>{t("Choose a role and assign each doctor login to its clinic doctor.")}</p>
        <label className="field"><span>{t("Role")}</span><select name="role" value={role} disabled={!!busy} onChange={e => setRole(e.target.value)}><option value="doctor">{t("Doctor")}</option><option value="receptionist">{t("Receptionist")}</option></select></label>
        {role === "doctor" ? <label className="field"><span>{t("This login belongs to")}</span><select name="doctor" required value={createDoctor} disabled={!!busy} onChange={e => setCreateDoctor(e.target.value)}><option value="" disabled>{t("Choose a doctor…")}</option>{doctors.map(d => <option key={d} value={d}>{d}{taken.has(d) ? t(" (already has a login)") : ""}</option>)}</select></label> : <p className="team-scope">{t("Receptionist accounts have front-desk API access; the current doctor/patient sign-in page does not accept this role.")}</p>}
        <label className="field"><span>{t("Email")}</span><input name="staff_email" type="email" required maxLength={254} autoComplete="off" disabled={!!busy} placeholder={t("doctor@yourclinic.com")}/></label><label className="field"><span>{t("First password")}</span><NewPassword name="staff_new_password"/></label><p className="team-help">{t("At least 8 characters. Share the password privately; creating a login does not send an invitation email.")}</p><button className="btn primary" disabled={!!busy || loading}>{busy === "create" ? <Loader2 size={15} className="kc-spin"/> : <Check size={15}/>}{t("Create login")}</button>
      </form>
    </div>
    <section className="team-coverage"><header><h3><Stethoscope size={17}/>{t("Doctor login coverage")}</h3><span>{missing.length} {t("without a login")}</span></header><p>{t("These clinic doctors do not have a linked login yet.")}</p><div>{missing.map(d => <button type="button" key={d} disabled={loading || !!busy} onClick={() => { setCreateDoctor(d); setRole("doctor"); setAdding(true); }}><UserPlus size={14}/>{d}</button>)}</div>{!!doctors.length && !missing.length && !loading && <p>{t("Every listed doctor has at least one linked login.")}</p>}</section>
  </div>;
}
