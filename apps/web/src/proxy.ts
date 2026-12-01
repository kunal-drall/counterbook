import { NextResponse, type NextRequest } from "next/server";

/**
 * Host routing for one Vercel project serving two domains.
 *
 *   counterbook.xyz/            -> 308 https://app.counterbook.xyz/
 *   counterbook.xyz/docs/**     -> docs (served here)
 *   counterbook.xyz/about       -> landing (served here); /landing -> /about
 *   counterbook.xyz/pitch       -> slide deck (served here)
 *   counterbook.xyz/<other>     -> 308 https://app.counterbook.xyz/<other>
 *   app.counterbook.xyz/docs|about|landing|pitch -> 308 https://counterbook.xyz/<path>
 *   any other host (localhost, *.vercel.app) -> served directly, /landing -> /about
 */
const ROOT_HOST = process.env.NEXT_PUBLIC_ROOT_HOST ?? "counterbook.xyz";
const APP_HOST = process.env.NEXT_PUBLIC_APP_HOST ?? "app.counterbook.xyz";

const SITE_PREFIXES = ["/docs", "/about", "/landing", "/pitch"];

function isSitePath(pathname: string): boolean {
  return SITE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function redirect(host: string, pathname: string, search: string): NextResponse {
  return NextResponse.redirect(`https://${host}${pathname}${search}`, 308);
}

export function proxy(request: NextRequest) {
  const host = (request.headers.get("host") ?? "").toLowerCase().split(":")[0] ?? "";
  const { pathname, search } = request.nextUrl;
  const sitePathname = pathname === "/landing" ? "/about" : pathname;

  if (host === ROOT_HOST || host === `www.${ROOT_HOST}`) {
    if (host !== ROOT_HOST) return redirect(ROOT_HOST, sitePathname, search);
    if (pathname === "/landing") return redirect(ROOT_HOST, "/about", search);
    if (isSitePath(pathname)) return NextResponse.next();
    return redirect(APP_HOST, pathname, search);
  }

  if (host === APP_HOST) {
    if (isSitePath(pathname)) return redirect(ROOT_HOST, sitePathname, search);
    return NextResponse.next();
  }

  // Development and preview hosts serve every surface directly.
  if (pathname === "/landing") {
    const url = request.nextUrl.clone();
    url.pathname = "/about";
    return NextResponse.redirect(url, 308);
  }
  return NextResponse.next();
}

export const config = {
  // Skip Next internals, API routes and any path with a file extension (static assets).
  matcher: ["/((?!api/|_next/|_vercel/|.*\\.[a-zA-Z0-9]+$).*)"],
};
