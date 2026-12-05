"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CalendarClock, CalendarDays, Check, ChevronDown, Clock, Pencil, Stethoscope, User, X, Search } from "lucide-react";
import { api } from "../lib/api";
import { locales, usePreferences } from "./Preferences";
import { chatText, localDuration } from "./chat-text";
type Row = { id: string; [key: string]: any };

/** Patient's own appointments: open each upcoming one to update details, change the time (via chat) or cancel. */
export default function MyAppointments({ items, onSaved, initialAppointmentId, initialAction, onBook }: { items: Row[]; onSaved: () => Promise<void>; initialAppointmentId?: string; initialAction?: string; onBook?: () => void }) {
  const { language, t } = usePreferences();
  const c = chatText(language);
  const locale = locales[language];
  const [open, setOpen] = useState(""), [confirmCancel, setConfirmCancel] = useState(""), [busy, setBusy] = useState(""), [notice, setNotice] = useState<Record<string, string>>({});
  const [move, setMove] = useState<{ id: string; day: string; slots: string[]; loading: boolean; chosen: string }>({ id: "", day: "", slots: [], loading: false, chosen: "" });
  const [form, setForm] = useState({ symptoms: "", new_note: "", allergies: "", medications: "", history: "" });
  const when = (s: string) => new Date(s).toLocaleString(locale, { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const [view, setView] = useState<"upcoming" | "history">(() => { const selected = items.find(a => a.id === initialAppointmentId); return selected && !(selected.status === "Confirmed" && new Date(selected.starts_at).getTime() > Date.now()) ? "history" : "upcoming"; });
  const [query, setQuery] = useState("");
  const [historyLimit, setHistoryLimit] = useState(initialAppointmentId ? items.length : 5);
  useEffect(() => {
    if (!initialAppointmentId) return;
    const row = document.getElementById(`patient-visit-${initialAppointmentId}`);
    if (row instanceof HTMLDetailsElement) { row.open = true; row.scrollIntoView({ block: "center", behavior: "smooth" }); row.querySelector("summary")?.focus({ preventScroll: true }); }
    if (initialAction?.startsWith("reschedule")) {
      const appointment = items.find(a => a.id === initialAppointmentId);
      if (appointment) { setOpen(""); setConfirmCancel(""); void loadDay(appointment, days[0]); }
    }
  }, [initialAppointmentId, initialAction]);
  const now = Date.now();
  const upcoming = items.filter(a => a.status === "Confirmed" && new Date(a.starts_at).getTime() > now).sort((a, b) => +new Date(a.starts_at) - +new Date(b.starts_at));
  const past = items.filter(a => !upcoming.includes(a)).sort((a, b) => +new Date(b.starts_at) - +new Date(a.starts_at));

  function edit(a: Row) {
    setOpen(open === a.id ? "" : a.id); setConfirmCancel(""); setMove({ id: "", day: "", slots: [], loading: false, chosen: "" });
    setForm({ symptoms: a.symptoms || "", new_note: "", allergies: a.previsit?.allergies || "", medications: a.previsit?.medications || "", history: a.previsit?.history || "" });
  }
  async function save(a: Row) {
    setBusy(a.id);
    try {
      await api(`/patient/appointments/${a.id}/update`, form);
      setNotice(n => ({ ...n, [a.id]: c("savedNote") })); setOpen(""); await onSaved();
    } catch (e) { setNotice(n => ({ ...n, [a.id]: e instanceof Error ? (e.message === "Nothing changed" ? c("nothingChanged") : e.message) : "Request failed" })); }
    finally { setBusy(""); }
  }
  async function cancel(a: Row) {
    setBusy(a.id);
    try { await api(`/patient/appointments/${a.id}/cancel`, { confirmed: true }); setConfirmCancel(""); await onSaved(); }
    catch (e) { setNotice(n => ({ ...n, [a.id]: e instanceof Error ? e.message : "Request failed" })); }
    finally { setBusy(""); }
  }
  // Change time right here: day -> free times straight from the clinic calendar -> confirm. No AI round trip.
  const istDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const days = Array.from({ length: 10 }, (_, i) => new Date(Date.now() + i * 86400000)).filter(d => new Date(istDay(d) + "T12:00:00+05:30").getDay() !== 0).slice(0, 7).map(istDay);
  async function loadDay(a: Row, day: string) {
    setMove({ id: a.id, day, slots: [], loading: true, chosen: "" });
    try {
      const r = await api(`/availability?doctor=${encodeURIComponent(a.doctor)}&date=${day}`);
      setMove(m => m.id === a.id && m.day === day ? { ...m, slots: r.slots, loading: false } : m);
    } catch (e) { setMove(m => ({ ...m, loading: false })); setNotice(n => ({ ...n, [a.id]: e instanceof Error ? e.message : "Request failed" })); }
  }
  function changeTime(a: Row) {
    setOpen(""); setConfirmCancel("");
    if (move.id === a.id) { setMove({ id: "", day: "", slots: [], loading: false, chosen: "" }); return; }
    loadDay(a, days[0]);
  }
  async function moveTo(a: Row) {
    if (!move.chosen) return;
    setBusy(a.id);
    try {
      await api(`/patient/appointments/${a.id}/reschedule`, { starts_at: move.chosen, confirmed: true });
      setNotice(n => ({ ...n, [a.id]: c("movedTo").replace("{when}", when(move.chosen)) }));
      setMove({ id: "", day: "", slots: [], loading: false, chosen: "" }); await onSaved();
    } catch (e) { setNotice(n => ({ ...n, [a.id]: e instanceof Error ? e.message : "Request failed" })); if (move.day) loadDay(a, move.day); }
    finally { setBusy(""); }
  }
  const dayLabel = (d: string) => new Date(d + "T12:00:00+05:30").toLocaleDateString(locale, { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" });
  const timeLabel = (s: string) => new Date(s).toLocaleTimeString(locale, { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

  const canMove = (a: Row) => a.status === "Confirmed" && ((new Date(a.starts_at).getTime() > Date.now()) ||
    (istDay(new Date(a.starts_at)) === istDay(new Date()) && (a.queue?.state || "booked") === "booked"));
  const card = (a: Row, active: boolean) => <details key={a.id} id={`patient-visit-${a.id}`} className={`kc-appt${active && a.id === upcoming[0]?.id ? " pa-next" : ""}${active ? "" : " past"}${open === a.id ? " open" : ""}`}>
    <summary className="pa-appointment-row">
      <span className="pa-row-date"><b>{new Date(a.starts_at).toLocaleDateString(locale, { timeZone: "Asia/Kolkata", day: "numeric" })}</b><small>{new Date(a.starts_at).toLocaleDateString(locale, { timeZone: "Asia/Kolkata", month: "short" })}</small></span>
      <span className="pa-row-copy"><strong>{a.doctor}</strong><span>{when(a.starts_at)} IST</span><small>{a.attendee_name || t("Patient")}{a.reason ? ` · ${a.reason}` : ""}</small><em className={`badge ${a.status === "Cancelled" ? "grey" : "green"}`}>{active && a.id === upcoming[0]?.id ? t("Your next visit") : t(a.status)}</em></span><ChevronDown size={15}/>
    </summary>
    <div className="kc-appt-main">
      <span className="kc-appt-date"><b>{new Date(a.starts_at).toLocaleDateString(locale, { timeZone: "Asia/Kolkata", day: "numeric" })}</b><small>{new Date(a.starts_at).toLocaleDateString(locale, { timeZone: "Asia/Kolkata", month: "short" })}</small></span>
      <div className="kc-appt-info">
        <strong><Stethoscope size={14} />{a.doctor}</strong>
        <span><Clock size={13} />{when(a.starts_at)} IST</span>
        {a.attendee_name && <span><User size={13} />{c("forWho")}: {a.attendee_name}</span>}
        <p>{a.reason}{a.symptoms ? ` · ${a.symptoms}` : ""}{a.duration ? ` · ${localDuration(a.duration, language)}` : ""}</p>
      </div>
      <span className={`badge ${a.status === "Cancelled" ? "grey" : a.status === "Confirmed" ? "green" : "blue"}`}>{t(a.status)}</span>
    </div>
    {a.patient_updates?.length > 0 && <div className="kc-appt-updates"><small>{c("updatesTitle")}</small>{a.patient_updates.slice(-3).map((u: any, i: number) => <p key={i}>{new Date(u.at).toLocaleString(locale, { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} — {u.text}</p>)}</div>}
    {notice[a.id] && <p className="kc-appt-notice" role="status">{notice[a.id]}</p>}
    {(active || canMove(a)) && <div className="kc-appt-actions">
      {active && <button type="button" className="btn secondary" aria-expanded={open === a.id} disabled={busy === a.id} onClick={() => edit(a)}><Pencil size={14} />{c("update")}</button>}
      <button type="button" className="btn secondary" aria-expanded={move.id === a.id} disabled={busy === a.id} onClick={() => changeTime(a)}><CalendarClock size={14} />{c("changeTime")}</button>
      {active && <button type="button" className="btn secondary kc-danger-text" aria-expanded={confirmCancel === a.id} disabled={busy === a.id} onClick={() => { setConfirmCancel(confirmCancel === a.id ? "" : a.id); setOpen(""); setMove({ id: "", day: "", slots: [], loading: false, chosen: "" }); }}><X size={14} />{c("cancelBtn")}</button>}
    </div>}
    {move.id === a.id && <AppointmentDialog title={c("changeTime")} subtitle={`${a.doctor} · ${when(a.starts_at)} IST`} closeLabel={c("keep")} busy={busy === a.id} onClose={() => setMove({ id: "", day: "", slots: [], loading: false, chosen: "" })}>{notice[a.id] && <p role="status" className="pa-dialog-notice">{notice[a.id]}</p>}<div className="kc-move">
      <small>{c("pickDay")}</small>
      <div className="kc-chips">{days.map(d => <button key={d} type="button" className={`kc-chip${move.day === d ? " on" : ""}`} onClick={() => loadDay(a, d)}>{dayLabel(d)}</button>)}</div>
      <small>{c("pickTime")} · {a.doctor}</small>
      {move.loading ? <p className="kc-move-note">{c("loadingSlots")}</p> : !move.slots.length ? <p className="kc-move-note">{c("noSlots")}</p> :
        <div className="kc-chips">{move.slots.map(s => <button key={s} type="button" className={`kc-chip${move.chosen === s ? " on" : ""}`} onClick={() => setMove(m => ({ ...m, chosen: s }))}>{timeLabel(s)}</button>)}</div>}
      {move.chosen && <div className="kc-appt-confirm kc-move-confirm"><span><s>{when(a.starts_at)}</s> → <strong>{when(move.chosen)}</strong></span><button type="button" className="btn primary" disabled={busy === a.id} onClick={() => moveTo(a)}>{busy === a.id ? c("saving") : c("yesMove")}</button><button type="button" className="btn secondary" onClick={() => setMove(m => ({ ...m, chosen: "" }))}>{c("keep")}</button></div>}
    </div></AppointmentDialog>}
    {active && confirmCancel === a.id && <div className="kc-appt-confirm"><span>{c("actCancel")}</span><button type="button" className="btn danger" disabled={busy === a.id} onClick={() => cancel(a)}>{c("yesCancel")}</button><button type="button" className="btn secondary" onClick={() => setConfirmCancel("")}>{c("keep")}</button></div>}
    {active && open === a.id && <AppointmentDialog title={c("update")} subtitle={`${a.doctor} · ${when(a.starts_at)} IST`} closeLabel={c("keep")} busy={busy === a.id} onClose={() => setOpen("")}>{notice[a.id] && <p role="status" className="pa-dialog-notice">{notice[a.id]}</p>}<form className="kc-prep kc-appt-form" onSubmit={e => { e.preventDefault(); save(a); }}>
      <label><span>{c("symptoms")}</span><textarea value={form.symptoms} maxLength={2000} onChange={e => setForm(f => ({ ...f, symptoms: e.target.value }))} /></label>
      <label><span>{c("newNote")}</span><textarea value={form.new_note} maxLength={1000} onChange={e => setForm(f => ({ ...f, new_note: e.target.value }))} /></label>
      <label><span>{c("allergies")}</span><input value={form.allergies} maxLength={1000} onChange={e => setForm(f => ({ ...f, allergies: e.target.value }))} /></label>
      <label><span>{c("medicines")}</span><input value={form.medications} maxLength={1000} onChange={e => setForm(f => ({ ...f, medications: e.target.value }))} /></label>
      <label><span>{c("history")}</span><input value={form.history} maxLength={2000} onChange={e => setForm(f => ({ ...f, history: e.target.value }))} /></label>
      <div className="voice-actions"><button className="btn primary" disabled={busy === a.id}><Check size={15} />{c("saveChanges")}</button><button type="button" className="btn secondary" onClick={() => setOpen("")}>{c("keep")}</button></div>
    </form></AppointmentDialog>}
  </details>;

  const filtered = (view === "upcoming" ? upcoming : past).filter(a => {
    const content = [a.doctor, a.attendee_name, a.reason, a.purpose, a.id, when(a.starts_at), a.starts_at, t(a.status)].join(" ").normalize("NFKC").toLocaleLowerCase();
    return query.normalize("NFKC").toLocaleLowerCase().trim().split(/\s+/).every(word => content.includes(word));
  });
  const visible = view === "upcoming" ? filtered : filtered.slice(0, historyLimit);
  return <section className="portal-card kc-appts pa-visits" id="patient-visits" aria-label={c("myTitle")}>
    <header className="pa-list-header"><div><h2>{c("myTitle")}</h2><p>{t("Manage your visits in one place.")}</p></div>{onBook && <button type="button" className="btn primary" onClick={onBook}><CalendarDays size={16}/>{t("Book a visit")}</button>}</header>

    <div className="pav-list-tools"><label className="pav-search"><Search size={17}/><input type="search" aria-label={t("Search your appointments")} placeholder={t("Search doctor, patient or visit reason")} value={query} onChange={e => { setQuery(e.target.value); setHistoryLimit(5); }}/></label><div className="pa-tabs" role="group" aria-label={c("myTitle")}>
      <button type="button" aria-pressed={view === "upcoming"} onClick={() => setView("upcoming")}>{c("upcoming")}<span>{upcoming.length}</span></button>
      <button type="button" aria-pressed={view === "history"} onClick={() => setView("history")}>{c("pastTitle")}<span>{past.length}</span></button>
    </div></div>
    <div className="pa-visit-list">{visible.length ? visible.map(a => card(a, view === "upcoming")) : <div className="pa-empty"><CalendarClock size={32}/><h3>{query ? t("No matching appointments") : view === "upcoming" ? t("No upcoming appointments") : t("No past appointments")}</h3><p>{query ? t("Try a different search or clear the filters.") : view === "upcoming" ? t("Choose a doctor and a time that works for you.") : t("Your previous visits will appear here.")}</p>{query ? <button type="button" className="btn secondary" onClick={() => setQuery("")}>{t("Clear search")}</button> : view === "upcoming" && <button type="button" className="btn primary" onClick={onBook}>{t("Book an appointment")}</button>}</div>}</div>
    {view === "history" && filtered.length > historyLimit && <button type="button" className="pa-show-more" onClick={() => setHistoryLimit(n => n + 5)}>{t("Show more")}<ChevronDown size={16}/></button>}
  </section>;
}

function AppointmentDialog({ title, subtitle, closeLabel, busy, onClose, children }: { title: string; subtitle: string; closeLabel: string; busy: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  return <dialog ref={ref} className="pa-detail-dialog" aria-labelledby={titleId} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header className="pa-dialog-header"><div><h2 id={titleId}>{title}</h2><p>{subtitle}</p></div><button type="button" className="pa-dialog-close" aria-label={closeLabel} title={closeLabel} disabled={busy} onClick={onClose}><X size={20}/></button></header>
    <div className="pa-dialog-body">{children}</div>
  </dialog>;
}
