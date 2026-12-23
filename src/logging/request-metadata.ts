import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { DEFAULT_MAX_QUERY_LENGTH, isAllowedQueryName, type RequestMetadataOptions } from './options';

function parseQuery(raw: string, allowed: ReadonlySet<string>, limit: number): Record<string, string | string[]> | undefined {
  if (!raw || raw.length > limit || Buffer.byteLength(raw) > limit || /[\uD800-\uDFFF]/u.test(raw)) return;
  const pairs = raw.split('&', 33);
  if (pairs.length > 32) return;
  const values = new Map<string, string[]>();
  const decode = (value: string) => decodeURIComponent(value.replace(/\+/g, ' '));
  try {
    for (const pair of pairs) {
      const delimiter = pair.indexOf('=');
      const name = decode(delimiter < 0 ? pair : pair.slice(0, delimiter));
      const value = decode(delimiter < 0 ? '' : pair.slice(delimiter + 1));
      if (!allowed.has(name)) continue;
      const entries = values.get(name) ?? [];
      if (entries.length >= 8) return;
      entries.push(value);
      values.set(name, entries);
    }
  } catch { return; } // Malformed percent encoding or UTF-8.
  if (!values.size) return;
  const query = Object.fromEntries(Array.from(values, ([key, entries]) => [key, entries.length === 1 ? entries[0] : entries]));
  if (Buffer.byteLength(JSON.stringify(query)) <= limit) return query;
}

export function createRequestMetadataReader(options: RequestMetadataOptions | undefined) {
  if (!options || !(options.method || options.path || options.remoteAddress || options.clientIp || options.queryString)) return;
  const allowedQuery = new Set(options.queryAllowlist?.filter(isAllowedQueryName));
  return (request: IncomingMessage, adapterRequest: unknown, path: string, url: string, queryStart: number): Record<string, unknown> => {
    const metadata: Record<string, unknown> = {};
    if (options.method && request.method && request.method.length <= 32) metadata.method = request.method;
    if (options.path && path.length <= 8192 && Buffer.byteLength(path) <= 8192) metadata.path = path;
    if (options.remoteAddress) {
      const address = request.socket?.remoteAddress;
      if (address && isIP(address)) metadata.remoteAddress = address;
    }
    if (options.clientIp) {
      try {
        const ip = (adapterRequest as { ip?: unknown })?.ip;
        if (typeof ip === 'string' && isIP(ip)) metadata.clientIp = ip;
      } catch { /* The adapter did not supply a usable client IP. */ }
    }
    if (options.queryString && allowedQuery.size && queryStart >= 0) {
      const query = parseQuery(url.slice(queryStart + 1), allowedQuery, options.maxQueryLength ?? DEFAULT_MAX_QUERY_LENGTH);
      if (query) metadata.query = query;
    }
    return metadata;
  };
}
