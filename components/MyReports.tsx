"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Bell, Camera, Check, ChevronDown, Clock, ExternalLink, FileText, Loader2, Pill, Search, ShieldCheck, Upload, X } from "lucide-react";
import { api, apiBase, uploadForm } from "../lib/api";
import { locales, usePreferences } from "./Preferences";
import { reportText } from "./reports-text";
import CareChat from "./CareChat";
import { matchesReport, reminderPeriod, reportDay } from "../lib/patient-report-index";

type Test = { name: string; value: string; unit: string; reference_range: string; flag?: string };
type Med = { name: string; strength: string; form: string; dose: string; frequency: string; timing: string; duration: string; instructions: string; confidence: string; times: string[]; days: number | null };
type Reminder = { name: string; times: string[]; days?: number | null; start: string };
type Report = {
  id: string; status: string; filename: string; mime: string; note?: string; uploaded_at: string; explanation?: string;
  result: { document_type?: string; title?: string; document_date?: string; issued_by?: string; tests?: Test[]; medicines?: Med[]; unclear?: string[] };
  reminders?: Reminder[]; taken?: Record<string, string[]>; medicine_reviewed_at?: string; medicine_email_enabled?: boolean;
};
const SLOTS: [string, string][] = [["morning", "08:00"], ["afternoon", "14:00"], ["evening", "18:00"], ["night", "21:00"]];
const todayIST = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const nowHHMM = () => new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });
function addDays(day: string, n: number) { const d = new Date(day + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

export default function MyReports({ view = "assistant", onNavigate }: { view?: "assistant" | "medicines" | "reports"; onNavigate: (view: string) => void }) {
  const { language, t } = usePreferences();
  const r = reportText(language), locale = locales[language as keyof typeof locales] || "en-IN";
  const [reports, setReports] = useState<Report[]>([]), [loaded, setLoaded] = useState(false), [error, setError] = useState("");
  const freshFilter = () => ({ query: "", kind: "all", status: "all", year: "all", period: "all", sort: "newest", page: 1 });
  const [filters, setFilters] = useState({ reports: freshFilter(), medicines: freshFilter() });
  const browseKey = view === "medicines" ? "medicines" : "reports";
  const filter = filters[browseKey];
  const updateFilter = (patch: Partial<typeof filter>) => setFilters(previous => ({ ...previous, [browseKey]: { ...previous[browseKey], ...patch, page: 1 } }));
  const [showUpload, setShowUpload] = useState(false);
  const [busy, setBusy] = useState(false), [note, setNote] = useState("");
  const [consent, setConsentState] = useState(() => { try { return localStorage.getItem("kedara-report-consent") === "yes"; } catch { return false; } });
  const fileInput = useRef<HTMLInputElement>(null), cameraInput = useRef<HTMLInputElement>(null);
  function setConsent(v: boolean) { setConsentState(v); try { v ? localStorage.setItem("kedara-report-consent", "yes") : localStorage.removeItem("kedara-report-consent"); } catch { /* this visit only */ } }

  async function load() {
    try { const d = await api("/patient/reports"); setReports(d.reports || []); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load reports"); }
    finally { setLoaded(true); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (loaded && !reports.length) setShowUpload(true); }, [loaded, reports.length]);
  // Refresh after both AI processing and the doctor's approval.
  const reading = reports.some(x => x.status === "Reading");
  const waitingForDoctor = reports.some(x => x.status === "Waiting for doctor");
  useEffect(() => { if (!reading && !waitingForDoctor) return; const id = setTimeout(load, reading ? 4000 : 15000); return () => clearTimeout(id); }, [reading, waitingForDoctor, reports]);

  async function upload(file?: File | null) {
    if (!file) return;
    if (!consent) { setError(r("consent")); return; }
    setBusy(true); setError("");
    const form = new FormData();
    form.append("file", file); form.append("language", language); form.append("consent", "true"); form.append("note", note.trim());
    try { const created = await uploadForm("/patient/reports", form); setReports(list => [created, ...list]); setNote(""); }
    catch (e) { setError(e instanceof Error ? e.message : "Upload failed"); }
    finally { setBusy(false); if (fileInput.current) fileInput.current.value = ""; if (cameraInput.current) cameraInput.current.value = ""; }
  }

  // ---- today's doses across all prescriptions
  const today = todayIST();
  const doses = useMemo(() => reports.flatMap(rep => (rep.reminders || [])
    .filter(m => m.start <= today && (!m.days || today <= addDays(m.start, m.days - 1)))
    .flatMap(m => m.times.map(time => ({ report: rep.id, name: m.name, time, taken: (rep.taken?.[today] || []).includes(`${m.name}|${time}`) }))))
    .sort((a, b) => a.time.localeCompare(b.time)), [reports, today]);
  async function toggleDose(d: { report: string; name: string; time: string; taken: boolean }) {
    try {
      const res = await api(`/patient/reports/${d.report}/taken`, { name: d.name, time: d.time, taken: !d.taken });
      setReports(list => list.map(x => x.id === d.report ? { ...x, taken: { ...(x.taken || {}), [res.date]: res.taken } } : x));
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save"); }
  }

  // ---- optional browser alerts while the site is open
  const [alerts, setAlerts] = useState(() => typeof Notification !== "undefined" && Notification.permission === "granted");
  const notified = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!alerts) return;
    const check = () => {
      const now = nowHHMM();
      for (const d of doses) {
        const key = `${today}|${d.name}|${d.time}`;
        if (!d.taken && d.time <= now && !notified.current.has(key)) {
          notified.current.add(key);
          try { new Notification(r("alertTitle"), { body: `${d.name} · ${d.time}`, tag: key }); } catch { /* not supported */ }
        }
      }
    };
    // Doses that are already past when alerts start are not announced again.
    doses.forEach(d => { if (d.time < nowHHMM()) notified.current.add(`${today}|${d.name}|${d.time}`); });
    const id = setInterval(check, 30000); return () => clearInterval(id);
  }, [alerts, doses, today]);
  async function enableAlerts() {
    if (typeof Notification === "undefined") return;
    setAlerts((await Notification.requestPermission()) === "granted");
  }
  const clock = (hhmm: string) => new Date(`2000-01-01T${hhmm}:00`).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });

  function attach() {
    setShowUpload(true);
    if (!consent) { setError(r("consent")); onNavigate("reports"); return; }
    fileInput.current?.click();
  }

  const library = reports.filter(rep => view !== "medicines" || !!rep.result?.medicines?.length);
  const years = [...new Set(library.map(rep=>reportDay(rep).slice(0,4)))].sort().reverse();
  const matching = library.filter(rep => matchesReport(rep,filter.query,locale) && (filter.kind === "all" || (filter.kind === "other" ? !["prescription","lab_report"].includes(rep.result?.document_type || "other") : rep.result?.document_type === filter.kind)) && (filter.status === "all" || rep.status === filter.status) && (filter.year === "all" || reportDay(rep).startsWith(filter.year)) && (view !== "medicines" || filter.period === "all" || reminderPeriod(rep,today) === filter.period)).sort((a,b) => (filter.sort === "newest" ? -1 : 1) * (reportDay(a).localeCompare(reportDay(b)) || a.uploaded_at.localeCompare(b.uploaded_at) || a.id.localeCompare(b.id)));
  const pageCount = Math.max(1,Math.ceil(matching.length/6)), page = Math.min(filter.page,pageCount);
  return <div className={`rr-wrap mh-content mh-${view}`}>
    {view !== "reports" && error && <p role="alert" className="api-error">{error}</p>}
    {view === "assistant" && <div className="mh-assistant-layout"><div className="mh-conversation"><CareChat onChanged={load} onAttach={attach}/></div><aside className="mh-live-overview" aria-label={t("Care overview")}><header><span className="eyebrow">{t("Care overview")}</span><strong>{new Date().toLocaleDateString(locale, { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "short" })}</strong></header><section><div className="mh-overview-title"><Pill size={17}/><h3>{r("today")}</h3></div>{!doses.length ? <p className="mh-overview-empty">{r("noneToday")}</p> : <ul className="mh-dose-preview">{doses.slice(0,4).map(d => <li key={`${d.report}|${d.name}|${d.time}`}><span>{clock(d.time)}</span><strong>{d.name}</strong>{d.taken && <small><Check size={11}/>{r("taken")}</small>}</li>)}</ul>}<button type="button" className="mh-overview-link" onClick={() => onNavigate("medicines")}>{t("My medicines")}<ChevronDown size={14}/></button></section><section><div className="mh-overview-title"><FileText size={17}/><h3>{t("Recent reports")}</h3><span>{reports.length}</span></div>{!reports.length && <p className="mh-overview-empty">{r("empty")}</p>}<div className="mh-report-preview">{[...reports].sort((a,b) => b.uploaded_at.localeCompare(a.uploaded_at)).slice(0,3).map(rep => <button type="button" key={rep.id} onClick={() => onNavigate("reports")}><span className="mh-preview-icon"><FileText size={16}/></span><span><strong>{rep.result?.title || rep.filename}</strong><small>{r("st_" + rep.status)}</small></span></button>)}</div><button type="button" className="mh-overview-link" onClick={() => onNavigate("reports")}>{t("My reports")}<ChevronDown size={14}/></button></section><footer><ShieldCheck size={16}/><p>{t("Notes approved by your doctor")}</p></footer></aside></div>}
    <div className="mh-report-layout" hidden={view !== "reports"}>
    <details className="portal-card rr-upload mh-upload-disclosure" open={showUpload} onToggle={e => setShowUpload(e.currentTarget.open)}><summary><span className="mh-upload-mark"><Upload size={21}/></span><span><strong>{r("attach")}</strong><small>{t("Photo or PDF")}</small></span><ChevronDown size={18}/></summary><div className="mh-upload-fields">
      <p>{r("intro")}</p>
      <label className="field"><span>{r("note")}</span><input value={note} maxLength={500} onChange={e => setNote(e.target.value)} /></label>
      <label className="checkbox-row"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{r("consent")}</label>
      <div className="voice-actions">
        <button type="button" className="btn primary" disabled={busy || !consent} onClick={() => fileInput.current?.click()}>{busy ? <Loader2 size={16} className="kc-spin" /> : <Upload size={16} />}{busy ? r("uploading") : r("upload")}</button>
        <button type="button" className="btn secondary rr-camera" disabled={busy || !consent} onClick={() => cameraInput.current?.click()}><Camera size={16} />{r("camera")}</button>
      </div>
      <input ref={fileInput} type="file" hidden accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf" onChange={e => upload(e.target.files?.[0])} />
      <input ref={cameraInput} type="file" hidden accept="image/*" capture="environment" onChange={e => upload(e.target.files?.[0])} />
      {error && <p role="alert" className="api-error">{error}</p>}
    </div></details>

    </div>
    {view !== "assistant" && <section className="mh-library"><header><div><h2>{view === "medicines" ? t("Your prescriptions") : t("Your documents")}</h2><p>{t("Find a record by medicine, test, clinic, date or file name.")}</p></div><span>{matching.length} / {library.length}</span></header>
    <div className="mh-library-tools"><label className="mh-record-search"><Search size={18}/><input value={filter.query} onChange={e => updateFilter({ query: e.target.value })} placeholder={t("Search your records…")} aria-label={t("Search your records…")}/>{filter.query && <button type="button" aria-label={t("Clear search")} onClick={() => updateFilter({ query: "" })}><X size={15}/></button>}</label><div className="mh-library-filters">
      {view === "reports" ? <label><span>{t("Document type")}</span><select value={filter.kind} onChange={e => updateFilter({kind:e.target.value})}><option value="all">{t("All types")}</option><option value="prescription">{r("prescription")}</option><option value="lab_report">{r("lab_report")}</option><option value="other">{r("other")}</option></select></label> : <label><span>{t("Reminder period")}</span><select value={filter.period} onChange={e => updateFilter({period:e.target.value})}><option value="all">{t("All prescriptions")}</option><option value="current">{t("Current reminder periods")}</option><option value="future">{t("Upcoming reminder periods")}</option><option value="past">{t("Past reminder periods")}</option><option value="none">{t("No saved reminders")}</option></select></label>}
      <label><span>{t("Review status")}</span><select value={filter.status} onChange={e => updateFilter({status:e.target.value})}><option value="all">{t("All statuses")}</option>{[...new Set(library.map(rep=>rep.status))].sort().map(status=><option key={status} value={status}>{r("st_"+status)}</option>)}</select></label>
      <label><span>{t("Year")}</span><select value={filter.year} onChange={e => updateFilter({year:e.target.value})}><option value="all">{t("All years")}</option>{years.map(year=><option key={year} value={year}>{year}</option>)}</select></label>
      <label><span>{t("Sort by")}</span><select value={filter.sort} onChange={e => updateFilter({sort:e.target.value})}><option value="newest">{t("Newest first")}</option><option value="oldest">{t("Oldest first")}</option></select></label>
    </div>{view === "medicines" && <p className="mh-reminder-caption">{t("Reminder dates do not confirm whether a medicine is still prescribed.")}</p>}</div>
    {view === "medicines" && doses.length > 0 && <section className="portal-card rr-today">
      <div className="portal-card-title"><h2><Pill size={19} /> {r("today")}</h2>
        {alerts ? <small className="rr-muted"><Bell size={13} /> {r("alertsOn")}</small> : typeof Notification !== "undefined" && <button type="button" className="text-btn" onClick={enableAlerts}><Bell size={14} /> {r("alerts")}</button>}</div>
      <ul className="rr-doses">{doses.map(d => <li key={`${d.report}|${d.name}|${d.time}`} className={d.taken ? "is-taken" : ""}>
        <span className="rr-dose-time"><Clock size={14} />{clock(d.time)}</span><strong>{d.name}</strong>
        <button type="button" className={`btn ${d.taken ? "primary" : "secondary"}`} onClick={() => toggleDose(d)}>{d.taken ? <><Check size={15} />{r("taken")}</> : r("markTaken")}</button>
      </li>)}</ul>
    </section>}

    {view === "medicines" && loaded && !doses.length && <div className="mh-empty mh-med-empty"><Pill size={28}/><h2>{r("noneToday")}</h2><p>{reports.some(rep => rep.status === "Reviewed" && rep.medicine_reviewed_at && rep.result?.medicines?.length) ? t("Open a prescription below to view its saved schedule.") : r("medicineApprovalNeeded")}</p></div>}
    {!loaded && <p className="portal-empty" role="status"><Loader2 size={18}/>{t("Loading…")}</p>}
    {loaded && !matching.length && <div className="mh-no-results"><Search size={25}/><h3>{library.length ? t("No matching records") : view === "medicines" ? t("No prescriptions yet") : t("No reports yet")}</h3><p>{library.length ? t("Try another name, date or filter.") : r("empty")}</p>{library.length>0 && <button type="button" className="btn secondary" onClick={() => setFilters(previous=>({...previous,[browseKey]:freshFilter()}))}>{t("Reset filters")}</button>}</div>}
    {matching.slice((page-1)*6,page*6).map(rep => <ReportCard key={`${view}-${rep.id}`} rep={rep} r={r} locale={locale} medicinesOnly={view === "medicines"} onSaved={updated => setReports(list => list.map(x => x.id === updated.id ? updated : x))}/>)}
    {matching.length>0 && <footer className="mh-record-pagination"><span>{t("{from}–{to} of {total}",{from:(page-1)*6+1,to:Math.min(page*6,matching.length),total:matching.length})}</span><div><button type="button" disabled={page===1} onClick={() => setFilters(previous=>({...previous,[browseKey]:{...previous[browseKey],page:page-1}}))}>{t("Previous")}</button><span>{page} / {pageCount}</span><button type="button" disabled={page===pageCount} onClick={() => setFilters(previous=>({...previous,[browseKey]:{...previous[browseKey],page:page+1}}))}>{t("Next")}</button></div></footer>}
    </section>}
  </div>;
}

