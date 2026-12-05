"use client";
import { usePreferences } from "./Preferences";
import { useEffect, useMemo, useState } from "react";
import { CalendarDays, CheckCircle2, Clock, Hourglass, KeyRound, ListOrdered, Loader2, Search, ShieldAlert, Stethoscope, Users, X } from "lucide-react";
import { api } from "../lib/api";

type Doc = { name: string; specialty: string; purposes: string[]; hours: Record<string, any>; has_login: boolean; logins: string[] | null; is_me: boolean;
  stats: null | { today: number; seen_today: number; waiting: number; with_doctor: number; next_7_days: number; patients: number; next: string | null } };
const initials = (n: string) => n.replace(/^Dr\.?\s*/, "").split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase();
const when = (iso: string) => {
  const d = new Date(iso), day = d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }), today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const time = d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
  return day === today ? `today ${time}` : `${d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" })}, ${time}`;
};
const HUE: Record<string, number> = {};
const hue = (s: string) => (HUE[s] ??= [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7));

/** Directory of the clinic's doctors: specialty, what they see patients for, hours, login and today's load. */
export default function DoctorsPage({ go, isOwner }: { go: (tab: string, doctor?: string) => void; isOwner: boolean }) {
  const { t } = usePreferences();
  const [docs, setDocs] = useState<Doc[]>([]), [hours, setHours] = useState<Record<string, any> | null>(null), [error, setError] = useState(""), [loading, setLoading] = useState(true);
  const [q, setQ] = useState(""), [spec, setSpec] = useState(""), [open, setOpen] = useState("");
  useEffect(() => { api("/doctors/overview").then(d => { setDocs(d.doctors); setHours(d.hours); }).catch(e => setError(e instanceof Error ? e.message : "Could not load doctors")).finally(() => setLoading(false)); }, []);
  const specialties = useMemo(() => [...new Set(docs.map(d => d.specialty))].sort(), [docs]);
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return docs.filter(d => (!spec || d.specialty === spec) && words.every(w => `${d.name} ${d.specialty} ${d.purposes.join(" ")}`.toLowerCase().includes(w)))
      .sort((a, b) => Number(b.is_me) - Number(a.is_me) || a.name.localeCompare(b.name));
  }, [docs, q, spec]);
  const busyNow = docs.filter(d => d.stats && (d.stats.waiting || d.stats.with_doctor)).length;

  return <div className="dr-wrap">
    <section className="portal-card ap-bar">
      <label className="ap-search"><Search size={16} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={t("Search doctor, specialty or what they treat (e.g. skin, child, heart)…")} aria-label={t("Search doctors")} />{q && <button onClick={() => setQ("")} aria-label={t("Clear")}><X size={14} /></button>}</label>
      <div className="ap-filters">
        <select value={spec} onChange={e => setSpec(e.target.value)} aria-label={t("Specialty")}><option value="">{t("All specialties (")}{docs.length})</option>{specialties.map(s => <option key={s}>{s}</option>)}</select>
        {hours && <span className="dr-hours"><Clock size={14} /> {hours.days}, {hours.from} – {hours.to} · {hours.slot_minutes}{t("-min slots · closed")} {hours.closed}</span>}
      </div>
    </section>
    <p className="ap-summary">{shown.length} {t("of")} {docs.length} {t("doctors")}{busyNow ? t(" · {v0} seeing patients right now", { v0: busyNow }) : ""}</p>
    {loading && <p className="rr-muted"><Loader2 size={14} className="kc-spin" /> {t("Loading doctors…")}</p>}
    {error && <p className="api-error">{error}</p>}
    {!loading && !shown.length && <section className="portal-card"><p className="portal-empty">{t("No doctor matches. Clear the search or specialty.")}</p></section>}

    <div className="dr-grid">{shown.map(d => {
      const s = d.stats, h = hue(d.specialty), isOpen = open === d.name;
      return <article key={d.name} className={`portal-card dr-card${d.is_me ? " is-me" : ""}`} style={{ ["--dr-h" as any]: h }}>
        <header>
          <span className="dr-avatar">{initials(d.name)}</span>
          <div className="dr-id"><strong>{d.name}{d.is_me && <span className="dr-you">{t("You")}</span>}</strong><span className="dr-spec"><Stethoscope size={12} /> {d.specialty}</span></div>
          {s && (s.with_doctor ? <span className="dr-live on">{t("In consult")}</span> : s.waiting ? <span className="dr-live">{s.waiting} {t("waiting")}</span> : null)}
        </header>
        <div className="dr-tags">{d.purposes.map(p => <span key={p}>{p}</span>)}</div>
        {s ? <dl className="dr-stats">
          <div><dt><CalendarDays size={12} /> {t("Today")}</dt><dd>{s.today ? <>{s.seen_today}<small>/{s.today} {t("seen")}</small></> : <small>{t("no visits")}</small>}</dd></div>
          <div><dt><Hourglass size={12} /> {t("Next 7 days")}</dt><dd>{s.next_7_days}</dd></div>
          <div><dt><Users size={12} /> {t("Patients")}</dt><dd>{s.patients}</dd></div>
        </dl> : <p className="rr-muted dr-private">{t("Schedule numbers are visible to this doctor and the clinic administrator.")}</p>}
        {s && <p className="dr-next"><Clock size={13} /> {s.next ? <>Next booked visit {when(s.next)}</> : t("No upcoming bookings")}</p>}
        {isOwner && <p className={`dr-login${d.has_login ? "" : " missing"}`}>{d.has_login ? <><KeyRound size={13} /> {t("Login:")} {d.logins?.join(", ")}</> : <><ShieldAlert size={13} /> {t("No login yet – create one in Team")}</>}</p>}
        {!isOwner && !d.is_me && <p className="dr-login">{d.has_login ? <><CheckCircle2 size={13} /> {t("Has a portal login")}</> : t("No portal login yet")}</p>}
        <footer>
          {s && <button className="btn secondary" onClick={() => go("Queue", d.name)}><ListOrdered size={14} />{t("Queue")}</button>}
          {s && <button className="btn secondary" onClick={() => go("Appointments", d.name)}><CalendarDays size={14} />{t("Appointments")}</button>}
          <button className="text-btn" onClick={() => setOpen(isOpen ? "" : d.name)}>{isOpen ? t("Less") : t("Hours & details")}</button>
        </footer>
        {isOpen && <dl className="dr-more">
          <div><dt>{t("Specialty")}</dt><dd>{d.specialty}</dd></div>
          <div><dt>{t("Sees patients for")}</dt><dd>{d.purposes.join(", ")}</dd></div>
          <div><dt>{t("Consulting hours")}</dt><dd>{d.hours.days}, {d.hours.from} – {d.hours.to}</dd></div>
          <div><dt>{t("Appointment length")}</dt><dd>{d.hours.slot_minutes} {t("minutes")}</dd></div>
          <div><dt>{t("Closed")}</dt><dd>{d.hours.closed}</dd></div>
        </dl>}
      </article>;
    })}</div>
  </div>;
}
