"use client";
import { usePreferences } from "./Preferences";
import { useEffect, useState } from "react";
import { AlertTriangle, BellRing, CalendarClock, Check, Clock, HeartPulse, Loader2, MessageCircle, Play, RefreshCw, Square, UserCheck, UserX, Users } from "lucide-react";
import { api } from "../lib/api";

type Row = Record<string, any>;
const ist = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
const istDate = (iso: string) => new Date(iso.length === 10 ? iso + "T00:00:00+05:30" : iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
const TYPE: Record<string, string> = { post_visit: "2-day check-in", followup_due: "Follow-up reminder", tests_due: "Tests reminder", missed_doses: "Missed doses", earlier_slot: "Earlier-slot offer" };
const STATE: Record<string, string> = { booked: "Not arrived", waiting: "Waiting", called: "Called", in_consult: "With doctor" };

/** Agent 4 (doctor side): live queue + follow-up alerts. */
export default function FollowupsQueue({ view = "all" }: { view?: "all" | "queue" | "inbox" }) {
  const { t } = usePreferences();
  const [doctors, setDoctors] = useState<string[]>([]), [doctor, setDoctor] = useState(""), [live, setLive] = useState<Row | null>(null);
  const [fu, setFu] = useState<Row | null>(null), [busy, setBusy] = useState(""), [error, setError] = useState(""), [notice, setNotice] = useState("");
  useEffect(() => { api("/doctors").then(d => { const names = d.doctors.map((x: Row) => x.name); setDoctors(names); setDoctor(n => n || names[0]); }).catch(() => {}); }, []);
  async function loadQueue() { if (!doctor) return; try { setLive(await api(`/queue/live?doctor=${encodeURIComponent(doctor)}`)); } catch (e) { setError(e instanceof Error ? e.message : ""); } }
  async function loadFollowups() { try { setFu(await api("/followups")); } catch (e) { setError(e instanceof Error ? e.message : ""); } }
  const showQueue = view !== "inbox", showInbox = view !== "queue";
  useEffect(() => { if (!showQueue) return; void loadQueue(); const id = setInterval(loadQueue, 15000); return () => clearInterval(id); }, [doctor, showQueue]);
  useEffect(() => { if (!showInbox) return; void loadFollowups(); const id = setInterval(loadFollowups, 60000); return () => clearInterval(id); }, [showInbox]);

  async function act(id: string, action: string) {
    setBusy(id + action); setError("");
    try { const r = await api(`/queue/${id}/action`, { action }); setLive(l => ({ ...l, ...r.queue })); await loadQueue(); if (action === "no_show") setNotice(r.offered ? `Slot freed – offered to ${r.offered} later patient(s); first to accept moves up.` : "Marked as no-show."); }
    catch (e) { setError(e instanceof Error ? e.message : "Failed"); } finally { setBusy(""); }
  }
  const noShows = new Set<string>(live?.possible_no_shows || []);

  return <div className={`fq-wrap view-${view}`}>
    {showQueue && <section className="portal-card fq-queue">
      <div className="portal-card-title"><h2><Users size={18} /> {t("Live queue")}</h2>
        <div className="fq-tools"><select value={doctor} onChange={e => setDoctor(e.target.value)} aria-label={t("Doctor")}>{doctors.map(d => <option key={d}>{d}</option>)}</select>
          <button className="text-btn" onClick={loadQueue} aria-label={t("Refresh")}><RefreshCw size={14} /></button></div></div>
      {live && <p className="rr-muted"><Clock size={14} /> {t("Avg consultation today")} {live.consult_minutes} {t("min ·")} {live.running_late_min >= 5 ? <b>running {live.running_late_min} min late</b> : t("on time")} {t("· patients see their place and wait time live")}</p>}
      {notice && <p className="rr-ok">{notice}</p>}
      {live && !live.queue.length && <p className="portal-empty">{t("No one waiting for")} {doctor} {t("today.")}</p>}
      <ul className="fq-list">{live?.queue.map((r: Row, i: number) => <li key={r.appointment_id} className={`is-${r.state}${noShows.has(r.appointment_id) ? " is-late" : ""}`}>
        <span className="fq-n">{i + 1}</span>
        <div className="fq-who"><strong>{r.name}</strong><small>{r.reason} {t("· booked")} {ist(r.booked)}{r.missing ? "" : t(" · ETA {v0}{v1}", { v0: ist(r.eta), v1: r.delay_min >= 5 ? ` (+${r.delay_min} min)` : "" })}</small>
          <span className={`rr-flag ${r.state === "waiting" ? "ok" : r.state === "booked" ? "" : "high"}`}>{STATE[r.state] || r.state}{r.arrived_at ? t(" since {v0}", { v0: ist(r.arrived_at) }) : ""}</span>
          {noShows.has(r.appointment_id) && <span className="rr-flag high">{t("15+ min late – no-show?")}</span>}</div>
        <div className="fq-actions">
          {r.state === "booked" && <button className="btn secondary" disabled={!!busy} onClick={() => act(r.appointment_id, "arrived")}><UserCheck size={14} />{t("Arrived")}</button>}
          {(r.state === "waiting" || r.state === "booked") && <button className="btn secondary" disabled={!!busy} onClick={() => act(r.appointment_id, "call")}><BellRing size={14} />{t("Call")}</button>}
          {r.state !== "in_consult" && <button className="btn primary" disabled={!!busy} onClick={() => act(r.appointment_id, "start")}><Play size={14} />{t("Start")}</button>}
          {r.state === "in_consult" && <button className="btn primary" disabled={!!busy} onClick={() => act(r.appointment_id, "done")}><Square size={14} />{t("Done")}</button>}
          {r.state === "booked" && <button className="btn secondary" disabled={!!busy} onClick={() => act(r.appointment_id, "no_show")}><UserX size={14} />{t("No-show")}</button>}
        </div></li>)}</ul>
    </section>}
    {showInbox && <>

    <section className="portal-card fq-alerts">
      <div className="portal-card-title"><h2><AlertTriangle size={18} /> {t("Needs your attention")}</h2><span className="badge amber">{fu?.alerts.length ?? 0}</span></div>
      {fu && !fu.alerts.length && <p className="portal-empty">{t("No alerts. Patients who say they feel worse, or mention warning signs, appear here.")}</p>}
      {fu?.alerts.map((a: Row) => <Alert key={a.id} a={a} onDone={loadFollowups} />)}
    </section>

    <section className="portal-card">
      <div className="portal-card-title"><h2><CalendarClock size={18} /> {t("Follow-ups due")}</h2></div>
      {fu && !fu.follow_ups_due.length && <p className="portal-empty">{t("None. Follow-ups set in the Copilot scribe appear here.")}</p>}
      <ul className="fq-simple">{fu?.follow_ups_due.map((d: Row) => <li key={d.appointment_id}><b>{d.patient}</b> · {d.doctor} {t("· due")} {istDate(d.due)} · {d.reason}
        <span className={`rr-flag ${d.booked ? "ok" : d.overdue ? "high" : ""}`}>{d.booked ? t("booked") : d.overdue ? t("overdue – not booked") : t("not booked yet")}</span></li>)}</ul>
    </section>

    <section className="portal-card">
      <div className="portal-card-title"><h2><HeartPulse size={18} /> {t("Check-in replies")}</h2></div>
      {fu && !fu.answers.length && <p className="portal-empty">{t("No replies yet.")}</p>}
      <ul className="fq-simple">{fu?.answers.map((a: Row) => <li key={a.id}><b>{a.patient}</b> · {TYPE[a.type] || a.type} · <span className={`rr-flag ${a.rating === "worse" ? "high" : a.rating === "better" ? "ok" : ""}`}>{a.rating || "replied"}</span>
        <br /><small className="rr-muted">{a.doctor_summary || a.messages?.filter((m: Row) => m.role === "user").map((m: Row) => m.text).join(" / ")}</small></li>)}</ul>
      {!!fu?.open.length && <details className="cp-more" open><summary>{fu.open.length} {t("check-in(s) waiting for the patient")}</summary>
        <ul className="fq-simple">{fu.open.map((o: Row) => <li key={o.id}>{o.patient} · {TYPE[o.type] || o.type}
          {Object.entries(o.delivery || {}).map(([ch, d]: [string, any]) => <span key={ch} className={`rr-flag ${d.status === "accepted" ? "ok" : d.status === "pending" || d.status === "dispatching" ? "" : "high"}`} title={d.detail || ""}>{ch}: {d.status}</span>)}
          {!Object.keys(o.delivery || {}).length && <span className="rr-flag">{t("in-app only")}</span>}</li>)}</ul></details>}
      {!!fu?.scheduled.length && <details className="cp-more"><summary>{fu.scheduled.length} {t("check-ins scheduled")}</summary>
        <ul className="fq-simple">{fu.scheduled.map((s: Row) => <li key={s.id}>{s.patient} · {TYPE[s.type] || s.type} · {istDate(s.due)}</li>)}</ul></details>}
    </section>
    </>}
    {error && <p className="api-error">{error}</p>}
  </div>;
}

function Alert({ a, onDone }: { a: Row; onDone: () => void }) {
  const { t } = usePreferences();
  const [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  async function ack() { setBusy(true); try { await api(`/followups/${a.id}/ack`, { message: msg }); onDone(); } finally { setBusy(false); } }
  return <article className="fq-alert">
    <header><strong>{a.patient}</strong><span className="rr-flag high">{a.red_flags?.length ? a.red_flags.join(", ") : a.rating}</span><small className="rr-muted">{TYPE[a.type] || a.type}{a.doctor ? ` · ${a.doctor}` : ""}</small></header>
    <p>{a.doctor_summary}</p>
    <details className="cp-more"><summary><MessageCircle size={13} /> {t("Conversation")}</summary>{a.messages.map((m: Row, i: number) => <p key={i} className="rr-muted"><b>{m.role}:</b> {m.text}</p>)}</details>
    <div className="fq-ack"><input value={msg} onChange={e => setMsg(e.target.value)} placeholder={t("Optional message to the patient (e.g. please come tomorrow 10 AM)")} maxLength={1000} />
      <button className="btn primary" disabled={busy} onClick={ack}>{busy ? <Loader2 size={14} className="kc-spin" /> : <Check size={14} />}{msg.trim() ? t("Send & mark seen") : t("Mark seen")}</button></div>
  </article>;
}
