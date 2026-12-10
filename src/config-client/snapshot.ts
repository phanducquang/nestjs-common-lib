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
      if (value === undefined) throw new SpringCloudConfigError('missing-key');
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
  throw new SpringCloudConfigError('validation');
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

function resolveValue(key: string, values: Map<string, ConfigValue>, seen: Set<string>): ConfigValue | undefined {
  const value = values.get(key);
  if (typeof value !== 'string' || !value.includes('${')) return value;
  if (seen.has(key)) throw new SpringCloudConfigError('placeholder');

  seen.add(key);
  try {
    const placeholders = /\$\{([^:{}]+)(?::([^{}]*))?\}/g;
    if (value.replace(placeholders, '').includes('${')) throw new SpringCloudConfigError('placeholder');
    return value.replace(placeholders, (_match, dependency: string, fallback?: string) => {
      const resolved = resolveValue(dependency, values, seen) ?? fallback;
      if (resolved === undefined || typeof resolved === 'object') throw new SpringCloudConfigError('placeholder');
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
): SpringCloudConfigSnapshot {
  const values = mergeSources([options.overrides ?? {}, ...sources, options.defaults ?? {}]);
  try {
    for (const [key, value] of values) values.set(key, cloneValue(value));
  } catch {
    throw new SpringCloudConfigError(metadata.status === 'remote' ? 'response' : 'validation');
  }
  const info = Object.freeze({ ...metadata, profiles: Object.freeze([...metadata.profiles]) });
  const snapshot: SpringCloudConfigSnapshot = Object.freeze({
    get: (key: string) => resolveValue(key, values, new Set()),
    require(key: string) {
      const value = snapshot.get(key);
      if (value === undefined) throw new SpringCloudConfigError('missing-key');
      return value;
    },
    metadata: () => info,
  });

  for (const key of options.requiredKeys ?? []) snapshot.require(key);
  try {
    const result: unknown = options.validate?.(snapshot);
    if (result != null && typeof (result as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(result).catch(() => {});
      throw new SpringCloudConfigError('validation');
    }
  } catch {
    throw new SpringCloudConfigError('validation');
  }
  return snapshot;
}
