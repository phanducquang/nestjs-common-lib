import { isObject, SpringCloudConfigError, type ConfigValue } from './environment';
import {
  assertSafe, formatKey, isIndex, kebab, namespaceKeyError, startsWith, uniform, uniformPath, type KeySegment,
} from './keys';
import { hasDescendant, parsePrefix, requireState, scalarAt, scope } from './namespace';
import type {
  ConfigListNode, ConfigNode, ConfigObjectNode, ConfigObjectSchema, ConfigRecordNode, ConfigScalarNode, ConfigValueOf,
} from './schema';
import type { Layer, SnapshotState, SpringCloudConfigSnapshot } from './snapshot';

type Node = ConfigNode<unknown>;
type Scoped = { readonly layer: Layer; readonly entries: ReturnType<typeof scope> };

const SCALARS = new Set(['string', 'integer', 'number', 'boolean', 'enum']);
const TRUE = new Set(['true', 'on', 'yes', '1']);
const FALSE = new Set(['false', 'off', 'no', '0']);

function bindError(reason: string, key: string): SpringCloudConfigError {
  return new SpringCloudConfigError('validation', undefined, { reason, key });
}

function schemaError(key: string): SpringCloudConfigError {
  return bindError('bind-schema', key);
}

function relaxedEnum(value: string): string {
  return value.toLowerCase().replace(/[-_\s]/g, '');
}

/** Converts a configured value like Spring's conversion service; undefined means "not configured". */
function convert(node: ConfigScalarNode<unknown>, value: ConfigValue, key: string): unknown {
  const fail = () => { throw bindError('bind-type', key); };
  if (node.kind === 'string') {
    if (typeof value === 'string') return node.nonEmpty && !value.trim() ? undefined : value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return fail();
  }
  // Spring converts an empty value to null, so the field is unset; whitespace is not a number.
  if (value === '') return undefined;
  if (node.kind === 'integer' || node.kind === 'number') {
    let number: number;
    if (typeof value === 'number') number = value;
    else if (typeof value === 'string') {
      const text = value.trim();
      const pattern = node.kind === 'integer' ? /^[+-]?\d+$/ : /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
      if (!pattern.test(text)) return fail();
      number = Number(text);
    } else return fail();
    if (!Number.isFinite(number) || (node.kind === 'integer' && !Number.isSafeInteger(number))) return fail();
    if ((node.min !== undefined && number < node.min) || (node.max !== undefined && number > node.max)) return fail();
    return number;
  }
  if (typeof value === 'string' && !value.trim()) return undefined;
  if (node.kind === 'boolean') {
    if (typeof value === 'boolean') return value;
    const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim().toLowerCase() : undefined;
    if (text !== undefined && TRUE.has(text)) return true;
    if (text !== undefined && FALSE.has(text)) return false;
    return fail();
  }
  if (typeof value !== 'string' && typeof value !== 'number') return fail();
  const wanted = relaxedEnum(String(value));
  const match = (node.values ?? []).find(candidate => relaxedEnum(candidate) === wanted);
  return match ?? fail();
}

function checkSchema(node: Node, key: string): void {
  if (!node || typeof node !== 'object' || typeof node.kind !== 'string') throw schemaError(key);
  const children = (node as Partial<ConfigObjectNode<any>>).shape;
  if (node.kind === 'object') {
    if (!isObject(children)) throw schemaError(key);
    for (const [field, child] of Object.entries(children)) {
      if (!field || field.includes('.') || field.includes('[')) throw schemaError(key ? key + '.' + field : field);
      assertSafe(field, key ? key + '.' + field : field);
      checkSchema(child as Node, key ? key + '.' + kebab(field) : kebab(field));
    }
    return;
  }
  if (node.kind === 'list' || node.kind === 'record') {
    checkSchema((node as ConfigListNode<Node>).item, key + '[]');
  } else if (!SCALARS.has(node.kind)) {
    throw schemaError(key);
  } else if (node.kind === 'enum') {
    const values = (node as ConfigScalarNode<unknown>).values;
    if (!Array.isArray(values) || !values.length || !values.every(value => typeof value === 'string')) throw schemaError(key);
  }
  if (node.presence === 'default') {
    try {
      checkDefault(node, node.default, key);
    } catch {
      throw schemaError(key);
    }
  }
}

