import type { NextConfig } from "next";
import { createMDX } from "fumadocs-mdx/next";

const nextConfig: NextConfig = {
  // Parallel agents build into separate folders: NEXT_DIST_DIR=.next-<name> pnpm build
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  transpilePackages: ["@counterbook/sdk"],
  cacheComponents: true,
  partialPrefetching: true,
  // createMDX would otherwise add "md"/"mdx" here. Docs content is compiled by the
  // Fumadocs loader, not served as route files, so routes stay TS/JS only.
  pageExtensions: ["tsx", "ts", "jsx", "js"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

// Fumadocs MDX (ESM-only; next.config.ts loads through Node's native TypeScript support, Node >= 22.18).
// It appends its *.mdx / meta loaders to turbopack.rules and keeps the rules above.
// The macro API (`fumadocs-mdx/macro`) is limited to the docs feature folder.
const withMDX = createMDX({
  macro: { include: ["**/features/docs/*.ts"] },
});

export default withMDX(nextConfig);
