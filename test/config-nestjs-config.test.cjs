require('reflect-metadata');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { ConfigModule, ConfigService, registerAs } = require('@nestjs/config');
const {
  AppLogger, LoggingModule, SpringCloudConfigModule, SpringCloudConfigService, cfg, createSpringCloudConfigSource,
} = require('../dist');

const SPRING_KEYS = ['SPRING_CONFIG_IMPORT', 'SPRING_APPLICATION_NAME', 'SPRING_CLOUD_CONFIG_URI', 'DATABASE_HOST', 'DATABASE_MAX_SIZE'];

function isolateEnv(t) {
  const saved = Object.fromEntries(SPRING_KEYS.map(key => [key, process.env[key]]));
  for (const key of SPRING_KEYS) delete process.env[key];
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

async function serve(t, sources) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (sources === 'down') { res.statusCode = 503; res.end(); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ name: 'fin-knowledge', profiles: ['default'], propertySources: [{ name: 'app.yml', source: sources }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return { uri: 'http://127.0.0.1:' + server.address().port + '/config', requests };
}

function envFile(t, lines) {
  const dir = mkdtempSync(join(tmpdir(), 'nest-config-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, '.env');
  writeFileSync(path, lines.join('\n') + '\n');
  return path;
}

async function start(imports, providers = []) {
  class App {}
  Module({ imports, providers })(App);
  return NestFactory.createApplicationContext(App, { logger: false, abortOnError: false });
}

const databaseSchema = cfg.object({
  host: cfg.string(),
  port: cfg.integer({ default: 5432 }),
  maxSize: cfg.integer({ default: 10 }),
  ssl: cfg.boolean({ default: false }),
});

test('registerAs() namespaces from one source feed ConfigService, injected keys, asProvider() and the DI service', async t => {
  isolateEnv(t);
  process.env.SPRING_CONFIG_IMPORT = 'configserver:';
  const server = await serve(t, {
    'database.host': 'db.prod', 'database.max-size': '20', 'database.ssl': 'on',
    'cache.ttl': 30, 'observability.service-name': 'fin-knowledge',
  });
  const spring = createSpringCloudConfigSource({ name: 'fin-knowledge', uris: server.uri, requiredKeys: ['database.host'] });
  const databaseConfig = registerAs('database', spring.bind('database', databaseSchema));
  const cacheConfig = registerAs('cache', spring.namespace('cache'));
  const loggingConfig = registerAs('logging', spring.map(config => ({
    serviceName: String(config.require('observability.service-name')), format: 'json', destination,
  })));
  const records = [];
  const destination = { write(line) { records.push(JSON.parse(line)); } };

  const app = await start([
    ConfigModule.forRoot({ isGlobal: true, load: [databaseConfig, cacheConfig] }),
    SpringCloudConfigModule.forSource(spring),
    LoggingModule.forRootAsync(loggingConfig.asProvider()),
  ], [{ provide: 'database', inject: [databaseConfig.KEY], useFactory: database => database }]);
  try {
    const config = app.get(ConfigService);
    assert.equal(config.get('database.host'), 'db.prod');
    assert.equal(config.get('database.maxSize'), 20);
    assert.equal(config.get('database.ssl'), true);
    assert.equal(config.get('database.port'), 5432);
    assert.equal(config.get('cache.ttl'), 30);
    assert.deepEqual(app.get('database'), { host: 'db.prod', port: 5432, maxSize: 20, ssl: true });
    assert.ok(Object.isFrozen(app.get('database')));
    assert.equal(app.get(SpringCloudConfigService).get('database.max-size'), '20');
    app.get(AppLogger).info('started');
    assert.equal(records[0].service, 'fin-knowledge');
  } finally {
    await app.close();
  }
  assert.equal(server.requests.length, 1);
});

test('forFeature() namespaces in two feature modules share one load', async t => {
  isolateEnv(t);
  process.env.SPRING_CONFIG_IMPORT = 'configserver:';
  const server = await serve(t, { 'database.host': 'db.prod', 'cache.ttl': 30 });
  const spring = createSpringCloudConfigSource({ name: 'fin-knowledge', uris: server.uri });
  const databaseConfig = registerAs('database', spring.bind('database', databaseSchema));
  const cacheConfig = registerAs('cache', spring.namespace('cache'));
  class DatabaseFeature {}
  Module({ imports: [ConfigModule.forFeature(databaseConfig)], providers: [{
    provide: 'host', inject: [databaseConfig.KEY], useFactory: database => database.host,
  }], exports: ['host'] })(DatabaseFeature);
  class CacheFeature {}
  Module({ imports: [ConfigModule.forFeature(cacheConfig)], providers: [{
    provide: 'ttl', inject: [cacheConfig.KEY], useFactory: cache => cache.ttl,
  }], exports: ['ttl'] })(CacheFeature);
  const app = await start([ConfigModule.forRoot(), DatabaseFeature, CacheFeature]);
  try {
    assert.equal(app.get('host'), 'db.prod');
    assert.equal(app.get('ttl'), 30);
  } finally {
    await app.close();
  }
  assert.equal(server.requests.length, 1);
});

test('required and typed failures stop bootstrap, and optional mode binds local defaults', async t => {
  isolateEnv(t);
  process.env.SPRING_CONFIG_IMPORT = 'configserver:';
  const down = await serve(t, 'down');
  const required = createSpringCloudConfigSource({ name: 'fin-knowledge', uris: down.uri });
  await assert.rejects(start([ConfigModule.forRoot({ load: [registerAs('database', required.bind('database', databaseSchema))] })]),
    error => error.code === 'unavailable');

  const wrongType = await serve(t, { 'database.host': 'db', 'database.port': 'not-a-port' });
  const typed = createSpringCloudConfigSource({ name: 'fin-knowledge', uris: wrongType.uri });
  await assert.rejects(start([ConfigModule.forRoot({ load: [registerAs('database', typed.bind('database', databaseSchema))] })]),
    error => error.code === 'validation' && error.reason === 'bind-type' && error.key === 'database.port');

  const optional = createSpringCloudConfigSource({
    name: 'fin-knowledge', uris: down.uri, optional: true, defaults: { 'database.host': '127.0.0.1' },
  });
  const app = await start([ConfigModule.forRoot({ load: [registerAs('database', optional.bind('database', databaseSchema))] })]);
  try {
    assert.equal(app.get(ConfigService).get('database.host'), '127.0.0.1');
  } finally {
    await app.close();
  }
});

test('SPRING_CONFIG_IMPORT from a .env file enables Config Server for every registration and import order', async t => {
  isolateEnv(t);
  const server = await serve(t, { 'app.name': 'remote' });
  const path = envFile(t, ['SPRING_CONFIG_IMPORT=configserver:', 'SPRING_APPLICATION_NAME=fin-knowledge',
    'SPRING_CLOUD_CONFIG_URI=' + server.uri]);
  const registrations = {
    forSource: () => SpringCloudConfigModule.forSource(createSpringCloudConfigSource()),
    forRoot: () => SpringCloudConfigModule.forRoot(),
    forRootAsync: () => SpringCloudConfigModule.forRootAsync({ useFactory: () => ({}) }),
  };
  const orders = {
    'ConfigModule first': spring => [ConfigModule.forRoot({ envFilePath: path }), spring],
    'ConfigModule first with validate': spring => [ConfigModule.forRoot({ envFilePath: path, validate: env => env }), spring],
    'Spring module first': spring => [spring, ConfigModule.forRoot({ envFilePath: path })],
  };
  for (const [registration, create] of Object.entries(registrations)) {
    for (const [order, imports] of Object.entries(orders)) {
      for (const key of SPRING_KEYS) delete process.env[key];
      const before = server.requests.length;
      const app = await start(imports(create()));
      try {
        const config = app.get(SpringCloudConfigService);
        assert.equal(config.metadata().status, 'remote', registration + ', ' + order);
        assert.equal(config.require('app.name'), 'remote');
      } finally {
        await app.close();
      }
      assert.equal(server.requests.length, before + 1);
    }
  }
});

test('without SPRING_CONFIG_IMPORT, namespaces read .env under Spring names and forRootAsync skips its factory', async t => {
  isolateEnv(t);
  const server = await serve(t, { 'database.host': 'remote' });
  const path = envFile(t, ['DATABASE_HOST=127.0.0.1', 'DATABASE_MAX_SIZE=5', 'SPRING_CLOUD_CONFIG_URI=' + server.uri]);
  const spring = createSpringCloudConfigSource(() => assert.fail('options were read without Config Server'));
  const databaseConfig = registerAs('database', spring.bind('database', databaseSchema));
  const dependency = Symbol('dependency');
  let created = 0;
  class Dependencies {}
  Module({ providers: [{ provide: dependency, useFactory: () => ++created }], exports: [dependency] })(Dependencies);
  const app = await start([
    SpringCloudConfigModule.forRootAsync({
      imports: [Dependencies], inject: [dependency], useFactory: () => assert.fail('factory was called without Config Server'),
    }),
    ConfigModule.forRoot({ envFilePath: path, load: [databaseConfig] }),
  ]);
  try {
    assert.equal(app.get(ConfigService).get('database.host'), '127.0.0.1');
    assert.equal(app.get(ConfigService).get('database.maxSize'), 5);
    assert.equal(app.get(SpringCloudConfigService).get('database.host'), '127.0.0.1');
    assert.equal(app.get(SpringCloudConfigService).metadata().status, 'disabled');
  } finally {
    await app.close();
  }
  assert.equal(created, 1);
  assert.equal(server.requests.length, 0);
});
