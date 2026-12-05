"use client";
import { usePreferences } from "./Preferences";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarClock, PenSquare, Check, CheckCircle2, ChevronDown, Clock, HeartPulse, Inbox, Loader2, MessageCircle, PhoneCall, RefreshCw, Search, Send, X } from "lucide-react";
import { api } from "../lib/api";

type Row = Record<string, any>;
type Kind = "urgent" | "callback" | "followup" | "reply" | "waiting";
type Item = { key: string; kind: Kind; group: "now" | "todo" | "info" | "waiting"; patient: string; title: string; preview: string; when: string; tone: string; raw: Row };

const TYPE: Record<string, string> = { doctor_message: "Message", post_visit: "2-day check-in", followup_due: "Follow-up reminder", tests_due: "Tests reminder", missed_doses: "Missed doses", earlier_slot: "Earlier-slot offer" };
const ICON: Record<Kind, any> = { urgent: AlertTriangle, callback: PhoneCall, followup: CalendarClock, reply: HeartPulse, waiting: Clock };
const GROUPS: [Item["group"], string][] = [["now", "Needs you now"], ["todo", "To do"], ["info", "For your information"], ["waiting", "Waiting on the patient"]];
const FILTERS: [Kind | "all", string][] = [["all", "All"], ["urgent", "Urgent"], ["callback", "Callbacks"], ["followup", "Follow-ups due"], ["reply", "Replies"], ["waiting", "Waiting"]];

function ago(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? iso + "T09:00:00+05:30" : iso), mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins >= 0 && mins < 60) return mins < 2 ? "just now" : `${mins} min ago`;
  if (mins >= 60 && mins < 1440) return `${Math.round(mins / 60)} h ago`;
  return d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
}
const dueLabel = (day: string) => new Date(day + "T12:00:00+05:30").toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
const said = (c: Row) => (c.messages || []).filter((m: Row) => m.role === "user").map((m: Row) => m.text).join(" / ");

/** Write to a patient. Shows in their portal; they get an email nudge with no clinical details, and can reply here. */
export function MessageBox({ patientId, name, threadId, onSent, autoFocus }: { patientId: string; name: string; threadId?: string; onSent?: () => void | Promise<void>; autoFocus?: boolean }) {
  const { t } = usePreferences();
  const [text, setText] = useState(""), [busy, setBusy] = useState(false), [done, setDone] = useState(""), [err, setErr] = useState("");
  async function send() {
    if (!text.trim() || busy) return;
    setBusy(true); setErr(""); setDone("");
    try { await api(`/patients/${patientId}/message`, { text: text.trim(), ...(threadId ? { thread_id: threadId } : {}) }); setText(""); setDone(`Sent to ${name}. They'll see it in their portal and get an email to check it.`); await onSent?.(); }
    catch (e) { setErr(e instanceof Error ? e.message : "Could not send"); } finally { setBusy(false); }
  }
  return <div className="ib-compose">
    <textarea value={text} onChange={e => setText(e.target.value)} autoFocus={autoFocus} rows={2} maxLength={2000} placeholder={t("Write to {v0}…", { v0: name })}
      onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }} />
    <div className="ib-actions"><button className="btn primary" disabled={busy || !text.trim()} onClick={send}>{busy ? <Loader2 size={14} className="kc-spin" /> : <Send size={14} />}{t("Send")}</button>
      <span className="rr-muted">{done || "The email only says there's a new message – no medical details."}</span></div>
    {err && <p className="api-error">{err}</p>}
  </div>;
}

