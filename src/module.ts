import { DynamicModule, Global, Module, Provider } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { LOGGING_OPTIONS, LoggingAsyncOptions, LoggingOptions, normalizeOptions } from './options';
import { TraceContextService } from './context';
import { AppLogger } from './logger';
import { NestLoggerAdapter } from './nest-logger.adapter';
import { HttpLogLifecycle } from './http-lifecycle';
import { HttpLogInterceptor } from './interceptor';
const providers: Provider[] = [TraceContextService, AppLogger, NestLoggerAdapter, HttpLogLifecycle, {provide: APP_INTERCEPTOR, useClass: HttpLogInterceptor}];
const exported = [TraceContextService, AppLogger, NestLoggerAdapter, HttpLogLifecycle];
@Global()
@Module({})
export class LoggingModule {
  static forRoot(options: LoggingOptions): DynamicModule {
    return {module: LoggingModule, providers: [{provide: LOGGING_OPTIONS, useValue: normalizeOptions(options)}, ...providers], exports: exported};
  }
  static forRootAsync(options: LoggingAsyncOptions): DynamicModule {
    return {module: LoggingModule, imports: options.imports, providers: [{provide: LOGGING_OPTIONS, inject: options.inject ?? [], useFactory: async (...args: any[]) => normalizeOptions(await options.useFactory(...args))}, ...providers], exports: exported};
  }
}
