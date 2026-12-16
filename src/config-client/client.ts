import { setTimeout as sleep } from 'node:timers/promises';
import { SpringCloudConfigError, parseEnvironment, type ConfigEnvironment } from './environment';
import { hasConfigImport, normalizeOptions, parseList, validSegment, type NormalizedOptions, type SpringCloudConfigOptions } from './options';
import { createEnvView, createSnapshot, phaseSources, type SpringCloudConfigSnapshot } from './snapshot';

const DEFAULT_PROFILES = ['default'];

function requestUrl(uri: URL, name: string, profiles: readonly string[], label?: string): URL {
  const url = new URL(uri);
  const segments = [name.split(',').map(encodeURIComponent).join(','), profiles.map(encodeURIComponent).join(',')];
  if (label) segments.push(encodeURIComponent(label.replaceAll('/', '(_)')));
  url.pathname = url.pathname.replace(/\/+$/, '') + '/' + segments.join('/');
  return url;
}

function transportError(error: unknown): SpringCloudConfigError {
  if (error instanceof SpringCloudConfigError) return error;
  if (error instanceof SyntaxError) return new SpringCloudConfigError('response', undefined, { reason: 'invalid-json' });
  const cause = error instanceof Error ? error.cause : undefined;
  const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
  if (/^(ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|INVALID_CA)/.test(code)) {
    return new SpringCloudConfigError('tls');
  }
  return new SpringCloudConfigError('unavailable');
}

function classifyHttp(status: number): SpringCloudConfigError {
  if (status === 404) return new SpringCloudConfigError('not-found', status);
  if (status === 429 || status >= 500) return new SpringCloudConfigError('unavailable', status);
  return new SpringCloudConfigError('http', status);
}

function isTransient(error: SpringCloudConfigError): boolean {
  return error.code === 'unavailable' || error.code === 'timeout';
}

class ConfigLoader {
  private readonly started = performance.now();
  private readonly deadline = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly signal: AbortSignal;

  constructor(private readonly options: NormalizedOptions, private readonly name: string) {
    this.timer = setTimeout(() => this.deadline.abort(), options.deadlineMs);
    this.signal = options.signal ? AbortSignal.any([this.deadline.signal, options.signal]) : this.deadline.signal;
  }

  async load(): Promise<SpringCloudConfigSnapshot> {
    const { options } = this;
    try {
      let missing: SpringCloudConfigError | undefined;
      for (const label of options.labels.length ? options.labels : [undefined]) {
        try {
          return await this.loadLabel(label);
        } catch (error) {
          if (!(error instanceof SpringCloudConfigError) || error.code !== 'not-found') throw error;
          missing = error;
        }
      }
      throw missing ?? new SpringCloudConfigError('not-found');
    } catch (error) {
      // A mixed-revision failure outlives the deadline; only the caller's own abort replaces it.
      const mismatch = error instanceof SpringCloudConfigError && error.reason === 'version-mismatch' && !options.signal?.aborted;
      const failure = mismatch ? error : this.cancellation() ?? transportError(error);
      if (!options.optional || (!isTransient(failure) && failure.code !== 'not-found')) throw failure;
      return createSnapshot(options, {
        status: 'local-only', name: this.name,
        profiles: options.profiles.length ? options.profiles : DEFAULT_PROFILES,
      });
    } finally {
      clearTimeout(this.timer);
    }
  }

  /**
   * Loads the default phase, then the active profiles. A pair from two revisions,
   * such as during a commit to the config repository, is reloaded within the retry budget.
   */
  private async loadLabel(label: string | undefined): Promise<SpringCloudConfigSnapshot> {
    const { options } = this;
    let delay = Math.min(options.initialDelayMs, options.maxDelayMs);
    let mismatch: SpringCloudConfigError | undefined;
    for (let attempt = 1; ; attempt++) {
      try {
        const base = await this.fetchPhase(DEFAULT_PROFILES, label);
        const profiles = options.profiles.length ? options.profiles : this.remoteProfiles(base);
        if (!profiles.length || (profiles.length === 1 && profiles[0] === 'default')) {
          return this.snapshot(DEFAULT_PROFILES, label, base);
        }
        const active = await this.fetchPhase(profiles, label);
        if (!active.version || !base.version || active.version === base.version) {
          return this.snapshot(profiles, label, active, base);
        }
        mismatch = new SpringCloudConfigError('response', undefined, { reason: 'version-mismatch' });
        this.report(mismatch, profiles, label);
        if (attempt >= options.maxAttempts) throw mismatch;
        await this.pause(delay);
        delay = Math.min(delay * options.multiplier, options.maxDelayMs);
      } catch (error) {
        // Running out of time while revisions keep changing is still a mixed-revision failure,
        // which optional mode must not turn into a local-only fallback.
        if (mismatch && error instanceof SpringCloudConfigError && error.code === 'timeout') throw mismatch;
        throw error;
      }
    }
  }

