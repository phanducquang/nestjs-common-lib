import { SpringCloudConfigError } from './environment';

/** One element of a Spring property name: `pool`, `max-size`, `0` from `[0]` or `a.b` from `[a.b]`. */
export interface KeySegment {
  readonly name: string;
  /** Written in brackets: the name is kept as is, dots included. */
  readonly bracket: boolean;
}

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

export function namespaceKeyError(key: string): SpringCloudConfigError {
  return new SpringCloudConfigError('validation', undefined, { reason: 'namespace-key', key });
}

/** Splits `a.b[0].c` or `map[a.b]` into segments, or returns undefined for a malformed name. */
export function parseKey(key: string): KeySegment[] | undefined {
  const segments: KeySegment[] = [];
  let index = 0;
  while (index < key.length) {
    if (key[index] === '[') {
      const end = key.indexOf(']', index);
      if (end <= index + 1) return undefined;
      segments.push({ name: key.slice(index + 1, end), bracket: true });
      index = end + 1;
      if (index < key.length && key[index] !== '.' && key[index] !== '[') return undefined;
      if (key[index] === '.') index++;
      if (index === key.length && key.endsWith('.')) return undefined;
      continue;
    }
    let end = index;
    while (end < key.length && key[end] !== '.' && key[end] !== '[') end++;
    if (end === index) return undefined;
    segments.push({ name: key.slice(index, end), bracket: false });
    index = end;
    if (key[index] === '.') {
      index++;
      if (index === key.length) return undefined;
    }
  }
  return segments.length ? segments : undefined;
}

export function isIndex(segment: KeySegment): boolean {
  return /^\d+$/.test(segment.name);
}

/** Spring's uniform form: case and `-`/`_` are ignored, bracketed map keys compare exactly. */
export function uniform(segment: KeySegment): string {
  if (segment.bracket && !isIndex(segment)) return '[' + segment.name + ']';
  return segment.name.toLowerCase().replace(/[-_]/g, '');
}

export function uniformPath(segments: readonly KeySegment[]): string[] {
  return segments.map(uniform);
}

export function startsWith(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((part, index) => path[index] === part);
}

export function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && startsWith(a, b);
}

/** Joins segments back into a Spring property name. */
export function formatKey(segments: readonly KeySegment[]): string {
  let key = '';
  for (const segment of segments) {
    if (segment.bracket || (isIndex(segment) && key)) key += '[' + segment.name + ']';
    else key += (key ? '.' : '') + segment.name;
  }
  return key;
}

/** Rejects names that would reach Object.prototype when used as object keys. */
export function assertSafe(name: string, key: string): void {
  if (UNSAFE.has(name)) throw namespaceKeyError(key);
}

/** `maxSize` → `max-size`, the canonical form Spring derives from a field name. */
export function kebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/** `max-size` → `maxSize`. */
export function camel(name: string): string {
  return name.replace(/-+([a-zA-Z0-9])/g, (_match, letter: string) => letter.toUpperCase());
}

/**
 * Names Spring's system environment property source accepts for a property,
 * such as DB_HOST for db.host, DB_MAXSIZE or DB_MAX_SIZE for db.max-size,
 * and HOSTS_0 or HOSTS_0_ for hosts[0].
 */
export function environmentNames(key: string): string[] {
  const names = baseEnvironmentNames(key.replace(/\[(\d+)\]/g, '.$1'));
  if (/\[\d+\]$/.test(key)) names.push(...names.filter(name => name === name.toUpperCase()).map(name => name + '_'));
  if (key.includes('[')) names.unshift(...baseEnvironmentNames(key));
  return [...new Set(names)];
}

function baseEnvironmentNames(key: string): string[] {
  const dotted = key.replace(/\./g, '_');
  const dashed = key.replace(/-/g, '_');
  const both = dotted.replace(/-/g, '_');
  return [...new Set([
    key, dotted, dashed, both,
    key.toUpperCase(), dotted.toUpperCase(), dashed.toUpperCase(), both.toUpperCase(),
    dotted.replace(/-/g, '').toUpperCase(),
  ])];
}

/**
 * Property name segments of an environment variable, as Spring maps variables
 * when binding maps: lower case, `_` separates (`DATABASE_POOL_SIZE` → database.pool.size).
 */
export function environmentSegments(name: string): KeySegment[] | undefined {
  if (!/^[A-Za-z0-9_]+$/.test(name)) return undefined;
  const parts = name.toLowerCase().split('_').filter(Boolean);
  return parts.length ? parts.map(part => ({ name: part, bracket: false })) : undefined;
}
