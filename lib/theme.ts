export type ThemePreference = "light" | "dark" | "system";
export function normalizeTheme(value: string | null): ThemePreference { return value === "light" || value === "dark" ? value : "system"; }
export function resolveTheme(mode: ThemePreference, systemDark: boolean): "light" | "dark" { return mode === "system" ? systemDark ? "dark" : "light" : mode; }
export function watchSystemTheme(media: Pick<MediaQueryList, "matches" | "addEventListener" | "removeEventListener">, current: () => ThemePreference, apply: (dark: boolean) => void) {
  const listener = () => { if (current() === "system") apply(media.matches); };
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
