import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import { DeploymentStatus } from "./deployments";
import { Mermaid } from "./mermaid";
import { OneInventory } from "./one-inventory";
import { Planned } from "./planned";

/** Components available in every docs MDX file. */
export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    DeploymentStatus,
    Mermaid,
    OneInventory,
    Planned,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
