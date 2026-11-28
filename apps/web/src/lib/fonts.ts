import { Archivo, IBM_Plex_Mono } from "next/font/google";

/** Archivo, variable on width (62-125) and weight (100-900). Width carries hierarchy. */
export const archivo = Archivo({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-archivo",
  display: "swap",
});

/** IBM Plex Mono, only for bytes, hex, addresses and calldata. Numbers use Archivo with tabular figures. */
export const plexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-plex-mono",
  display: "swap",
});

export const fontVariables = `${archivo.variable} ${plexMono.variable}`;
