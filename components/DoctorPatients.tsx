"use client";
import { usePreferences } from "./Preferences";
import { useMemo, useState, type ReactNode } from "react";
import { MessageBox } from "./InboxPage";
import { CalendarDays, ChevronDown, Phone, Plus, Search, UserRound, X } from "lucide-react";

type Row = { id: string; [key: string]: any };
const PAGE = 30;
const dateLabel = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });

/** Patient directory: search, filters, A–Z or recent, compact rows that expand. Add-patient form on demand. */
export default function DoctorPatients({ patients, appointments, addForm, initialPatientId = "" }: { initialPatientId?: string; patients: Row[]; appointments: Row[]; addForm: ReactNode }) {
  const { t } = usePreferences();
  const [q, setQ] = useState(initialPatientId), [intake, setIntake] = useState(""), [lang, setLang] = useState(""), [sort, setSort] = useState<"az" | "recent">("az");
  const [adding, setAdding] = useState(false), [open, setOpen] = useState<string>(initialPatientId), [shown, setShown] = useState(PAGE);
  const now = new Date().toISOString();
  const visits = useMemo(() => {
    const m: Record<string, { next?: Row; last?: Row; count: number }> = {};
    for (const a of appointments) {
      if (a.status === "Cancelled") continue;
      const v = (m[a.patient_id] ||= { count: 0 });
      v.count++;
      if (a.starts_at >= now) { if (!v.next || a.starts_at < v.next.starts_at) v.next = a; }
      else if (!v.last || a.starts_at > v.last.starts_at) v.last = a;
    }
    return m;
  }, [appointments, now]);
  const languages = useMemo(() => [...new Set(patients.map(p => p.language).filter(Boolean))].sort(), [patients]);

  const rows = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return patients.filter(p => {
      if (intake && (p.intake || "Pending") !== intake) return false;
      if (lang && p.language !== lang) return false;
      if (!words.length) return true;
      const hay = `${p.name} ${p.phone} ${p.id} ${p.reason || ""} ${p.allergies || ""} ${p.medications || ""} ${p.language || ""}`.toLowerCase();
      return words.every(w => hay.includes(w));
    }).sort((a, b) => sort === "az" ? String(a.name).localeCompare(String(b.name)) : String(b.created || "").localeCompare(String(a.created || "")));
  }, [patients, q, intake, lang, sort]);

  const groups = useMemo(() => {
    if (sort !== "az") return [["Most recently added", rows.slice(0, shown)]] as [string, Row[]][];
    const g: Record<string, Row[]> = {};
    for (const p of rows.slice(0, shown)) { const k = (String(p.name || "?").trim()[0] || "?").toUpperCase(); (g[/[A-Z]/.test(k) ? k : "#"] ||= []).push(p); }
    return Object.entries(g);
  }, [rows, sort, shown]);
  const known = (v: any) => v && !/^(unknown|none|-)$/i.test(String(v).trim());

  return <div className="ap-wrap">
    <section className="portal-card ap-bar">
      <label className="ap-search"><Search size={16} /><input value={q} onChange={e => { setQ(e.target.value); setShown(PAGE); }} placeholder={t("Search name, phone, patient ID, reason, allergy or medicine…")} aria-label={t("Search patients")} />{q && <button onClick={() => setQ("")} aria-label={t("Clear search")}><X size={14} /></button>}</label>
      <div className="ap-filters">
        <div className="pv-seg ap-range">{([["az", "A–Z"], ["recent", "Recently added"]] as const).map(([k, l]) => <button key={k} className={sort === k ? "active" : ""} onClick={() => setSort(k)}>{l}</button>)}</div>
        <select value={intake} onChange={e => setIntake(e.target.value)} aria-label={t("Visit details")}><option value="">{t("Visit details: any")}</option><option value="Pending">{t("Details missing")}</option><option value="Complete">{t("Details complete")}</option></select>
        <select value={lang} onChange={e => setLang(e.target.value)} aria-label={t("Language")}><option value="">{t("All languages")}</option>{languages.map(l => <option key={l}>{l}</option>)}</select>
        <button className={`btn ${adding ? "secondary" : "primary"} ap-book`} onClick={() => setAdding(a => !a)}>{adding ? <><X size={15} />{t("Close")}</> : <><Plus size={15} />{t("Add a patient")}</>}</button>
      </div>
    </section>
    {adding && <div className="ap-booking pt-add">{addForm}</div>}
    <p className="ap-summary">{rows.length} {t("of")} {patients.length} {t("patients")}{q ? t(" matching “{v0}”", { v0: q }) : ""}</p>
    {!rows.length && <section className="portal-card"><p className="portal-empty">{t("No patients match. Clear the search or filters.")}</p></section>}

    {!!rows.length && <section className="portal-card ap-day pt-card">{groups.map(([letter, list]) => <div key={letter} className="pt-group">
      {sort === "az" && <div className="pt-divider"><span>{letter}</span><i /><small>{list.length}</small></div>}
      <ul className="ap-list pt-list">{list.map(p => {
        const v = visits[p.id], isOpen = open === p.id;
        return <li key={p.id} className={isOpen ? "is-open" : ""}>
          <button className="pt-row" onClick={() => setOpen(isOpen ? "" : p.id)} aria-expanded={isOpen}>
            <span className="pt-avatar">{String(p.name || "?").split(/\s+/).map((w: string) => w[0]).join("").slice(0, 2).toUpperCase()}</span>
            <span className="ap-who"><strong>{p.name}</strong><small>{[p.age ? `${p.age} yrs` : "", p.gender && p.gender !== "Prefer not to say" ? p.gender : "", p.language].filter(Boolean).join(" · ")}</small></span>
            <span className="ap-phone"><Phone size={12} /> {p.phone}</span>
            <span className="pt-visit">{v?.next ? <><CalendarDays size={12} /> next {dateLabel(v.next.starts_at)}</> : v?.last ? t("last {v0}", { v0: dateLabel(v.last.starts_at) }) : t("no visits")}</span>
            <span className={`badge ${p.intake === "Complete" ? "green" : "amber"}`}>{p.intake === "Complete" ? t("Details ✓") : t("Details missing")}</span>
            <ChevronDown size={16} className={`ap-chev${isOpen ? " open" : ""}`} />
          </button>
          {isOpen && <dl className="pt-detail">
            <div><dt>{t("Reason / history")}</dt><dd>{known(p.reason) ? p.reason : "—"}</dd></div>
            <div className={known(p.allergies) ? "is-alert" : ""}><dt>{t("Allergies")}</dt><dd>{known(p.allergies) ? p.allergies : t("Not known")}</dd></div>
            <div><dt>{t("Current medicines")}</dt><dd>{known(p.medications) ? p.medications : t("Not known")}</dd></div>
            <div><dt>{t("Visits")}</dt><dd>{v?.count || 0} {t("booked")}{v?.next ? t(" · next {v0} with {v1}", { v0: dateLabel(v.next.starts_at), v1: v.next.doctor }) : ""}{v?.last ? t(" · last {v0}", { v0: dateLabel(v.last.starts_at) }) : ""}</dd></div>
            <div><dt>{t("Patient ID")}</dt><dd className="pt-id"><UserRound size={12} /> {p.id}</dd></div>
            <div className="pt-msg"><dt>{t("Message")}</dt><dd><MessageBox patientId={p.id} name={p.name} /></dd></div>
          </dl>}
        </li>;
      })}</ul>
    </div>)}</section>}
    {rows.length > shown && <button className="btn secondary pt-more" onClick={() => setShown(s => s + PAGE)}>{t("Show")} {Math.min(PAGE, rows.length - shown)} {t("more")}</button>}
  </div>;
}
