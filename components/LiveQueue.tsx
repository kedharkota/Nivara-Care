"use client";
import { usePreferences } from "./Preferences";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, BellRing, CheckCircle2, Clock, Hourglass, Play, RefreshCw, Search, Square, Stethoscope, UserCheck, UserX, Users, X } from "lucide-react";
import { api } from "../lib/api";

type Row = Record<string, any>;
type QueueEntry = {
  appointment_id: string; state: string; name: string; booked: string; eta: string;
  reason?: string; missing?: boolean; delay_min: number; expected_arrival?: string | null; arrived_at?: string;
};
type QueueSnapshot = { queue: QueueEntry[]; finished?: QueueEntry[]; consult_minutes: number; running_late_min: number };
const ist = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
const SECTIONS: { key: string; title: string; icon: any; tone: string; match: (r: QueueEntry) => boolean }[] = [
  { key: "in", title: "With the doctor now", icon: Stethoscope, tone: "teal", match: r => r.state === "in_consult" },
  { key: "called", title: "Called – on their way in", icon: BellRing, tone: "blue", match: r => r.state === "called" },
  { key: "waiting", title: "Waiting in the clinic", icon: Hourglass, tone: "amber", match: r => r.state === "waiting" },
  { key: "booked", title: "Not arrived yet", icon: Clock, tone: "slate", match: r => r.state === "booked" && !r.missing },
  { key: "missing", title: "15+ min late – possible no-show", icon: UserX, tone: "rose", match: r => r.state === "booked" && r.missing === true },
];

