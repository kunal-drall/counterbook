import { loader } from "fumadocs-core/source";
import { defineDocs } from "fumadocs-mdx/macro";

/**
 * The docs collection (content/docs, relative to apps/web). Compiled by the fumadocs-mdx bundler
 * plugin set up in next.config.ts; global MDX options (KaTeX, Mermaid, code themes) live in
 * source.config.ts.
 */
const docs = defineDocs({
  dir: "content/docs",
});

export const source = loader({
  baseUrl: "/docs",
  source: docs.toFumadocsSource(),
});
