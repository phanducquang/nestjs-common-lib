import { isObject, SpringCloudConfigError, type ConfigProperties, type ConfigValue } from './environment';
import { environmentNames, environmentSegments, parseKey, uniformPath, type KeySegment } from './keys';
import type { SpringCloudConfigOptions } from './options';

export interface SpringCloudConfigMetadata {
  readonly status: 'remote' | 'local-only' | 'disabled';
  readonly name?: string;
  readonly profiles: readonly string[];
  readonly label?: string | null;
  readonly version?: string | null;
  readonly state?: string | null;
}

export interface SpringCloudConfigSnapshot {
  get(key: string): ConfigValue | undefined;
  require(key: string): ConfigValue;
  metadata(): SpringCloudConfigMetadata;
}

/** A property source returned by Config Server, with the name that identifies it across profile phases. */
export interface NamedSource {
  readonly name: string;
  readonly source: ConfigProperties;
}

/** A property name of a source, parsed once for prefix lookups. */
export interface LayerEntry {
  readonly key: string;
  readonly segments: readonly KeySegment[];
  readonly uniform: readonly string[];
}

/** One level of the lookup order: overrides, environment, remote sources or defaults. */
export interface Layer {
  readonly env: boolean;
  /** Value of the exact key; the environment layer also tries Spring's environment variable names. */
  value(key: string): ConfigValue | undefined;
  /** Parsed property names. Environment variables are mapped like Spring maps them into a Map. */
  entries(): readonly LayerEntry[];
}

/** Internal state behind a snapshot, used by namespace() and bind(). */
export interface SnapshotState {
  readonly layers: readonly Layer[];
  /** Resolves `${...}` placeholders in a value read for `key`. */
  resolve(value: ConfigValue, key: string): ConfigValue;
}

const states = new WeakMap<object, SnapshotState>();

export function snapshotState(target: object): SnapshotState | undefined {
  return states.get(target);
}

/** Lets a wrapper such as SpringCloudConfigService expose the state of the snapshot it reads. */
export function linkSnapshot(target: object, snapshot: SpringCloudConfigSnapshot): void {
  const state = states.get(snapshot);
  if (state) states.set(target, state);
}

function memo<T>(compute: () => T): () => T {
  let value: { result: T } | undefined;
  return () => (value ??= { result: compute() }).result;
}

function mapLayer(values: ReadonlyMap<string, ConfigValue>): Layer {
  return {
    env: false,
    value: key => values.get(key),
    entries: memo(() => [...values.keys()].flatMap(key => {
      const segments = parseKey(key);
      return segments ? [{ key, segments, uniform: uniformPath(segments) }] : [{ key, segments: [], uniform: [] }];
    })),
  };
}

function envLayer(read: (name: string) => string | undefined, names: () => Iterable<string>, live: boolean): Layer {
  const entries = () => [...names()].flatMap(name => {
    const segments = environmentSegments(name);
    return segments ? [{ key: name, segments, uniform: uniformPath(segments) }] : [];
  });
  return {
    env: true,
    value(key) {
      for (const name of environmentNames(key)) {
        const value = read(name);
        if (value !== undefined) return value;
      }
      return undefined;
    },
    entries: live ? entries : memo(entries),
  };
}

function lookup(layers: readonly Layer[], key: string): ConfigValue | undefined {
  for (const layer of layers) {
    const value = layer.value(key);
    if (value !== undefined) return value;
  }
  return undefined;
}

function readEnv(name: string): string | undefined {
  return Object.hasOwn(process.env, name) ? process.env[name] : undefined;
}

/**
 * Snapshot used when SPRING_CONFIG_IMPORT is absent: reads the current process
 * environment at call time, under the exact name first and then Spring's
 * environment variable names (database.host → DATABASE_HOST).
 */
export function createEnvView(): SpringCloudConfigSnapshot {
  const info: SpringCloudConfigMetadata = Object.freeze({
    status: 'disabled', profiles: Object.freeze([]),
  });
  const layer = envLayer(readEnv, () => Object.keys(process.env), true);
  const get = (key: string) => layer.value(key);
  const snapshot: SpringCloudConfigSnapshot = Object.freeze({
    get,
    require(key: string) {
      const value = get(key);
      if (value === undefined) throw new SpringCloudConfigError('missing-key', undefined, { key });
      return value;
    },
    metadata: () => info,
  });
  states.set(snapshot, { layers: [layer], resolve: value => value });
  return snapshot;
}

function cloneValue(value: ConfigValue): ConfigValue {
  if (Array.isArray(value)) return Object.freeze(value.map(cloneValue));
  if (isObject(value)) {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneValue(item)])));
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value))) return value;
  throw new SpringCloudConfigError('validation', undefined, { reason: 'invalid-value' });
}

