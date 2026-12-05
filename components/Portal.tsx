"use client";
import Link from "next/link";
import AuthStory from "./AuthStory";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Activity, ArrowRight, BookOpen, BriefcaseMedical, CalendarDays, Check, ClipboardCheck, Clock, FileText, HeartHandshake, HeartPulse, History, House, Inbox, LayoutDashboard, LifeBuoy, ListOrdered, LogOut, PhoneCall, RefreshCw, ShieldCheck, Stethoscope, UserCog, UserRound, Users, type LucideIcon } from "lucide-react";
import Booking from "./Booking";
import PatientOverview from "./PatientOverview";
import PatientHelp from "./PatientHelp";
import PasswordField from "./PasswordField";
import { EmailVerification, PasswordRecovery } from "./EmailAccess";
import PatientAppointments from "./PatientAppointments";
import "../app/patient-workspace.css";
import MyAppointments from "./MyAppointments";
import MyReports from "./MyReports";
import ReviewsWorkspace from "./ReviewsWorkspace";
import { KnowledgeWorkspace, ActivityWorkspace } from "./ClinicResources";
import DoctorCopilot from "./DoctorCopilot";
import DoctorToday from "./DoctorToday";
import DoctorAppointments from "./DoctorAppointments";
import DoctorPatients from "./DoctorPatients";
import LiveQueue from "./LiveQueue";
import TeamPage from "./TeamPage";
import FollowUps from "./FollowUps";
import FollowupsQueue from "./FollowupsQueue";
import DoctorsPage from "./DoctorsPage";
import InboxPage from "./InboxPage";
import Adherence from "./Adherence";
import { PreferenceControls, usePreferences } from "./Preferences";
type Row = {
    id: string;
    [key: string]: any;
};
type User = {
    email: string;
    role: string;
    clinic: string;
    doctor?: string | null;
};
type Data = {
    profile?: Row;
    patient: Row[];
    appointment: Row[];
    review: Row[];
    document: Row[];
    audit: Row[];
    callback: Row[];
    request: Row[];
    report?: Row[];
};
const empty: Data = { patient: [], appointment: [], review: [], document: [], audit: [], callback: [], request: [] };
const languages = ["English", "Hindi", "Telugu", "Tamil", "Malayalam"];
const doctors = ["Dr. Ananya Rao", "Dr. Arjun Menon"];
export { api } from "../lib/api";
import { api } from "../lib/api";
export function Brand() { return <Link href="/" className="logo kedara-brand" aria-label="Nivara Care home"><span className="brand-mark"><svg viewBox="0 0 32 32" width="28" height="28" fill="none" aria-hidden="true"><path d="M9 7v18M23 7 12 17l12 8M5 17h8l4-5 4 5h6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/></svg></span><span className="brand-word">nivara<span>care</span></span><i>✦</i></Link>; }
function Field({ label, name, type = "text", ...rest }: {
    label: string;
    name: string;
    type?: string;
    [key: string]: any;
}) { const { t } = usePreferences(); if (type === "password") return <PasswordField label={label} name={name} {...rest}/>; return <label className="field"><span>{t(label)}</span><input name={name} type={type} required {...rest}/></label>; }
function Select({ label, name, values, ...rest }: {
    label: string;
    name: string;
    values: string[];
    [key: string]: any;
}) { const { t } = usePreferences(); return <label className="field"><span>{t(label)}</span><select name={name} {...rest}>{values.map(v => <option key={v} value={v}>{t(v)}</option>)}</select></label>; }
function Empty({ children }: {
    children: ReactNode;
}) { return <p className="portal-empty">{children}</p>; }
type NavItem = { key: string; icon: LucideIcon; sub: string; group?: string; tone: string };
const PATIENT_NAV: NavItem[] = [
    { key: "Home", icon: House, sub: "Your next steps and messages from your clinic.", tone: "teal" },
    { key: "Appointments", icon: CalendarDays, sub: "Book, change or prepare for a visit.", tone: "blue" },
    { key: "My health", icon: HeartPulse, sub: "Reports, medicines and notes from your doctor.", tone: "rose" },
    { key: "Profile", icon: UserRound, sub: "Your details and what to share before a visit.", tone: "violet" },
    { key: "Help", icon: LifeBuoy, sub: "Reach the clinic reception.", tone: "amber" },
];
const DOCTOR_NAV: NavItem[] = [
    { key: "Today", icon: LayoutDashboard, sub: "Your day at a glance.", tone: "teal" },
    { key: "Consult", icon: Stethoscope, group: "Clinic", sub: "Patient briefs, the AI scribe and the copilot.", tone: "teal" },
    { key: "Queue", icon: ListOrdered, group: "Clinic", sub: "Who is waiting, who is next – patients see it live.", tone: "blue" },
    { key: "Appointments", icon: CalendarDays, group: "Clinic", sub: "All bookings, and booking on a patient's behalf.", tone: "blue" },
    { key: "Patients", icon: Users, group: "Clinic", sub: "Patient records and how they are taking their medicines.", tone: "violet" },
    { key: "Doctors", icon: BriefcaseMedical, group: "Clinic", sub: "Who works here, their specialties, hours and today's load.", tone: "teal" },
    { key: "Inbox", icon: Inbox, group: "Care", sub: "Follow-up alerts, check-in replies, follow-ups due and callbacks.", tone: "rose" },
    { key: "Reviews", icon: ClipboardCheck, group: "Care", sub: "Approve AI drafts before patients see them.", tone: "amber" },
    { key: "Knowledge", icon: BookOpen, group: "Setup", sub: "Approved clinic sources the assistants may use.", tone: "slate" },
    { key: "Activity", icon: History, group: "Setup", sub: "Everything saved, for audit.", tone: "slate" },
    { key: "Team", icon: UserCog, group: "Setup", sub: "Doctor and receptionist accounts.", tone: "slate" },
];
// Old section names (buttons, links and events elsewhere) still land in the right place.
const ALIAS: Record<string, [string, string?]> = {
    "Overview": ["Today"], "Copilot": ["Consult"], "Follow-ups & queue": ["Queue"], "Clinical review": ["Reviews"], "Requests": ["Inbox"],
    "Medicines & adherence": ["Patients", "medicines"], "AI workflows": ["Reviews"],
    "Reports & medicines": ["My health", "reports"], "My medicines": ["My health", "medicines"], "Ask a question": ["My health", "assistant"], "Care notes": ["My health", "notes"], "My details": ["Profile"], "Reception": ["Help"],
};
function ist(value: string) { return new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) + " IST"; }
export default function Portal({ kind }: {
    kind: "doctor" | "patient";
}) {
    const { language, t } = usePreferences();
    const patient = kind === "patient";
    const [pendingSignup, setPendingSignup] = useState<Record<string, any> | null>(null), [signupChallenge, setSignupChallenge] = useState(""), [recovery, setRecovery] = useState(false);
    const [user, setUser] = useState<User | null>(null), [data, setData] = useState<Data>(empty), [checking, setChecking] = useState(true), [register, setRegister] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState(""), [tab, setTabRaw] = useState(patient ? "Home" : "Today"), [healthy, setHealthy] = useState(false), [subView, setSubView] = useState("");
    const [bookDoctor, setBookDoctor] = useState(doctors[0]), [bookDate, setBookDate] = useState(""), [slots, setSlots] = useState<string[]>([]), [slot, setSlot] = useState(""), [loadingSlots, setLoadingSlots] = useState(false);
    const [focusConsult, setFocusConsult] = useState("");
    const [focusAppointment, setFocusAppointment] = useState("");
    const [focusAppointmentAction, setFocusAppointmentAction] = useState("");
    const [focusPatient, setFocusPatient] = useState("");
    const [focusDoctor, setFocusDoctor] = useState("");
    function setTab(next: string) {
        const [target, sub] = ALIAS[next] || [next];
        const resolved = target === "Today" && patient ? "Home" : target;
        setFocusAppointment(""); setFocusAppointmentAction(""); setTabRaw(resolved); setSubView(sub || ""); setFocusDoctor(""); if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
    }
    useEffect(() => {
      const open = (event: Event) => {
        const detail = (event as CustomEvent).detail;
        if (!detail || typeof detail.id !== "string" || detail.action !== "reschedule") return;
        setTab("Appointments"); setFocusAppointment(detail.id); setFocusAppointmentAction(`reschedule-${Date.now()}`);
      };
      window.addEventListener("kedara-open-appointment", open);
      return () => window.removeEventListener("kedara-open-appointment", open);
    }, []);
    const correct = user && (patient ? user.role === "patient" : ["owner", "doctor"].includes(user.role));
    useEffect(() => { const go = (e: Event) => { const t = (e as CustomEvent).detail; if (typeof t === "string") { setTab(t); setMessage(""); setError(""); } }; window.addEventListener("kedara-tab", go); return () => window.removeEventListener("kedara-tab", go); }, []);
    async function refresh() { const d = await api(patient ? "/patient/workspace" : "/workspace"); setData({ ...empty, ...d }); }
    async function act(fn: () => Promise<void>) {
        setBusy(true);
        setError("");
        setMessage("");
        try {
            await fn();
        }
        catch (e) {
            setError(e instanceof Error ? e.message : "Unable to complete request");
        }
        finally {
            setBusy(false);
        }
    }
    useEffect(() => {
        let active = true;
        api("/health").then(() => {
            if (active)
                setHealthy(true);
        }).catch(() => { });
        api("/me").then(async (u) => {
            if (!active)
                return;
            setUser(u);
            if (patient ? u.role === "patient" : ["doctor", "owner"].includes(u.role)) {
                const d = await api(patient ? "/patient/workspace" : "/workspace");
                if (active)
                    setData({ ...empty, ...d });
            }
        }).catch(() => { }).finally(() => {
            if (active)
                setChecking(false);
        });
        return () => { active = false; };
    }, [patient]);
    useEffect(() => {
        if (!correct || !bookDate)
            return;
        let active = true;
        setLoadingSlots(true);
        setSlots([]);
        setSlot("");
        api(`/availability?doctor=${encodeURIComponent(bookDoctor)}&date=${bookDate}`).then(d => {
            if (active)
                setSlots(d.slots);
        }).catch(e => {
            if (active)
                setError(e.message);
        }).finally(() => {
            if (active)
                setLoadingSlots(false);
        });
        return () => { active = false; };
    }, [bookDate, bookDoctor, correct, data.appointment]);
    async function signOut() { await act(async () => { await api("/auth/logout", {}); setUser(null); setData(empty); setTab("Overview"); setMessage("Signed out securely."); }); }
    function submitLogin(e: FormEvent<HTMLFormElement>) { e.preventDefault(); const f = new FormData(e.currentTarget); act(async () => { await api("/auth/login", { email: f.get("email"), password: f.get("password"), portal: kind }); const u = await api("/me"); setUser(u); await refresh(); setMessage("Signed in. Your records are loaded from the clinic database."); }); }
    function submitSignup(e: FormEvent<HTMLFormElement>) { e.preventDefault(); const f = new FormData(e.currentTarget); const body = { name: f.get("name"), email: f.get("email"), phone: f.get("phone"), age: Number(f.get("age")), language: f.get("language"), gender: f.get("gender"), password: f.get("password"), consent: true }; act(async () => { const result = await api("/auth/email-code", { email: body.email, purpose: "register" }); setPendingSignup(body); setSignupChallenge(result.challenge_id); }); }
    async function completeSignup(code: string, challenge: string) {
      if (!pendingSignup) return;
      await api("/auth/register-patient", { ...pendingSignup, challenge_id: challenge, code });
      const credentials = { email: pendingSignup.email, password: pendingSignup.password, portal: "patient" };
      setPendingSignup(null); setSignupChallenge(""); setRegister(false);
      await api("/auth/login", credentials); setUser(await api("/me")); await refresh(); setMessage("Your email is verified and your account is ready.");
    }

    const patientName = (id: string) => data.patient.find(p => p.id === id)?.name || data.profile?.name || "Patient";
    const patientSelect = <label className="field"><span>{t("Patient")}</span><select name="patient_id" required><option value="">{t("Choose a patient")}</option>{data.patient.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select></label>;
    const bookingForm = <Booking patient={patient} profile={data.profile} patients={data.patient} onSaved={refresh}/>;
    const appointments = patient ? <MyAppointments items={data.appointment} onSaved={refresh} initialAppointmentId={focusAppointment}/> : <section className="portal-card"><div className="portal-card-title"><h2>{patient ? t("Your appointments") : t("Clinic appointments")}</h2><span>{data.appointment.length}</span></div>{!data.appointment.length && <Empty>{t("No appointments yet. Book a visit to get started.")}</Empty>}{data.appointment.map(a => <article className="portal-record" key={a.id}><div><strong>{patient ? a.doctor : patientName(a.patient_id)}</strong><p>{ist(a.starts_at)}{!patient && ` · ${a.doctor}`}</p><p>{a.attendee_name && <strong>{a.attendee_name} · </strong>}{a.reason}</p><p>{t(a.purpose || "General consultation")} · {t("Preferred language")}: {a.preferred_language || "English"}</p>{a.duration && <p>{t("How long has this been happening? (optional)")}: {a.duration}</p>}{a.symptoms && <p>{t("Symptoms or details (optional)")}: {a.symptoms}</p>}{!patient && a.attendee_details && <p>{t("Age")}: {a.attendee_details.age} · {t("Gender")}: {t(a.attendee_details.gender)} · {a.attendee_details.phone}</p>}{!patient && a.chat_summary && <p className="kc-doc-note"><strong>Chat summary:</strong> {a.chat_summary}</p>}{!patient && a.previsit && <p className="kc-doc-note"><strong>Pre-visit answers:</strong> Allergies: {a.previsit.allergies || "—"} · Medicines: {a.previsit.medications || "—"} · History: {a.previsit.history || "—"}{a.previsit.notes ? ` · Notes: ${a.previsit.notes}` : ""}</p>}{!patient && a.patient_updates?.length > 0 && <p className="kc-doc-note"><strong>Patient updates:</strong> {a.patient_updates.slice(-3).map((u: any) => `${ist(u.at)} — ${u.text}`).join(" | ")}</p>}{a.rescheduled_from && <p className="kc-doc-note">Rescheduled from {ist(a.rescheduled_from)}</p>}{a.cancelled_by === "patient" && <p className="kc-doc-note">Cancelled by patient</p>}</div><span className={`badge ${a.status === "Cancelled" ? "grey" : "green"}`}>{t(a.status)}</span>{!patient && a.status === "Confirmed" && <button disabled={busy} className="btn secondary" onClick={() => act(async () => { await api(`/appointments/${a.id}`, { status: "Checked in" }, "PATCH"); await refresh(); setMessage("Patient checked in."); })}>{t("Check in")}</button>}</article>)}</section>;
    return <div className={`portal-shell ${patient ? "patient-portal" : "clinic-portal"}`}><header className="portal-header"><Brand /><nav><PreferenceControls /><Link href="/doctor" className={!patient ? "current" : ""}>{t("Doctor portal")}</Link><Link href="/patient" className={patient ? "current" : ""}>{t("Patient portal")}</Link>{user && <button onClick={signOut} disabled={busy} aria-label={t("Sign out")} title={t("Sign out")}><LogOut size={15}/>{t("Sign out")}</button>}</nav></header>
    {checking ? <main className="portal-loading"><Activity /><p>{t("Opening your secure workspace\u2026")}</p></main> : !correct ? <main className="portal-auth"><AuthStory patient={patient}/>
      <section className="portal-card portal-login">{user ? <><h2>You’re signed in to another portal</h2><p>This account is a {user.role} account. Use its portal, or sign out to use another account.</p><Link className="btn primary" href={user.role === "patient" ? "/patient" : "/doctor"}>Open my portal <ArrowRight size={16}/></Link><button className="btn secondary" onClick={signOut}>{t("Sign out")}</button></> : <><span className="eyebrow">{patient ? "PATIENT ACCESS" : "CLINIC ACCESS"}</span><h2>{register ? t("Create your patient account") : patient ? t("Patient sign in") : t("Doctor / admin sign in")}</h2><p>{register ? t("Verify your email before your account is created.") : t("Welcome back. Sign in to continue.")}</p>{!patient && <div className="admin-login-hint"><ShieldCheck size={19}/><div><strong>{t("Clinic administrator?")}</strong><p>{t("Use your administrator email and password here. After signing in, open Team to create doctor accounts.")}</p></div></div>}{recovery ? <PasswordRecovery onBack={() => { setRecovery(false); setError(""); }}/> : pendingSignup ? <EmailVerification email={String(pendingSignup.email)} initialChallenge={signupChallenge} onVerify={completeSignup} onBack={() => { setPendingSignup(null); setSignupChallenge(""); }}/>: <><form className="portal-form" onSubmit={register ? submitSignup : submitLogin}>{register && <><Field label="Full name" name="name" minLength={2} maxLength={80} autoComplete="name"/><div className="form-row"><Field label="Mobile number" name="phone" type="tel" pattern="[6-9][0-9]{9}" title="10-digit Indian mobile number" autoComplete="tel"/><Field label="Age" name="age" type="number" min={0} max={120}/></div><Select label="Gender" name="gender" values={["Prefer not to say", "Female", "Male", "Non-binary", "Other"]}/><Select label="Preferred language" name="language" values={languages}/></>}<Field label="Email address" name="email" type="email" autoComplete="username"/><Field label="Password" name="password" type="password" minLength={register ? 8 : 1} autoComplete={register ? "new-password" : "current-password"}/>{register && <><small>{t("Use at least 8 characters.")}</small><label className="checkbox-row"><input type="checkbox" required/>{t("I consent to creating an account and storing my submitted details with this clinic.")}</label></>}<button className="btn primary full" disabled={busy}>{busy ? t("Please wait\u2026") : register ? t("Send verification code") : t("Sign in")}<ArrowRight size={16}/></button></form>{patient ? <button className="portal-switch" onClick={() => { setRegister(!register); setError(""); }}>{register ? t("Already registered? Sign in") : t("New patient? Create an account")}</button> : <p className="portal-small">{t("Doctor accounts are created by the clinic administrator. Contact your clinic if you need access.")}</p>}{!register && <button type="button" className="portal-switch" disabled={busy} onClick={() => { setRecovery(true); setError(""); setMessage(""); }}>{t("Forgot password?")}</button>}</>}<div className="portal-connection"><i className={healthy ? "dot" : "dot offline"}/>{healthy ? t("Clinic system available") : "Unable to reach the clinic system"}</div></>}</section></main> : <div className="portal-workspace"><aside className="portal-nav"><div className="portal-identity"><span className="eyebrow">{t(patient ? "PATIENT WORKSPACE" : user.role === "owner" ? "ADMIN · WHOLE CLINIC" : "DOCTOR WORKSPACE")}</span><strong>{patient ? data.profile?.name : user.doctor ? user.doctor : user.role === "owner" ? t("Clinic administrator") : t("Your clinic")}</strong><small>{user.email}</small></div><nav className="pv-nav">{(patient ? PATIENT_NAV : DOCTOR_NAV).filter(item => !["Team", "Activity"].includes(item.key) || user.role === "owner").map((item, i, list) => {
            const badge = item.key === "Reviews" ? data.review.filter(r => r.status === "Pending").length : item.key === "Inbox" ? data.callback.filter(c => c.status !== "Completed").length : 0;
            return <div key={item.key} className="pv-nav-item">{item.group && item.group !== list[i - 1]?.group && <span className="pv-group">{t(item.group)}</span>}
              <button className={`${tab === item.key ? "active" : ""} tone-${item.tone}`} aria-current={tab === item.key ? "page" : undefined} onClick={() => { setTab(item.key); setMessage(""); setError(""); }}>
                <span className="portal-menu-icon pv-icon" aria-hidden="true"><item.icon size={18}/></span><span className="pv-label">{t(item.key)}</span>{badge > 0 && <span className="pv-badge">{badge}</span>}</button></div>; })}</nav><div className="portal-nav-foot"><ShieldCheck size={18}/><p>{patient ? t("Your account shows only your own records.") : t("Clinical drafts require your review.")}</p></div></aside><main className="portal-content">{(() => { const item = (patient ? PATIENT_NAV : DOCTOR_NAV).find(n => n.key === tab) || (patient ? PATIENT_NAV : DOCTOR_NAV)[0]; return <div className="portal-heading pv-heading"><span className={`pv-heading-icon tone-${item.tone}`}><item.icon size={24}/></span><div><span className="eyebrow">{patient ? data.profile?.name?.split(" ")[0] || "Nivara Care" : t("Nivara Care clinic")}</span><h1>{tab === "Home" ? `${t("Welcome")}${data.profile?.name ? ", " + data.profile.name.split(" ")[0] : ""}.` : t(item.key)}</h1><p>{t(item.sub)}</p></div><button disabled={busy} className="btn secondary" onClick={() => act(async () => { await refresh(); setMessage("Latest records loaded from the clinic database."); })}><RefreshCw size={15}/><span className="pv-hide-sm">{t("Refresh records")}</span></button></div>; })()}
      {patient && tab === "Home" && <PatientOverview profile={data.profile} appointments={data.appointment} notes={data.review.length} navigate={setTab} onOpenAppointment={id => { setTab("Appointments"); setFocusAppointment(id); }} queue={<FollowUps only="queue" queueLayout="cards"/>} messages={<FollowUps only="messages" onAskQuestion={() => setTab("Ask a question")}/> }/>}
      {!patient && tab === "Today" && <DoctorToday onRefresh={refresh} onOpenConsult={id => { setFocusConsult(id); setTab("Consult"); }} name={user.doctor || undefined} email={user.email} reviews={data.review} callbacks={data.callback} patients={data.patient.length} go={setTab}/>}
      {tab === "Appointments" && (patient ? <PatientAppointments profile={data.profile} items={data.appointment} onSaved={refresh} initialAppointmentId={focusAppointment} initialAction={focusAppointmentAction}/> : <DoctorAppointments key={focusDoctor || "all"} initialDoctor={focusDoctor || undefined} items={data.appointment} patients={data.patient} bookingForm={bookingForm}/>)}
      {patient && tab === "Profile" && <div className="portal-columns"><section className="portal-card portal-form"><h2>{t("Your registered details")}</h2><dl className="portal-details">{[["Name", data.profile?.name], ["Mobile", "+91 " + data.profile?.phone], ["Language", data.profile?.language], ["Age", data.profile?.age], ["Gender", t(data.profile?.gender || "Prefer not to say")], ["Email", user.email], ["Patient ID", data.profile?.id]].map(([k, v]) => <div key={k}><dt>{t(String(k))}</dt><dd>{v}</dd></div>)}</dl><p>{t("Contact the clinic to correct your identity or contact details.")}</p></section><form className="portal-card portal-form" onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); act(async () => { await api("/patient/intake", Object.fromEntries(f), "PATCH"); await refresh(); setMessage("Visit details saved. Your doctor can now see them."); }); }}><h2>{t("Prepare for your visit")}</h2><p>{t("Share what you know. Enter \u201CUnknown\u201D when you\u2019re unsure.")}</p><Field label="Reason for visit / reported history" name="reason" defaultValue={data.profile?.reason} maxLength={3000}/><Field label="Allergies" name="allergies" defaultValue={data.profile?.allergies} maxLength={1000}/><Field label="Current medications" name="medications" defaultValue={data.profile?.medications} maxLength={1000}/><button className="btn primary" disabled={busy}>{t("Save visit details")}<Check size={15}/></button></form></div>}
      {patient && tab === "My health" && <div className="mh-workspace"><nav className="mh-nav" aria-label={t("My health")}>{[["assistant", "Ask a question", "Reports, medicines or a message to your doctor.", HeartHandshake], ["medicines", "My medicines", "Check times and manage reminders.", BriefcaseMedical], ["reports", "My reports", "View documents or add a new one.", FileText], ["notes", "Doctor's advice", "Read advice approved by your doctor.", BookOpen]].map(([k, label, description, Icon]: any) => <button type="button" key={k} aria-pressed={(subView || "assistant") === k} className={(subView || "assistant") === k ? "active" : ""} onClick={() => setSubView(k)}><Icon size={20}/><span className="mh-task-text"><strong>{t(label)}</strong><small>{t(description)}</small></span>{k === "notes" && data.review.length > 0 && <small>{data.review.length}</small>}</button>)}</nav>
        {subView === "notes" ? <section className="mh-notes portal-card"><header><span className="mh-section-icon"><ShieldCheck size={22}/></span><div><h2>{t("Notes approved by your doctor")}</h2><p>{t("Draft and rejected notes are never shown here.")}</p></div></header>{!data.review.length && <Empty>{t("No approved notes yet. They appear after your doctor reviews them.")}</Empty>}<div className="mh-note-list">{data.review.map(r => <details className="portal-note mh-note" key={r.id}><summary><FileText size={19}/><span><strong>{t("Care notes")}</strong><small>{ist(r.created)}</small></span><span className="badge green">{t("Doctor approved")}</span></summary><p>{r.content}</p></details>)}</div></section> : <MyReports view={subView === "medicines" ? "medicines" : subView === "reports" ? "reports" : "assistant"} onNavigate={setSubView}/>}</div>}
      {!patient && tab === "Consult" && <DoctorCopilot key={focusConsult || "consult"} initialAppointmentId={focusConsult} onOpenPatient={id => { setFocusPatient(id); setSubView("directory"); setTab("Patients"); }} onVisitChanged={refresh}/>}
      {!patient && tab === "Queue" && <LiveQueue only={user.doctor || undefined} initial={focusDoctor || undefined} />}
      {!patient && tab === "Doctors" && <DoctorsPage isOwner={user.role === "owner"} go={(next, doctor) => { setTab(next); setFocusDoctor(doctor || ""); }} />}
      {patient && tab === "Help" && <PatientHelp requests={data.request} phone={data.profile?.phone} navigate={setTab} onSaved={refresh}/>}
      {!patient && tab === "Patients" && <div className="pv-sub"><div className="pv-seg" role="tablist">{[["directory", "Patient records", Users], ["medicines", "Medicines & questions", Activity]].map(([k, label, Icon]: any) => <button key={k} role="tab" aria-selected={(subView || "directory") === k} className={(subView || "directory") === k ? "active" : ""} onClick={() => setSubView(k)}><Icon size={15}/>{label}</button>)}</div>
        {(subView || "directory") === "medicines" ? <Adherence /> : <DoctorPatients key={focusPatient || "directory"} initialPatientId={focusPatient} patients={data.patient} appointments={data.appointment} addForm={<form className="portal-card portal-form" onSubmit={e => { e.preventDefault(); const form = e.currentTarget, f = new FormData(form); act(async () => { await api("/patients", { ...Object.fromEntries(f), age: Number(f.get("age")) }); await refresh(); form.reset(); setMessage("Patient record saved. This staff-created record does not create a patient login."); }); }}><h2>{t("Add a patient record")}</h2><p>Patients can also create their own account from the patient portal.</p><Field label="Full name" name="name" minLength={2}/><Field label="Mobile number" name="phone" pattern="[6-9][0-9]{9}" type="tel"/><Field label="Age" name="age" type="number" min={0} max={120}/><Select label="Gender" name="gender" values={["Prefer not to say", "Female", "Male", "Non-binary", "Other"]}/><Select label="Preferred language" name="language" values={languages}/><Field label="Reason for visit" name="reason"/><button className="btn primary" disabled={busy}>{t("Save patient")}<Check size={15}/></button></form>}/>}</div>}
      {!patient && tab === "Reviews" && <ReviewsWorkspace reviews={data.review} reports={data.report || []} patientName={patientName} onDone={async message => { await refresh(); setMessage(message); }}/>}
      {!patient && tab === "AI workflows" && <div className="portal-columns"><form className="portal-card portal-form" onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); act(async () => { const r = await api("/workflows", Object.fromEntries(f)); await refresh(); setTab("Clinical review"); setMessage(r.provider === "unavailable" ? "AI provider is not configured. The source was preserved for staff review; no AI-generated clinical answer was created." : "Draft created and held for clinical review."); }); }}><h2>{t("Start a care workflow")}</h2>{patientSelect}<label className="field"><span>{t("Assistant")}</span><select name="agent"><option value="visit_prep">{t("Visit preparation")}</option><option value="scribe">{t("Medical scribe")}</option><option value="follow_up">{t("Follow-up")}</option><option value="receptionist">{t("Receptionist")}</option></select></label><Select label="Response language" name="language" values={languages}/><label className="field"><span>Source transcript or reported facts</span><textarea name="input" minLength={2} maxLength={12000} required/></label><button className="btn primary" disabled={busy || !data.patient.length}>{busy ? "Processing…" : "Create draft"}<ArrowRight size={16}/></button></form><section className="portal-card portal-form"><h2>Review stays with you.</h2><p>The workflow retrieves approved clinic sources, saves its state, and pauses clinical drafts for your review.</p><p>If a model cannot respond, its source is preserved for staff to take over. AI and web speech providers are connected. Telephone calling still needs a separate connection.</p></section></div>}
      {!patient && tab === "Knowledge" && <KnowledgeWorkspace documents={data.document} onSaved={async () => { await refresh(); setMessage("Approved source saved to the clinic knowledge library."); }}/> }
      {!patient && tab === "Inbox" && <InboxPage callbacks={data.callback} patients={data.patient} patientName={patientName} go={setTab} onCallbackDone={async id => { await api(`/callbacks/${id}`, {}, "PATCH"); await refresh(); setMessage("Callback marked done."); }}/>}
      {!patient && tab === "Activity" && user.role === "owner" && <ActivityWorkspace records={data.audit}/> }
      {!patient && tab === "Team" && user.role === "owner" && <TeamPage onMessage={setMessage}/>}
    </main></div>}
    {(error || message) && <div className={`portal-feedback ${error ? "is-error" : ""}`} role={error ? "alert" : "status"}><span>{error || message}</span><button aria-label="Dismiss notification" onClick={() => { setError(""); setMessage(""); }}>×</button></div>}
    <footer className="portal-footer"><span>Nivara Care · {t("Your care, your way.")}</span><span>{t("Web voice booking")} · {t("Phone booking trial")}</span></footer>
  </div>;
}

