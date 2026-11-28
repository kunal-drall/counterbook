import type { Metadata } from "next";
import { CheckIt } from "@/features/site/components/CheckIt";
import { Closing } from "@/features/site/components/Closing";
import { Compare } from "@/features/site/components/Compare";
import { Footer } from "@/features/site/components/Footer";
import { ONE_LINER } from "@/features/site/content";
import { Mechanism } from "@/features/site/mechanism/Mechanism";

const TITLE = "Counterbook: one inventory, two venues";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: ONE_LINER,
  alternates: { canonical: "/about" },
  openGraph: {
    type: "website",
    url: "/about",
    siteName: "Counterbook",
    title: TITLE,
    description: ONE_LINER,
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: ONE_LINER,
  },
};

export default function About() {
  return (
    <>
      <a className="cb-skip" href="#compare">
        Skip the scroll sequence
      </a>
      <main id="main">
        <Mechanism />
        <Compare />
        <CheckIt />
        <Closing />
      </main>
      <Footer />
    </>
  );
}
