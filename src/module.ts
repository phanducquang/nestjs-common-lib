import { DynamicModule, Global, Module, Provider } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AOP_LOG_OPTIONS, AopLogAsyncOptions, AopLogOptions, normalizeOptions } from './options';
import { TraceContextService } from './context';
import { AopLogger } from './logger';
import { HttpLogLifecycle } from './http-lifecycle';
import { HttpLogInterceptor } from './interceptor';
const providers: Provider[] = [TraceContextService, AopLogger, HttpLogLifecycle, {provide: APP_INTERCEPTOR, useClass: HttpLogInterceptor}];
const exported = [TraceContextService, AopLogger, HttpLogLifecycle];
@Global()
@Module({})
export class AopLogModule {
  static forRoot(options: AopLogOptions): DynamicModule {
    return {module: AopLogModule, providers: [{provide: AOP_LOG_OPTIONS, useValue: normalizeOptions(options)}, ...providers], exports: exported};
  }
  static forRootAsync(options: AopLogAsyncOptions): DynamicModule {
    return {module: AopLogModule, imports: options.imports, providers: [{provide: AOP_LOG_OPTIONS, inject: options.inject ?? [], useFactory: async (...args: any[]) => normalizeOptions(await options.useFactory(...args))}, ...providers], exports: exported};
  }
}
