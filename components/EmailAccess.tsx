"use client";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../lib/api";
import PasswordField from "./PasswordField";
import { usePreferences } from "./Preferences";

export function EmailVerification({ email, initialChallenge, onVerify, onBack }: {
  email: string; initialChallenge: string; onVerify: (code: string, challenge: string) => Promise<void>; onBack: () => void;
}) {
  const { t } = usePreferences();
  const [challenge, setChallenge] = useState(initialChallenge), [busy, setBusy] = useState(false), [error, setError] = useState(""), [wait, setWait] = useState(60);
  useEffect(() => { const timer = setInterval(() => setWait(value => Math.max(0, value - 1)), 1000); return () => clearInterval(timer); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setError("");
    try { await onVerify(String(form.get("code")), challenge); } catch (error) { setError(error instanceof Error ? error.message : t("Please try again.")); } finally { setBusy(false); }
  }
  return <div className="portal-form"><h3>{t("Verify your email")}</h3><p>{t("Enter the six-digit code sent to")} <strong>{email}</strong>. {t("Codes expire after 10 minutes. Check Spam too.")}</p>
    <form className="portal-form" onSubmit={submit}><label className="field"><span>{t("Email verification code")}</span><input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} minLength={6} required autoFocus /></label>
      {error && <p role="alert">{error}</p>}<button className="btn primary full" disabled={busy}>{t(busy ? "Please wait…" : "Verify & create account")}</button></form>
    <button type="button" className="btn secondary" disabled={busy || wait > 0} onClick={async () => { setBusy(true); setError(""); try { const result = await api("/auth/email-code", { email, purpose: "register" }); setChallenge(result.challenge_id); setWait(60); } catch (error) { setError(error instanceof Error ? error.message : t("Please try again.")); } finally { setBusy(false); } }}>{t("Resend code")}{wait > 0 ? ` (${wait}s)` : ""}</button>
    <button type="button" className="portal-switch" onClick={onBack} disabled={busy}>{t("Back to registration")}</button></div>;
}

export function PasswordRecovery({ onBack }: { onBack: () => void }) {
  const { t } = usePreferences();
  const [email, setEmail] = useState(""), [challenge, setChallenge] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState(""), [complete, setComplete] = useState(false), [wait, setWait] = useState(0);
  useEffect(() => { const timer = setInterval(() => setWait(value => Math.max(0, value-1)), 1000); return () => clearInterval(timer); }, []);
  async function send() { const result = await api("/auth/email-code", { email, purpose: "reset" }); setChallenge(result.challenge_id); setWait(60); setMessage(t("If this account exists, a reset code will arrive shortly. Check Spam too.")); }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget); setError(""); setBusy(true);
    try {
      if (!challenge) { await send(); }
      else {
        if (form.get("password") !== form.get("confirm")) throw Error(t("Passwords must match."));
        await api("/auth/reset-password", { email, challenge_id: challenge, code: form.get("code"), password: form.get("password") });
        setComplete(true); setMessage(t("Password changed. Sign in with your new password."));
      }
    } catch (error) { setError(error instanceof Error ? error.message : t("Please try again.")); } finally { setBusy(false); }
  }
  return <div className="portal-form"><h3>{t("Reset your password")}</h3>{message && <p role="status">{message}</p>}{!complete && <form className="portal-form" onSubmit={submit}>
    <label className="field"><span>{t("Email address")}</span><input name="email" type="email" autoComplete="username" required value={email} readOnly={!!challenge} onChange={event => setEmail(event.target.value)} /></label>
    {challenge && <><p>{t("Codes expire after 10 minutes. Check Spam too.")}</p><label className="field"><span>{t("Email verification code")}</span><input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="one-time-code" /></label>
      <PasswordField label="New password" name="password" minLength={8} maxLength={200} autoComplete="new-password"/>
      <PasswordField label="Confirm new password" name="confirm" minLength={8} maxLength={200} autoComplete="new-password"/><small>{t("Use at least 8 characters.")}</small></>}
    {error && <p role="alert">{error}</p>}<button className="btn primary full" disabled={busy}>{t(busy ? "Please wait…" : challenge ? "Save new password" : "Send reset code")}</button></form>}
    {challenge && !complete && <button type="button" className="btn secondary" disabled={busy || wait > 0} onClick={async () => { setBusy(true); setError(""); try { await send(); } catch (error) { setError(error instanceof Error ? error.message : t("Please try again.")); } finally { setBusy(false); } }}>{t("Resend code")}{wait > 0 ? ` (${wait}s)` : ""}</button>}
    <button type="button" className="portal-switch" onClick={onBack} disabled={busy}>{t("Back to sign in")}</button></div>;
}
