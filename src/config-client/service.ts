import type { ConfigValue } from './environment';
import { linkSnapshot, type SpringCloudConfigMetadata, type SpringCloudConfigSnapshot } from './snapshot';

export class SpringCloudConfigService implements SpringCloudConfigSnapshot {
  constructor(private readonly snapshot: SpringCloudConfigSnapshot) {
    // bindConfig() accepts the service wherever it accepts the snapshot.
    linkSnapshot(this, snapshot);
  }

  get(key: string): ConfigValue | undefined {
    return this.snapshot.get(key);
  }

  require(key: string): ConfigValue {
    return this.snapshot.require(key);
  }

  metadata(): SpringCloudConfigMetadata {
    return this.snapshot.metadata();
  }
}
