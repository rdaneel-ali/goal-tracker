import type { IncomingHttpHeaders } from 'node:http'

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

function isLocalUrl(url: string): boolean {
  return URL.canParse(url) && LOCAL_HOSTNAMES.has(new URL(url).hostname)
}

// The dev server signs everyone in as an admin, so it must only answer the app on this machine. A page on another site
// is refused by its Origin, and a site whose name was pointed at this machine is refused by its Host.
export function isFromThisMachine({ host, origin }: Pick<IncomingHttpHeaders, 'host' | 'origin'>): boolean {
  if (host === undefined || !isLocalUrl(`http://${host}`)) return false
  return origin === undefined || isLocalUrl(origin)
}
