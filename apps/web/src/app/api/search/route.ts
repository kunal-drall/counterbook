import { createFromSource } from "fumadocs-core/search/server";
import { source } from "@/features/docs/source";

/** Docs search for the Fumadocs search dialog (GET /api/search?query=...). */
export const { GET } = createFromSource(source, {
  language: "english",
});
