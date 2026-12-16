import { bindConfig } from './bind';
import { loadSpringCloudConfig } from './client';
import { namespaceConfig, type SpringConfigNamespace, type SpringConfigNamespaceOptions } from './namespace';
import { hasConfigImport, type SpringCloudConfigOptions } from './options';
import type { ConfigObjectSchema, ConfigValueOf } from './schema';
import { createEnvView, type SpringCloudConfigSnapshot } from './snapshot';

export type SpringCloudConfigSourceOptions =
  | SpringCloudConfigOptions
  | (() => SpringCloudConfigOptions | Promise<SpringCloudConfigOptions>);

/** One configuration load shared by registerAs() factories and SpringCloudConfigModule.forSource(). */
export interface SpringCloudConfigSource {
  /** Loads on the first call; later calls return the same snapshot. A failed load is retried on the next call. */
  load(): Promise<SpringCloudConfigSnapshot>;
  /** Factory for registerAs(): binds the properties below `prefix` to a typed schema. */
  bind<S extends ConfigObjectSchema>(prefix: string, schema: S): () => Promise<ConfigValueOf<S>>;
  /** Factory for registerAs(): collects the properties below `prefix` into an object without conversion. */
  namespace(prefix: string, options?: SpringConfigNamespaceOptions): () => Promise<SpringConfigNamespace>;
  /** Factory for registerAs(): maps the snapshot with application code. */
  map<T extends object>(mapper: (config: SpringCloudConfigSnapshot) => T): () => Promise<T>;
}

/**
 * Creates a lazily loaded configuration source. SPRING_CONFIG_IMPORT is read on
 * the first load, and an options function is only called when it is set.
 */
export function createSpringCloudConfigSource(options: SpringCloudConfigSourceOptions = {}): SpringCloudConfigSource {
  let pending: Promise<SpringCloudConfigSnapshot> | undefined;
  const load = () => {
    pending ??= (async () => {
      if (!hasConfigImport()) return createEnvView();
      return loadSpringCloudConfig(typeof options === 'function' ? await options() : options);
    })().catch(error => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
  return Object.freeze({
    load,
    bind: <S extends ConfigObjectSchema>(prefix: string, schema: S) =>
      async () => bindConfig(await load(), prefix, schema),
    namespace: (prefix: string, namespaceOptions?: SpringConfigNamespaceOptions) =>
      async () => namespaceConfig(await load(), prefix, namespaceOptions),
    map: <T extends object>(mapper: (config: SpringCloudConfigSnapshot) => T) =>
      async () => mapper(await load()),
  });
}
