export type ConfigValue = string | number | boolean | null
  | readonly ConfigValue[] | { readonly [key: string]: ConfigValue };

export type ConfigProperties = Readonly<Record<string, ConfigValue>>;

export type ConfigErrorCode = 'options' | 'timeout' | 'unavailable' | 'not-found'
  | 'http' | 'tls' | 'response' | 'aborted' | 'missing-key' | 'placeholder' | 'validation';

export class SpringCloudConfigError extends Error {
  constructor(public readonly code: ConfigErrorCode, public readonly status?: number) {
    super('Spring Cloud Config: ' + code + (status === undefined ? '' : ' (HTTP ' + status + ')'));
    this.name = 'SpringCloudConfigError';
  }
}

export interface ConfigEnvironment {
  readonly name: string;
  readonly profiles: readonly string[];
  readonly label?: string | null;
  readonly version?: string | null;
  readonly state?: string | null;
  readonly propertySources: readonly { name: string; source: ConfigProperties }[];
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSource(value: unknown): boolean {
  return isObject(value) && typeof value.name === 'string' && isObject(value.source);
}

export function parseEnvironment(value: unknown): ConfigEnvironment {
  if (!isObject(value) || typeof value.name !== 'string'
    || !Array.isArray(value.profiles) || !value.profiles.every(profile => typeof profile === 'string')
    || !Array.isArray(value.propertySources) || !value.propertySources.every(isSource)
    || !['label', 'version', 'state'].every(key => value[key] == null || typeof value[key] === 'string')) {
    throw new SpringCloudConfigError('response');
  }
  return value as unknown as ConfigEnvironment;
}
