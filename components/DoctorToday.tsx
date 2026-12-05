"use client";
import { useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, BellRing, CalendarCheck2, ClipboardCheck, Clock, PhoneCall, Stethoscope, Users, RefreshCw, Search, Check, X } from "lucide-react";
import { usePreferences } from "./Preferences";
import { api } from "../lib/api";

type Row = { id: string; [key: string]: any };
type FollowupAlert = { id: string; patient: string; rating?: string; doctor_summary?: string };
type FollowupDue = { appointment_id: string; patient: string; reason: string; due: string; overdue?: boolean; booked?: boolean };
type FollowupSummary = { alerts: FollowupAlert[]; follow_ups_due: FollowupDue[]; open: Row[] };

/** Doctor home: what today looks like and what needs a decision, each item one click from where it is handled. */
export default function DoctorToday({ name, email, reviews, callbacks, patients, go, onOpenConsult, onRefresh }: { onRefresh: () => Promise<void>; onOpenConsult: (id: string) => void; name?: string; email: string; reviews: Row[]; callbacks: Row[]; patients: number; go: (tab: string) => void }) {
  const { t, language } = usePreferences();
  const locale = { English: "en-IN", Hindi: "hi-IN", Telugu: "te-IN", Tamil: "ta-IN", Malayalam: "ml-IN" }[language];
  const [queue, setQueue] = useState<Row[] | null>(null), [fu, setFu] = useState<FollowupSummary | null>(null);
  const [loading, setLoading] = useState(false), [errors, setErrors] = useState<string[]>([]), [updated, setUpdated] = useState("");
  const [query, setQuery] = useState(""), [filter, setFilter] = useState("all"), [showAllTasks, setShowAllTasks] = useState(false);
  async function load() {
    setLoading(true); setErrors([]);
    const results = await Promise.allSettled([api("/copilot/queue"), api("/followups"), onRefresh()]);
    const failures: string[] = [];
    if(results[0].status === "fulfilled") setQueue(results[0].value.appointments); else failures.push("Today's schedule could not be refreshed.");
    if(results[1].status === "fulfilled") setFu(results[1].value); else failures.push("Follow-up alerts could not be refreshed.");
    if(results[2].status === "rejected") failures.push("Clinic records could not be refreshed.");
    setErrors(failures); if(!failures.length) setUpdated(new Date().toISOString()); setLoading(false);
  }
  useEffect(() => { void load(); }, []);
  const now = new Date();
  const hour = Number(now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", hour12: false }));
  const greet = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const active = (queue || []).filter(a => a.status !== "Cancelled");
  const remaining = active.filter(a => a.status !== "Completed" && a.status !== "No-show");
  const completed = active.filter(a => a.status === "Completed");
  const pendingReviews = reviews.filter(r => r.status === "Pending");
  const openCalls = callbacks.filter(c => c.status !== "Completed");
  const overdue = (fu?.follow_ups_due || []).filter(d => d.overdue && !d.booked);
  const clock = (iso: string) => new Date(iso).toLocaleTimeString(locale, { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

  const tiles = [
    { icon: CalendarCheck2, n: queue ? remaining.length : "…", label: "Patients left today", sub: queue ? t("{count} booked in total", { count: active.length }) : "", tab: "Consult", tone: "teal" },
    { icon: BellRing, n: fu ? fu.alerts.length : "…", label: "Follow-up alerts", sub: "check-in alerts to review", tab: "Inbox", tone: fu?.alerts.length ? "red" : "teal" },
    { icon: ClipboardCheck, n: pendingReviews.length, label: "Reviews waiting", sub: "reports & drafts to approve", tab: "Reviews", tone: pendingReviews.length ? "amber" : "teal" },
    { icon: PhoneCall, n: openCalls.length, label: "Callback requests", sub: "patients asked to be called", tab: "Inbox", tone: openCalls.length ? "amber" : "teal" },
  ];
  const attention = [
    ...(fu?.alerts || []).map(a => ({ key: "alert-" + a.id, icon: AlertTriangle, tone: "red", title: t("{patient}: follow-up alert", { patient: a.patient }), sub: a.doctor_summary || "Follow-up check-in", tab: "Inbox" })),
    ...pendingReviews.map(r => ({ key: "review-" + r.id, icon: ClipboardCheck, tone: "amber", title: t("{kind} to approve", { kind: t(r.agent === "report_explainer" ? "Report explanation" : "Clinical draft") }), sub: r.provider ? t("Drafted by {provider}", { provider: r.provider }) : "", tab: "Reviews" })),
    ...openCalls.map(c => ({ key: "call-" + c.id, icon: PhoneCall, tone: "amber", title: "Callback requested", sub: c.message, tab: "Inbox" })),
    ...overdue.map(d => ({ key: "due-" + d.appointment_id, icon: Clock, tone: "amber", title: t("{patient}: follow-up overdue", { patient: d.patient }), sub: t("{reason} · due {date}", { reason: d.reason, date: d.due }), tab: "Inbox" })),
  ];

  const schedule = (queue || []).filter(a => (filter === "all" || (filter === "remaining" ? !["Completed", "Cancelled", "No-show"].includes(a.status) : a.status === "Completed")) && `${a.name} ${a.doctor} ${a.reason || ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  const next = [...remaining].sort((a,b) => a.starts_at.localeCompare(b.starts_at))[0];
  return <div className="td-wrap today-workspace">
    <section className="td-hello">
      <div><span className="eyebrow">{now.toLocaleDateString(locale, { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" })}</span>
        <h2>{t(greet)}{name ? `, ${name}` : ""}.</h2>
        <p>{errors.length ? t("Some dashboard information could not be refreshed. See the message below.") : queue == null || fu == null ? t("Loading today…") : remaining.length ? t("{count} patients still to see today.", { count: remaining.length }) + (attention.length ? " " + t("{count} items waiting for you.", { count: attention.length }) : "") : attention.length ? t("No more patients today. {count} items waiting for you.", { count: attention.length }) : t("Nothing waiting. Enjoy the calm.")}</p></div>
      <div className="today-header-actions"><button className="btn secondary" disabled={loading} onClick={load}><RefreshCw size={15}/>{loading ? t("Refreshing…") : t("Refresh overview")}</button><button className="btn primary" onClick={() => next ? onOpenConsult(next.appointment_id) : go("Consult")}><Stethoscope size={16}/>{t("Open Consult")}<ArrowRight size={16}/></button></div>
    </section>

    {errors.length > 0 && <div className="api-error" role="alert">{errors.map(message => t(message)).join(" ")} {t("Previously loaded information may be out of date. Try Refresh overview.")}</div>}
    <div className="today-visit-strip"><div><span className="eyebrow">{next ? t("NEXT UNFINISHED VISIT") : t("TODAY'S PROGRESS")}</span><h3>{next ? `${clock(next.starts_at)} · ${next.name}` : queue ? t("No unfinished visits") : t("Schedule unavailable")}</h3><p>{next ? `${next.doctor} · ${next.reason || t("Consultation")}` : t("Open the schedule or Consult to review your visits.")}</p></div><div className="today-progress"><strong>{queue ? `${completed.length} / ${active.length}` : "—"}</strong><span>{t("visits completed")}</span><progress value={completed.length} max={active.length || 1} aria-label={t("Today's completed visits")}/></div>{next && <button type="button" className="btn secondary" onClick={() => onOpenConsult(next.appointment_id)}>{t("Open visit")}<ArrowRight size={15}/></button>}</div>
    <div className="td-tiles">{tiles.map(x => <button key={t(x.label)} className={`td-tile ${x.tone}`} onClick={() => go(x.tab)}>
      <span className="td-tile-icon"><x.icon size={20} /></span><strong>{x.n}</strong><span>{t(x.label)}</span><small>{t(x.sub)}</small></button>)}</div>

    <div className="td-cols">
      <section className="portal-card td-schedule">
        <div className="portal-card-title"><h2><CalendarCheck2 size={18} /> {t("Today's schedule")}</h2><button className="text-btn" onClick={() => go("Queue")}>{t("Live queue")} <ArrowRight size={14} /></button></div>
        <div className="today-schedule-tools"><div className="today-filters">{[["all","All visits"],["remaining","Unfinished"],["completed","Completed"]].map(([value,label]) => <button type="button" key={value} aria-pressed={filter === value} className={filter === value ? "active" : ""} onClick={() => setFilter(value)}>{t(label)}</button>)}</div><label className="today-search"><Search size={15}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder={t("Find patient or doctor…")} aria-label={t("Search today's appointments")}/>{query && <button type="button" onClick={() => setQuery("")} aria-label={t("Clear schedule search")}><X size={14}/></button>}</label></div>
        {queue == null ? <p className="rr-muted">{loading ? t("Loading…") : t("Schedule unavailable. Try refreshing.")}</p> : !schedule.length ? <p className="portal-empty">{query || filter !== "all" ? t("No visits match this search or filter.") : t("No appointments today.")}</p> :
          <ol className="td-list">{schedule.map(a => <li key={a.appointment_id} className={a.status === "Completed" ? "is-done" : ""}>
            <span className="td-time">{clock(a.starts_at)}</span>
            <button className="td-who" onClick={() => onOpenConsult(a.appointment_id)}><strong>{a.name}</strong><small>{a.one_line}</small></button>
            <span className={`rr-flag ${a.status === "Completed" ? "ok" : a.note_status === "Draft" ? "" : ""}`}>{a.status === "Completed" ? t("Completed") : ["Cancelled", "No-show"].includes(a.status) ? a.status : a.note_status === "Draft" ? t("note draft") : a.doctor?.replace("Dr. ", "Dr ")}</span>
          </li>)}</ol>}
      </section>
      <section className="portal-card td-attention">
        <div className="portal-card-title"><h2><BellRing size={18} /> {t("Needs your attention")}</h2><span className={`badge ${attention.length || errors.length ? "amber" : fu ? "green" : "grey"}`}>{fu ? attention.length : loading ? t("Loading") : t("Unavailable")}</span></div>
        {fu == null && !attention.length ? <p className="portal-empty">{loading ? t("Loading alerts…") : t("Alerts unavailable. Try refreshing.")}</p> : !attention.length ? <p className="portal-empty"><Check size={19}/> {errors.length ? t("Some information is unavailable. Refresh to check your tasks.") : t("All clear.")} {t("Alerts, approvals and callbacks will show up here.")}</p> :
          <ul className="td-list">{(showAllTasks ? attention : attention.slice(0, 6)).map(i => <li key={i.key}><span className={`td-dot ${i.tone}`}><i.icon size={15} /></span>
            <button className="td-who" onClick={() => go(i.tab)}><strong>{t(i.title)}</strong>{i.sub && <small>{i.sub}</small>}</button><ArrowRight size={14} className="td-go" /></li>)}</ul>}
        {attention.length > 6 && <button type="button" className="text-btn today-more" onClick={() => setShowAllTasks(v => !v)}>{showAllTasks ? t("Show fewer tasks") : t("Show all {count} tasks", { count: attention.length })}</button>}
        <div className="today-quicklinks"><button type="button" onClick={() => go("Reviews")}><ClipboardCheck size={15}/>{t("Reviews")}<ArrowRight size={13}/></button><button type="button" onClick={() => go("Inbox")}><BellRing size={15}/>{t("Inbox")}<ArrowRight size={13}/></button><button type="button" onClick={() => go("Patients")}><Users size={15}/>{t("Patients")}<ArrowRight size={13}/></button></div>
      </section>
    </div>
    {updated && <p className="today-updated">{t("Overview updated {time} IST. Reviews and callback counts use the loaded clinic records.", { time: clock(updated) })}</p>}
    <p className="td-foot"><Users size={14}/> {t("{count} patient records · signed in as {email}", { count: patients, email })}</p>
  </div>;
}
