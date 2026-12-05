import type { Metadata } from "next";
import "./globals.css";
import "./patient-refresh.css";
import "./portal-layout.css";
import "./site-theme.css";
import "./experience.css";
import "./patient-clean.css";
import { themeBootstrap } from "../lib/theme-bootstrap";
import { PreferencesProvider } from "../components/Preferences";

export const metadata: Metadata = {
  title: "Nivara Care — Care that feels closer",
  description: "From first call to follow-up. Dedicated doctor and patient portals with connected appointments and clinic records.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeBootstrap }} /></head>
      <body className="antialiased"><PreferencesProvider>{children}</PreferencesProvider></body>
    </html>
  );
}
