import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { ABOUT_PATH, APP_URL } from "./links";
import { DocsWordmark } from "./wordmark";

/** Options shared by the docs layouts. */
export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: <DocsWordmark />,
      url: "/docs",
    },
    links: [
      { text: "Open the app", url: APP_URL, external: true, active: "none" },
      { text: "About Counterbook", url: ABOUT_PATH, active: "none" },
    ],
  };
}
