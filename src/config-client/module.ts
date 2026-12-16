import { Module, type DynamicModule, type FactoryProvider, type ModuleMetadata, type Provider } from '@nestjs/common';
import { loadSpringCloudConfig } from './client';
import { hasConfigImport, type SpringCloudConfigOptions } from './options';
import { SpringCloudConfigService } from './service';
import { createEnvView, type SpringCloudConfigSnapshot } from './snapshot';
import { createSpringCloudConfigSource, type SpringCloudConfigSource } from './source';

export interface SpringCloudConfigAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  inject?: FactoryProvider['inject'];
  /** Called only when SPRING_CONFIG_IMPORT is set; otherwise the service reads the environment. */
  useFactory: (...args: any[]) => SpringCloudConfigOptions | Promise<SpringCloudConfigOptions>;
}

/**
 * Every registration decides between Config Server and the environment when its
 * provider runs, after the application's modules, such as ConfigModule.forRoot()
 * loading a .env file, have been initialized.
 */
@Module({})
export class SpringCloudConfigModule {
  static forRoot(options: SpringCloudConfigOptions = {}): DynamicModule {
    return this.forSource(createSpringCloudConfigSource(options));
  }

  static forRootAsync(options: SpringCloudConfigAsyncOptions): DynamicModule {
    return this.register({
      provide: SpringCloudConfigService,
      inject: options.inject,
      useFactory: async (...args: any[]) => new SpringCloudConfigService(
        hasConfigImport() ? await loadSpringCloudConfig(await options.useFactory(...args)) : createEnvView(),
      ),
    }, options.imports);
  }

  /** Shares the snapshot of a source with registerAs() factories built from the same source. */
  static forSource(source: SpringCloudConfigSource): DynamicModule {
    return this.register({
      provide: SpringCloudConfigService,
      useFactory: async () => new SpringCloudConfigService(await source.load()),
    });
  }

  static forSnapshot(snapshot: SpringCloudConfigSnapshot): DynamicModule {
    return this.register({ provide: SpringCloudConfigService, useValue: new SpringCloudConfigService(snapshot) });
  }

  private static register(provider: Provider, imports?: ModuleMetadata['imports']): DynamicModule {
    return { module: SpringCloudConfigModule, imports, providers: [provider], exports: [SpringCloudConfigService] };
  }
}
