import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import { ACCESS_STATS_OPTIONS, normalizeOptions, type AccessStatsAsyncOptions, type AccessStatsOptions } from './options';
import { AccessStatsRecorder } from './recorder';

/** Sends one event per finished HTTP request to an OpenTelemetry Collector. Requires LoggingModule. */
@Module({})
export class AccessStatsModule {
  static forRoot(options: AccessStatsOptions): DynamicModule {
    return this.register({ provide: ACCESS_STATS_OPTIONS, useValue: normalizeOptions(options) });
  }

  static forRootAsync(options: AccessStatsAsyncOptions): DynamicModule {
    return this.register({
      provide: ACCESS_STATS_OPTIONS,
      inject: options.inject,
      useFactory: async (...args: any[]) => normalizeOptions(await options.useFactory(...args)),
    }, options.imports);
  }

  private static register(options: Provider, imports?: DynamicModule['imports']): DynamicModule {
    return { module: AccessStatsModule, imports, providers: [options, AccessStatsRecorder] };
  }
}