/** Copies a source, dropping null values: a null does not hide the same key in a lower source. */
function freezeSource(source: ConfigProperties): Map<string, ConfigValue> {
  const values = new Map<string, ConfigValue>();
  for (const [key, value] of Object.entries(source)) {
    if (value != null) values.set(key, cloneValue(value));
  }
  return values;
}

/**
 * Orders the sources of both profile phases like Spring's Config Data import:
 * a source name present in both phases keeps only its default-phase position,
 * so the active phase contributes only the sources it alone returned.
 */
export function phaseSources(active: readonly NamedSource[], base: readonly NamedSource[] = []): NamedSource[] {
  const baseNames = new Set(base.map(source => source.name));
  return [...active.filter(source => !baseNames.has(source.name)), ...base];
}

type EnvValues = ReadonlyMap<string, string>;

function captureEnv(env: NodeJS.ProcessEnv): EnvValues {
  return new Map(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

function placeholderError(reason: string, key: string): SpringCloudConfigError {
  return new SpringCloudConfigError('placeholder', undefined, { reason, key });
}

function createResolver(layers: readonly Layer[]) {
  const resolveText = (key: string, value: string, seen: Set<string>): string => {
    const placeholders = /\$\{([^:{}]+)(?::([^{}]*))?\}/g;
    if (value.replace(placeholders, '').includes('${')) throw placeholderError('syntax', key);
    return value.replace(placeholders, (_match, dependency: string, fallback?: string) => {
      // Spring resolves placeholders against the whole Environment, in the same order as get().
      const resolved = resolveKey(dependency, seen) ?? fallback;
      if (resolved === undefined) throw placeholderError('unresolved', dependency);
      if (typeof resolved === 'object' && resolved !== null) throw placeholderError('non-scalar', dependency);
      return String(resolved);
    });
  };
  const resolveValue = (key: string, value: ConfigValue, seen: Set<string>): ConfigValue => {
    if (typeof value !== 'string' || !value.includes('${')) return value;
    if (seen.has(key)) throw placeholderError('cycle', key);
    seen.add(key);
    try {
      return resolveText(key, value, seen);
    } finally {
      seen.delete(key);
    }
  };
  const resolveKey = (key: string, seen: Set<string>): ConfigValue | undefined => {
    const value = lookup(layers, key);
    return value === undefined ? undefined : resolveValue(key, value, seen);
  };
  return {
    get: (key: string) => resolveKey(key, new Set()),
    resolve: (value: ConfigValue, key: string) => resolveValue(key, value, new Set()),
  };
}

/**
 * Builds a snapshot whose lookup order follows Spring Boot: local overrides,
 * environment variables, remote sources in server order, then local defaults.
 */
export function createSnapshot(
  options: Pick<SpringCloudConfigOptions, 'defaults' | 'overrides' | 'requiredKeys' | 'validate'>,
  metadata: SpringCloudConfigMetadata,
  sources: readonly NamedSource[] = [],
  env: NodeJS.ProcessEnv = process.env,
): SpringCloudConfigSnapshot {
  let overrides: Map<string, ConfigValue>;
  let remote: Map<string, ConfigValue>[];
  let defaults: Map<string, ConfigValue>;
  try {
    overrides = freezeSource(options.overrides ?? {});
    defaults = freezeSource(options.defaults ?? {});
  } catch {
    throw new SpringCloudConfigError('validation', undefined, { reason: 'invalid-value' });
  }
  try {
    remote = sources.map(entry => freezeSource(entry.source));
  } catch {
    throw new SpringCloudConfigError('response', undefined, { reason: 'invalid-value' });
  }
  // The snapshot keeps the env present at load time, like the values it was built from.
  const environment = captureEnv(env);
  const layers: Layer[] = [
    mapLayer(overrides),
    envLayer(name => environment.get(name), () => environment.keys(), false),
    ...remote.map(mapLayer),
    mapLayer(defaults),
  ];
  const resolver = createResolver(layers);
  const info = Object.freeze({ ...metadata, profiles: Object.freeze([...metadata.profiles]) });
  const snapshot: SpringCloudConfigSnapshot = Object.freeze({
    get: (key: string) => resolver.get(key),
    require(key: string) {
      const value = snapshot.get(key);
      if (value === undefined) throw new SpringCloudConfigError('missing-key', undefined, { key });
      return value;
    },
    metadata: () => info,
  });
  states.set(snapshot, { layers, resolve: resolver.resolve });

  for (const key of options.requiredKeys ?? []) snapshot.require(key);
  let result: unknown;
  try {
    result = options.validate?.(snapshot);
  } catch {
    throw new SpringCloudConfigError('validation', undefined, { reason: 'validator-rejected' });
  }
  if (result != null && typeof (result as PromiseLike<unknown>).then === 'function') {
    void Promise.resolve(result).catch(() => {});
    throw new SpringCloudConfigError('validation', undefined, { reason: 'async-validator' });
  }
  return snapshot;
}
