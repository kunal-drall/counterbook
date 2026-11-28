import Link from "next/link";

export default function DocsNotFound() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-4 px-4 py-24">
      <h1 className="cb-page-title">Page not found</h1>
      <p className="cb-page-description">
        This address is not part of the Counterbook docs. It may have moved, or the link may be mistyped.
      </p>
      <p>
        <Link href="/docs" className="underline decoration-fd-primary underline-offset-4">
          Go to the introduction
        </Link>
      </p>
    </main>
  );
}
