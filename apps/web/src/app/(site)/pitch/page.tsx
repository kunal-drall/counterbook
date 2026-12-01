import type { Metadata } from "next";
import { ONE_LINER } from "@/features/site/content";
import { deckBoot } from "@/features/pitch/boot";
import { Deck } from "@/features/pitch/Deck";
import { SLIDES } from "@/features/pitch/slides";
import "@/features/pitch/pitch.css";

export const metadata: Metadata = {
  title: "Pitch",
  description: ONE_LINER,
  robots: {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  },
};

export default function Pitch() {
  return (
    <>
      {/* Sets the visible slide from the URL hash before first paint. */}
      <script dangerouslySetInnerHTML={{ __html: deckBoot(SLIDES.length) }} />
      <Deck slides={SLIDES} />
    </>
  );
}
