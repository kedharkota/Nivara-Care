"use client";
import { ArrowUpRight, CalendarDays, Check, FileText, HeartHandshake, ShieldCheck, Stethoscope } from "lucide-react";
import { usePreferences } from "./Preferences";

export default function AuthStory({patient}:{patient:boolean}) {
  const {t}=usePreferences();
  return <section className="auth-story" aria-label={patient ? "Your connected care" : "Your clinic workspace"}>
    <div className="auth-story-tag"><span/>{t(patient ? "YOUR CARE, CONNECTED" : "YOUR CLINIC, CONNECTED")}</div>
    <h1>{t(patient ? "A little simpler." : "Less scattered.")}<br/><em>{t(patient ? "A lot more care." : "More connected.")}</em></h1>
    <p>{t(patient ? "Your appointments, your questions, your next step. One familiar place to keep your care moving." : "A clearer view of your day. Bring appointments, patient context and clinical decisions into one workspace.")}</p>
    <div className="auth-art" aria-label="Illustration of a connected care journey">
      <div className="auth-art-top"><span>NIVARA / {t("CARE IN MOTION")}</span><ArrowUpRight size={17}/></div>
      <div className="auth-orb" aria-hidden="true"><i className="auth-orbit-ring"/><i className="auth-orbit-ring second"/><span className="auth-orb-centre">{patient ? <HeartHandshake size={45} strokeWidth={1.4}/> : <Stethoscope size={45} strokeWidth={1.4}/>}</span><i className="auth-traveller one"/><i className="auth-traveller two"/></div>
      <div className="auth-floating-card first"><span className="auth-art-icon"><CalendarDays size={19}/></span><div><small>{t("BEFORE YOUR VISIT")}</small><strong>{t("Make time for you.")}</strong></div><Check size={15}/></div>
      <div className="auth-floating-card second"><span className="auth-art-icon coral"><FileText size={19}/></span><div><small>{t("AFTER YOUR VISIT")}</small><strong>{t("A clearer next step.")}</strong></div></div>
      <div className="auth-art-caption"><span/>{t("From the first hello to your follow-up.")}</div>
    </div>
    <div className="auth-story-trust"><ShieldCheck size={17}/><p>{t("Separate access. Doctor-reviewed clinical notes.")}</p></div>
  </section>;
}
