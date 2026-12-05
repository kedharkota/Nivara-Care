"use client";
import { useEffect, useRef, useState } from "react";
import { api, transcribeAudio, voiceNoiseSuppression } from "./api";

// Silence detection: stop recording once the person has spoken and then gone quiet.
const QUIET_MS = 1200;        // pause length that counts as "finished talking" (English)
const QUIET_MS_INDIC = 1900;  // Hindi/Telugu/Tamil/Malayalam speakers pause longer mid-sentence; 1.2 s cut them off
const NO_SPEECH_MS = 8000;    // give up if nothing is said at all
const MAX_RECORD_MS = 28000;  // the speech service accepts up to 30 s per request
let healthCache: { at: number; ok: boolean } | null = null;

/** Server speech (Sarvam) or browser fallback. Recording stops by itself after a pause;
 *  starting a recording always interrupts the assistant's voice. */
export function useClinicVoice(language: string, locale: string, onTranscript: (text:string)=>void) {
  const [mode, setMode] = useState<"sarvam"|"browser">("sarvam");
  const [live, setLive] = useState(""), liveFailed = useRef(false);
  const [listening, setListening] = useState(false), [processing, setProcessing] = useState(false), [speaking, setSpeaking] = useState(false), [error, setError] = useState("");
  const recorder = useRef<MediaRecorder|null>(null), stream = useRef<MediaStream|null>(null), browser = useRef<any>(null);
  const timer = useRef<ReturnType<typeof setTimeout>|null>(null), epoch = useRef(0), audio = useRef<HTMLAudioElement|null>(null);
  const request = useRef<AbortController|null>(null);
  const vad = useRef<{ ctx: AudioContext; tick: ReturnType<typeof setInterval> }|null>(null);
  const receive = useRef(onTranscript); receive.current = onTranscript;

  function stopVad() {
    if (!vad.current) return;
    clearInterval(vad.current.tick); void vad.current.ctx.close().catch(()=>{}); vad.current = null;
  }
  function stopSpeaking() {
    audio.current?.pause(); audio.current=null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeaking(false);
  }
  function cancel() {
    epoch.current++; request.current?.abort(); request.current=null;
    if (timer.current) clearTimeout(timer.current);
    stopVad();
    if (recorder.current?.state === "recording") { recorder.current.onstop=null; recorder.current.stop(); }
    recorder.current=null;
    stream.current?.getTracks().forEach(t=>t.stop()); stream.current=null;
    browser.current?.abort(); browser.current=null;
    stopSpeaking();
    setListening(false); setProcessing(false); setLive("");
  }
  useEffect(()=>{ cancel(); setError(""); return cancel; }, [language,mode]);
  function finish() {
    if (timer.current) clearTimeout(timer.current);
    stopVad();
    if (recorder.current?.state === "recording") recorder.current.stop();
    else browser.current?.stop();
    setListening(false);
  }
  /** Watches the microphone level and calls finish() after the speaker pauses. */
  function watchSilence(input: MediaStream, current: number) {
    try {
      const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      const ctx: AudioContext = new Ctx(), analyser = ctx.createAnalyser();
      analyser.fftSize = 1024; ctx.createMediaStreamSource(input).connect(analyser);
      const buf = new Float32Array(analyser.fftSize), start = performance.now(), noise: number[] = [];
      let heard = false, quietSince = 0, loud = 0;
      const tick = setInterval(() => {
        if (epoch.current !== current) { stopVad(); return; }
        analyser.getFloatTimeDomainData(buf);
        let sum = 0; for (const v of buf) sum += v * v;
        const level = Math.sqrt(sum / buf.length), now = performance.now();
        if (now - start < 300) { noise.push(level); return; }          // learn the room's background noise
        const floor = noise.length ? Math.min(...noise) : 0;
        const threshold = Math.min(0.06, Math.max(0.012, floor * 2.5));
        if (level > threshold) { loud++; if (loud >= 2) heard = true; quietSince = 0; }
        else if (heard) { if (!quietSince) quietSince = now; else if (now - quietSince > (language === "English" ? QUIET_MS : QUIET_MS_INDIC)) finish(); }
        else if (now - start > NO_SPEECH_MS) { cancel(); setError("No speech was detected. Try again or type your answer."); }
      }, 100);
      vad.current = { ctx, tick };
    } catch { /* no level meter: the mic button and the time limit still stop it */ }
  }
  async function speechReady() {
    if (healthCache && Date.now() - healthCache.at < 120000) return healthCache.ok;
    const health = await api("/health"); healthCache = { at: Date.now(), ok: !!health.speech_configured };
    return healthCache.ok;
  }
  async function listen(consent: boolean) {
    if (!consent) { setError("Microphone consent is required before listening."); return; }
    cancel(); setError(""); const current = epoch.current;
    await listenSarvam(current);
  }
  async function listenSarvam(current: number) {
    if (mode === "browser") {
      const SR=(window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SR) {setError("Speech recognition is unavailable. Please type your answer.");return;}
      const recognition=new SR(); browser.current=recognition; recognition.lang=locale; recognition.continuous=false;
      recognition.onresult=(event:any)=>{if(epoch.current===current) receive.current(event.results[0]?.[0]?.transcript || "");};
      recognition.onerror=()=>{if(epoch.current===current){setError("Speech could not be understood. Try again or type your answer.");setListening(false);}};
      recognition.onend=()=>{if(epoch.current===current)setListening(false);};
      try {recognition.start();setListening(true);} catch {setError("Speech recognition is unavailable. Please type your answer.");}
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {setError("Audio recording is unavailable. Please type or choose browser speech.");return;}
    try {
      const ready = await speechReady();
      if (epoch.current!==current) return;
      if (!ready) throw Error("Sarvam is not connected yet. Complete private setup, or choose browser speech.");
      const input=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:voiceNoiseSuppression(),autoGainControl:true,channelCount:1}});
      if (epoch.current!==current) {input.getTracks().forEach(t=>t.stop());return;}
      stream.current=input;
      const mime=["audio/webm;codecs=opus","audio/webm","audio/mp4","audio/ogg;codecs=opus"].find(m=>MediaRecorder.isTypeSupported(m));
      if (!mime) throw Error("This browser cannot record a supported audio format. Please type instead.");
      const recording=new MediaRecorder(input,{mimeType:mime,audioBitsPerSecond:64000}); recorder.current=recording;
      const chunks:BlobPart[]=[];
      recording.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      recording.onstop=async()=>{
        stopVad(); input.getTracks().forEach(t=>t.stop());stream.current=null;
        if(epoch.current!==current)return;
        setListening(false);setProcessing(true);
        const clip=new Blob(chunks,{type:mime});
        const controller=new AbortController();request.current=controller;
        const timeout=setTimeout(()=>controller.abort(),45000);
        try {const text=await transcribeAudio(clip,language,controller.signal);if(epoch.current===current){if(!text?.trim())throw Error("No speech was detected. Try again or type your answer.");receive.current(text);}}
        catch(e){if(epoch.current===current)setError(e instanceof Error && e.name!=="AbortError"?e.message:"Speech request timed out. Please try again.");}
        finally{clearTimeout(timeout);if(epoch.current===current)setProcessing(false);}
      };
      recording.onerror=()=>{if(epoch.current===current){cancel();setError("Recording failed. Please type your answer.");}};
      recording.start();setListening(true);timer.current=setTimeout(finish,MAX_RECORD_MS);
      watchSilence(input, current);
    } catch(e) {healthCache=null;if(epoch.current===current){cancel();setError(e instanceof Error?e.message:"Microphone was not allowed. You can type your answer.");}}
  }
  /** Resolves true when the reply finished (or failed) on its own, false when it was interrupted. */
  async function speak(text:string, consent:boolean):Promise<boolean> {
    if(!consent){setError("Speech processing consent is required.");return false;}
    cancel();setError("");const current=epoch.current;
    if(mode==="browser") {
      const engine=window.speechSynthesis;
      const voice=engine?.getVoices().find(v=>v.lang.split("-")[0]===locale.split("-")[0]);
      if(!voice){setError("No matching voice is installed. Please read the text on screen.");return true;}
      const utterance=new SpeechSynthesisUtterance(text);utterance.voice=voice;utterance.lang=locale;
      setSpeaking(true);
      await new Promise<void>(resolve=>{utterance.onend=utterance.onerror=()=>resolve();engine.speak(utterance);});
      if(epoch.current===current)setSpeaking(false);
      return epoch.current===current;
    }
    setSpeaking(true);
    try {
      const data=await api("/voice/speak",{text:text.slice(0,2500),language,consent:true});
      if(epoch.current!==current)return false;
      if(!Array.isArray(data.audios)||!data.audios.length)throw Error("No speech audio was returned.");
      for(const encoded of data.audios){if(epoch.current!==current)break;const player=new Audio("data:audio/wav;base64,"+encoded);audio.current=player;await new Promise<void>((resolve,reject)=>{player.onended=()=>resolve();player.onpause=()=>resolve();player.onerror=()=>reject(Error("Audio playback failed."));player.play().catch(reject);});}
    } catch(e){if(epoch.current===current)setError(e instanceof Error?e.message:"Speech playback failed. Please read the text.");}
    finally{if(epoch.current===current)setSpeaking(false);}
    return epoch.current===current;
  }
  return {mode,setMode,listening,processing,speaking,error,setError,cancel,finish,listen,speak,stopSpeaking:cancel,live};
}
