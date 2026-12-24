import type { IncomingHttpHeaders } from 'node:http';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Whether a page of another site made the browser send this request. The browser adds the password it remembers to such
 * a request, so a gateway that asks for one lets it through. Clients that are not browsers send neither header.
 */
export function isForgeable(method: string, headers: IncomingHttpHeaders): boolean {
  if (READS.has(method)) return false;
  const site = headers['sec-fetch-site'];
  if (site !== undefined) return site !== 'same-origin' && site !== 'none';
  // Older browsers only say where the page is.
  const { origin, host } = headers;
  return origin !== undefined && !(URL.canParse(origin) && new URL(origin).host === host);
}