/** Agent 4 (doctor side): today's live queue, per doctor, grouped by where each patient is. Patients see their place live. */
export default function LiveQueue({ only, initial }: { only?: string; initial?: string }) {
  const { t } = usePreferences();
  const [doctors, setDoctors] = useState<string[]>([]), [doctor, setDoctor] = useState(""), [all, setAll] = useState<Record<string, QueueSnapshot>>({});
  const [q, setQ] = useState(""), [busy, setBusy] = useState(""), [error, setError] = useState(""), [notice, setNotice] = useState(""), [updated, setUpdated] = useState("");
  const [spec, setSpec] = useState<Record<string, string>>({}), [specFilter, setSpecFilter] = useState(""), [find, setFind] = useState(""), [busyOnly, setBusyOnly] = useState(false);
  const strip = useRef<HTMLDivElement | null>(null), [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    api("/doctors").then(d => { setSpec(Object.fromEntries(d.doctors.map((x: Row) => [x.name, x.specialty]))); if (!only) setDoctors(d.doctors.map((x: Row) => x.name)); }).catch(() => {});
    if (only) { setDoctors([only]); setDoctor(only); }
  }, [only]);
  useEffect(() => { if (initial && !only) setDoctor(initial); }, [initial, only]);
  async function loadAll(list = doctors) {
    if (!list.length) return;
    const results = await Promise.all(list.map(d => api(`/queue/live?doctor=${encodeURIComponent(d)}`).then((r: QueueSnapshot) => [d, r] as const).catch(() => [d, null] as const)));
    const next: Record<string, QueueSnapshot> = {};
    for (const [d, r] of results) if (r) next[d] = r;
    setAll(next); setUpdated(new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", second: "2-digit" }));
    // Open the busiest doctor first.
    setDoctor(cur => cur || [...list].sort((a, b) => (next[b]?.queue.length || 0) - (next[a]?.queue.length || 0))[0]);
  }
  useEffect(() => { void loadAll(); const id = setInterval(() => loadAll(), 15000); return () => clearInterval(id); }, [doctors]);
  const live = all[doctor];
  const rows = useMemo<QueueEntry[]>(() => (live?.queue || []).filter(r => !q.trim() || `${r.name} ${r.reason}`.toLowerCase().includes(q.trim().toLowerCase())), [live, q]);
  const count = (d: string, f: (r: QueueEntry) => boolean) => (all[d]?.queue || []).filter(f).length;
  const specialties = useMemo(() => [...new Set(doctors.map(d => spec[d]).filter(Boolean))].sort(), [doctors, spec]);
  const chips = useMemo(() => {
    const w = find.trim().toLowerCase();
    return doctors.filter(d => (!specFilter || spec[d] === specFilter) && (!w || `${d} ${spec[d] || ""}`.toLowerCase().includes(w)) && (!busyOnly || (all[d]?.queue.length || 0) > 0 || d === doctor))
      .sort((a, b) => (all[b]?.queue.length ? 1 : 0) - (all[a]?.queue.length ? 1 : 0) || a.localeCompare(b));
  }, [doctors, spec, specFilter, find, busyOnly, all, doctor]);
  const measure = () => { const el = strip.current; if (el) setEdges({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 }); };
  useEffect(() => { measure(); const id = setTimeout(measure, 300); window.addEventListener("resize", measure); return () => { clearTimeout(id); window.removeEventListener("resize", measure); }; }, [chips]);
  useEffect(() => { strip.current?.querySelector(".lq-chip.active")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [doctor]);
  const slide = (dir: number) => strip.current?.scrollBy({ left: dir * Math.max(240, (strip.current?.clientWidth || 600) * 0.8), behavior: "smooth" });
  const busyCount = doctors.filter(d => all[d]?.queue.length).length;

  async function act(id: string, action: string) {
    setBusy(id + action); setError(""); setNotice("");
    try {
      const r = await api(`/queue/${id}/action`, { action });
      if (action === "no_show") setNotice(r.offered ? `Slot freed – offered to ${r.offered} later patient(s); the first to accept moves up.` : "Marked as no-show.");
      await loadAll();
    } catch (e) { setError(e instanceof Error ? e.message : "Failed"); } finally { setBusy(""); }
  }

  return <div className="lq-wrap">
    <section className="portal-card lq-doctors">
      {doctors.length > 1 && <div className="lq-docbar">
        <label className="ap-search lq-docfind"><Search size={14} /><input value={find} onChange={e => setFind(e.target.value)} placeholder={t("Find a doctor or specialty…")} />{find && <button onClick={() => setFind("")} aria-label={t("Clear")}><X size={13} /></button>}</label>
        <select value={specFilter} onChange={e => setSpecFilter(e.target.value)} aria-label={t("Specialty")}><option value="">{t("All specialties")}</option>{specialties.map(s => <option key={s}>{s}</option>)}</select>
        <div className="pv-seg"><button className={!busyOnly ? "active" : ""} onClick={() => setBusyOnly(false)}>{t("All")} {doctors.length}</button><button className={busyOnly ? "active" : ""} onClick={() => setBusyOnly(true)}>{t("With patients")} {busyCount}</button></div>
      </div>}
      <div className="lq-strip">
        {edges.left && <button className="lq-arrow left" onClick={() => slide(-1)} aria-label={t("Previous doctors")}><ChevronLeft size={18} /></button>}
      <div className="lq-chips" ref={strip} onScroll={measure}>{!chips.length && <span className="rr-muted lq-none">{t("No doctor matches.")}</span>}{chips.map(d => {
        const waiting = count(d, r => r.state === "waiting" || r.state === "called"), inside = count(d, r => r.state === "in_consult"), total = all[d]?.queue.length || 0;
        return <button key={d} className={`lq-chip${d === doctor ? " active" : ""}${!total ? " empty" : ""}`} onClick={() => setDoctor(d)}>
          <span className={`lq-dot${inside ? " on" : ""}`} /><span className="lq-name">{d.replace("Dr. ", "Dr ")}{spec[d] && <small className="lq-spec">{spec[d]}</small>}</span>
          {total ? <span className="lq-count" title={t("waiting / left today")}>{waiting}<small>/{total}</small></span> : <small className="rr-muted">–</small>}</button>; })}</div>
        {edges.right && <button className="lq-arrow right" onClick={() => slide(1)} aria-label={t("More doctors")}><ChevronRight size={18} /></button>}
      </div>
      <div className="lq-tools"><label className="ap-search lq-search"><Search size={15} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={t("Find a patient in this queue…")} />{q && <button onClick={() => setQ("")} aria-label={t("Clear")}><X size={13} /></button>}</label>
        <button className="text-btn" onClick={() => loadAll()} title={t("Refresh")}><RefreshCw size={14} /> {updated && <small>{t("updated")} {updated}</small>}</button></div>
    </section>

    {live && <div className="lq-stats">
      <div><Hourglass size={16} /><strong>{count(doctor, r => r.state === "waiting" || r.state === "called")}</strong><span>{t("waiting")}</span></div>
      <div><Stethoscope size={16} /><strong>{count(doctor, r => r.state === "in_consult")}</strong><span>{t("with doctor")}</span></div>
      <div><Clock size={16} /><strong>{count(doctor, r => r.state === "booked")}</strong><span>{t("not arrived")}</span></div>
      <div><CheckCircle2 size={16} /><strong>{live.finished?.filter(f => f.state === "done").length || 0}</strong><span>{t("seen today")}</span></div>
      <div><Users size={16} /><strong>{live.consult_minutes}<small> {t("min")}</small></strong><span>{t("avg consultation")}</span></div>
      <div className={live.running_late_min >= 5 ? "is-late" : ""}><Clock size={16} /><strong>{live.running_late_min >= 5 ? `+${live.running_late_min}` : t("On time")}{live.running_late_min >= 5 && <small> {t("min")}</small>}</strong><span>{live.running_late_min >= 5 ? t("running late") : t("schedule")}</span></div>
    </div>}
    {notice && <p className="rr-ok">{notice}</p>}
    {error && <p className="api-error">{error}</p>}
    {live && !live.queue.length && <section className="portal-card"><p className="portal-empty">{t("No one left in")} {doctor}{t("'s queue today.")}</p></section>}

    {SECTIONS.map(sec => {
      const list = rows.filter(sec.match);
      if (!list.length) return null;
      return <section key={sec.key} className={`portal-card lq-section tone-${sec.tone}`}>
        <div className="lq-sec-head"><span className="lq-sec-icon"><sec.icon size={16} /></span><strong>{sec.title}</strong><span className="ap-pill">{list.length}</span></div>
        <ul className="lq-list">{list.map(r => <li key={r.appointment_id}>
          <span className="lq-pos">{live.queue.findIndex(x => x.appointment_id === r.appointment_id) + 1}</span>
          <span className="ap-who"><strong>{r.name}</strong><small>{r.reason || "Visit"}</small></span>
          <span className="lq-times"><small>{t("booked")} {ist(r.booked)}</small>{r.state !== "in_consult" && !r.missing && <small>{t("ETA")} <b>{ist(r.eta)}</b>{r.delay_min >= 5 ? ` (+${r.delay_min})` : ""}</small>}{r.expected_arrival && <small className="lq-arrival-plan">{t("Expected arrival")} <b>{ist(r.expected_arrival)}</b></small>}{r.arrived_at && <small>{t("arrived")} {ist(r.arrived_at)}</small>}</span>
          <span className="lq-actions">
            {r.state === "booked" && <button className="btn secondary" disabled={!!busy} onClick={() => act(r.appointment_id, "arrived")}><UserCheck size={14} />{t("Arrived")}</button>}
            {(r.state === "waiting" || r.state === "booked") && <button className="btn secondary" disabled={!!busy} onClick={() => act(r.appointment_id, "call")}><BellRing size={14} />{t("Call")}</button>}
            {r.state !== "in_consult" && <button className="btn primary" disabled={!!busy} onClick={() => act(r.appointment_id, "start")}><Play size={14} />{t("Start")}</button>}
            {r.state === "in_consult" && <button className="btn primary" disabled={!!busy} onClick={() => act(r.appointment_id, "done")}><Square size={14} />{t("Done")}</button>}
            {r.state === "booked" && <button className="btn secondary lq-noshow" disabled={!!busy} onClick={() => act(r.appointment_id, "no_show")}><UserX size={14} />{t("No-show")}</button>}
          </span>
        </li>)}</ul>
      </section>;
    })}
  </div>;
}
