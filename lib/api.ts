export const apiBase = () => process.env.NEXT_PUBLIC_API_URL || `http://${typeof window === "undefined" ? "127.0.0.1" : window.location.hostname}:8001`;
export async function api(path: string, body?: unknown, method?: string, headers?: Record<string, string>) {
  const response = await fetch(apiBase() + path, { method: method || (body === undefined ? "GET" : "POST"), credentials: "include", headers: { "Content-Type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(90000), cache: "no-store" });
  const data: any = await response.json();
  if (!response.ok) throw Error(typeof data.detail === "string" ? data.detail : Array.isArray(data.detail) ? data.detail.map((d: any) => `${d.loc?.slice(1).join(" ")}: ${d.msg}`).join(". ") : "Request failed. Please try again.");
  return data;
}

/** The speech setting this browser picked on /voice-check for a language (default: newest model with clinic words). */
export function voiceVariant(language: string) { try { return localStorage.getItem(`kedara-voice-variant:${language}`) || "v4"; } catch { return "v4"; } }
export function voiceNoiseSuppression() { try { return localStorage.getItem("kedara-voice-ns") !== "off"; } catch { return true; } }
export async function transcribeAudio(audio: Blob, language: string, signal: AbortSignal, variant?: string) {
  const form = new FormData();
  const extension = audio.type.includes("mp4") ? "m4a" : audio.type.includes("ogg") ? "ogg" : "webm";
  form.append("file", audio, `recording.${extension}`);
  form.append("language", language);
  form.append("consent", "true");
  form.append("variant", variant || voiceVariant(language));
  const response = await fetch(apiBase() + "/voice/transcribe", {method:"POST", credentials:"include", body:form, signal});
  const data: any = await response.json();
  if (!response.ok) throw Error(typeof data.detail === "string" ? data.detail : "Speech transcription failed. Please type instead.");
  return data.transcript as string;
}

/** Multipart upload (files). Same error handling as api(). */
export async function uploadForm(path: string, form: FormData) {
  const response = await fetch(apiBase() + path, { method: "POST", credentials: "include", body: form, signal: AbortSignal.timeout(90000), cache: "no-store" });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(typeof data.detail === "string" ? data.detail : "Upload failed. Please try again.");
  return data;
}
