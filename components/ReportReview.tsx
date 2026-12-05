"use client";
import { usePreferences } from "./Preferences";
import { useState } from "react";
import { AlertTriangle, Check, ChevronDown, ExternalLink, FileText, MessageCircle, Pill, Plus, X } from "lucide-react";
import { api, apiBase } from "../lib/api";

type Row = { id: string; [key: string]: any };
const SLOTS: [string, string][] = [["08:00", "Morning"], ["14:00", "Afternoon"], ["18:00", "Evening"], ["21:00", "Night"]];

/** Doctor review of an AI-read lab report / prescription. Compact: one row per medicine, source on the left,
 *  the patient explanation + decision on the right. Nothing interpretive reaches the patient until approved here. */
export default function ReportReview({ review, report, patientName, onDone, embedded = false }: { embedded?: boolean; review: Row; report?: Row; patientName: string; onDone: (message: string) => Promise<void> | void }) {
  const { t } = usePreferences();
  const Heading = embedded ? "div" : "button";
  const result = report?.result || {}, pending = review.status === "Pending";
  const [open, setOpen] = useState(pending);
  const [text, setText] = useState<string>(review.content || ""), [checked, setChecked] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const out = (result.tests || []).filter((t: any) => t.flag === "high" || t.flag === "low");
  const [medicines, setMedicines] = useState<any[]>((result.medicines || []).map((m: any) => ({ ...m, times: [...(m.times || [])] })));
  const edit = (i: number, key: string, value: any) => setMedicines(items => items.map((item, j) => j === i ? { ...item, [key]: value } : item));
  const toggleTime = (i: number, t: string) => setMedicines(items => items.map((item, j) => j !== i ? item : { ...item, times: item.times.includes(t) ? item.times.filter((x: string) => x !== t) : [...item.times, t].sort() }));
  const kind = result.document_type === "prescription" ? "Prescription" : result.document_type === "lab_report" ? "Lab report" : "Uploaded document";

  async function decide(approved: boolean) {
    setBusy(true); setError("");
    try {
      await api(`/reviews/${review.id}/decision`, { content: approved ? text : (text.trim() || "Discuss at visit"), approved,
        ...(approved && result.medicines?.length ? { medicines: medicines.map(m => ({ ...m, times: m.times, days: m.days ? Number(m.days) : null })) } : {}) });
      await onDone(approved ? "Explanation approved and shared in the patient's portal." : "Not shared. The patient sees that you will explain it at the visit.");
    } catch (e) { setError(e instanceof Error ? e.message : "Request failed"); }
    finally { setBusy(false); }
  }

  return <section className={`portal-card rv-card${embedded || open ? " is-open" : ""}${pending ? " is-pending" : ""}${embedded ? " rv-embedded" : ""}`}>
    <Heading className="rv-head" onClick={embedded ? undefined : () => setOpen(o => !o)} aria-expanded={embedded ? undefined : open}>
      <span className="rv-kind">{result.document_type === "prescription" ? <Pill size={18} /> : <FileText size={18} />}</span>
      <span className="rv-title"><strong>{patientName} · {kind}</strong>
        <small>{[result.title, result.document_date, result.medicines?.length ? `${result.medicines.length} medicine${result.medicines.length > 1 ? "s" : ""}` : "", result.tests?.length ? `${result.tests.length} tests · ${out.length} out of range` : "", report?.language && `patient reads ${report.language}`].filter(Boolean).join(" · ")}</small></span>
      <span className={`badge ${pending ? "amber" : review.status === "Approved" ? "green" : "grey"}`}>{review.status}</span>
      {!embedded && <ChevronDown size={18} className="rv-chev" />}
    </Heading>

    {(embedded || open) && <div className="rv-body">
      <div className="rv-source">
        <div className="rv-meta">
          {report && <a className="text-btn" href={`${apiBase()}/reports/${report.id}/file`} target="_blank" rel="noreferrer"><ExternalLink size={14} /> {t("Open original")}</a>}
          <span className="rr-muted">{t("read by")} {review.provider}</span>
          {report?.note && <span className="rr-muted"><MessageCircle size={13} /> “{report.note}”</span>}
        </div>
        {review.handoff && <p className="rr-warn"><AlertTriangle size={15} />{t("The AI could not read this document. Open the original and write the explanation yourself, or choose “Discuss at visit”.")}</p>}

        {!!result.tests?.length && <div className="rr-table-wrap"><table className="rr-table rv-table"><thead><tr><th>{t("Test")}</th><th>{t("Result")}</th><th>{t("Printed range")}</th><th></th></tr></thead>
          <tbody>{result.tests.map((t: any, i: number) => <tr key={i} className={t.flag === "high" || t.flag === "low" ? "is-out" : ""}><td>{t.name}</td><td><b>{t.value}</b> {t.unit}</td><td>{t.reference_range || "–"}</td><td>{t.flag === "high" || t.flag === "low" ? <span className={`rr-flag ${t.flag}`}>{t.flag === "high" ? t("↑ high") : t("↓ low")}</span> : ""}</td></tr>)}</tbody></table></div>}

        {!!result.medicines?.length && <>
          <div className="rr-table-wrap"><table className="rr-table rv-table rv-meds"><thead><tr><th>{t("Medicine")}</th><th>{t("Dose")}</th><th>{t("Frequency")}</th><th>{t("When")}</th><th>{t("Duration")}</th><th>{t("Reminders")}</th>{pending && <th></th>}</tr></thead>
            <tbody>{medicines.map((m: any, i: number) => <tr key={i} className={m.confidence === "low" ? "is-unsure" : ""}>
              <td><input value={m.name ?? ""} disabled={!pending} onChange={e => edit(i, "name", e.target.value)} aria-label={t("Medicine name")} />
                <input className="rv-sub" value={m.strength ?? ""} placeholder={t("strength")} disabled={!pending} onChange={e => edit(i, "strength", e.target.value)} aria-label={t("Strength")} />
                {m.confidence === "low" && <span className="rr-flag high">{t("unsure – check")}</span>}</td>
              <td><input value={m.dose ?? ""} disabled={!pending} onChange={e => edit(i, "dose", e.target.value)} aria-label={t("Dose")} /></td>
              <td><input value={m.frequency ?? ""} disabled={!pending} onChange={e => edit(i, "frequency", e.target.value)} aria-label={t("Frequency")} /></td>
              <td><input value={m.timing ?? ""} placeholder={t("after food")} disabled={!pending} onChange={e => edit(i, "timing", e.target.value)} aria-label={t("Timing")} /></td>
              <td><input value={m.duration ?? ""} disabled={!pending} onChange={e => edit(i, "duration", e.target.value)} aria-label={t("Duration")} />
                <input className="rv-sub" type="number" min={1} max={365} value={m.days ?? ""} placeholder={t("days")} disabled={!pending} onChange={e => edit(i, "days", e.target.value)} aria-label={t("Reminder days")} /></td>
              <td><div className="rv-slots">{SLOTS.map(([t, label]) => <button key={t} type="button" disabled={!pending} className={m.times.includes(t) ? "on" : ""} title={`${label} ${t}`} onClick={() => toggleTime(i, t)}>{label[0]}</button>)}</div>
                <small className="rr-muted">{m.times.length ? m.times.join(", ") : t("only when needed")}</small></td>
              {pending && <td><button type="button" className="rv-x" aria-label={t("Remove this medicine")} onClick={() => setMedicines(items => items.filter((_, j) => j !== i))}><X size={14} /></button></td>}
            </tr>)}</tbody></table></div>
          {pending && <button type="button" className="text-btn" onClick={() => setMedicines(items => [...items, { name: "", strength: "", dose: "1", frequency: "", timing: "", duration: "", times: [], days: null, confidence: "high" }])}><Plus size={14} /> {t("Add a medicine the AI missed")}</button>}
        </>}
        {!!result.unclear?.length && <p className="rr-warn"><AlertTriangle size={14} />{t("Unclear:")} {result.unclear.join("; ")}</p>}
      </div>

      <div className="rv-decide">
        <label className="field"><span>{t("What the patient will read")}{report?.language ? ` (${report.language})` : ""}</span>
          <textarea value={text} onChange={e => setText(e.target.value)} rows={8} disabled={!pending} /></label>
        {pending ? <>
          <label className="checkbox-row"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />{t("I checked the values, medicines and reminder times against the original.")}</label>
          <div className="rv-actions">
            <button type="button" className="btn primary" disabled={busy || !checked || !text.trim()} onClick={() => decide(true)}><Check size={16} />{t("Approve & share")}</button>
            <button type="button" className="btn secondary" disabled={busy} onClick={() => decide(false)}>{t("Discuss at visit")}</button>
          </div></> : <p className="rr-muted">{review.status === "Approved" ? t("Shared with the patient.") : t("Not shared; the patient was told you will explain it at the visit.")}</p>}
        {error && <p role="alert" className="api-error">{error}</p>}
      </div>
    </div>}
  </section>;
}
