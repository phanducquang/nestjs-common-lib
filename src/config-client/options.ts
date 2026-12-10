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
  readonly reason?: string;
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

function fail(reason: string): never {
  throw new SpringCloudConfigError('options', undefined, { reason });
}

export function parseList(value: StringList | undefined, reason = 'invalid-list'): string[] {
  const entries = typeof value === 'string' ? value.split(',') : value ?? [];
  if (!Array.isArray(entries) || !entries.every(entry => typeof entry === 'string')) fail(reason);
  return [...new Set(entries.map(entry => entry.trim()).filter(Boolean))];
}

export function validSegment(segment: string): boolean {
  return Boolean(segment) && segment !== '.' && segment !== '..' && !/[\p{Cc}\p{Cs}\\,]/u.test(segment);
}

function parseUri(value: string): URL {
  if (!/^https?:\/\//i.test(value) || /[\s\\?#]/u.test(value)) fail('invalid-uri');
  let uri: URL;
  try { uri = new URL(value); } catch { return fail('invalid-uri'); }
  if (uri.username || uri.password || /^https?:\/\/[^/]*@/i.test(value)) fail('uri-credentials');
  return uri;
}

function positiveInteger(value: number, reason: string, minimum = 1): number {
  if (!Number.isInteger(value) || value < minimum || value > 2_147_483_647) fail(reason);
  return value;
}

export function normalizeOptions(options: SpringCloudConfigOptions, env = process.env) {
  try {
    const enabledEnv = env.SPRING_CLOUD_CONFIG_ENABLED?.trim().toLowerCase();
    if (options.enabled === undefined && enabledEnv !== undefined && !['true', 'false'].includes(enabledEnv)) {
      fail('invalid-enabled');
    }
    const enabled = options.enabled ?? (enabledEnv !== 'false');
    const names = (options.name ?? env.SPRING_CLOUD_CONFIG_NAME ?? env.SPRING_APPLICATION_NAME)
      ?.split(',').map(name => name.trim()) ?? [];
    const name = names.length ? names.join(',') : undefined;
    const profiles = parseList(options.profiles ?? env.SPRING_CLOUD_CONFIG_PROFILE ?? env.SPRING_PROFILES_ACTIVE, 'invalid-profile');
    const labels = parseList(options.labels ?? env.SPRING_CLOUD_CONFIG_LABEL, 'invalid-label');
    if (enabled && !name) fail('missing-name');
    if (name && names.some(part => !validSegment(part) || part.includes('/'))) fail('invalid-name');
    if (profiles.some(profile => !validSegment(profile) || profile.includes('/'))) fail('invalid-profile');
    if (labels.some(label => !validSegment(label))) fail('invalid-label');

    const importValue = env.SPRING_CONFIG_IMPORT?.trim();
    const prefix = /^(optional:)?configserver:/;
    if (importValue && (!prefix.test(importValue) || importValue.includes(','))) fail('invalid-import');
    const optional = options.optional ?? Boolean(importValue?.startsWith('optional:'));
    const importUri = importValue?.replace(prefix, '');
    const uriValues = importUri ? [importUri] : parseList(options.uris ?? env.SPRING_CLOUD_CONFIG_URI, 'invalid-uri');
    const uris = (uriValues.length ? uriValues : ['http://localhost:8888']).map(parseUri);

    const headers = new Headers({ accept: 'application/json' });
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      // Header names are case-insensitive: "Accept" collides with the JSON accept header set here.
      if (headers.has(key)) fail('header-conflict');
      try { headers.set(key, value); } catch { fail('invalid-header'); }
    }
    const username = options.username ?? env.SPRING_CLOUD_CONFIG_USERNAME;
    const password = options.password ?? env.SPRING_CLOUD_CONFIG_PASSWORD;
    if (username !== undefined || password !== undefined) {
      if (headers.has('authorization')) fail('header-conflict');
      if (!username || username.includes(':') || password === undefined) fail('invalid-credentials');
      headers.set('authorization', 'Basic ' + Buffer.from(username + ':' + password).toString('base64'));
    }
    const token = env.SPRING_CLOUD_CONFIG_TOKEN;
    if (token) {
      if (headers.has('x-config-token')) fail('header-conflict');
      headers.set('x-config-token', token);
    }
    if (enabled && (headers.has('authorization') || headers.has('x-config-token'))
      && uris.some(uri => uri.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname))) {
      fail('insecure-transport');
    }

    const retry = typeof options.retry === 'object' ? options.retry : {};
    const multiplier = retry.multiplier ?? 2;
    if (!Number.isFinite(multiplier) || multiplier < 1) fail('invalid-retry');
    return {
      ...options, enabled, name, optional, profiles, labels, uris, headers,
      timeoutMs: positiveInteger(options.timeoutMs ?? 5000, 'invalid-timeout'),
      deadlineMs: positiveInteger(options.deadlineMs ?? 30000, 'invalid-deadline'),
      maxAttempts: positiveInteger(retry.maxAttempts ?? (options.retry ? 3 : 1), 'invalid-retry'),
      initialDelayMs: positiveInteger(retry.initialDelayMs ?? 250, 'invalid-retry', 0),
      maxDelayMs: positiveInteger(retry.maxDelayMs ?? 2000, 'invalid-retry', 0),
      multiplier,
    };
  } catch (error) {
    if (error instanceof SpringCloudConfigError) throw error;
    throw new SpringCloudConfigError('options', undefined, { reason: 'invalid-options' });
  }
}

export type NormalizedOptions = ReturnType<typeof normalizeOptions>;
