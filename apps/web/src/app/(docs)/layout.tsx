import type { Metadata, Viewport } from "next";
import { RootProvider } from "fumadocs-ui/provider/next";
import { fontVariables } from "@/lib/fonts";
import "katex/dist/katex.css";
import "./docs.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://counterbook.xyz"),
  title: {
    default: "Counterbook Docs",
    template: "%s | Counterbook Docs",
  },
  description:
    "Documentation for Counterbook: a curated Uniswap v4 vault on HyperEVM that rebalances as a maker on Hyperliquid's order book.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ecede8" },
    { media: "(prefers-color-scheme: dark)", color: "#101316" },
  ],
};

/** Root layout for counterbook.xyz/docs. The app and the landing page have their own root layouts. */
export default function DocsRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={fontVariables} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col antialiased">
        <RootProvider>{children}</RootProvider>
      </body>
    </html>
  );
}
