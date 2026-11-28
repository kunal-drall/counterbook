import type { Metadata, Viewport } from "next";
import { fontVariables } from "@/lib/fonts";
import { SITE_URL } from "@/features/site/content";
import { MOTION_BOOT } from "@/features/site/mechanism/MotionLoader";
import "./site.css";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Counterbook",
    template: "%s | Counterbook",
  },
  description: "Curated Uniswap v4 liquidity that rebalances as a maker on Hyperliquid’s order book.",
  applicationName: "Counterbook",
};

export const viewport: Viewport = {
  themeColor: "#ecede8",
  colorScheme: "light",
};

export default function SiteRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={fontVariables} suppressHydrationWarning>
      <head>
        {/* Chooses the motion or static layout before first paint. */}
        <script dangerouslySetInnerHTML={{ __html: MOTION_BOOT }} />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
