// Compile-time checks for configuration schemas: run with `tsc -p test/types`.
import { bindConfig, cfg, createSpringCloudConfigSource, type ConfigSchema, type InferConfig, type SpringCloudConfigSnapshot } from '../../src';

interface DatabaseConfig {
  host: string;
  port: number;
  maxSize: number;
  ssl: boolean;
  mode: 'primary' | 'replica';
  replicas: string[];
  labels: Record<string, string>;
  timeoutMs?: number;
  pool: { min: number; idle?: boolean };
}

export const databaseSchema: ConfigSchema<DatabaseConfig> = cfg.object({
  host: cfg.string(),
  port: cfg.integer({ default: 5432, min: 1, max: 65535 }),
  maxSize: cfg.integer({ default: 10 }),
  ssl: cfg.boolean({ default: false }),
  mode: cfg.enumOf(['primary', 'replica'], { default: 'primary' }),
  replicas: cfg.list(cfg.string(), { default: [] }),
  labels: cfg.record(cfg.string(), { default: {} }),
  timeoutMs: cfg.integer({ default: 1000 }),
  pool: cfg.object({ min: cfg.integer(), idle: cfg.boolean({ optional: true }) }),
});

// @ts-expect-error a field of the interface is missing
export const missingField: ConfigSchema<{ host: string; port: number }> = cfg.object({ host: cfg.string() });

// @ts-expect-error the schema declares a field the interface does not have
export const extraField: ConfigSchema<{ host: string }> = cfg.object({ host: cfg.string(), port: cfg.integer() });

// @ts-expect-error a number field described by a string node
export const wrongNode: ConfigSchema<{ port: number }> = cfg.object({ port: cfg.string() });

// @ts-expect-error a required field declared optional
export const requiredOptional: ConfigSchema<{ port: number }> = cfg.object({ port: cfg.integer({ optional: true }) });

// @ts-expect-error an optional field must be optional or have a default
export const optionalRequired: ConfigSchema<{ port?: number }> = cfg.object({ port: cfg.integer() });

// @ts-expect-error a string node cannot describe a literal union
export const wideEnum: ConfigSchema<{ mode: 'a' | 'b' }> = cfg.object({ mode: cfg.string() });

// @ts-expect-error a nested object with an extra field
export const nestedExtra: ConfigSchema<{ pool: { min: number } }> = cfg.object({ pool: cfg.object({ min: cfg.integer(), max: cfg.integer() }) });

// @ts-expect-error the default must have the node's type
cfg.integer({ default: 'x' });

// @ts-expect-error the enum default must be one of the values
cfg.enumOf(['a', 'b'], { default: 'c' });

const cacheSchema = cfg.object({
  host: cfg.string(),
  ttlSeconds: cfg.integer({ default: 60 }),
  prefix: cfg.string({ optional: true }),
  mode: cfg.enumOf(['lru', 'lfu']),
  tags: cfg.list(cfg.string()),
});
type CacheConfig = InferConfig<typeof cacheSchema>;
const exact: { host: string; ttlSeconds: number; prefix?: string; mode: 'lru' | 'lfu'; tags: string[] } = {} as CacheConfig;
const back: CacheConfig = exact;
// @ts-expect-error prefix is optional, so it may be undefined
const prefix: string = ({} as CacheConfig).prefix;

declare const snapshot: SpringCloudConfigSnapshot;
const bound: DatabaseConfig = bindConfig(snapshot, 'database', databaseSchema);
const factory: () => Promise<DatabaseConfig> = createSpringCloudConfigSource().bind('database', databaseSchema);
const inferred: () => Promise<CacheConfig> = createSpringCloudConfigSource().bind('cache', cacheSchema);
void [back, prefix, bound, factory, inferred];
