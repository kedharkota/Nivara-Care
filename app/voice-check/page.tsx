"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Loader2, Mic, Square } from "lucide-react";
import { transcribeAudio, voiceVariant } from "../../lib/api";
import { usePreferences } from "../../components/Preferences";

const LANGS = ["English", "Hindi", "Telugu", "Tamil", "Malayalam"];
const VARIANTS: [string, string, string][] = [
  ["v4", "Newest model + clinic words", "What voice input uses now"],
  ["v4-plain", "Newest model, no word list", "If the clinic words push it towards wrong names"],
  ["v3", "Previous model, native script", "Sometimes better with village / regional accents"],
  ["v3-codemix", "Previous model, mixed language", "English words in English, the rest in your script – good for Tenglish/Hinglish"],
];
const SAMPLE: Record<string, string> = {
  English: "I have had a fever and headache since Monday. Can I see a doctor tomorrow evening?",
  Hindi: "मुझे सोमवार से बुखार और सिर दर्द है। क्या मैं कल शाम डॉक्टर को दिखा सकता हूँ?",
  Telugu: "నాకు సోమవారం నుండి జ్వరం, తలనొప్పి ఉన్నాయి. రేపు సాయంత్రం డాక్టర్‌ని కలవచ్చా?",
  Tamil: "எனக்கு திங்கள் முதல் காய்ச்சல், தலைவலி இருக்கிறது. நாளை மாலை டாக்டரை பார்க்கலாமா?",
  Malayalam: "എനിക്ക് തിങ്കളാഴ്ച മുതൽ പനിയും തലവേദനയും ഉണ്ട്. നാളെ വൈകുന്നേരം ഡോക്ടറെ കാണാമോ?",
};

/** Speak once, compare four speech-to-text settings side by side, keep the one that heard you right. */
export default function VoiceCheck() {
  const { language: uiLang } = usePreferences();
  const [lang, setLang] = useState("Telugu"), [ns, setNs] = useState(true), [rec, setRec] = useState(false), [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Record<string, string>>({}), [error, setError] = useState(""), [chosen, setChosen] = useState("v4"), [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null), timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => { if (LANGS.includes(uiLang) && uiLang !== "English") setLang(uiLang); }, [uiLang]);
  useEffect(() => { setChosen(voiceVariant(lang)); setResults({}); }, [lang]);
  useEffect(() => { try { setNs(localStorage.getItem("kedara-voice-ns") !== "off"); } catch {} }, []);

  async function start() {
    setError(""); setResults({});
    try {
      const input = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: ns, autoGainControl: true, channelCount: 1 } });
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find(m => MediaRecorder.isTypeSupported(m)) || "";
      const r = new MediaRecorder(input, mime ? { mimeType: mime, audioBitsPerSecond: 64000 } : undefined), chunks: BlobPart[] = [];
      recorder.current = r;
      r.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      r.onstop = async () => {
        input.getTracks().forEach(t => t.stop()); if (timer.current) clearInterval(timer.current);
        setRec(false); setBusy(true);
        const blob = new Blob(chunks, { type: (mime || "audio/webm").split(";")[0] });
        const out: Record<string, string> = {};
        await Promise.all(VARIANTS.map(async ([v]) => {
          try { out[v] = (await transcribeAudio(blob, lang, AbortSignal.timeout(45000), v)) || "(nothing heard)"; }
          catch (e) { out[v] = "⚠ " + (e instanceof Error ? e.message : "failed"); }
          setResults(x => ({ ...x, [v]: out[v] }));
        }));
        setBusy(false);
      };
      r.start(); setRec(true); setSeconds(0);
      timer.current = setInterval(() => setSeconds(s => { if (s >= 25) { r.state === "recording" && r.stop(); } return s + 1; }), 1000);
    } catch { setError("Microphone was not allowed. Allow the microphone for this site and try again."); }
  }
  function stop() { if (recorder.current?.state === "recording") recorder.current.stop(); }
  function choose(v: string) {
    try { localStorage.setItem(`kedara-voice-variant:${lang}`, v); localStorage.setItem("kedara-voice-ns", ns ? "on" : "off"); } catch {}
    setChosen(v);
  }

  return <main className="vc-page">
    <Link href="/patient" className="text-btn"><ArrowLeft size={15} /> Back</Link>
    <h1>Voice check</h1>
    <p className="rr-muted">Say one sentence. The same recording is sent to four speech settings. Pick the one that wrote exactly what you said – voice input on this device will use it for {lang}.</p>
    <section className="portal-card vc-controls">
      <div className="pv-seg">{LANGS.map(l => <button key={l} className={lang === l ? "active" : ""} onClick={() => setLang(l)} disabled={rec || busy}>{l}</button>)}</div>
      <label className="vc-ns"><input type="checkbox" checked={ns} onChange={e => setNs(e.target.checked)} disabled={rec || busy} /> Browser noise reduction <small className="rr-muted">(try off if words come out wrong in a quiet room)</small></label>
      <p className="vc-sample"><small className="rr-muted">You can read this out:</small><br />{SAMPLE[lang]}</p>
      {!rec ? <button className="btn primary vc-rec" onClick={start} disabled={busy}>{busy ? <Loader2 size={18} className="kc-spin" /> : <Mic size={18} />}{busy ? "Checking…" : "Start speaking"}</button>
        : <button className="btn danger vc-rec" onClick={stop}><Square size={18} />Stop ({seconds}s)</button>}
      {error && <p className="api-error">{error}</p>}
    </section>
    {!!Object.keys(results).length && <section className="vc-results">{VARIANTS.map(([v, title, hint]) => <article key={v} className={`portal-card vc-result${chosen === v ? " is-chosen" : ""}`}>
      <header><strong>{title}</strong><small className="rr-muted">{hint}</small></header>
      <p className="vc-text">{results[v] ?? <Loader2 size={16} className="kc-spin" />}</p>
      <button className={`btn ${chosen === v ? "primary" : "secondary"}`} onClick={() => choose(v)} disabled={!results[v] || results[v].startsWith("⚠")}>{chosen === v ? <><Check size={15} />Using this for {lang}</> : "Use this one"}</button>
    </article>)}</section>}
    <style>{`.vc-page{max-width:900px;margin:0 auto;padding:24px 16px 60px;display:grid;gap:14px}.vc-page h1{margin:0}.vc-controls{display:grid;gap:14px;margin:0!important;padding:18px}
      .vc-controls .pv-seg{width:fit-content;max-width:100%;overflow-x:auto}.vc-ns{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.vc-sample{margin:0;padding:12px 14px;border-radius:12px;background:var(--surface-soft);font-size:17px;line-height:1.6}
      .vc-rec{justify-self:start;padding:12px 22px;font-size:16px}.vc-results{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
      .vc-result{margin:0!important;padding:16px;display:grid;gap:10px;align-content:start}.vc-result header{display:grid;gap:2px}.vc-result.is-chosen{box-shadow:0 0 0 2px var(--accent)}
      .vc-text{margin:0;font-size:17px;line-height:1.6;min-height:3em}.vc-result .btn{justify-self:start}`}</style>
  </main>;
}