function ReportCard({ rep, r, locale, onSaved, medicinesOnly = false }: { medicinesOnly?: boolean; rep: Report; r: ReturnType<typeof reportText>; locale: string; onSaved: (x: Report) => void }) {
  const { t } = usePreferences();
  const res = rep.result || {}, type = res.document_type || "other", reviewed = rep.status === "Reviewed";
  const date = new Date(reportDay(rep)+"T12:00:00+05:30").toLocaleDateString(locale,{timeZone:"Asia/Kolkata",day:"numeric",month:"short",year:"numeric"});
  const names = (res.medicines || []).map(m=>m.name).filter(Boolean);
  const generic = !res.title || /^(prescription|lab report|report|document|uploaded document|other)$/i.test(res.title.trim());
  const title = medicinesOnly && names.length ? names.slice(0,2).join(", ")+(names.length>2 ? ` +${names.length-2}` : "") : generic ? `${r(type)} · ${date}` : res.title;

  const statusClass = reviewed ? "green" : rep.status === "Reading" ? "blue" : rep.status === "Not readable" ? "amber" : "grey";
  return <details className="portal-card rr-report" >
    <summary className="rr-head">
      <span className="rr-icon">{type === "prescription" ? <Pill size={18} /> : <FileText size={18} />}</span>
      <div className="mh-index-copy"><small>{date} · {r(type)}</small><strong>{title}</strong><span className="rr-muted">{res.issued_by || rep.filename || t("Clinic record")}</span><span className="mh-record-ref">{t("Reference")}: {rep.id.slice(0,8).toUpperCase()}{medicinesOnly ? ` · ${names.length} ${r("medicines")}` : ""}</span></div>
      <span className={`badge ${statusClass}`}>{rep.status === "Reading" && <Loader2 size={12} className="kc-spin" />}{r("st_" + rep.status)}</span>
      <ChevronDown size={17} className="mh-document-chevron" aria-hidden="true"/>
    </summary>
    <div className="mh-document-body">
    <p className="mh-file-metadata">{t("Source file")}: {rep.filename || t("Clinic record")} · {r("uploaded")} {new Date(rep.uploaded_at).toLocaleDateString(locale,{timeZone:"Asia/Kolkata",day:"numeric",month:"short",year:"numeric"})}</p>
    {rep.status === "Reading" && <p className="rr-muted">{r("reading")}</p>}
    {rep.status === "Not readable" && <p className="rr-warn"><AlertTriangle size={15} />{r("notReadable")}</p>}

    {!medicinesOnly && !!res.tests?.length && <>
      <div className="rr-table-wrap"><table className="rr-table">
        <thead><tr><th>{r("test")}</th><th>{r("value")}</th><th>{r("range")}</th>{reviewed && <th></th>}</tr></thead>
        <tbody>{res.tests.map((t, i) => <tr key={i} className={reviewed && (t.flag === "high" || t.flag === "low") ? "is-out" : ""}>
          <td>{t.name}</td><td><b>{t.value}</b> {t.unit}</td><td>{t.reference_range || "–"}</td>
          {reviewed && <td>{t.flag === "high" || t.flag === "low" ? <span className={`rr-flag ${t.flag}`}>{t.flag === "high" ? "↑ " : "↓ "}{r(t.flag)}</span> : t.flag === "normal" ? <span className="rr-flag ok">{r("normal")}</span> : ""}</td>}
        </tr>)}</tbody>
      </table></div>
    </>}

    {!!res.medicines?.length && <Medicines rep={rep} r={r} onSaved={onSaved} />}
    {!!res.unclear?.length && <p className="rr-muted"><AlertTriangle size={13} /> {r("unclear")} {res.unclear.join("; ")}</p>}
    {(res.tests?.length || res.medicines?.length) ? <p className="rr-ai"><ShieldCheck size={14} />{r("aiRead")}</p> : null}

    {rep.status === "Waiting for doctor" && <p className="rr-wait"><Clock size={15} />{r("waitingNote")}</p>}
    {!medicinesOnly && reviewed && rep.explanation && <div className="rr-doctor"><strong><ShieldCheck size={16} /> {r("doctorSays")}</strong><p>{rep.explanation}</p></div>}
    {rep.status === "Discuss at visit" && <p className="rr-wait"><Clock size={15} />{r("discussNote")}</p>}
    {(rep as any).source !== "clinic" && <a className="text-btn rr-open" href={`${apiBase()}/patient/reports/${rep.id}/file`} target="_blank" rel="noreferrer"><ExternalLink size={14} /> {r("open")}</a>}
    </div>
  </details>;
}

