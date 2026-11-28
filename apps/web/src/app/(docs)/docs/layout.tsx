import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { baseOptions } from "@/features/docs/layout.shared";
import { source } from "@/features/docs/source";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <DocsLayout tree={source.getPageTree()} {...baseOptions()}>
      {children}
    </DocsLayout>
  );
}