/** Doctor inbox: every follow-up alert, callback, follow-up due and check-in reply in one prioritised list. */
export default function InboxPage({ callbacks, patients, patientName, onCallbackDone, go }: {
  callbacks: Row[]; patients: Row[]; patientName: (id: string) => string; onCallbackDone: (id: string) => Promise<void>; go: (tab: string) => void;
}) {
  const { t } = usePreferences();
  const [composing, setComposing] = useState(false), [to, setTo] = useState<Row | null>(null), [who, setWho] = useState("");
  const matches = useMemo(() => { const w = who.trim().toLowerCase(); return w ? patients.filter(p => `${p.name} ${p.phone}`.toLowerCase().includes(w)).slice(0, 6) : []; }, [who, patients]);
  const [fu, setFu] = useState<Row | null>(null), [error, setError] = useState(""), [filter, setFilter] = useState<Kind | "all">("all"), [q, setQ] = useState(""), [open, setOpen] = useState("");
  const [showWaiting, setShowWaiting] = useState(false), [loading, setLoading] = useState(false);
  async function load() { setLoading(true); try { setFu(await api("/followups")); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Could not load the inbox"); } finally { setLoading(false); } }
  useEffect(() => { void load(); const id = setInterval(load, 60000); return () => clearInterval(id); }, []);

  const items = useMemo(() => {
    const out: Item[] = [];
    for (const a of fu?.alerts || []) out.push({ key: "a" + a.id, kind: "urgent", group: "now", patient: a.patient, title: a.red_flags?.length ? t("Warning signs: {v0}", { v0: a.red_flags.join(", ") }) : t("Feels {v0} · {v1}", { v0: t(a.rating || "worse"), v1: TYPE[a.type] || a.type }), preview: a.doctor_summary || said(a), when: a.answered_at || a.updated || a.created, tone: "red", raw: a });
    for (const c of callbacks.filter(c => c.status !== "Completed")) out.push({ key: "c" + c.id, kind: "callback", group: "now", patient: patientName(c.patient_id), title: "Asked for a call back", preview: c.message || "", when: c.created, tone: "amber", raw: c });
    for (const d of fu?.follow_ups_due || []) out.push({ key: "f" + d.appointment_id, kind: "followup", group: d.booked ? "info" : d.overdue ? "now" : "todo", patient: d.patient, title: d.booked ? t("Follow-up booked · due {v0}", { v0: dueLabel(d.due) }) : d.overdue ? t("Follow-up overdue since {v0} – not booked", { v0: dueLabel(d.due) }) : t("Follow-up due {v0} – not booked yet", { v0: dueLabel(d.due) }), preview: [d.reason, d.doctor].filter(Boolean).join(" · "), when: d.due, tone: d.booked ? "green" : d.overdue ? "red" : "blue", raw: d });
    for (const r of fu?.answers || []) out.push({ key: "r" + r.id, kind: "reply", group: r.unread_reply ? "now" : "info", patient: r.patient, title: r.type === "doctor_message" ? (r.unread_reply ? "Replied to your message" : "Message thread") : `${t(TYPE[r.type] || r.type)} · ${r.rating || "replied"}`, preview: r.doctor_summary || said(r), when: r.answered_at || r.updated || r.created, tone: r.rating === "worse" ? "red" : r.unread_reply ? "blue" : r.rating === "better" ? "green" : "slate", raw: r });
    for (const o of fu?.open || []) out.push({ key: "o" + o.id, kind: "waiting", group: "waiting", patient: o.patient, title: o.type === "doctor_message" ? "Your message – not answered yet" : t("{v0} sent – no reply yet", { v0: t(TYPE[o.type] || o.type) }), preview: o.type === "doctor_message" ? [...(o.messages || [])].reverse().find((m: Row) => m.role === "doctor")?.text || "" : Object.entries(o.delivery || {}).map(([ch, d]: [string, any]) => `${ch}: ${d.status}`).join(" · ") || "Shown in the patient app", when: o.created, tone: "slate", raw: o });
    for (const s of fu?.scheduled || []) out.push({ key: "s" + s.id, kind: "waiting", group: "waiting", patient: s.patient, title: t("{v0} scheduled for {v1}", { v0: t(TYPE[s.type] || s.type), v1: dueLabel(String(s.due).slice(0, 10)) }), preview: "Will be sent automatically", when: s.created, tone: "slate", raw: s });
    const timestamp = (i: Item) => (i.when ? new Date(i.when.length === 10 ? i.when + "T09:00:00+05:30" : i.when).getTime() : 0);
    return out.sort((a, b) => a.kind === "followup" && b.kind === "followup" ? timestamp(a) - timestamp(b) : timestamp(b) - timestamp(a));
  }, [fu, callbacks, patientName, t]);

  const counts = useMemo(() => Object.fromEntries(FILTERS.map(([k]) => [k, k === "all" ? items.filter(i => i.group !== "waiting").length : items.filter(i => i.kind === k).length])), [items]);
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter(i => (filter === "all" || i.kind === filter) && words.every(w => `${i.patient} ${t(i.title)} ${i.preview}`.toLowerCase().includes(w)));
  }, [items, filter, q]);
  const urgent = items.filter(i => i.group === "now").length;

  return <div className="ib-wrap">
    <section className="portal-card ib-bar">
      <div className="ib-status">{urgent ? <><span className="ib-dot red" /><strong>{urgent} {t("need")}{urgent === 1 ? t("s") : ""} {t("you now")}</strong></> : <><CheckCircle2 size={17} className="ib-ok" /><strong>{t("Nothing urgent")}</strong></>}
        <button className="text-btn" onClick={load} aria-label={t("Refresh")}>{loading ? <Loader2 size={14} className="kc-spin" /> : <RefreshCw size={14} />}</button>
        <button className={`btn ${composing ? "secondary" : "primary"} ib-new`} onClick={() => { setComposing(v => !v); setTo(null); setWho(""); }}>{composing ? <><X size={14} />{t("Close")}</> : <><PenSquare size={14} />{t("Message a patient")}</>}</button></div>
      <label className="ap-search"><Search size={15} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={t("Search patient or message…")} aria-label={t("Search inbox")} />{q && <button onClick={() => setQ("")} aria-label={t("Clear")}><X size={13} /></button>}</label>
      <div className="pv-seg ib-filters">{FILTERS.map(([k, label]) => <button key={k} className={filter === k ? "active" : ""} onClick={() => setFilter(k)}>{t(label)}{counts[k] ? <span className="ap-n">{counts[k]}</span> : null}</button>)}</div>
    </section>
    {composing && <section className="portal-card ib-new-panel">
      {!to ? <>
        <label className="ap-search"><Search size={15} /><input value={who} onChange={e => setWho(e.target.value)} autoFocus placeholder={t("Who do you want to write to? Type a name or phone…")} /></label>
        {!!matches.length && <ul className="ib-pick">{matches.map(p => <li key={p.id}><button onClick={() => setTo(p)}><strong>{p.name}</strong><small>{p.phone}{p.language ? ` · ${p.language}` : ""}</small></button></li>)}</ul>}
        {who.trim() && !matches.length && <p className="rr-muted">{t("No patient matches “")}{who}”.</p>}
      </> : <>
        <div className="ib-to"><span className="rr-muted">{t("To")}</span><strong>{to.name}</strong><small className="rr-muted">{to.language || ""}</small><button className="text-btn" onClick={() => setTo(null)}>{t("Change")}</button></div>
        <MessageBox patientId={to.id} name={to.name} autoFocus onSent={load} />
      </>}
    </section>}
    {error && <p className="api-error">{error}</p>}

    {fu && !shown.length && <section className="portal-card ib-empty"><Inbox size={28} /><strong>{q || filter !== "all" ? t("Nothing matches") : t("All caught up")}</strong>
      <span>{q || filter !== "all" ? t("Try another filter or clear the search.") : t("Alerts, callbacks, follow-ups and patient replies will show up here.")}</span></section>}

    {!!shown.length && <section className="portal-card ib-list">{GROUPS.map(([g, label]) => {
      const list = shown.filter(i => i.group === g);
      if (!list.length) return null;
      const folded = g === "waiting" && filter === "all" && !showWaiting && !q;
      return <div key={g} className={`ib-group g-${g}`}>
        <button className="pt-divider ib-divider" onClick={() => g === "waiting" && setShowWaiting(v => !v)} disabled={g !== "waiting"}><span>{t(label)}</span><i /><small>{list.length}</small>{g === "waiting" && filter === "all" && !q && <ChevronDown size={14} className={`ap-chev${showWaiting ? " open" : ""}`} />}</button>
        {!folded && <ul>{list.map(i => <InboxRow key={i.key} i={i} open={open === i.key} toggle={() => setOpen(open === i.key ? "" : i.key)} reload={load} onCallbackDone={onCallbackDone} go={go} />)}</ul>}
      </div>;
    })}</section>}
  </div>;
}

