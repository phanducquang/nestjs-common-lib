require('reflect-metadata');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const {
  SpringCloudConfigModule, SpringCloudConfigService, bindConfig, cfg, createSpringCloudConfigSource, loadSpringCloudConfig,
} = require('../dist');
const { createSnapshot } = require('../dist/config-client/snapshot');
const { namespaceConfig } = require('../dist/config-client/namespace');
const { environmentNames } = require('../dist/config-client/keys');

process.env.SPRING_CONFIG_IMPORT = 'configserver:';

const remote = { status: 'remote', name: 'fixture', profiles: ['default'] };
/** A snapshot over remote sources listed from highest to lowest priority, with an isolated environment. */
function snapshot(sources, { env = {}, overrides, defaults } = {}) {
  return createSnapshot({ overrides, defaults }, remote, sources.map((source, index) => ({ name: 'source-' + index, source })), env);
}
const hasError = (code, reason, key) => error =>
  error.code === code && (reason === undefined || error.reason === reason) && (key === undefined || error.key === key);

async function serve(t, handler) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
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

function reply(res, profiles, propertySources) {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ name: 'fin-knowledge', profiles, propertySources }));
}

function withEnv(t, values) {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('environment variables rank between local overrides and Config Server, like Spring Boot', () => {
  const config = snapshot([{ 'pool.size': 8, 'db.max-size': 1, 'hosts[0]': 'remote', 'only.remote': true }], {
    env: { POOL_SIZE: '99', DB_MAX_SIZE: '30', HOSTS_0_: 'env', ONLY_ENV: 'yes' },
    overrides: { 'only.remote': false }, defaults: { 'pool.size': 1, 'only.default': 'd' },
  });
  assert.equal(config.get('pool.size'), '99');
  assert.equal(config.get('db.max-size'), '30');
  assert.equal(config.get('hosts[0]'), 'env');
  assert.equal(config.get('only.env'), 'yes');
  assert.equal(config.get('only.remote'), false);
  assert.equal(config.get('only.default'), 'd');
  assert.deepEqual(environmentNames('db.max-size').filter(name => name === name.toUpperCase()), ['DB.MAX-SIZE', 'DB_MAX-SIZE', 'DB.MAX_SIZE', 'DB_MAX_SIZE', 'DB_MAXSIZE']);
  assert.ok(environmentNames('hosts[0]').includes('HOSTS_0'));

  const required = createSnapshot({ requiredKeys: ['from.env'] }, { status: 'local-only', profiles: ['default'] }, [], { FROM_ENV: 'ok' });
  assert.equal(required.require('from.env'), 'ok');
  assert.throws(() => createSnapshot({ requiredKeys: ['absent'] }, remote, [], {}), hasError('missing-key', undefined, 'absent'));
});

test('a Config Server source returned by both profile phases keeps its default-phase position, like the Java client', async t => {
  withEnv(t, { POOL_SIZE: undefined });
  const overrides = { name: 'overrides', source: { 'pool.size': '77' } };
  const server = await serve(t, (req, res) => {
    if (req.url.includes('/default')) {
      reply(res, ['default'], [overrides, { name: 'fin-knowledge.yml', source: { 'pool.size': 6 } }]);
    } else {
      reply(res, ['prod'], [overrides, { name: 'fin-knowledge-prod.yml', source: { 'pool.size': 8 } },
        { name: 'fin-knowledge.yml', source: { 'pool.size': 6 } }]);
    }
  });
  // Case D of the plan: two phases put the server override below the profile file.
  const twoPhases = await loadSpringCloudConfig({ name: 'fin-knowledge', uris: server.uri, profiles: 'prod' });
  assert.equal(twoPhases.get('pool.size'), 8);
  // Case F: with only the default phase the override stays first.
  const onePhase = await loadSpringCloudConfig({ name: 'fin-knowledge', uris: server.uri });
  assert.equal(onePhase.get('pool.size'), '77');
  // Cases E and G: the environment wins either way.
  process.env.POOL_SIZE = '99';
  assert.equal((await loadSpringCloudConfig({ name: 'fin-knowledge', uris: server.uri, profiles: 'prod' })).get('pool.size'), '99');
  assert.equal((await loadSpringCloudConfig({ name: 'fin-knowledge', uris: server.uri })).get('pool.size'), '99');
});

test('without SPRING_CONFIG_IMPORT, keys are read from the environment under Spring names', t => {
  withEnv(t, { SPRING_CONFIG_IMPORT: undefined, DATABASE_HOST: 'db.local', 'database.host': undefined, EXACT_ONLY: 'exact' });
  return (async () => {
    const config = await loadSpringCloudConfig();
    assert.equal(config.metadata().status, 'disabled');
    assert.equal(config.get('database.host'), 'db.local');
    assert.equal(config.get('DATABASE_HOST'), 'db.local');
    assert.equal(config.get('EXACT_ONLY'), 'exact');
    process.env['database.host'] = 'exact-name-first';
    assert.equal(config.get('database.host'), 'exact-name-first');
    assert.deepEqual(namespaceConfig(config, 'database'), { host: 'exact-name-first' });
  })();
});

test('namespace() matches Spring Binder results for Map<String, Object> (plan section 2.3)', () => {
  const cases = [
    ['1', [{ 'x.a': '1', 'x.a.b': '2' }], {}, { a: '1' }],
    ['2', [{ 'x.a': '1' }, { 'x.a.b': '2' }], {}, { a: '1' }],
    ['3', [{ 'x.a.b': '2' }, { 'x.a': '1' }], {}, { a: { b: '2' } }],
    ['4', [{ 'x.a.b': '2', 'x.a.c': '3' }, { 'x.a': '1' }], {}, { a: { b: '2', c: '3' } }],
    ['5', [{ 'x.a.b': '2' }], { X_A: '1' }, { a: '1' }],
    ['6', [{ 'x.a': '1' }], { X_A_B: '2' }, { a: { b: '2' } }],
    ['7', [], { X_POOL: '10', X_POOL_SIZE: '5' }, { pool: '10' }],
    ['8', [{ 'x.max-size': '1' }], { X_MAX_SIZE: '9' }, { max: { size: '9' }, 'max-size': '9' }],
    ['9', [{ 'x.max-size': '1' }], { X_MAXSIZE: '9' }, { maxsize: '9', 'max-size': '9' }],
    ['L1', [{ 'x.hosts[0]': 'a' }, { 'x.hosts[0]': 'b', 'x.hosts[1]': 'c' }], {}, { hosts: ['a', 'c'] }],
    ['L2', [{ 'x.hosts': 'a,b' }], {}, { hosts: 'a,b' }],
    ['L3', [{ 'x.hosts': 'a,b' }, { 'x.hosts[0]': 'z' }], {}, { hosts: 'a,b' }],
    ['L4', [{ 'x.hosts[0]': 'b', 'x.hosts[1]': 'c' }], { X_HOSTS_0: 'e' }, { hosts: ['e', 'c'] }],
    ['L5', [{ 'x.a': '1', 'x.a[0]': 'z' }], {}, { a: '1' }],
    ['C1', [{ 'x.max-size': '1' }, { 'x.maxSize': '2' }], {}, { 'max-size': '1', maxSize: '1' }],
  ];
  for (const [name, sources, env, expected] of cases) {
    assert.deepEqual(namespaceConfig(snapshot(sources, { env }), 'x'), expected, 'case ' + name);
  }
});

test('namespace() keeps JSON types, resolves placeholders, freezes and guards keys', () => {
  const config = snapshot([{
    'db.host': 'db.prod', 'db.port': 5432, 'db.ssl': false, 'db.url': 'jdbc://${db.host}:${db.port}',
    'db.pool.max-size': 10, 'db.map[a.b]': 'kept', 'other.key': '${unresolved}',
  }]);
  const db = namespaceConfig(config, 'db');
  assert.deepEqual(db, {
    host: 'db.prod', port: 5432, ssl: false, url: 'jdbc://db.prod:5432', pool: { 'max-size': 10 }, map: { 'a.b': 'kept' },
  });
  assert.ok(Object.isFrozen(db) && Object.isFrozen(db.pool));
  assert.deepEqual(namespaceConfig(config, 'db', { keys: 'camelCase' }).pool, { maxSize: 10 });
  assert.deepEqual(namespaceConfig(config, 'missing'), {});
  assert.deepEqual(namespaceConfig(snapshot([{ 'spring.data-source.url': 'u' }]), 'spring.datasource'), { url: 'u' });
  assert.throws(() => namespaceConfig(snapshot([{ 'x.__proto__.polluted': 1 }]), 'x'), hasError('validation', 'namespace-key'));
  assert.throws(() => namespaceConfig(snapshot([{ 'x..bad': 1 }]), 'x'), hasError('validation', 'namespace-key', 'x..bad'));
  assert.throws(() => namespaceConfig(snapshot([{ 'x.p': '${missing}' }]), 'x'), hasError('placeholder', 'unresolved'));
  assert.throws(() => namespaceConfig({ get() {}, require() {}, metadata() {} }, 'x'), hasError('validation', 'namespace-unsupported'));
  assert.equal({}.polluted, undefined);
});

const bindingSchema = cfg.object({
  host: cfg.string(),
  port: cfg.integer({ default: 5432, min: 1, max: 65535 }),
  maxSize: cfg.integer({ default: 10 }),
  ratio: cfg.number({ optional: true }),
  ssl: cfg.boolean({ default: false }),
  mode: cfg.enumOf(['primary', 'replica'], { default: 'primary' }),
  replicas: cfg.list(cfg.string(), { default: [] }),
  labels: cfg.record(cfg.string(), { default: {} }),
  timeoutMs: cfg.integer({ optional: true }),
  pool: cfg.object({ min: cfg.integer({ default: 0 }), idle: cfg.boolean({ optional: true }) }),
  tls: cfg.object({ ca: cfg.string() }, { optional: true }),
});

test('bind() converts values and matches relaxed names like @ConfigurationProperties', () => {
  const config = snapshot([{
    'database.host': 'db.prod', 'database.port': '6543', 'database.max-size': ' 20 ', 'database.ratio': '0.5e1',
    'database.ssl': 'ON', 'database.mode': 'REPLICA', 'database.replicas': 'a, b,,c', 'database.labels.team': 'core',
    'database.labels.tier.name': 'gold', 'database.pool.idle': 'no', 'database.ignored': '${unresolved}',
  }], { env: { DATABASE_MAXSIZE: undefined } });
  const value = bindConfig(config, 'database', bindingSchema);
  assert.deepEqual(value, {
    host: 'db.prod', port: 6543, maxSize: 20, ratio: 5, ssl: true, mode: 'replica', replicas: ['a', 'b', '', 'c'],
    labels: { team: 'core', 'tier.name': 'gold' }, pool: { min: 0, idle: false },
  });
  assert.ok(Object.isFrozen(value) && Object.isFrozen(value.replicas) && Object.isFrozen(value.pool));

  const relaxed = snapshot([{ 'database.host': 'h', 'database.maxSize': 1, 'database.max_size': 2 }, { 'database.max-size': 3 }]);
  assert.equal(bindConfig(relaxed, 'database', bindingSchema).maxSize, 1);
  const kebabFirst = snapshot([{ 'database.host': 'h', 'database.maxSize': 1, 'database.max-size': 2 }]);
  assert.equal(bindConfig(kebabFirst, 'database', bindingSchema).maxSize, 2);
  const fromEnv = snapshot([{ 'database.host': 'h', 'database.max-size': 3 }], { env: { DATABASE_MAX_SIZE: '30', DATABASE_SSL: 'yes' } });
  assert.equal(bindConfig(fromEnv, 'database', bindingSchema).maxSize, 30);
  assert.equal(bindConfig(fromEnv, 'database', bindingSchema).ssl, true);
});

test('bind() lists come whole from one source and scalars ignore child keys (plan section 2.3, T1-T4)', () => {
  const schema = cfg.object({ hosts: cfg.list(cfg.string(), { optional: true }), a: cfg.integer({ optional: true }) });
  assert.deepEqual(bindConfig(snapshot([{ 'x.hosts[0]': 'a' }, { 'x.hosts[0]': 'b', 'x.hosts[1]': 'c' }]), 'x', schema), { hosts: ['a'] });
  assert.deepEqual(bindConfig(snapshot([{ 'x.hosts[0]': 'b', 'x.hosts[1]': 'c' }], { env: { X_HOSTS_0: 'e' } }), 'x', schema), { hosts: ['e'] });
  assert.deepEqual(bindConfig(snapshot([{ 'x.hosts[0]': 'b', 'x.hosts[1]': 'c' }], { env: { X_HOSTS: 'e,f' } }), 'x', schema), { hosts: ['e', 'f'] });
  assert.deepEqual(bindConfig(snapshot([{ 'x.a.b': '2' }, { 'x.a': '1' }]), 'x', schema), { a: 1 });
  assert.deepEqual(bindConfig(snapshot([{ 'x.hosts': ['j', 'k'] }]), 'x', schema), { hosts: ['j', 'k'] });
  // Like Spring: an empty value is an empty list from that source, and blank elements are kept.
  assert.deepEqual(bindConfig(snapshot([{ 'x.hosts': '' }, { 'x.hosts[0]': 'z' }]), 'x', schema), { hosts: [] });
  assert.deepEqual(bindConfig(snapshot([{ 'x.hosts': ' ' }, { 'x.hosts[0]': 'z' }]), 'x', schema), { hosts: [''] });
  assert.deepEqual(bindConfig(snapshot([{ 'x.hosts[0]': 'z' }], { env: { X_HOSTS: '' } }), 'x', schema), { hosts: [] });
  assert.throws(() => bindConfig(snapshot([{ 'x.hosts[0]': 'a', 'x.hosts[2]': 'c' }]), 'x', schema), hasError('validation', 'namespace-key', 'x.hosts'));

  const servers = cfg.object({ servers: cfg.list(cfg.object({ host: cfg.string(), port: cfg.integer({ default: 80 }) })) });
  assert.deepEqual(bindConfig(snapshot([
    { 'x.servers[0].host': 'one' }, { 'x.servers[0].port': 1, 'x.servers[1].host': 'two' },
  ]), 'x', servers), { servers: [{ host: 'one', port: 80 }] });
  const records = cfg.object({ labels: cfg.record(cfg.string()) });
  assert.deepEqual(bindConfig(snapshot([{ 'x.labels.a': '1' }, { 'x.labels.a': '0', 'x.labels.b': '2' }], { env: { X_LABELS_C: '3' } }), 'x', records),
    { labels: { a: '1', b: '2', c: '3' } });
});

test('bind() reports missing and invalid fields by key without values, and checks schemas', () => {
  const base = { 'database.host': 'db.prod' };
  const cases = [
    [{}, 'bind-missing', 'database.host'],
    [{ ...base, 'database.port': 'secret-text' }, 'bind-type', 'database.port'],
    [{ ...base, 'database.port': '70000' }, 'bind-type', 'database.port'],
    [{ ...base, 'database.port': '12.5' }, 'bind-type', 'database.port'],
    [{ ...base, 'database.ratio': 'Infinity' }, 'bind-type', 'database.ratio'],
    [{ ...base, 'database.ssl': 'maybe' }, 'bind-type', 'database.ssl'],
    [{ ...base, 'database.mode': 'other' }, 'bind-type', 'database.mode'],
    [{ ...base, 'database.tls.unrelated': 'x' }, 'bind-missing', 'database.tls.ca'],
    [{ 'database.host': { nested: true } }, 'bind-type', 'database.host'],
    [{ ...base, 'database.port': '  ' }, 'bind-type', 'database.port'],
  ];
  for (const [source, reason, key] of cases) {
    assert.throws(() => bindConfig(snapshot([source]), 'database', bindingSchema), error => {
      assert.equal(error.code, 'validation');
      assert.equal(error.reason, reason);
      assert.equal(error.key, key);
      assert.doesNotMatch(error.message, /secret-text/);
      return true;
    });
  }
  // An empty value counts as not configured, so the default applies; lower sources are not read.
  assert.equal(bindConfig(snapshot([{ ...base, 'database.port': '' }, { 'database.port': '1' }]), 'database', bindingSchema).port, 5432);
  assert.equal(bindConfig(snapshot([{ ...base, 'database.ssl': ' ' }]), 'database', bindingSchema).ssl, false);
  const nonEmpty = cfg.object({ name: cfg.string({ nonEmpty: true, default: 'fallback' }) });
  assert.equal(bindConfig(snapshot([{ 'x.name': '  ' }]), 'x', nonEmpty).name, 'fallback');
  assert.throws(() => bindConfig(snapshot([]), 'x', cfg.object({ n: cfg.integer({ default: 'x' }) })), hasError('validation', 'bind-schema'));
  assert.throws(() => bindConfig(snapshot([]), 'x', cfg.object({ e: cfg.enumOf(['a'], { default: 'b' }) })), hasError('validation', 'bind-schema'));
  assert.throws(() => bindConfig(snapshot([]), 'x', { kind: 'other' }), hasError('validation', 'bind-schema'));
});

test('bind() reads only the fields it binds and reads the environment without Config Server', async t => {
  withEnv(t, { SPRING_CONFIG_IMPORT: undefined, DATABASE_HOST: '127.0.0.1', DATABASE_MAX_SIZE: '5', DATABASE_REPLICAS_0: 'r0' });
  const local = await loadSpringCloudConfig();
  assert.deepEqual(bindConfig(local, 'database', bindingSchema), {
    host: '127.0.0.1', port: 5432, maxSize: 5, ssl: false, mode: 'primary', replicas: ['r0'], labels: {}, pool: { min: 0 },
  });
});

test('a source loads once for all factories, retries after a failure and calls its options only for Config Server', async t => {
  let fail = true;
  const server = await serve(t, (req, res) => {
    if (fail) { res.statusCode = 503; res.end(); return; }
    reply(res, ['default'], [{ name: 'app.yml', source: { 'database.host': 'db.prod', 'app.name': 'fixture' } }]);
  });
  let optionCalls = 0;
  const source = createSpringCloudConfigSource(async () => {
    optionCalls++;
    return { name: 'fin-knowledge', uris: server.uri };
  });
  await assert.rejects(source.bind('database', bindingSchema)(), hasError('unavailable'));
  fail = false;
  const [database, app, mapped, again] = await Promise.all([
    source.bind('database', bindingSchema)(), source.namespace('app')(),
    source.map(config => ({ host: config.require('database.host') }))(), source.load(),
  ]);
  assert.equal(database.host, 'db.prod');
  assert.deepEqual(app, { name: 'fixture' });
  assert.deepEqual(mapped, { host: 'db.prod' });
  assert.equal(again, await source.load());
  assert.equal(server.requests.length, 2);
  assert.equal(optionCalls, 2);

  withEnv(t, { SPRING_CONFIG_IMPORT: undefined });
  const local = createSpringCloudConfigSource(() => assert.fail('options were read without Config Server'));
  assert.equal((await local.load()).metadata().status, 'disabled');
});

test('forSource and forRoot decide when their provider runs and share the source snapshot', async t => {
  const server = await serve(t, (_req, res) => reply(res, ['default'], [{ name: 'app.yml', source: { 'app.name': 'remote' } }]));
  const source = createSpringCloudConfigSource({ name: 'fin-knowledge', uris: server.uri });
  withEnv(t, { SPRING_CONFIG_IMPORT: undefined });
  // Declared before SPRING_CONFIG_IMPORT exists, like a module listed before ConfigModule loads .env.
  const bySource = SpringCloudConfigModule.forSource(source);
  const byRoot = SpringCloudConfigModule.forRoot({ name: 'fin-knowledge', uris: server.uri });
  process.env.SPRING_CONFIG_IMPORT = 'configserver:';
  for (const module of [bySource, byRoot]) {
    class App {}
    Module({ imports: [module] })(App);
    const app = await NestFactory.createApplicationContext(App, { logger: false, abortOnError: false });
    try {
      const config = app.get(SpringCloudConfigService);
      assert.equal(config.require('app.name'), 'remote');
      assert.deepEqual(bindConfig(config, 'app', cfg.object({ name: cfg.string() })), { name: 'remote' });
    } finally {
      await app.close();
    }
  }
  assert.equal((await source.load()).require('app.name'), 'remote');
  assert.equal(server.requests.length, 2);
});
