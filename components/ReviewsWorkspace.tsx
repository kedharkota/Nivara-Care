"use client";
import { usePreferences } from "./Preferences";
import { useMemo, useState, type FormEvent } from "react";
import { Check, CheckCheck, ClipboardCheck, Clock3, FileText, Search, ShieldCheck, X } from "lucide-react";
import { api } from "../lib/api";
import ReportReview from "./ReportReview";

type Row = { id: string; [key: string]: any };
type Filter = "Pending" | "Approved" | "Rejected" | "All";

export default function ReviewsWorkspace({ reviews, reports, patientName, onDone }: {
  reviews: Row[]; reports: Row[]; patientName: (id: string) => string; onDone: (message: string) => Promise<void>;
}) {
  const { t } = usePreferences();
  const [filter, setFilter] = useState<Filter>("Pending"), [query, setQuery] = useState(""), [selected, setSelected] = useState("");
  const reportMap = useMemo(() => new Map(reports.map(report => [report.id, report])), [reports]);
  const label = (review: Row) => {
    const type = reportMap.get(review.report_id)?.result?.document_type;
    return review.agent === "report_explainer" ? type === "prescription" ? "Prescription" : type === "lab_report" ? "Lab report" : "Uploaded document" : String(review.agent || "Clinical draft").replaceAll("_", " ");
  };
  const filtered = reviews.filter(review => (filter === "All" || review.status === filter) && `${patientName(review.patient_id)} ${t(label(review))} ${review.id}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(b.status === "Pending")-Number(a.status === "Pending") || String(b.created || "").localeCompare(String(a.created || "")));
  const active = filtered.find(review => review.id === selected) || filtered[0];
  // Keep opened drafts mounted when switching between queue items, preserving edits.
  const [visited, setVisited] = useState<Set<string>>(() => new Set());
  const mounted = new Set([...visited, ...(active ? [active.id] : [])]);
  const counts = { Pending: reviews.filter(r => r.status === "Pending").length, Approved: reviews.filter(r => r.status === "Approved").length, Rejected: reviews.filter(r => r.status === "Rejected").length, All: reviews.length };
  function search(value: string) { if(active) setVisited(previous => new Set([...previous, active.id])); setQuery(value); }
  function choose(id: string) { setVisited(previous => new Set([...previous, ...(active ? [active.id] : []), id])); setSelected(id); }
  return <div className="rw-workspace">
    <section className="rw-summary" aria-label={t("Review summary")}>
      <div><span className="rw-summary-icon"><ClipboardCheck size={23}/></span><span><strong>{t("Clinical review desk")}</strong><small>{t("Check the source, refine the draft, then decide what to share.")}</small></span></div>
      <span className="rw-pending-total"><Clock3 size={15}/>{counts.Pending} {t("waiting")}</span>
    </section>
    <div className="rw-columns">
      <aside className="rw-queue" aria-label={t("Review queue")}>
        <div className="rw-queue-tools"><label className="rw-search"><Search size={17}/><input aria-label={t("Search reviews")} placeholder={t("Find patient or document…")} value={query} onChange={event => search(event.target.value)}/>{query && <button type="button" aria-label={t("Clear review search")} onClick={() => search("")}><X size={14}/></button>}</label>
          <div className="rw-filters" aria-label={t("Review status")}>{(["Pending", "Approved", "Rejected", "All"] as Filter[]).map(value => <button type="button" key={value} aria-pressed={filter === value} className={filter === value ? "active" : ""} onClick={() => { if(active) setVisited(previous => new Set([...previous,active.id])); setFilter(value); setSelected(""); }}>{value === "Rejected" ? t("Discuss") : t(value)}<span>{counts[value]}</span></button>)}</div></div>
        <div className="rw-queue-heading"><strong>{filter === "Pending" ? t("Awaiting your decision") : filter === "All" ? t("All reviews") : filter === "Rejected" ? t("Discuss at visit") : t("Approved reviews")}</strong><span>{filtered.length}</span></div>
        <div className="rw-queue-list">{filtered.map(review => <button type="button" key={review.id} className={`rw-item ${review.id === active?.id ? "selected" : ""}`} aria-pressed={review.id === active?.id} onClick={() => choose(review.id)}>
          <span className="rw-item-icon">{review.status === "Approved" ? <CheckCheck size={18}/> : <FileText size={18}/>}</span><span className="rw-item-copy"><strong>{patientName(review.patient_id)}</strong><span>{t(label(review))}</span><small>{reportMap.get(review.report_id)?.language || review.language || "Clinic draft"}{review.created ? ` · ${new Date(review.created).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" })}` : ""}</small></span><span className={`rw-status-dot ${review.status.toLowerCase()}`} aria-label={t(review.status)}/>
        </button>)}</div>
        {!filtered.length && <div className="rw-queue-empty"><CheckCheck size={25}/><strong>{query ? t("No matching reviews") : t("Nothing waiting here")}</strong><p>{query ? t("Try a different patient name or clear your search.") : t("Choose another status to see earlier decisions.")}</p></div>}
        <p className="rw-privacy"><ShieldCheck size={15}/>{t("Drafts stay private until you approve them.")}</p>
      </aside>
      <section className="rw-detail" aria-label={t("Selected review")}>
        {reviews.filter(review => mounted.has(review.id)).map(review => <div key={review.id} hidden={review.id !== active?.id}>
          {review.agent === "report_explainer" ? <ReportReview embedded review={review} report={reportMap.get(review.report_id)} patientName={patientName(review.patient_id)} onDone={onDone}/> : <ClinicalDraft review={review} name={patientName(review.patient_id)} onDone={onDone}/>}</div>)}{!active && <section className="rw-empty-detail"><span><ClipboardCheck size={35}/></span><h2>{reviews.length ? t("Choose a review") : t("Your review desk is ready")}</h2><p>{reviews.length ? t("Select a status or clear the search to open a draft.") : t("Reports and clinical drafts will appear here when they need your decision.")}</p></section>}
      </section>
    </div>
  </div>;
}