function Medicines({ rep, r, onSaved }: { rep: Report; r: ReturnType<typeof reportText>; onSaved: (x: Report) => void }) {
  const meds = rep.result.medicines || [];
  const saved = rep.reminders || [];
  const initial = () => Object.fromEntries(meds.map(m => [m.name, saved.length ? (saved.find(s => s.name === m.name)?.times || []) : m.times]));
  const [editing, setEditing] = useState(!saved.length), [times, setTimes] = useState<Record<string, string[]>>(initial);
  const [checked, setChecked] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  function toggle(name: string, time: string) { setTimes(t => ({ ...t, [name]: (t[name] || []).includes(time) ? t[name].filter(x => x !== time) : [...(t[name] || []), time].sort() })); }
  async function save() {
    setBusy(true); setError("");
    try {
      const updated = await api(`/patient/reports/${rep.id}/reminders`, { checked: true, reminders: meds.filter(m => (times[m.name] || []).length).map(m => ({ name: m.name, times: times[m.name], days: m.days || null })) });
      onSaved(updated); setEditing(false); setChecked(false);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save"); }
    finally { setBusy(false); }
  }
  async function emailChoice(enabled: boolean) {
    setBusy(true); setError("");
    try { onSaved(await api(`/patient/reports/${rep.id}/email-reminders`, { enabled })); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not save"); }
    finally { setBusy(false); }
  }
  if (rep.status !== "Reviewed" || !rep.medicine_reviewed_at) return <div className="rr-meds"><h3><Pill size={16}/>{r("medicines")}</h3><p className="rr-wait"><ShieldCheck size={15}/>{r("medicineApprovalNeeded")}</p>
    {rep.status !== "Waiting for doctor" && <button type="button" className="btn secondary" disabled={busy} onClick={async () => { setBusy(true); setError(""); try { onSaved(await api(`/patient/reports/${rep.id}/request-medicine-review`, {})); } catch (e) { setError(e instanceof Error ? e.message : "Could not request review"); } finally { setBusy(false); } }}>{r("requestMedicineReview")}</button>}{error && <p role="alert">{error}</p>}</div>;
  return <div className="rr-meds">
    <h3><Pill size={16} /> {r("medicines")}</h3>
    {meds.map((m, i) => <div key={i} className={`rr-med${m.confidence === "low" ? " is-unsure" : ""}`}>
      <div className="rr-med-name"><strong>{m.name}</strong>{m.strength && <span>{m.strength}</span>}</div>
      <p className="rr-muted">{[...new Set([m.dose, m.frequency, m.timing, m.duration, m.instructions].map(x => (x || "").trim()).filter(Boolean))].join(" · ")}</p>
      {m.confidence === "low" && <p className="rr-warn"><AlertTriangle size={13} />{r("lowConf")}</p>}
      <div className="rr-slots">
        {editing ? [...SLOTS, ...[...new Set([...(m.times || []), ...(times[m.name] || [])])].filter(time => !SLOTS.some(slot => slot[1] === time)).map(time => [time, time] as [string, string])].map(([slot, time]) => <button type="button" key={slot} className={`kc-chip${(times[m.name] || []).includes(time) ? " is-on" : ""}`} aria-pressed={(times[m.name] || []).includes(time)} onClick={() => toggle(m.name, time)}>{SLOTS.some(s => s[0] === slot) ? r(slot) : time}</button>)
          : (saved.find(s => s.name === m.name)?.times || []).map(t => <span key={t} className="rr-slot">{r(SLOTS.find(s => s[1] === t)?.[0] || "") || t}</span>)}
        {!m.times.length && !editing && !saved.find(s => s.name === m.name) && <span className="rr-slot muted">{r("asNeeded")}</span>}
        {m.days ? <span className="rr-days">{r("days", { n: m.days })}</span> : null}
      </div>
    </div>)}
    {!!saved.length && !editing && <div className="rr-save"><label className="checkbox-row"><input type="checkbox" checked={!!rep.medicine_email_enabled} disabled={busy} onChange={e => void emailChoice(e.target.checked)}/>{r("emailMedicineChoice")}</label><small>{r("emailMedicineNote")}</small></div>}
    {editing ? <div className="rr-save">
      <label className="checkbox-row"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />{r("checkedBox")}</label>
      <button type="button" className="btn primary" disabled={!checked || busy} onClick={save}>{busy ? <Loader2 size={15} className="kc-spin" /> : <Bell size={15} />}{saved.length ? r("saveReminders") : r("setReminders")}</button>
      {error && <p role="alert" className="api-error">{error}</p>}
    </div> : <div className="rr-save"><span className="rr-ok"><Check size={15} /> {r("saved")}</span><button type="button" className="text-btn" onClick={() => { setTimes(initial()); setEditing(true); }}>{r("editReminders")}</button></div>}
    {!editing && error && <p role="alert" className="api-error">{error}</p>}
  </div>;
}
