import { Module, type DynamicModule, type FactoryProvider, type ModuleMetadata, type Provider } from '@nestjs/common';
import { loadSpringCloudConfig } from './client';
import { hasConfigImport, type SpringCloudConfigOptions } from './options';
import { SpringCloudConfigService } from './service';
import { createEnvView, type SpringCloudConfigSnapshot } from './snapshot';

export interface SpringCloudConfigAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  inject?: FactoryProvider['inject'];
  useFactory: (...args: any[]) => SpringCloudConfigOptions | Promise<SpringCloudConfigOptions>;
}

@Module({})
export class SpringCloudConfigModule {
  static forRoot(options: SpringCloudConfigOptions = {}): DynamicModule {
    return this.forRootAsync({ useFactory: () => options });
  }

  static forRootAsync(options: SpringCloudConfigAsyncOptions): DynamicModule {
    if (!hasConfigImport()) return this.forSnapshot(createEnvView());

    return this.register({
      provide: SpringCloudConfigService,
      inject: options.inject,
      useFactory: async (...args: any[]) => new SpringCloudConfigService(
        await loadSpringCloudConfig(hasConfigImport() ? await options.useFactory(...args) : undefined),
      ),
    }, options.imports);
  }

  static forSnapshot(snapshot: SpringCloudConfigSnapshot): DynamicModule {
    return this.register({ provide: SpringCloudConfigService, useValue: new SpringCloudConfigService(snapshot) });
  }

  private static register(provider: Provider, imports?: ModuleMetadata['imports']): DynamicModule {
    return { module: SpringCloudConfigModule, imports, providers: [provider], exports: [SpringCloudConfigService] };
  }
}