function ClinicalDraft({ review, name, onDone }: { review: Row; name: string; onDone: (message: string) => Promise<void> }) {
  const { t } = usePreferences();
  const [content, setContent] = useState(String(review.content || "")), [checked, setChecked] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const pending = review.status === "Pending";
  async function decide(approved: boolean) {
    setBusy(true); setError("");
    try { await api(`/reviews/${review.id}/decision`, { content: content.trim() || "Discuss at visit", approved }); await onDone(approved ? "Clinical note approved and shared with the patient." : "Draft withheld for discussion at the visit."); }
    catch(error) { setError(error instanceof Error ? error.message : "Decision could not be saved."); } finally { setBusy(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void decide(true); }
  return <section className="portal-card rw-clinical"><header><span className="rw-item-icon"><FileText size={23}/></span><div><span className="eyebrow">{String(review.agent || "Clinical draft").replaceAll("_", " ")}</span><h2>{name}</h2></div><span className={`badge ${pending ? "amber" : review.status === "Approved" ? "green" : "grey"}`}>{t(review.status)}</span></header>
    <p className="rw-safety-note"><ShieldCheck size={17}/>{pending ? t("Review this draft against the source before sharing it with the patient.") : review.status === "Approved" ? t("This note has been approved and shared.") : t("This draft was not shared with the patient.")}</p>
    {!!review.sources?.length && <details className="rw-sources"><summary>{review.sources.length} {t("approved clinic sources")}</summary>{review.sources.map((source: any, index: number) => <div key={index}><strong>{source.title || `Source ${index+1}`}</strong><p>{source.content || ""}</p></div>)}</details>}
    <form className="portal-form" onSubmit={submit}><label className="field"><span>{t("Clinical note for the patient")}</span><textarea rows={14} value={content} onChange={event => { setContent(event.target.value); setChecked(false); }} disabled={!pending || busy} required/></label>
      {pending && <><label className="checkbox-row"><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} required disabled={busy}/>{t("I have checked and corrected this note for this patient.")}</label><div className="rv-actions"><button className="btn primary" disabled={busy || !checked || !content.trim()}><Check size={16}/>{busy ? t("Saving…") : t("Approve & share")}</button><button type="button" className="btn secondary" disabled={busy} onClick={() => void decide(false)}>{t("Discuss at visit")}</button></div></>}
      {error && <p className="api-error" role="alert">{error}</p>}
    </form>
  </section>;
}
