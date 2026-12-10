import { isObject, SpringCloudConfigError, type ConfigEnvironment, type ConfigProperties, type ConfigValue } from './environment';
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

export function createEnvView(): SpringCloudConfigSnapshot {
  const info: SpringCloudConfigMetadata = Object.freeze({
    status: 'disabled', profiles: Object.freeze([]),
  });
  const get = (key: string) => Object.hasOwn(process.env, key) ? process.env[key] : undefined;
  return Object.freeze({
    get,
    require(key: string) {
      const value = get(key);
      if (value === undefined) throw new SpringCloudConfigError('missing-key', undefined, { key });
      return value;
    },
    metadata: () => info,
  });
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

export function mergeSources(sources: readonly ConfigProperties[]): Map<string, ConfigValue> {
  const properties = new Map<string, ConfigValue>();
  for (const source of sources) {
    for (const [key, value] of Object.entries(source)) {
      if (!properties.has(key) && value != null) properties.set(key, value);
    }
  }
  return properties;
}

export function remoteSources(environment?: ConfigEnvironment): ConfigProperties[] {
  return environment?.propertySources.map(entry => entry.source) ?? [];
}

type EnvValues = ReadonlyMap<string, string>;

/**
 * Names Spring's system environment property source accepts for a property,
 * such as DB_HOST for db.host and DB_MAXSIZE or DB_MAX_SIZE for db.max-size.
 */
export function environmentNames(key: string): string[] {
  const dotted = key.replace(/\./g, '_');
  const dashed = key.replace(/-/g, '_');
  const both = dotted.replace(/-/g, '_');
  return [...new Set([
    key, dotted, dashed, both,
    key.toUpperCase(), dotted.toUpperCase(), dashed.toUpperCase(), both.toUpperCase(),
    dotted.replace(/-/g, '').toUpperCase(),
  ])];
}

function captureEnv(env: NodeJS.ProcessEnv): EnvValues {
  return new Map(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

function placeholderError(reason: string, key: string): SpringCloudConfigError {
  return new SpringCloudConfigError('placeholder', undefined, { reason, key });
}

function resolveValue(key: string, values: Map<string, ConfigValue>, env: EnvValues, seen: Set<string>): ConfigValue | undefined {
  const value = values.get(key);
  if (typeof value !== 'string' || !value.includes('${')) return value;
  if (seen.has(key)) throw placeholderError('cycle', key);

  seen.add(key);
  try {
    const placeholders = /\$\{([^:{}]+)(?::([^{}]*))?\}/g;
    if (value.replace(placeholders, '').includes('${')) throw placeholderError('syntax', key);
    return value.replace(placeholders, (_match, dependency: string, fallback?: string) => {
      // Spring resolves placeholders against the whole Environment: configuration first here, then env.
      let resolved = resolveValue(dependency, values, env, seen);
      if (resolved === undefined) {
        const name = environmentNames(dependency).find(candidate => env.has(candidate));
        resolved = name === undefined ? fallback : env.get(name);
      }
      if (resolved === undefined) throw placeholderError('unresolved', dependency);
      if (typeof resolved === 'object') throw placeholderError('non-scalar', dependency);
      return String(resolved);
    });
  } finally {
    seen.delete(key);
  }
}

export function createSnapshot(
  options: Pick<SpringCloudConfigOptions, 'defaults' | 'overrides' | 'requiredKeys' | 'validate'>,
  metadata: SpringCloudConfigMetadata,
  sources: readonly ConfigProperties[] = [],
  env: NodeJS.ProcessEnv = process.env,
): SpringCloudConfigSnapshot {
  const values = mergeSources([options.overrides ?? {}, ...sources, options.defaults ?? {}]);
  try {
    for (const [key, value] of values) values.set(key, cloneValue(value));
  } catch {
    throw new SpringCloudConfigError(metadata.status === 'remote' ? 'response' : 'validation', undefined, { reason: 'invalid-value' });
  }
  // The snapshot keeps the env present at load time, like the values it was built from.
  const environment = captureEnv(env);
  const info = Object.freeze({ ...metadata, profiles: Object.freeze([...metadata.profiles]) });
  const snapshot: SpringCloudConfigSnapshot = Object.freeze({
    get: (key: string) => resolveValue(key, values, environment, new Set()),
    require(key: string) {
      const value = snapshot.get(key);
      if (value === undefined) throw new SpringCloudConfigError('missing-key', undefined, { key });
      return value;
    },
    metadata: () => info,
  });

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