function checkDefault(node: Node, value: unknown, key: string): void {
  if (node.kind === 'list') {
    if (!Array.isArray(value)) throw schemaError(key);
    for (const item of value) checkDefault((node as ConfigListNode<Node>).item, item, key);
  } else if (node.kind === 'record') {
    if (!isObject(value)) throw schemaError(key);
    for (const item of Object.values(value)) checkDefault((node as ConfigRecordNode<Node>).item, item, key);
  } else if (node.kind === 'object') {
    if (!isObject(value)) throw schemaError(key);
  } else if (convert(node as ConfigScalarNode<unknown>, value as ConfigValue, key) !== value) {
    throw schemaError(key);
  }
}

interface Context {
  readonly state: SnapshotState;
  readonly prefix: readonly KeySegment[];
  readonly layers: readonly Scoped[];
}

const MISSING = Symbol('missing');

/** The property name Spring derives from a field: `maxSize` → `max-size`. */
function fieldSegment(field: string): KeySegment {
  return { name: kebab(field), bracket: false };
}

function keyOf(context: Context, segments: readonly KeySegment[]): string {
  return formatKey([...context.prefix, ...segments]);
}

function scalarIn(
  context: Context, layers: readonly Scoped[], path: readonly string[], segments: readonly KeySegment[],
): { value: ConfigValue; layer: Scoped } | undefined {
  const key = keyOf(context, segments);
  for (const layer of layers) {
    const value = scalarAt(layer, path, key);
    if (value !== undefined) return { value, layer };
  }
  return undefined;
}

function bindScalar(
  context: Context, node: ConfigScalarNode<unknown>, layers: readonly Scoped[],
  path: readonly string[], segments: readonly KeySegment[],
): unknown {
  const found = scalarIn(context, layers, path, segments);
  if (!found) return MISSING;
  const key = keyOf(context, segments);
  const value = convert(node, context.state.resolve(found.value, key), key);
  return value === undefined ? MISSING : value;
}

function splitList(value: ConfigValue): ConfigValue[] {
  if (Array.isArray(value)) return value;
  // Like Spring: an empty value is an empty list, and every element is trimmed and kept.
  if (typeof value === 'string') return value === '' ? [] : value.split(',').map(item => item.trim());
  return [value];
}

function bindList(
  context: Context, node: ConfigListNode<Node>, layers: readonly Scoped[],
  path: readonly string[], segments: readonly KeySegment[],
): unknown {
  const key = keyOf(context, segments);
  for (const layer of layers) {
    const scalar = scalarAt(layer, path, key);
    if (scalar !== undefined) {
      const resolved = context.state.resolve(scalar, key);
      if (!SCALARS.has(node.item.kind)) throw bindError('bind-type', key);
      return splitList(resolved).map((item, index) => {
        const itemKey = key + '[' + index + ']';
        const value = convert(node.item as ConfigScalarNode<unknown>, item, itemKey);
        if (value === undefined) throw bindError('bind-missing', itemKey);
        return value;
      });
    }
    const indices = new Set<number>();
    for (const entry of layer.entries) {
      if (entry.uniform.length > path.length && startsWith(entry.uniform, path) && isIndex(entry.segments[path.length])) {
        indices.add(Number(entry.segments[path.length].name));
      }
    }
    if (!indices.size) continue;
    // Spring binds a list from the one source that has it, and rejects gaps between indexes.
    const sorted = [...indices].sort((a, b) => a - b);
    if (sorted.some((index, position) => index !== position)) throw namespaceKeyError(key);
    return sorted.map(index => {
      const item: KeySegment = { name: String(index), bracket: true };
      const value = bindNode(context, node.item, [layer], [...path, uniform(item)], [...segments, item]);
      if (value === MISSING) throw bindError('bind-missing', keyOf(context, [...segments, item]));
      return value;
    });
  }
  return MISSING;
}

