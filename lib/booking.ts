export function digits(value: string) {
  const sets = ["०१२३४५६७८९", "౦౧౨౩౪౫౬౭౮౯", "௦௧௨௩௪௫௬௭௮௯", "൦൧൨൩൪൫൬൭൮൯"];
  return [...value].map(c => { for (const set of sets) { const i = set.indexOf(c); if (i >= 0) return String(i); } return c; }).join("");
}
export function indiaDate(now = new Date()) { return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now); }
export function spokenDate(raw: string, today = indiaDate()): string | null {
  const text = digits(raw).trim().toLowerCase();
  if (/^(tomorrow|कल|రేపు|நாளை|നാളെ)[.!।]?$/.test(text)) { const d = new Date(today + "T12:00:00+05:30"); d.setUTCDate(d.getUTCDate() + 1); return indiaDate(d); }
  if (/^(today|आज|ఈరోజు|இன்று|ഇന്ന്)[.!।]?$/.test(text)) return today;
  const iso = text.match(/^(\d{4})\s*[-/]\s*(\d{1,2})\s*[-/]\s*(\d{1,2})[.!।]?$/);
  if (!iso) return null;
  const result = `${iso[1]}-${iso[2].padStart(2,"0")}-${iso[3].padStart(2,"0")}`;
  const parsed = new Date(result + "T12:00:00Z");
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0,10) === result ? result : null;
}
export function spokenSlot(raw: string, slots: string[]): string | null {
  const text = digits(raw).toLowerCase().trim().replace(/[.]/g, "");
  const match = text.match(/^(\d{1,2})(?:[:\s](\d{2}))?\s*(am|pm)?$/);
  if (!match) return null;
  let hour = Number(match[1]); const minute = Number(match[2] || 0);
  if (minute > 59 || hour > 23) return null;
  if (match[3]) { if (hour < 1 || hour > 12) return null; hour = hour % 12 + (match[3] === "pm" ? 12 : 0); }
  const matches = slots.filter(s => { const local = s.slice(11,16); return local === `${String(hour).padStart(2,"0")}:${String(minute).padStart(2,"0")}`; });
  return matches.length === 1 ? matches[0] : null;
}
