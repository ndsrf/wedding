/**
 * Canonical public origin of the site (no trailing slash), used for canonical
 * links, the sitemap, robots.txt and AMP pages.
 *
 * NEXT_PUBLIC_BASE_URL is required in production: the build fails if it is
 * missing, so the canonical host can never silently fall back to a wrong one.
 */
function resolveSiteUrl(): string {
  const value = process.env.NEXT_PUBLIC_BASE_URL?.trim();
  if (value) return value.replace(/\/+$/, '');
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'NEXT_PUBLIC_BASE_URL is not set (e.g. https://www.nupci.com). It is required for production builds.'
    );
  }
  return 'http://localhost:3000';
}

export const SITE_URL = resolveSiteUrl();
