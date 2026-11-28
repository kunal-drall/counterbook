import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/layouts/docs/page";
import { createRelativeLink } from "fumadocs-ui/mdx";
import { getMDXComponents } from "@/features/docs/mdx-components";
import { source } from "@/features/docs/source";

type Props = { params: Promise<{ slug?: string[] }> };

/**
 * Cache Components + Partial Prefetching: `params` is awaited inside <Suspense> so the route has an
 * App Shell for instant client navigations (Next.js "Ensuring instant navigations"). Every docs page
 * is still fully prerendered at build time through generateStaticParams.
 */
export default function Page({ params }: Props) {
  return (
    <Suspense fallback={<PageFallback />}>
      <DocsContent params={params} />
    </Suspense>
  );
}

async function DocsContent({ params }: Props) {
  const { slug } = await params;
  const page = source.getPage(slug);
  if (!page) notFound();

  const MDX = page.data.body;

  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <DocsTitle className="cb-page-title">{page.data.title}</DocsTitle>
      <DocsDescription className="cb-page-description">{page.data.description}</DocsDescription>
      <DocsBody>
        <MDX
          components={getMDXComponents({
            // Relative file links in MDX (./vault.mdx) resolve to page URLs.
            a: createRelativeLink(source, page),
          })}
        />
      </DocsBody>
    </DocsPage>
  );
}

function PageFallback() {
  return (
    <DocsPage toc={[]}>
      <div className="cb-page-loading" aria-busy="true">
        <span className="sr-only">Loading page…</span>
      </div>
    </DocsPage>
  );
}

/** Every docs page is prerendered. Unknown slugs render on request and hit notFound(). */
export function generateStaticParams() {
  return source.generateParams();
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const page = source.getPage(slug);
  if (!page) notFound();

  return {
    title: page.data.title,
    description: page.data.description,
  };
}
