import { SpringCloudConfigError, type ConfigErrorCode, type ConfigProperties } from './environment';
import type { SpringCloudConfigSnapshot } from './snapshot';

type StringList = string | readonly string[];

export function hasConfigImport(env = process.env): boolean {
  return Boolean(env.SPRING_CONFIG_IMPORT?.trim());
}

export interface SpringCloudConfigRetryOptions {
  maxAttempts?: number;
  initialDelayMs?: number;
  multiplier?: number;
  maxDelayMs?: number;
}

export interface SpringCloudConfigDiagnostic {
  readonly code: ConfigErrorCode;
  readonly status?: number;
  readonly name?: string;
  readonly profiles: readonly string[];
  readonly label?: string;
  readonly elapsedMs: number;
}

export interface SpringCloudConfigOptions {
  name?: string;
  profiles?: StringList;
  labels?: StringList;
  uris?: StringList;
  optional?: boolean;
  enabled?: boolean;
  username?: string;
  password?: string;
  headers?: Readonly<Record<string, string>>;
  timeoutMs?: number;
  deadlineMs?: number;
  retry?: boolean | SpringCloudConfigRetryOptions;
  defaults?: ConfigProperties;
  overrides?: ConfigProperties;
  requiredKeys?: readonly string[];
  validate?: (snapshot: SpringCloudConfigSnapshot) => void;
  signal?: AbortSignal;
  onDiagnostic?: (event: SpringCloudConfigDiagnostic) => void;
}

export function parseList(value: StringList | undefined): string[] {
  const entries = typeof value === 'string' ? value.split(',') : value ?? [];
  if (!Array.isArray(entries) || !entries.every(entry => typeof entry === 'string')) {
    throw new SpringCloudConfigError('options');
  }
  return [...new Set(entries.map(entry => entry.trim()).filter(Boolean))];
}

export function validSegment(segment: string): boolean {
  return Boolean(segment) && segment !== '.' && segment !== '..' && !/[\p{Cc}\p{Cs}\\,]/u.test(segment);
}

function parseUri(value: string): URL {
  if (!/^https?:\/\//i.test(value) || /[\s\\?#]/u.test(value)) {
    throw new SpringCloudConfigError('options');
  }
  const uri = new URL(value);
  if (uri.username || uri.password || /^https?:\/\/[^/]*@/i.test(value)) {
    throw new SpringCloudConfigError('options');
  }
  return uri;
}

function positiveInteger(value: number, minimum = 1): number {
  if (!Number.isInteger(value) || value < minimum || value > 2_147_483_647) {
    throw new SpringCloudConfigError('options');
  }
  return value;
}

export function normalizeOptions(options: SpringCloudConfigOptions, env = process.env) {
  try {
    const enabledEnv = env.SPRING_CLOUD_CONFIG_ENABLED?.trim().toLowerCase();
    if (options.enabled === undefined && enabledEnv !== undefined && !['true', 'false'].includes(enabledEnv)) {
      throw new SpringCloudConfigError('options');
    }
    const enabled = options.enabled ?? (enabledEnv !== 'false');
    const names = (options.name ?? env.SPRING_CLOUD_CONFIG_NAME ?? env.SPRING_APPLICATION_NAME)
      ?.split(',').map(name => name.trim()) ?? [];
    const name = names.length ? names.join(',') : undefined;
    const profiles = parseList(options.profiles ?? env.SPRING_CLOUD_CONFIG_PROFILE ?? env.SPRING_PROFILES_ACTIVE);
    const labels = parseList(options.labels ?? env.SPRING_CLOUD_CONFIG_LABEL);
    if ((enabled && !name) || (name && names.some(part => !validSegment(part) || part.includes('/')))
      || profiles.some(profile => !validSegment(profile) || profile.includes('/'))
      || labels.some(label => !validSegment(label))) {
      throw new SpringCloudConfigError('options');
    }

    const importValue = env.SPRING_CONFIG_IMPORT?.trim();
    const prefix = /^(optional:)?configserver:/;
    if (importValue && (!prefix.test(importValue) || importValue.includes(','))) {
      throw new SpringCloudConfigError('options');
    }
    const optional = options.optional ?? Boolean(importValue?.startsWith('optional:'));
    const importUri = importValue?.replace(prefix, '');
    const uriValues = importUri ? [importUri] : parseList(options.uris ?? env.SPRING_CLOUD_CONFIG_URI);
    const uris = (uriValues.length ? uriValues : ['http://localhost:8888']).map(parseUri);

    const headers = new Headers({ accept: 'application/json' });
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      if (headers.has(key)) throw new SpringCloudConfigError('options');
      headers.set(key, value);
    }
    const username = options.username ?? env.SPRING_CLOUD_CONFIG_USERNAME;
    const password = options.password ?? env.SPRING_CLOUD_CONFIG_PASSWORD;
    if (username !== undefined || password !== undefined) {
      if (!username || username.includes(':') || password === undefined || headers.has('authorization')) {
        throw new SpringCloudConfigError('options');
      }
      headers.set('authorization', 'Basic ' + Buffer.from(username + ':' + password).toString('base64'));
    }
    const token = env.SPRING_CLOUD_CONFIG_TOKEN;
    if (token) {
      if (headers.has('x-config-token')) throw new SpringCloudConfigError('options');
      headers.set('x-config-token', token);
    }
    if (enabled && (headers.has('authorization') || headers.has('x-config-token'))
      && uris.some(uri => uri.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname))) {
      throw new SpringCloudConfigError('options');
    }

    const retry = typeof options.retry === 'object' ? options.retry : {};
    const multiplier = retry.multiplier ?? 2;
    if (!Number.isFinite(multiplier) || multiplier < 1) throw new SpringCloudConfigError('options');
    return {
      ...options, enabled, name, optional, profiles, labels, uris, headers,
      timeoutMs: positiveInteger(options.timeoutMs ?? 5000),
      deadlineMs: positiveInteger(options.deadlineMs ?? 30000),
      maxAttempts: positiveInteger(retry.maxAttempts ?? (options.retry ? 3 : 1)),
      initialDelayMs: positiveInteger(retry.initialDelayMs ?? 250, 0),
      maxDelayMs: positiveInteger(retry.maxDelayMs ?? 2000, 0),
      multiplier,
    };
  } catch (error) {
    if (error instanceof SpringCloudConfigError) throw error;
    throw new SpringCloudConfigError('options');
  }
}

export type NormalizedOptions = ReturnType<typeof normalizeOptions>;
