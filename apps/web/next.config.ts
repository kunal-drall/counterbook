import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Parallel agents build into separate folders: NEXT_DIST_DIR=.next-<name> pnpm build
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  transpilePackages: ["@counterbook/sdk"],
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
