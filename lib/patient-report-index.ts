export type IndexedReport = { id: string; filename?: string; status?: string; note?: string; uploaded_at: string; result?: { title?: string; document_date?: string; issued_by?: string; document_type?: string; medicines?: { name: string; strength?: string }[]; tests?: { name: string }[] }; reminders?: { start: string; days?: number | null }[] };
export function reportDay(rep: IndexedReport): string {
  const raw = rep.result?.document_date?.trim() || "";
  let day = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
  const match = raw.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/);
  if (match) day = `${match[3]}-${match[2].padStart(2,"0")}-${match[1].padStart(2,"0")}`;
  if (day) { const parsed = new Date(day+"T12:00:00Z"); if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0,10) === day) return day; }
  return rep.uploaded_at.slice(0,10);
}
export function reminderPeriod(rep: IndexedReport, today: string): "current" | "past" | "future" | "none" {
  if (!rep.reminders?.length) return "none";
  if (rep.reminders.some(m => { if(m.start>today)return false; if(!m.days)return true; const end=new Date(m.start+"T12:00:00Z");end.setUTCDate(end.getUTCDate()+m.days-1);return end.toISOString().slice(0,10)>=today; })) return "current";
  return rep.reminders.some(m=>m.start>today) ? "future" : "past";
}
export function matchesReport(rep: IndexedReport, query: string, locale = "en-IN"): boolean {
  const text = [rep.id,rep.filename,rep.note,rep.status,rep.result?.title,rep.result?.document_date,reportDay(rep),new Date(reportDay(rep)+"T12:00:00Z").toLocaleDateString(locale,{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}),new Date(reportDay(rep)+"T12:00:00Z").toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}),rep.result?.issued_by,rep.result?.document_type,...(rep.result?.medicines||[]).flatMap(m=>[m.name,m.strength]),...(rep.result?.tests||[]).map(t=>t.name)].filter(Boolean).join(" ").normalize("NFKC").toLocaleLowerCase();
  return query.normalize("NFKC").toLocaleLowerCase().trim().split(/\s+/).every(term=>text.includes(term));
}
