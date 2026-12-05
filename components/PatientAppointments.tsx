"use client";
import { useEffect, useState } from "react";
import { ArrowRight, CalendarDays, ClipboardList, Clock, MessageSquare, ShieldCheck } from "lucide-react";
import ChatBooking from "./ChatBooking";
import MyAppointments from "./MyAppointments";
import FollowUps from "./FollowUps";
import { usePreferences } from "./Preferences";
type Row = { id: string; [key: string]: any };
export default function PatientAppointments({ profile, items, onSaved, initialAppointmentId, initialAction }: { profile?: Row; items: Row[]; onSaved: () => Promise<void>; initialAppointmentId?: string; initialAction?: string }) {
  const { t } = usePreferences();
  const [view, setView] = useState<"book" | "visits" | "today">(initialAppointmentId ? "visits" : "book");
  useEffect(() => { if (initialAppointmentId) setView("visits"); }, [initialAppointmentId, initialAction]);
  const upcoming = items.filter(a => a.status === "Confirmed" && new Date(a.starts_at).getTime() > Date.now()).length;
  return <div className="patient-appointments-v2"><nav className="pav-switcher" aria-label={t("Appointments")}><button type="button" aria-pressed={view === "book"} onClick={() => setView("book")}><MessageSquare size={19}/><span><strong>{t("Book a visit")}</strong><small>{t("Chat or use the booking form")}</small></span></button><button type="button" aria-pressed={view === "visits"} onClick={() => setView("visits")}><CalendarDays size={19}/><span><strong>{t("Your appointments")}</strong><small>{t("View, prepare or change a visit")}</small></span><b>{upcoming}</b></button><button type="button" aria-pressed={view === "today"} onClick={() => setView("today")}><Clock size={19}/><span><strong>{t("Today’s visits")}</strong><small>{t("Arrival, delays and live queue")}</small></span></button></nav>
    {view === "book" ? <div className="pav-book-layout"><section className="pav-conversation" id="patient-booking" aria-label={t("Book an appointment")}><ChatBooking profile={profile} onSaved={onSaved}/></section><aside className="pav-guide"><header><span className="pav-guide-icon"><ClipboardList size={22}/></span><h2>{t("A few details. One confirmed visit.")}</h2><p>{t("For you, a family member or a friend.")}</p></header><ol>{[["Share your visit details", "Tell us who the visit is for and what you need."], ["Choose your doctor", "Choose a doctor and a time that works for you."], ["Review before confirming", "Nothing is booked until you confirm."]].map(([title, copy], i) => <li key={title}><span>{i + 1}</span><div><strong>{t(title)}</strong><p>{t(copy)}</p></div></li>)}</ol><div className="pav-assurance"><ShieldCheck size={17}/><p>{t("You can check every detail before booking.")}</p></div><button type="button" onClick={() => setView("visits")}>{t("Your appointments")}<ArrowRight size={16}/></button></aside></div> : view === "today" ? <section className="pav-today" aria-label={t("Today’s visits")}><FollowUps only="queue" queueLayout="cards" showQueueEmpty/></section> : <MyAppointments items={items} onSaved={onSaved} initialAppointmentId={initialAppointmentId} initialAction={initialAction} onBook={() => setView("book")}/>}
  </div>;
}
