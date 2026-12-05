"use client";
import { usePreferences } from "./Preferences";
import { useState, type FormEvent } from "react";
import { BookOpen, Check, FileText, History, Plus, Search, ShieldCheck, X } from "lucide-react";
import { api } from "../lib/api";

type Row = { id: string; [key: string]: any };
const date = (value: string) => value ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) + " IST" : "Date unavailable";
const words = (value: string) => value.replaceAll("_", " ");

function SearchBox({ value, change, placeholder }: { value: string; change: (value: string) => void; placeholder: string }) {
  const { t } = usePreferences();
  return <label className="cr-search"><Search size={17}/><input aria-label={placeholder} placeholder={placeholder} value={value} onChange={e => change(e.target.value)}/>{value && <button type="button" aria-label={t("Clear search")} onClick={() => change("")}><X size={15}/></button>}</label>;
}

export function KnowledgeWorkspace({ documents, onSaved }: { documents: Row[]; onSaved: () => Promise<void> }) {
  const { t } = usePreferences();
  const [query, setQuery] = useState(""), [selected, setSelected] = useState(""), [adding, setAdding] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const filtered = documents.filter(d => `${d.title} ${d.content}`.toLowerCase().includes(query.trim().toLowerCase())).sort((a,b) => String(b.created || "").localeCompare(String(a.created || "")));
  const active = filtered.find(d => d.id === selected) || filtered[0];
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget; setBusy(true); setError("");
    try { await api("/documents", { ...Object.fromEntries(new FormData(form)), approved: true }); form.reset(); await onSaved(); setAdding(false); }
    catch(error) { setError(error instanceof Error ? error.message : "Source could not be saved."); } finally { setBusy(false); }
  }
  return <div className="cr-workspace">
    <section className="cr-banner"><div className="cr-banner-copy"><span className="cr-icon"><BookOpen size={23}/></span><div><h2>{t("Clinic knowledge library")}</h2><p>{t("Keep approved clinic information easy to find and review.")}</p></div></div><button type="button" className="btn primary" onClick={() => setAdding(true)}><Plus size={17}/>{t("Add source")}</button></section>
    <div className="cr-library">
      <aside className="cr-library-list" aria-label={t("Clinic sources")}><div className="cr-list-tools"><SearchBox value={query} change={setQuery} placeholder={t("Search clinic sources")}/><div className="cr-list-count"><strong>{t("Approved sources")}</strong><span>{filtered.length} {t("of")} {documents.length}</span></div></div>
        <div className="cr-source-items">{filtered.map(d => <button type="button" className={`cr-source-item ${!adding && active?.id === d.id ? "selected" : ""}`} aria-pressed={!adding && active?.id === d.id} key={d.id} onClick={() => { setSelected(d.id); setAdding(false); }}><FileText size={18}/><span><strong>{d.title}</strong><small>{String(d.content || "").replace(/\s+/g," ").slice(0,95)}</small><time>{date(d.created)}</time></span></button>)}</div>
        {!filtered.length && <div className="cr-empty"><BookOpen size={25}/><h3>{query ? t("No matching sources") : t("Build your clinic library")}</h3><p>{query ? t("Try a different title or phrase.") : t("Add approved clinic information to get started.")}</p></div>}
        <p className="cr-footnote"><ShieldCheck size={16}/>{t("Only approved clinic sources belong in this library.")}</p>
      </aside>
      <div className="cr-library-detail">
        <section className="portal-card cr-source-form" hidden={!adding}><header className="cr-detail-heading"><div><span className="eyebrow">{t("NEW CLINIC SOURCE")}</span><h2>{t("Add approved information")}</h2></div><button type="button" className="cr-icon-button" aria-label={t("Close add source")} disabled={busy} onClick={() => setAdding(false)}><X size={19}/></button></header><p className="cr-muted">{t("Use a clear title and content checked by your clinic.")}</p><form className="portal-form" onSubmit={save}><label className="field"><span>{t("Source title")}</span><input name="title" minLength={2} maxLength={150} required disabled={busy} placeholder={t("For example, clinic opening hours")}/></label><label className="field"><span>{t("Approved content")}</span><textarea name="content" minLength={10} maxLength={20000} rows={13} required disabled={busy}/></label><label className="checkbox-row"><input type="checkbox" required disabled={busy}/>{t("I approve this source for clinic retrieval.")}</label>{error && <p className="api-error" role="alert">{error}</p>}<button className="btn primary" disabled={busy}><Check size={16}/>{busy ? t("Saving…") : t("Save approved source")}</button></form></section>
        {!adding && (active ? <article className="portal-card cr-source-reader"><header className="cr-detail-heading"><div><span className="eyebrow">{t("CLINIC REFERENCE")}</span><h2>{active.title}</h2><p className="cr-muted">{t("Added")} {date(active.created)}</p></div><span className="badge green"><ShieldCheck size={13}/>{t("Approved")}</span></header><div className="cr-source-content preserve-text">{active.content}</div><footer className="cr-footnote"><BookOpen size={16}/>{t("Available as an approved source for clinic retrieval.")}</footer></article> : <section className="portal-card cr-empty cr-reader-empty"><BookOpen size={35}/><h2>{query ? t("No source selected") : t("A home for clinic information")}</h2><p>{query ? t("Clear your search to browse the library.") : t("Add your first approved source using the button above.")}</p></section>)}
      </div>
    </div>
  </div>;
}