  private async pause(delay: number): Promise<void> {
    await sleep(delay, undefined, { signal: this.signal }).catch(() => {
      throw this.cancellation() ?? new SpringCloudConfigError('aborted');
    });
  }

  private snapshot(
    profiles: string[], label: string | undefined, active: ConfigEnvironment, base?: ConfigEnvironment,
  ): SpringCloudConfigSnapshot {
    const cancellation = this.cancellation();
    if (cancellation) throw cancellation;
    return createSnapshot(this.options, {
      status: 'remote', name: this.name, profiles, label: active.label ?? label,
      version: active.version, state: active.state,
    }, base ? phaseSources(active.propertySources, base.propertySources) : active.propertySources);
  }

  private remoteProfiles(environment: ConfigEnvironment): string[] {
    for (const { source } of environment.propertySources) {
      // Spring's file backends can flatten a YAML list into indexed property names.
      const indexed = Object.keys(source)
        .map(key => ({ key, match: /^spring\.profiles\.active\[(\d+)\]$/.exec(key) }))
        .filter(entry => entry.match !== null);
      if (source['spring.profiles.active'] == null && indexed.length === 0) continue;
      const property = source['spring.profiles.active'] ?? indexed
        .sort((a, b) => Number(a.match?.[1]) - Number(b.match?.[1])).map(entry => source[entry.key]);
      if (typeof property !== 'string' && (!Array.isArray(property) || !property.every(value => typeof value === 'string'))) {
        throw new SpringCloudConfigError('response', undefined, { reason: 'invalid-active-profiles' });
      }
      const profiles = parseList(property);
      if (profiles.some(profile => !validSegment(profile) || profile.includes('/'))) {
        throw new SpringCloudConfigError('response', undefined, { reason: 'invalid-active-profiles' });
      }
      return profiles;
    }
    return [];
  }

  private cancellation(): SpringCloudConfigError | undefined {
    if (this.options.signal?.aborted) return new SpringCloudConfigError('aborted');
    if (this.deadline.signal.aborted || performance.now() - this.started >= this.options.deadlineMs) {
      return new SpringCloudConfigError('timeout');
    }
  }

  private async fetchPhase(profiles: string[], label?: string): Promise<ConfigEnvironment> {
    const { options } = this;
    let delay = Math.min(options.initialDelayMs, options.maxDelayMs);
    for (let attempt = 1; ; attempt++) {
      let transient: SpringCloudConfigError | undefined;
      for (const uri of options.uris) {
        const cancellation = this.cancellation();
        if (cancellation) throw cancellation;
        try {
          return await this.fetchEnvironment(uri, profiles, label);
        } catch (error) {
          const failure = this.cancellation() ?? transportError(error);
          this.report(failure, profiles, label);
          if (this.cancellation() || (!isTransient(failure) && failure.code !== 'not-found')) throw failure;
          if (isTransient(failure)) transient = failure;
        }
      }
      if (!transient) throw new SpringCloudConfigError('not-found', 404);
      if (attempt >= options.maxAttempts) throw transient;
      await this.pause(delay);
      delay = Math.min(delay * options.multiplier, options.maxDelayMs);
    }
  }

  private async fetchEnvironment(uri: URL, profiles: string[], label?: string): Promise<ConfigEnvironment> {
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(), this.options.timeoutMs);
    try {
      const response = await fetch(requestUrl(uri, this.name, profiles, label), {
        headers: this.options.headers,
        redirect: 'manual',
        signal: AbortSignal.any([this.signal, request.signal]),
      });
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        throw classifyHttp(response.status);
      }
      return parseEnvironment(await response.json());
    } catch (error) {
      throw this.cancellation() ?? (request.signal.aborted ? new SpringCloudConfigError('timeout') : transportError(error));
    } finally {
      clearTimeout(timer);
    }
  }

  private report(failure: SpringCloudConfigError, profiles: string[], label?: string): void {
    try {
      const result = this.options.onDiagnostic?.({
        code: failure.code, status: failure.status, name: this.name, profiles: [...profiles], label,
        ...(failure.reason !== undefined && { reason: failure.reason }),
        elapsedMs: Math.round(performance.now() - this.started),
      });
      void Promise.resolve(result).catch(() => {});
    } catch {
      // Diagnostics must not affect startup.
    }
  }
}

export async function loadSpringCloudConfig(input: SpringCloudConfigOptions = {}): Promise<SpringCloudConfigSnapshot> {
  if (!hasConfigImport()) return createEnvView();
  const options = normalizeOptions(input);
  if (options.signal?.aborted) throw new SpringCloudConfigError('aborted');
  if (!options.enabled) {
    return createSnapshot(options, {
      status: 'disabled', name: options.name,
      profiles: options.profiles.length ? options.profiles : DEFAULT_PROFILES,
    });
  }
  if (!options.name) throw new SpringCloudConfigError('options', undefined, { reason: 'missing-name' });
  return new ConfigLoader(options, options.name).load();
}
