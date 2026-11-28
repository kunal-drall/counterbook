import { defineConfig } from "fumadocs-mdx/config";
import { remarkMdxMermaid } from "fumadocs-core/mdx-plugins";
import rehypeKatex from "rehype-katex";
import remarkMath from "remark-math";

/**
 * Global Fumadocs MDX options. The docs collection itself is defined with the macro API in
 * src/features/docs/source.ts; these options apply to it.
 */
export default defineConfig({
  mdxOptions: {
    // `$...$` / `$$...$$` and ```math blocks -> KaTeX; ```mermaid blocks -> <Mermaid chart="..." />
    remarkPlugins: [remarkMath, remarkMdxMermaid],
    // KaTeX runs before the syntax highlighter.
    rehypePlugins: (plugins) => [rehypeKatex, ...plugins],
    rehypeCodeOptions: {
      // Muted, warm palettes that sit next to brass and patina better than the GitHub defaults.
      themes: { light: "vitesse-light", dark: "vitesse-dark" },
    },
  },
});