function bindRecord(
  context: Context, node: ConfigRecordNode<Node>, layers: readonly Scoped[],
  path: readonly string[], segments: readonly KeySegment[],
): unknown {
  const scalarItems = SCALARS.has(node.item.kind);
  const names = new Map<string, readonly KeySegment[]>();
  for (const layer of layers) {
    for (const entry of layer.entries) {
      if (entry.uniform.length > path.length && startsWith(entry.uniform, path)) {
        // Scalar values keep the rest of the name as the map key, like Map<String, String> in Spring.
        const rest = scalarItems ? entry.segments.slice(path.length) : entry.segments.slice(path.length, path.length + 1);
        const name = scalarItems && rest.length > 1 ? formatKey(rest) : rest[0].name;
        if (!names.has(name)) names.set(name, rest);
      }
    }
  }
  if (!names.size) return MISSING;
  const result: Record<string, unknown> = {};
  for (const [name, rest] of names) {
    assertSafe(name, keyOf(context, [...segments, ...rest]));
    const value = bindNode(context, node.item, layers, [...path, ...uniformPath(rest)], [...segments, ...rest]);
    if (value === MISSING) throw bindError('bind-missing', keyOf(context, [...segments, ...rest]));
    result[name] = value;
  }
  return result;
}

function bindObject(
  context: Context, node: ConfigObjectNode<any>, layers: readonly Scoped[],
  path: readonly string[], segments: readonly KeySegment[],
): unknown {
  if (node.presence === 'optional' && !layers.some(layer => hasDescendant(layer, path))) return MISSING;
  const result: Record<string, unknown> = {};
  for (const [field, child] of Object.entries(node.shape as Record<string, Node>)) {
    const segment = fieldSegment(field);
    const childSegments = [...segments, segment];
    const value = bindNode(context, child, layers, [...path, uniform(segment)], childSegments);
    if (value !== MISSING) result[field] = value;
    else if (child.presence === 'default') result[field] = child.default;
    else if (child.presence === 'required') throw bindError('bind-missing', keyOf(context, childSegments));
  }
  return result;
}

function bindNode(
  context: Context, node: Node, layers: readonly Scoped[], path: readonly string[], segments: readonly KeySegment[],
): unknown {
  switch (node.kind) {
    case 'list': return bindList(context, node as ConfigListNode<Node>, layers, path, segments);
    case 'record': return bindRecord(context, node as ConfigRecordNode<Node>, layers, path, segments);
    case 'object': return bindObject(context, node as ConfigObjectNode<any>, layers, path, segments);
    default: return bindScalar(context, node as ConfigScalarNode<unknown>, layers, path, segments);
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

/**
 * Binds the properties below `prefix` to a schema like Spring's Binder binds
 * @ConfigurationProperties: relaxed names, type conversion, defaults and
 * lists replaced as a whole by the highest-priority source that has them.
 */
export function bindConfig<S extends ConfigObjectSchema>(
  snapshot: SpringCloudConfigSnapshot, prefix: string, schema: S,
): ConfigValueOf<S> {
  const state = requireState(snapshot);
  const prefixSegments = parsePrefix(prefix);
  if (!schema || schema.kind !== 'object') throw schemaError(prefix);
  checkSchema(schema as Node, '');
  const prefixUniform = uniformPath(prefixSegments);
  const context: Context = {
    state,
    prefix: prefixSegments,
    layers: state.layers.map(layer => ({ layer, entries: scope(layer, prefix, prefixUniform) })),
  };
  const value = bindObject(context, { ...schema, presence: 'required' } as ConfigObjectNode<any>, context.layers, [], []);
  return deepFreeze(value) as ConfigValueOf<S>;
}
