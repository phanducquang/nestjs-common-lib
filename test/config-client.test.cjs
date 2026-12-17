require('reflect-metadata');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const {
  LoggingModule, AppLogger, SpringCloudConfigModule, SpringCloudConfigService, loadSpringCloudConfig,
} = require('../dist');
const { normalizeOptions } = require('../dist/config-client/options');

process.env.SPRING_CONFIG_IMPORT = 'configserver:';

// Config Server names sources after their files; unique names keep both profile phases apart
// unless a test sends the same name on purpose.
let sourceCount = 0;
function reply(res, sources = [], metadata = {}) {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({
    name: 'fin-knowledge', profiles: ['default'], version: 'abc123',
    propertySources: sources.map(source => ({ name: 'source-' + ++sourceCount, source })),
    ...metadata,
  }));
}

async function serve(t, handler) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    handler(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return { uri: 'http://127.0.0.1:' + server.address().port + '/config', requests };
}

const optionsFor = (server, options = {}) => ({ name: 'fin-knowledge', uris: server.uri, ...options });
const hasCode = (code, status) => error => error.code === code && (status === undefined || error.status === status);

test('normalizes bootstrap aliases and rejects unsupported imports, URIs and credentials', () => {
  const normalized = normalizeOptions(
    { name: 'nest', profiles: ['prod', 'prod', 'postgres'], uris: 'https://ignored.test', optional: false },
    { SPRING_APPLICATION_NAME: 'java', SPRING_CONFIG_IMPORT: 'optional:configserver:https://selected.test/config' },
  );
  assert.equal(normalized.name, 'nest');
  assert.deepEqual(normalized.profiles, ['prod', 'postgres']);
  assert.equal(normalized.uris[0].href, 'https://selected.test/config');
  assert.equal(normalized.optional, false);
  assert.equal(normalizeOptions({}, { SPRING_CLOUD_CONFIG_ENABLED: 'false' }).enabled, false);
  assert.equal(normalizeOptions({ name: 'nest' }, {}).uris[0].href, 'http://localhost:8888/');
  const namesFromEnv = {
    SPRING_CLOUD_CONFIG_NAME: 'fin-knowledge, shared-db',
    SPRING_APPLICATION_NAME: 'local-service',
  };
  assert.equal(normalizeOptions({}, namesFromEnv).name, 'fin-knowledge,shared-db');
  assert.equal(normalizeOptions({ name: 'explicit' }, namesFromEnv).name, 'explicit');
  assert.equal(normalizeOptions({}, { SPRING_APPLICATION_NAME: 'local-service' }).name, 'local-service');
  for (const importValue of [
    'file:test', 'configserver:https://a.test?fail-fast=true', 'configserver:https://a.test,configserver:https://b.test',
  ]) {
    assert.throws(() => normalizeOptions({ name: 'nest' }, { SPRING_CONFIG_IMPORT: importValue }), hasCode('options'));
  }
  for (const options of [
    { uris: 'https://a:pass@b.test' },
    { labels: '..' }, { profiles: 'dev/remote' }, { timeoutMs: 0 }, { retry: { maxAttempts: 0 } },
    { username: 'user' }, { headers: { accept: 'text/plain' } },
    { uris: 'http://example.test', headers: { authorization: 'Bearer token' } },
    { name: 'valid,../invalid' }, { name: 'valid,,other' }, { name: 'valid,..' },
  ]) {
    assert.throws(() => normalizeOptions({ name: 'nest', ...options }, {}), hasCode('options'));
  }
});

test('uses all configured names in one server request per profile phase', async t => {
  const server = await serve(t, (_req, res) => reply(res, [{ 'pool.size': 12 }, { 'pool.size': 8 }]));
  const previous = process.env.SPRING_CLOUD_CONFIG_NAME;
  t.after(() => {
    if (previous === undefined) delete process.env.SPRING_CLOUD_CONFIG_NAME;
    else process.env.SPRING_CLOUD_CONFIG_NAME = previous;
  });
  process.env.SPRING_CLOUD_CONFIG_NAME = 'fin-knowledge, shared-db';
  const snapshot = await loadSpringCloudConfig({ uris: server.uri, profiles: 'prod', labels: 'main' });
  assert.deepEqual(server.requests.map(request => request.url), [
    '/config/fin-knowledge,shared-db/default/main',
    '/config/fin-knowledge,shared-db/prod/main',
  ]);
  assert.equal(snapshot.metadata().name, 'fin-knowledge,shared-db');
  assert.equal(snapshot.require('pool.size'), 12);
});