const categories = ["All", "Appointments", "Accounts", "Clinical", "Other"] as const;
type Category = typeof categories[number];
function category(action: string): Category {
  if (/appointment|booking|callback|queue/.test(action)) return "Appointments";
  if (/account|session|password|staff|registered/.test(action)) return "Accounts";
  if (/report|review|document|medicine|workflow|intake|previsit|followup|follow_up|scribe/.test(action)) return "Clinical";
  return "Other";
}
export function ActivityWorkspace({ records }: { records: Row[] }) {
  const { t } = usePreferences();
  const [query, setQuery] = useState(""), [filter, setFilter] = useState<Category>("All"), [period, setPeriod] = useState("all"), [page, setPage] = useState(1);
  const newest = [...records].sort((a,b) => String(b.created || "").localeCompare(String(a.created || "")));
  const today = (value: string) => new Date(value).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const currentDay = today(new Date().toISOString());
  const filtered = newest.filter(r => (filter === "All" || category(r.action || "") === filter) && (period === "all" || today(r.created) === currentDay) && `${words(r.action || "")} ${r.record_id || ""} ${r.actor || ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  const pages = Math.max(1,Math.ceil(filtered.length/20)), current = Math.min(page,pages), visible = filtered.slice((current-1)*20,current*20);
  return <div className="cr-workspace">
    <section className="cr-banner"><div className="cr-banner-copy"><span className="cr-icon"><History size={23}/></span><div><h2>{t("Clinic activity log")}</h2><p>{t("A clear record of saved actions across your clinic.")}</p></div></div><span className="cr-total">{records.length} {t("loaded events")}</span></section>
    <section className="cr-activity-panel"><div className="cr-activity-tools"><SearchBox value={query} change={value => { setQuery(value); setPage(1); }} placeholder={t("Search action, actor or record ID")}/><label className="cr-period"><span>{t("Period")}</span><select value={period} onChange={e => { setPeriod(e.target.value); setPage(1); }}><option value="all">{t("All loaded activity")}</option><option value="today">{t("Today · IST")}</option></select></label></div>
      <div className="cr-tabs" aria-label={t("Activity category")}>{categories.map(value => <button type="button" key={value} aria-pressed={filter === value} className={filter === value ? "active" : ""} onClick={() => { setFilter(value); setPage(1); }}>{value}</button>)}</div>
      <div className="cr-log-caption"><strong>{filtered.length} {t("matching events")}</strong><span>{t("Newest first · India time")}</span></div>
      <div className="cr-timeline">{visible.map(r => <article className="cr-event" key={r.id}><span className="cr-event-marker"><History size={16}/></span><div className="cr-event-body"><header><h3>{words(r.action || "Saved activity")}</h3><time dateTime={r.created}>{date(r.created)}</time></header><div className="cr-event-meta"><span className="cr-category">{t(category(r.action || ""))}</span><span>{t("Actor:")} <code>{r.actor || "Not recorded"}</code></span></div><details><summary>{t("Event details")}</summary><dl><div><dt>{t("Record")}</dt><dd>{r.record_id || "Account activity"}</dd></div><div><dt>{t("Event ID")}</dt><dd>{r.id}</dd></div><div><dt>{t("Action")}</dt><dd>{r.action}</dd></div></dl></details></div></article>)}</div>
      {!visible.length && <div className="cr-empty"><History size={30}/><h3>{records.length ? t("No matching activity") : t("No saved activity yet")}</h3><p>{records.length ? t("Try a different search, category or period.") : t("Saved clinic actions will appear here.")}</p></div>}
      <footer className="cr-pagination"><span>{filtered.length ? t("{v0}–{v1} of {v2}", { v0: (current-1)*20+1, v1: Math.min(current*20,filtered.length), v2: filtered.length }) : t("0 events")}</span><div><button type="button" className="btn secondary" disabled={current <= 1} onClick={() => setPage(current-1)}>{t("Previous")}</button><span aria-live="polite">{current} / {pages}</span><button type="button" className="btn secondary" disabled={current >= pages} onClick={() => setPage(current+1)}>{t("Next")}</button></div></footer>
    </section>
  </div>;
}
