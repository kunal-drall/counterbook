import type { Metadata, Viewport } from "next";
import { fontVariables } from "@/lib/fonts";
import "./app.css";

export const metadata: Metadata = {
  title: {
    default: "Counterbook terminal",
    template: "%s | Counterbook",
  },
  description:
    "Live terminal for the Counterbook vault: the HyperCore book as the hook reads it, fee quotes, inventory across the v4 pool and the book, and deposits.",
  applicationName: "Counterbook",
};

export const viewport: Viewport = {
  themeColor: "#101316",
  colorScheme: "dark",
};

export default function AppRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={fontVariables}>
      <body className="min-h-dvh bg-ink font-sans text-fog antialiased">
        <a
          href="#terminal"
          className="sr-only z-50 rounded-[2px] bg-paper px-3 py-2 text-[13px] font-semibold text-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
        >
          Skip to terminal
        </a>
        {children}
      </body>
    </html>
  );
}