test('without SPRING_CONFIG_IMPORT, the loader and Nest module use only env and issue no requests', async t => {
  const server = await serve(t, (_req, res) => reply(res, [{ origin: 'remote' }]));
  const previous = { ...process.env };
  try {
    process.env.SPRING_CLOUD_CONFIG_URI = server.uri;
    process.env.SPRING_APPLICATION_NAME = 'fin-knowledge';
    process.env.SPRING_CLOUD_CONFIG_ENABLED = 'true';
    process.env.CLIENT_ENV_FIXTURE = '${raw}';
    delete process.env.SPRING_CONFIG_IMPORT;
    const snapshot = await loadSpringCloudConfig(optionsFor(server, {
      defaults: { 'only.default': 1 }, requiredKeys: ['origin'],
      validate() { assert.fail('remote validation was invoked'); },
    }));
    assert.equal(snapshot.metadata().status, 'disabled');
    assert.equal(snapshot.require('CLIENT_ENV_FIXTURE'), '${raw}');
    assert.equal(snapshot.get('only.default'), undefined);
    assert.equal(snapshot.get('origin'), undefined);
    process.env.CLIENT_ENV_FIXTURE = 'changed-after-creation';
    assert.equal(snapshot.get('CLIENT_ENV_FIXTURE'), 'changed-after-creation');

    process.env.SPRING_CONFIG_IMPORT = '  ';
    const records = [];
    const destination = {
      write(line) { records.push(JSON.parse(line)); },
    };
    const remote = SpringCloudConfigModule.forRootAsync({
      useFactory() { assert.fail('remote options factory was invoked'); },
    });
    class App {}
    Module({ imports: [remote, LoggingModule.forRootAsync({
      imports: [remote], inject: [SpringCloudConfigService],
      useFactory: config => ({ serviceName: config.require('CLIENT_ENV_FIXTURE'), format: 'json', destination }),
    })] })(App);
    const app = await NestFactory.createApplicationContext(App, { logger: false, abortOnError: false });
    try {
      assert.equal(app.get(SpringCloudConfigService).require('CLIENT_ENV_FIXTURE'), 'changed-after-creation');
      app.get(AppLogger).info('startup with env');
      assert.equal(records[0].service, 'changed-after-creation');
      assert.equal(records[0].msg, 'startup with env');
    } finally {
      await app.close();
    }
    assert.equal(server.requests.length, 0);
  } finally {
    for (const key of ['SPRING_CLOUD_CONFIG_URI', 'SPRING_APPLICATION_NAME', 'SPRING_CLOUD_CONFIG_ENABLED',
      'CLIENT_ENV_FIXTURE', 'SPRING_CONFIG_IMPORT']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test('preserves Spring source precedence, profiles and immutable typed values', async t => {
  const server = await serve(t, (req, res) => {
    if (req.url.includes('/default/')) {
      reply(res, [{
        'spring.profiles.active[1]': 'postgres', 'spring.profiles.active[0]': 'prod',
        'base.only': 2, 'pool.size': 1,
      }]);
    } else {
      reply(res, [
        { 'pool.size': 12, 'feature.enabled': false, empty: '', 'db.url': 'https://${DB_HOST}/${fixture.unset-path:api}', object: { flag: true } },
        { 'pool.size': 4, 'feature.enabled': true, 'pool.min': 0, 'hosts[0]': 'one', 'low': null },
        { 'low': 9, cyclic: '${cyclic}', expression: '${outer:${inner}}' },
      ], { label: 'feature/foo', state: 'loaded' });
    }
  });
  const snapshot = await loadSpringCloudConfig(optionsFor(server, {
    labels: ['feature/foo'],
    defaults: { 'base.only': 1 },
    overrides: { DB_HOST: 'localhost', 'pool.size': 20 },
    requiredKeys: ['pool.min', 'db.url'],
  }));
  assert.deepEqual(server.requests.map(item => item.url), [
    '/config/fin-knowledge/default/feature(_)foo', '/config/fin-knowledge/prod,postgres/feature(_)foo',
  ]);
  assert.equal(snapshot.get('pool.size'), 20);
  assert.equal(snapshot.require('feature.enabled'), false);
  assert.equal(snapshot.require('pool.min'), 0);
  assert.equal(snapshot.require('empty'), '');
  assert.equal(snapshot.require('base.only'), 2);
  assert.equal(snapshot.require('hosts[0]'), 'one');
  assert.equal(snapshot.require('db.url'), 'https://localhost/api');
  assert.equal(snapshot.require('low'), 9);
  assert.ok(Object.isFrozen(snapshot.require('object')));
  assert.ok(Object.isFrozen(snapshot.metadata().profiles));
  assert.throws(() => snapshot.get('cyclic'), hasCode('placeholder'));
  assert.throws(() => snapshot.get('expression'), hasCode('placeholder'));
  assert.throws(() => snapshot.require('missing'), hasCode('missing-key'));
  assert.deepEqual(snapshot.metadata(), {
    status: 'remote', name: 'fin-knowledge', profiles: ['prod', 'postgres'],
    label: 'feature/foo', version: 'abc123', state: 'loaded',
  });
});

test('env-only registration skips the remote options factory and only reads actual env keys', async t => {
  const previousImport = process.env.SPRING_CONFIG_IMPORT;
  const previousConstructor = process.env.constructor;
  t.after(() => {
    process.env.SPRING_CONFIG_IMPORT = previousImport;
    if (typeof previousConstructor === 'string') process.env.constructor = previousConstructor;
    else delete process.env.constructor;
  });

  const remoteToken = Symbol('remote dependency');
  let providerCalls = 0;
  class RemoteOptions {}
  Module({ providers: [{ provide: remoteToken, useFactory() { providerCalls++; } }], exports: [remoteToken] })(RemoteOptions);
  delete process.env.constructor;

  for (const importValue of [undefined, '  ']) {
    if (importValue === undefined) delete process.env.SPRING_CONFIG_IMPORT;
    else process.env.SPRING_CONFIG_IMPORT = importValue;
    // The provider decides when it runs, so Nest still creates the declared imports and dependencies.
    const module = SpringCloudConfigModule.forRootAsync({
      imports: [RemoteOptions],
      inject: [remoteToken],
      useFactory() { assert.fail('remote factory was invoked'); },
    });
    const app = await NestFactory.createApplicationContext(module, { logger: false, abortOnError: false });
    try {
      const config = app.get(SpringCloudConfigService);
      assert.equal(config.get('constructor'), undefined);
      assert.throws(() => config.require('constructor'), hasCode('missing-key'));
      process.env.constructor = '';
      assert.equal(config.require('constructor'), '');
      delete process.env.constructor;
    } finally {
      await app.close();
    }
  }
  assert.equal(providerCalls, 2);
});

test('rejects mixed revisions when both profile phases have versions', async t => {
  let activeVersion = 'revision-b';
  const server = await serve(t, (req, res) => {
    if (req.url.endsWith('/default')) reply(res, [{ base: 'a', selected: 'base' }], { version: 'revision-a' });
    else reply(res, [{ selected: 'active' }], { version: activeVersion });
  });
  const diagnostics = [];
  const options = optionsFor(server, { profiles: 'prod', optional: true, onDiagnostic: event => diagnostics.push(event) });
  await assert.rejects(loadSpringCloudConfig(options), hasCode('response'));
  assert.deepEqual(diagnostics.map(event => event.code), ['response']);

  for (const version of ['revision-a', undefined]) {
    activeVersion = version;
    const snapshot = await loadSpringCloudConfig(options);
    assert.equal(snapshot.require('base'), 'a');
    assert.equal(snapshot.require('selected'), 'active');
    assert.equal(snapshot.metadata().version, version);
  }
});

test('restarts both profile phases after a missing label and visits replicas in order', async t => {
  const down = await serve(t, (_req, res) => { res.statusCode = 404; res.end(); });
  const working = await serve(t, (req, res) => {
    if (req.url.endsWith('/prod/missing')) { res.statusCode = 404; res.end(); }
    else reply(res, [{ marker: req.url }]);
  });
  const config = await loadSpringCloudConfig(optionsFor(working, {
    uris: [down.uri, working.uri], labels: 'missing,main', profiles: 'prod',
  }));
  const paths = [
    '/config/fin-knowledge/default/missing', '/config/fin-knowledge/prod/missing',
    '/config/fin-knowledge/default/main', '/config/fin-knowledge/prod/main',
  ];
  assert.deepEqual(down.requests.map(item => item.url), paths);
  assert.deepEqual(working.requests.map(item => item.url), paths);
  assert.equal(config.require('marker'), paths.at(-1));
});

test('discarded partial responses, retry timing and optional local-only validation', async t => {
  const server = await serve(t, (req, res) => {
    if (req.url.endsWith('/default')) reply(res, [{ leaked: true, 'spring.profiles.active': 'remote' }]);
    else { res.statusCode = 503; res.end(); }
  });
  const options = optionsFor(server, {
    optional: true, profiles: 'prod', retry: { maxAttempts: 2, initialDelayMs: 1 },
    defaults: { 'app.port': 3000 }, requiredKeys: ['app.port'],
  });
  const config = await loadSpringCloudConfig(options);
  assert.equal(config.get('leaked'), undefined);
  assert.equal(config.require('app.port'), 3000);
  assert.equal(config.metadata().status, 'local-only');
  assert.deepEqual(server.requests.map(item => item.url), [
    '/config/fin-knowledge/default', '/config/fin-knowledge/prod', '/config/fin-knowledge/prod',
  ]);
  await assert.rejects(loadSpringCloudConfig({ ...options, optional: false }), hasCode('unavailable', 503));
  await assert.rejects(loadSpringCloudConfig({ ...options, requiredKeys: ['leaked'] }), hasCode('missing-key'));
});

test('does not hide wrong credentials, redirects or malformed payloads in optional mode', async t => {
  const secondary = await serve(t, (_req, res) => reply(res));
  const cases = [
    [401, 'http', 'sensitive-body'],
    [403, 'http', 'sensitive-body'],
    [302, 'http', 'sensitive-body'],
    [200, 'response', 'sensitive-body'],
    [200, 'response', JSON.stringify({ propertySources: [] })],
  ];
  for (const [status, code, body] of cases) {
    const errors = [];
    const main = await serve(t, (_req, res) => {
      res.statusCode = status;
      res.setHeader('location', secondary.uri);
      res.end(body);
    });
    await assert.rejects(loadSpringCloudConfig(optionsFor(main, {
      uris: [main.uri, secondary.uri], optional: true,
      username: 'example', password: 'secret-password', onDiagnostic: event => errors.push(event),
    })), error => hasCode(code)(error) && !String(error).includes('sensitive'));
    assert.equal(errors.length, 1);
    assert.doesNotMatch(JSON.stringify(errors), /secret-password|sensitive-body|authorization/i);
    assert.equal(main.requests[0].headers.authorization, 'Basic ' + Buffer.from('example:secret-password').toString('base64'));
  }
  assert.equal(secondary.requests.length, 0);
});

test('deadlines cover response streams and cancellation interrupts backoff', async t => {
  const stalled = await serve(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{');
  });
  await assert.rejects(loadSpringCloudConfig(optionsFor(stalled, { timeoutMs: 150 })), hasCode('timeout'));
  const started = performance.now();
  await assert.rejects(loadSpringCloudConfig(optionsFor(stalled, {
    timeoutMs: 30, deadlineMs: 180, retry: { maxAttempts: 4, initialDelayMs: 10000 },
  })), hasCode('timeout'));
  assert.ok(performance.now() - started < 3000);

  const down = await serve(t, (_req, res) => { res.statusCode = 503; res.end(); });
  const controller = new AbortController();
  await assert.rejects(loadSpringCloudConfig(optionsFor(down, {
    optional: true, retry: { initialDelayMs: 10000 }, signal: controller.signal,
    onDiagnostic: () => setImmediate(() => controller.abort(new Error('private reason'))),
  })), hasCode('aborted'));
  assert.equal(down.requests.length, 1);
});

test('diagnostic callback failures leave optional fallback intact', async t => {
  const server = await serve(t, (_req, res) => { res.statusCode = 503; res.end(); });
  let calls = 0;
  for (const callback of [
    () => { throw new Error('synchronous diagnostic'); },
    async () => {
      await new Promise(setImmediate);
      throw new Error('asynchronous diagnostic');
    },
  ]) {
    const snapshot = await loadSpringCloudConfig(optionsFor(server, {
      optional: true, defaults: { port: 3000 },
      onDiagnostic() { calls++; return callback(); },
    }));
    assert.equal(snapshot.metadata().status, 'local-only');
    assert.equal(snapshot.require('port'), 3000);
    await new Promise(setImmediate);
  }
  assert.equal(calls, 2);
});

test('empty response, disabled mode, and a validator that rejects configuration', async t => {
  const server = await serve(t, (_req, res) => reply(res));
  const config = await loadSpringCloudConfig(optionsFor(server));
  assert.equal(config.metadata().status, 'remote');
  assert.equal(config.get('name'), undefined);
  const local = await loadSpringCloudConfig(optionsFor(server, { enabled: false, defaults: { port: 3000 } }));
  assert.equal(local.metadata().status, 'disabled');
  assert.equal(local.require('port'), 3000);
  assert.equal(server.requests.length, 1);
  await assert.rejects(loadSpringCloudConfig({ enabled: false, validate() { throw new Error('private'); } }), hasCode('validation'));
  await assert.rejects(loadSpringCloudConfig({ enabled: false, async validate() { throw new Error('private'); } }), hasCode('validation'));
});

test('Nest async providers and logging share config, and an optional app listens with local settings', async t => {
  const server = await serve(t, (_req, res) => reply(res, [{ 'app.service': 'loaded-from-config', 'app.port': 0 }]));
  const unavailable = await serve(t, (_req, res) => { res.statusCode = 503; res.end(); });
  const localToken = Symbol('local bootstrap options');
  class Local {}
  Module({ providers: [{ provide: localToken, useValue: optionsFor(server) }], exports: [localToken] })(Local);
  const remote = SpringCloudConfigModule.forRootAsync({
    imports: [Local], inject: [localToken], useFactory: async options => options,
  });
  const records = [];
  const destination = {
    write(line) { records.push(JSON.parse(line)); },
  };
  class App {}
  Module({
    imports: [remote, LoggingModule.forRootAsync({
      imports: [remote], inject: [SpringCloudConfigService],
      useFactory: config => ({ serviceName: config.require('app.service'), format: 'json', destination }),
    })],
    providers: [{ provide: 'copy', inject: [SpringCloudConfigService], useFactory: config => config }],
  })(App);
  const first = await NestFactory.create(App, { logger: false, abortOnError: false });
  t.after(() => first.close());
  const config = first.get(SpringCloudConfigService);
  assert.equal(config, first.get('copy'));
  first.get(AppLogger).info('startup');
  assert.equal(records[0].service, 'loaded-from-config');
  assert.equal(records[0].msg, 'startup');
  assert.equal(server.requests.length, 1);

  class LocalOnly {}
  Module({ imports: [SpringCloudConfigModule.forRoot(optionsFor(unavailable, {
    optional: true, defaults: { 'app.port': 0 }, requiredKeys: ['app.port'],
  }))] })(LocalOnly);
  const second = await NestFactory.create(LocalOnly, { logger: false, abortOnError: false });
  t.after(() => second.close());
  const localConfig = second.get(SpringCloudConfigService);
  await second.listen(localConfig.require('app.port'), '127.0.0.1');
  assert.ok(second.getHttpServer().listening);
  assert.equal(localConfig.metadata().status, 'local-only');

  class SnapshotApp {}
  Module({ imports: [SpringCloudConfigModule.forSnapshot(config)] })(SnapshotApp);
  const third = await NestFactory.createApplicationContext(SnapshotApp, { logger: false, abortOnError: false });
  t.after(() => third.close());
  assert.equal(third.get(SpringCloudConfigService).require('app.service'), 'loaded-from-config');
  assert.equal(server.requests.length, 1);

  class RequiredApp {}
  Module({ imports: [SpringCloudConfigModule.forRoot(optionsFor(unavailable))] })(RequiredApp);
  await assert.rejects(NestFactory.create(RequiredApp, { logger: false, abortOnError: false }), hasCode('unavailable', 503));
});

test('query toggle factory uses a remote-only snapshot and fails closed for other inputs', async t => {
  const key = 'logging.http.query-string.enabled';
  let source;
  let unavailable = false;
  const server = await serve(t, (_req, res) => {
    if (unavailable) { res.writeHead(503).end(); return; }
    reply(res, [source]);
  });

  // Same application-owned policy as the usage guide. Mixed snapshots require
  // separate provenance for the toggle and its placeholder dependencies.
  function queryEnabled(config, remoteOnly) {
    if (!remoteOnly) return false;
    try {
      if (config.metadata().status !== 'remote') return false;
      const value = config.get(key);
      return value === true || (typeof value === 'string' && value.trim().toLowerCase() === 'true');
    } catch { return false; }
  }

  for (const [value, expected] of [[true, true], [' TRUE ', true], [false, false], ['1', false], [undefined, false],
    ['${query.from-local}', false]]) {
    source = { [key]: value };
    assert.equal(queryEnabled(await loadSpringCloudConfig(optionsFor(server)), true), expected);
  }
  source = {};
  const withDefault = await loadSpringCloudConfig(optionsFor(server, { defaults: { [key]: true } }));
  assert.equal(withDefault.get(key), true);
  assert.equal(queryEnabled(withDefault, false), false);
  source = { [key]: false };
  const withOverride = await loadSpringCloudConfig(optionsFor(server, { overrides: { [key]: true } }));
  assert.equal(withOverride.get(key), true);
  assert.equal(queryEnabled(withOverride, false), false);

  source = { [key]: true };
  const remote = SpringCloudConfigModule.forRoot(optionsFor(server));
  class App {}
  Module({ imports: [LoggingModule.forRootAsync({
    imports: [remote], inject: [SpringCloudConfigService],
    useFactory: config => {
      assert.equal(queryEnabled(config, true), true);
      return { serviceName: 'fixture', requestMetadata: { queryString: queryEnabled(config, true), queryAllowlist: ['page'] } };
    },
  })] })(App);
  const app = await NestFactory.createApplicationContext(App, { logger: false, abortOnError: false });
  await app.close();

  unavailable = true;
  const localOnly = await loadSpringCloudConfig(optionsFor(server, { optional: true }));
  assert.equal(localOnly.metadata().status, 'local-only');
  assert.equal(queryEnabled(localOnly, true), false);

  const originalImport = process.env.SPRING_CONFIG_IMPORT;
  const originalValue = process.env[key];
  delete process.env.SPRING_CONFIG_IMPORT;
  process.env[key] = 'true';
  try {
    const disabled = await loadSpringCloudConfig(optionsFor(server));
    assert.equal(disabled.get(key), 'true');
    assert.equal(queryEnabled(disabled, true), false);
  } finally {
    process.env.SPRING_CONFIG_IMPORT = originalImport;
    if (originalValue === undefined) delete process.env[key];
    else process.env[key] = originalValue;
  }
});

test('placeholders resolve like Spring: env before remote configuration, defaults last', async t => {
  const names = ['REVIEW_SECRET', 'REVIEW_DB_HOST', 'REVIEW_POOL_MAXSIZE', 'REVIEW_SHADOWED', 'REVIEW_UNSET'];
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  Object.assign(process.env, {
    REVIEW_SECRET: 's3cret', REVIEW_DB_HOST: 'db.prod', REVIEW_POOL_MAXSIZE: '30', REVIEW_SHADOWED: 'from-env',
  });
  delete process.env.REVIEW_UNSET;
  const server = await serve(t, (req, res) => reply(res, [{
    password: '${REVIEW_SECRET}',
    url: 'jdbc://${review.db-host:localhost}/app',
    size: '${review.pool.max-size:5}',
    fallback: '${REVIEW_UNSET:local}',
    'review.shadowed': 'from-config',
    shadowed: '${review.shadowed}',
    missing: '${REVIEW_UNSET}',
  }]));
  const snapshot = await loadSpringCloudConfig(optionsFor(server, { requiredKeys: ['password', 'url'] }));
  assert.equal(snapshot.require('password'), 's3cret');
  assert.equal(snapshot.require('url'), 'jdbc://db.prod/app');
  assert.equal(snapshot.require('size'), '30');
  assert.equal(snapshot.require('fallback'), 'local');
  // Environment variables rank above Config Server, so REVIEW_SHADOWED wins like in Spring Boot.
  assert.equal(snapshot.require('shadowed'), 'from-env');
  assert.throws(() => snapshot.get('missing'), error =>
    hasCode('placeholder')(error) && error.reason === 'unresolved' && error.key === 'REVIEW_UNSET');
  process.env.REVIEW_SECRET = 'changed';
  assert.equal(snapshot.require('password'), 's3cret');
  assert.throws(() => snapshot.require('absent.key'), error => hasCode('missing-key')(error) && error.key === 'absent.key');
});

test('option failures keep the options code and name a secret-free reason', () => {
  const cases = [
    [{ headers: { Accept: 'application/json' } }, {}, 'header-conflict'],
    [{ uris: 'http://config.example.test', headers: { authorization: 'Bearer top-secret' } }, {}, 'insecure-transport'],
    [{ uris: 'https://user:top-secret@config.example.test' }, {}, 'uri-credentials'],
    [{ username: 'user' }, {}, 'invalid-credentials'],
    [{ profiles: 'dev/remote' }, {}, 'invalid-profile'],
    [{ timeoutMs: 0 }, {}, 'invalid-timeout'],
    [{ retry: { maxAttempts: 0 } }, {}, 'invalid-retry'],
    [{}, { SPRING_CLOUD_CONFIG_ENABLED: 'yes' }, 'invalid-enabled'],
    [{}, { SPRING_CONFIG_IMPORT: 'file:test' }, 'invalid-import'],
  ];
  for (const [options, env, reason] of cases) {
    assert.throws(() => normalizeOptions({ name: 'nest', ...options }, env), error => {
      assert.equal(error.code, 'options');
      assert.equal(error.reason, reason);
      assert.ok(error.message.includes(reason));
      assert.doesNotMatch(error.message, /top-secret/);
      return true;
    });
  }
  assert.throws(() => normalizeOptions({}, {}), error => error.code === 'options' && error.reason === 'missing-name');
});

test('mixed revisions are reloaded within the retry budget and never become a local fallback', async t => {
  let pairs = 0;
  let settleAfter = 2;
  const server = await serve(t, (req, res) => {
    if (req.url.endsWith('/default')) {
      pairs++;
      reply(res, [{ base: 'r' + pairs }], { version: 'r' + pairs });
    } else {
      reply(res, [{ selected: 'active' }], { version: pairs >= settleAfter ? 'r' + pairs : 'r' + (pairs + 1) });
    }
  });
  const diagnostics = [];
  const options = optionsFor(server, {
    profiles: 'prod', optional: true, retry: { maxAttempts: 3, initialDelayMs: 0 }, onDiagnostic: event => diagnostics.push(event),
  });
  const snapshot = await loadSpringCloudConfig(options);
  assert.equal(snapshot.metadata().version, 'r2');
  assert.equal(snapshot.require('base'), 'r2');
  assert.deepEqual(diagnostics.map(event => [event.code, event.reason]), [['response', 'version-mismatch']]);

  pairs = 0;
  settleAfter = Infinity;
  await assert.rejects(loadSpringCloudConfig(options), error => hasCode('response')(error) && error.reason === 'version-mismatch');
  assert.equal(pairs, 3);

  pairs = 0;
  await assert.rejects(
    loadSpringCloudConfig({ ...options, deadlineMs: 150, retry: { maxAttempts: 1000, initialDelayMs: 20, maxDelayMs: 20 } }),
    error => hasCode('response')(error) && error.reason === 'version-mismatch',
  );
});
