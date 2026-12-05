"use client";
import { useId, useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";
import { usePreferences } from "./Preferences";

export default function PasswordField({ label, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: string }) {
  const { t } = usePreferences();
  const [visible, setVisible] = useState(false);
  const generatedId = useId();
  const id = props.id || generatedId;
  return <div className="field">
    <label htmlFor={id}>{t(label)}</label>
    <div className="password-control">
      <input required {...props} id={id} type={visible ? "text" : "password"} />
      <button type="button" className="password-toggle" aria-label={t(visible ? "Hide password" : "Show password")} title={t(visible ? "Hide password" : "Show password")} aria-controls={id} aria-pressed={visible} disabled={props.disabled} onClick={() => setVisible(value => !value)}>
        {visible ? <EyeOff size={19} aria-hidden="true"/> : <Eye size={19} aria-hidden="true"/>}
      </button>
    </div>
  </div>;
}
