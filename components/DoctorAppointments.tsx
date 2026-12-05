"use client";
import { usePreferences } from "./Preferences";
import { useMemo, useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown, Phone, Plus, Search, X } from "lucide-react";

type Row = { id: string; [key: string]: any };
type AppointmentRow = Row & { _name: string; _phone: string; _day: string; _status: string };
const DAY = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const TIME = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
const STATUS_TONE: Record<string, string> = { Confirmed: "blue", Completed: "green", Cancelled: "grey", "No-show": "amber" };
const PAGE = 30;

/** Clinic appointments: search, quick filters, grouped by day, compact rows. The booking form opens on demand. */
export default function DoctorAppointments({ items, patients, bookingForm, initialDoctor }: { items: Row[]; patients: Row[]; bookingForm: ReactNode; initialDoctor?: string }) {
  const { t } = usePreferences();
  const [q, setQ] = useState(""), [range, setRange] = useState<"today" | "upcoming" | "past" | "all">("upcoming"), [doctor, setDoctor] = useState(initialDoctor || ""), [status, setStatus] = useState("");
  const [booking, setBooking] = useState(false), [openDays, setOpenDays] = useState<Record<string, boolean>>({}), [limit, setLimit] = useState<Record<string, number>>({});
  const byId = useMemo(() => Object.fromEntries(patients.map(p => [p.id, p])), [patients]);
  const today = DAY(new Date().toISOString()), tomorrow = DAY(new Date(Date.now() + 86400000).toISOString());
  const doctors = useMemo(() => [...new Set(items.map(a => a.doctor).filter((name): name is string => typeof name === "string" && name.length > 0))].sort(), [items]);

  const rows = useMemo<AppointmentRow[]>(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return items.map((a): AppointmentRow => {
      const p = byId[a.patient_id] || {};
      const name = a.attendee_name || p.name || "Patient";
      return { ...a, _name: name, _phone: p.phone || a.attendee?.phone || "", _day: DAY(a.starts_at), _status: a.status || "Confirmed" };
    }).filter(a => {
      if (range === "today" && a._day !== today) return false;
      if (range === "upcoming" && a._day < today) return false;
      if (range === "past" && a._day >= today) return false;
      if (doctor && a.doctor !== doctor) return false;
      if (status && a._status !== status) return false;
      if (!words.length) return true;
      const hay = `${a._name} ${a._phone} ${a.reason || ""} ${a.purpose || ""} ${a.doctor || ""} ${a.id.slice(0, 8)} ${a.symptoms || ""}`.toLowerCase();
      return words.every(w => hay.includes(w));
    }).sort((a, b) => range === "past" ? b.starts_at.localeCompare(a.starts_at) : a.starts_at.localeCompare(b.starts_at));
  }, [items, byId, q, range, doctor, status, today]);

  const groups = useMemo(() => {
    const g: Record<string, AppointmentRow[]> = {};
    for (const r of rows) (g[r._day] ||= []).push(r);
    return Object.entries(g);
  }, [rows]);
  const label = (day: string) => {
    const d = new Date(day + "T12:00:00+05:30").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short", year: day.slice(0, 4) !== today.slice(0, 4) ? "numeric" : undefined });
    return day === today ? `Today · ${d}` : day === tomorrow ? `Tomorrow · ${d}` : d;
  };
  const isOpen = (day: string, i: number) => openDays[day] ?? (day >= today ? i < 7 : i < 2);
  const counts = { today: items.filter(a => DAY(a.starts_at) === today).length, upcoming: items.filter(a => DAY(a.starts_at) >= today).length, past: items.filter(a => DAY(a.starts_at) < today).length, all: items.length };

  return <div className="ap-wrap">
    <section className="portal-card ap-bar">
      <label className="ap-search"><Search size={16} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={t("Search patient, phone, reason, doctor or ref…")} aria-label={t("Search appointments")} />{q && <button onClick={() => setQ("")} aria-label={t("Clear search")}><X size={14} /></button>}</label>
      <div className="ap-filters">
        <div className="pv-seg ap-range">{(["today", "upcoming", "past", "all"] as const).map(k => <button key={k} className={range === k ? "active" : ""} onClick={() => setRange(k)}>{k[0].toUpperCase() + k.slice(1)}<span className="ap-n">{counts[k]}</span></button>)}</div>
        <select value={doctor} onChange={e => setDoctor(e.target.value)} aria-label={t("Doctor")}><option value="">{t("All doctors")}</option>{doctors.map(d => <option key={d}>{d}</option>)}</select>
        <select value={status} onChange={e => setStatus(e.target.value)} aria-label={t("Status")}><option value="">{t("Any status")}</option>{["Confirmed", "Completed", "Cancelled", "No-show"].map(s => <option key={s}>{s}</option>)}</select>
        <button className={`btn ${booking ? "secondary" : "primary"} ap-book`} onClick={() => setBooking(b => !b)}>{booking ? <><X size={15} />{t("Close")}</> : <><Plus size={15} />{t("Book for a patient")}</>}</button>
      </div>
    </section>

    {booking && <div className="ap-booking">{bookingForm}</div>}

    <p className="ap-summary">{rows.length} {t("appointment")}{rows.length === 1 ? "" : t("s")}{q ? t(" matching “{v0}”", { v0: q }) : ""} · {groups.length} {t("day")}{groups.length === 1 ? "" : t("s")}</p>
    {!rows.length && <section className="portal-card"><p className="portal-empty">{t("No appointments match. Try “All” or clear the search.")}</p></section>}

    {groups.map(([day, list], i) => {
      const open = isOpen(day, i), shown = limit[day] || PAGE;
      return <section key={day} className={`portal-card ap-day${day === today ? " is-today" : ""}`}>
        <button className="ap-day-head" onClick={() => setOpenDays(o => ({ ...o, [day]: !open }))} aria-expanded={open}>
          <CalendarDays size={17} /><strong>{label(day)}</strong>
          <span className="ap-day-stats">{Object.entries(list.reduce<Record<string, number>>((m, a) => ({ ...m, [a._status]: (m[a._status] || 0) + 1 }), {})).map(([s, n]) => <span key={s} className={`ap-pill ${STATUS_TONE[s] || ""}`}>{n} {t(s.toLowerCase())}</span>)}</span>
          <ChevronDown size={17} className={`ap-chev${open ? " open" : ""}`} />
        </button>
        {open && <ul className="ap-list">{list.slice(0, shown).map(a => <li key={a.id} className={a._status === "Cancelled" ? "is-cancelled" : ""}>
          <span className="ap-time">{TIME(a.starts_at)}</span>
          <span className="ap-who"><strong>{a._name}</strong><small>{[a.reason, a.symptoms && a.symptoms !== "None reported" ? a.symptoms : "", a.duration].filter(Boolean).join(" · ") || a.purpose}</small></span>
          <span className="ap-doc">{a.doctor}</span>
          <span className="ap-phone">{a._phone ? <><Phone size={12} /> {a._phone}</> : ""}</span>
          <span className={`badge ${STATUS_TONE[a._status] || "grey"}`}>{t(a._status)}</span>
        </li>)}
          {list.length > shown && <li className="ap-more"><button className="text-btn" onClick={() => setLimit(l => ({ ...l, [day]: shown + PAGE }))}>{t("Show")} {Math.min(PAGE, list.length - shown)} {t("more of")} {list.length - shown}</button></li>}
        </ul>}
      </section>;
    })}
  </div>;
}