function InboxRow({ i, open, toggle, reload, onCallbackDone, go }: { i: Item; open: boolean; toggle: () => void; reload: () => Promise<void>; onCallbackDone: (id: string) => Promise<void>; go: (tab: string) => void }) {
  const { t } = usePreferences();
  const Icon = ICON[i.kind];
  const [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<void>) { setBusy(true); try { await fn(); } finally { setBusy(false); } }
  const r = i.raw;
  return <li className={`ib-item tone-${i.tone}${open ? " is-open" : ""}`}>
    <button className="ib-row" onClick={toggle} aria-expanded={open}>
      <span className="ib-icon"><Icon size={16} /></span>
      <span className="ib-text"><span className="ib-line"><strong>{i.patient}</strong><span className="ib-title">{t(i.title)}</span></span>{i.preview && <small>{i.preview}</small>}</span>
      <span className="ib-when">{ago(i.when)}</span>
      <ChevronDown size={16} className={`ap-chev${open ? " open" : ""}`} />
    </button>
    {open && <div className="ib-detail">
      {(i.kind === "urgent" || i.kind === "reply") && <>
        {r.doctor_summary && <p>{r.doctor_summary}</p>}
        {!!r.messages?.length && <div className="ib-convo">{r.messages.map((m: Row, k: number) => <p key={k} className={`ib-msg ${m.role}`}><b>{m.role === "user" ? t("Patient") : m.role === "doctor" ? t("You") : t("Nivara")}</b>{m.text}</p>)}</div>}
        {i.kind === "urgent" && <div className="fq-ack"><input value={msg} onChange={e => setMsg(e.target.value)} placeholder={t("Optional message to the patient (e.g. please come tomorrow at 10 AM)")} maxLength={1000} />
          <button className="btn primary" disabled={busy} onClick={() => run(async () => { await api(`/followups/${r.id}/ack`, { message: msg }); await reload(); })}>{busy ? <Loader2 size={14} className="kc-spin" /> : msg.trim() ? <Send size={14} /> : <Check size={14} />}{msg.trim() ? t("Send & mark seen") : t("Mark seen")}</button></div>}
      </>}
      {i.kind === "callback" && <>
        <p className="ib-quote"><MessageCircle size={14} /> {r.message || "No message"}</p>
        <div className="ib-actions"><button className="btn primary" disabled={busy} onClick={() => run(() => onCallbackDone(r.id))}>{busy ? <Loader2 size={14} className="kc-spin" /> : <Check size={14} />}{t("Called – mark done")}</button></div>
      </>}
      {i.kind === "followup" && <>
        <p>{r.reason ? <>{t("Reason:")} <b>{r.reason}</b> · </> : null}{r.doctor} {t("· due")} {dueLabel(r.due)}</p>
        {!r.booked && <div className="ib-actions"><button className="btn primary" onClick={() => go("Appointments")}><CalendarClock size={14} />{t("Book the follow-up")}</button><span className="rr-muted">{t("Patients also get an automatic reminder.")}</span></div>}
      </>}
      {i.kind === "waiting" && r.type !== "doctor_message" && <p className="rr-muted">{i.preview}{t(". If they don't reply, nothing else is needed from you – replies that sound worse move to “Needs you now”.")}</p>}
      {i.kind === "waiting" && r.type === "doctor_message" && <div className="ib-convo">{(r.messages || []).map((m: Row, k: number) => <p key={k} className={`ib-msg ${m.role}`}><b>{m.role === "user" ? t("Patient") : m.role === "doctor" ? t("You") : t("Nivara")}</b>{m.text}</p>)}</div>}
      {r.patient_id && <details className="ib-write" open={r.type === "doctor_message" || i.kind === "callback"}><summary><PenSquare size={13} /> {t("Message")} {i.patient}</summary>
        <MessageBox patientId={r.patient_id} name={i.patient} threadId={r.type === "doctor_message" ? r.id : undefined}
          onSent={async () => { if (i.kind === "urgent") await api(`/followups/${r.id}/ack`, { message: "" }); await reload(); }} /></details>}
      {r.type === "doctor_message" && r.status !== "Closed" && <div className="ib-actions"><button className="text-btn" onClick={() => run(async () => { await api(`/followups/${r.id}/close`, {}); await reload(); })}><Check size={13} /> {t("Done – close conversation")}</button></div>}
    </div>}
  </li>;
}
