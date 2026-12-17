import { SpringCloudConfigError, type ConfigValue } from './environment';
import {
  assertSafe, camel, formatKey, isIndex, namespaceKeyError, parseKey, startsWith, uniform, uniformPath,
  type KeySegment,
} from './keys';
import { snapshotState, type Layer, type SnapshotState } from './snapshot';

export interface SpringConfigNamespaceOptions {
  /** `as-is` (default) keeps names such as `max-size`; `camelCase` returns `maxSize`. */
  keys?: 'as-is' | 'camelCase';
}

export type SpringConfigNamespace = { readonly [key: string]: ConfigValue };

/** A property name below the prefix, relative to it. */
interface Relative {
  readonly segments: readonly KeySegment[];
  readonly uniform: readonly string[];
  readonly key: string;
}

interface Scoped {
  readonly layer: Layer;
  readonly entries: readonly Relative[];
}

export function requireState(snapshot: object): SnapshotState {
  const state = snapshotState(snapshot);
  if (!state) throw new SpringCloudConfigError('validation', undefined, { reason: 'namespace-unsupported' });
  return state;
}

export function parsePrefix(prefix: string): KeySegment[] {
  const segments = typeof prefix === 'string' ? parseKey(prefix) : undefined;
  if (!segments) throw namespaceKeyError(String(prefix));
  return segments;
}

/** Property names of a layer below the prefix, compared in Spring's uniform form. */
export function scope(layer: Layer, prefix: string, prefixUniform: readonly string[]): Relative[] {
  const lowered = prefix.toLowerCase();
  const relative: Relative[] = [];
  for (const entry of layer.entries()) {
    if (!entry.segments.length) {
      const key = entry.key.toLowerCase();
      if (!layer.env && (key.startsWith(lowered + '.') || key.startsWith(lowered + '['))) throw namespaceKeyError(entry.key);
      continue;
    }
    if (entry.uniform.length > prefixUniform.length && startsWith(entry.uniform, prefixUniform)) {
      relative.push({
        segments: entry.segments.slice(prefixUniform.length),
        uniform: entry.uniform.slice(prefixUniform.length),
        key: entry.key,
      });
    }
  }
  return relative;
}

/** Value a map layer holds for a path, preferring the exact key over relaxed spellings. */
export function scalarAt(scoped: Scoped, path: readonly string[], fullKey: string): ConfigValue | undefined {
  const exact = scoped.layer.value(fullKey);
  if (exact !== undefined || scoped.layer.env) return exact;
  for (const entry of scoped.entries) {
    if (entry.uniform.length === path.length && startsWith(entry.uniform, path)) {
      const value = scoped.layer.value(entry.key);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

export function hasDescendant(scoped: Scoped, path: readonly string[]): boolean {
  return scoped.entries.some(entry => entry.uniform.length > path.length && startsWith(entry.uniform, path));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

/**
 * Collects the properties below `prefix` into an object, as Spring's Binder binds
 * them into a Map<String, Object>: for each entry the highest-priority source that
 * has the entry or a property below it decides, and a value at the entry itself
 * wins over properties below it in that source.
 */
export function namespaceConfig(
  snapshot: object, prefix: string, options: SpringConfigNamespaceOptions = {},
): SpringConfigNamespace {
  const state = requireState(snapshot);
  const prefixSegments = parsePrefix(prefix);
  const prefixUniform = uniformPath(prefixSegments);
  const scoped: Scoped[] = state.layers.map(layer => ({ layer, entries: scope(layer, prefix, prefixUniform) }));
  const camelCase = options.keys === 'camelCase';

  const build = (path: readonly string[], segments: readonly KeySegment[]): ConfigValue => {
    const children = new Map<string, KeySegment>();
    for (const { entries } of scoped) {
      for (const entry of entries) {
        if (entry.uniform.length > path.length && startsWith(entry.uniform, path)) {
          const child = entry.segments[path.length];
          assertSafe(child.name, formatKey([...prefixSegments, ...segments, child]));
          if (!children.has(child.name)) children.set(child.name, child);
        }
      }
    }
    const result: Record<string, ConfigValue> = {};
    for (const [name, child] of children) {
      const childPath = [...path, uniform(child)];
      const childSegments = [...segments, child];
      const fullKey = formatKey([...prefixSegments, ...childSegments]);
      let value: ConfigValue | undefined;
      for (const layer of scoped) {
        const scalar = scalarAt(layer, childPath, fullKey);
        if (scalar !== undefined) {
          value = state.resolve(scalar, fullKey);
          break;
        }
        if (hasDescendant(layer, childPath)) {
          value = build(childPath, childSegments);
          break;
        }
      }
      if (value === undefined) continue;
      const output = camelCase && !child.bracket && !isIndex(child) ? camel(name) : name;
      assertSafe(output, fullKey);
      if (!Object.hasOwn(result, output)) result[output] = value;
    }
    const keys = Object.keys(result);
    if (keys.length && keys.every((key, index) => key === String(index))) return keys.map(key => result[key]);
    return result;
  };

  const value = build([], []);
  return deepFreeze((Array.isArray(value) ? { ...value } : value) as SpringConfigNamespace);
}
