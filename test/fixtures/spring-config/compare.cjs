const assert = require('node:assert/strict');
const { spawn, execFile, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { delimiter, join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { bindConfig, cfg, createSpringCloudConfigSource, loadSpringCloudConfig } = require('../../../dist');
const { createSnapshot } = require('../../../dist/config-client/snapshot');
const { namespaceConfig } = require('../../../dist/config-client/namespace');

// Placeholders resolved from env: FIXTURE_ENV_HOST matches fixture.env-host through Spring's name mapping.
process.env.FIXTURE_ENV_HOST = 'env.example.test';
delete process.env.FIXTURE_ENV_UNSET;
const javaEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SPRING_')));
process.env.SPRING_CONFIG_IMPORT = 'configserver:';

const execute = promisify(execFile);
const classes = join(__dirname, 'target/classes');
const dependencies = readFileSync(join(__dirname, 'target/classpath.txt'), 'utf8').trim();
const classpath = [classes, dependencies].join(delimiter);
const repository = join(__dirname, 'repository');

/** Mirrors fixture.BindingProperties. */
const bindingSchema = cfg.object({
  port: cfg.integer({ default: 5432 }),
  maxSize: cfg.integer({ default: 10 }),
  ssl: cfg.boolean({ default: false }),
  mode: cfg.enumOf(['PRIMARY', 'REPLICA'], { default: 'PRIMARY' }),
  replicas: cfg.list(cfg.string(), { default: [] }),
  labels: cfg.record(cfg.string(), { default: {} }),
  pool: cfg.object({ min: cfg.integer({ default: 0 }) }),
});
const plain = value => JSON.parse(JSON.stringify(value ?? null));

/** Runs `run` with extra process.env entries; entries set to undefined are removed. */
async function withEnv(env, run) {
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const assign = values => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  assign(env);
  try {
    return await run();
  } finally {
    assign(saved);
  }
}

function fixtureOutput(output, name) {
  const match = new RegExp('^' + name + '=(.*)$', 'm').exec(output);
  assert.ok(match, output);
  return JSON.parse(match[1]);
}

async function withServer(args, compare) {
  const server = spawn('java', ['-cp', classpath, 'fixture.ConfigServer', '--server.port=0',
    '--server.servlet.context-path=/config', '--spring.cloud.config.enabled=false',
    '--spring.main.banner-mode=off', ...args], { env: javaEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(server, 'exit');
  let output = '';
  try {
    const port = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('Config Server startup timed out\n' + output)), 30000);
      const append = chunk => {
        output += chunk;
        const match = /FIXTURE_PORT=(\d+)/.exec(output);
        if (match) {
          clearTimeout(deadline);
          resolve(Number(match[1]));
        }
      };
      server.stdout.on('data', append);
      server.stderr.on('data', append);
      server.once('error', reject);
      server.once('exit', () => {
        clearTimeout(deadline);
        reject(new Error('Config Server exited\n' + output));
      });
    });
    await compare('http://127.0.0.1:' + port + '/config');
  } finally {
    server.kill();
    await exited;
  }
}

const keys = ['pool.size', 'feature.enabled', 'pool.min', 'fixture.app-only', 'fixture.url', 'fixture.env-url', 'fixture.env-fallback'];
/**
 * `env` is added to both clients' environment. `strings` compares values as strings,
 * for sources that Nest receives as strings and Java converts: environment variables
 * and the server's overrides source.
 */
async function compareClients(uri, name, profile, label, configName, { env = {}, strings = Object.keys(env).length > 0 } = {}) {
  const args = ['-cp', classpath, 'fixture.ConfigReader',
    '--spring.config.import=configserver:' + uri, '--spring.application.name=' + name,
    '--spring.cloud.config.enabled=true', '--spring.main.banner-mode=off'];
  if (profile) args.push('--spring.profiles.active=' + profile);
  if (label) args.push('--spring.cloud.config.label=' + label);
  if (configName) args.push('--spring.cloud.config.name=' + configName);
  const { stdout: output } = await execute('java', args, { env: { ...javaEnv, ...env }, encoding: 'utf8', timeout: 30000 })
    .catch(error => assert.fail(error.stdout + error.stderr || error.code));
  const spring = fixtureOutput(output, 'FIXTURE_VALUES');
  const nest = await withEnv(env, () =>
    loadSpringCloudConfig({ name: configName ?? name, uris: uri, profiles: profile, labels: label }));
  const normalize = value => !strings || value == null ? value : String(value);
  assert.deepEqual(
    Object.fromEntries(keys.map(key => [key, normalize(nest.get(key))])),
    Object.fromEntries(keys.map(key => [key, normalize(spring[key])])));
  const binding = fixtureOutput(output, 'FIXTURE_BINDING');
  assert.deepEqual(plain(bindConfig(nest, 'binding', bindingSchema)), binding);
  console.log(JSON.stringify({ name: nest.metadata().name, profiles: nest.metadata().profiles, label: nest.metadata().label,
    env: Object.keys(env).length ? env : undefined, values: spring, binding }));
  return nest;
}

/** Java without a config import, reading the environment only, against the Nest env view. */
async function compareEnvOnly(env) {
  const { stdout: output } = await execute('java', ['-cp', classpath, 'fixture.ConfigReader',
    '--spring.cloud.config.enabled=false', '--spring.main.banner-mode=off'],
  { env: { ...javaEnv, ...env }, encoding: 'utf8', timeout: 30000 })
    .catch(error => assert.fail(error.stdout + error.stderr || error.code));
  const binding = fixtureOutput(output, 'FIXTURE_BINDING');
  const nest = await withEnv({ ...env, SPRING_CONFIG_IMPORT: undefined }, () =>
    createSpringCloudConfigSource().bind('binding', bindingSchema)());
  assert.deepEqual(plain(nest), binding);
  console.log(JSON.stringify({ envOnly: env, binding }));
}

/**
 * Binder cases of the plan (section 2.3): Spring's Binder against namespace() and
 * bindConfig() over the same sources. Sources go from highest to lowest priority.
 */
const probeCases = [
  { id: '1', sources: [{ 'x.a': '1', 'x.a.b': '2' }] },
  { id: '2', sources: [{ 'x.a': '1' }, { 'x.a.b': '2' }] },
  { id: '3', sources: [{ 'x.a.b': '2' }, { 'x.a': '1' }] },
  { id: '4', sources: [{ 'x.a.b': '2', 'x.a.c': '3' }, { 'x.a': '1' }] },
  { id: '5', env: { X_A: '1' }, sources: [{ 'x.a.b': '2' }] },
  { id: '6', env: { X_A_B: '2' }, sources: [{ 'x.a': '1' }] },
  { id: '7', env: { X_POOL: '10', X_POOL_SIZE: '5' }, sources: [] },
  { id: '8', env: { X_MAX_SIZE: '9' }, sources: [{ 'x.max-size': '1' }] },
  { id: '9', env: { X_MAXSIZE: '9' }, sources: [{ 'x.max-size': '1' }] },
  { id: 'L1', sources: [{ 'x.hosts[0]': 'a' }, { 'x.hosts[0]': 'b', 'x.hosts[1]': 'c' }] },
  { id: 'L2', sources: [{ 'x.hosts': 'a,b' }] },
  { id: 'L3', sources: [{ 'x.hosts': 'a,b' }, { 'x.hosts[0]': 'z' }] },
  { id: 'L4', env: { X_HOSTS_0: 'e' }, sources: [{ 'x.hosts[0]': 'b', 'x.hosts[1]': 'c' }] },
  { id: 'L5', sources: [{ 'x.a': '1', 'x.a[0]': 'z' }] },
  { id: 'C1', sources: [{ 'x.max-size': '1' }, { 'x.maxSize': '2' }] },
  { id: 'T1', target: 'list', field: 'hosts', sources: [{ 'x.hosts[0]': 'a' }, { 'x.hosts[0]': 'b', 'x.hosts[1]': 'c' }] },
  { id: 'T2', target: 'list', field: 'hosts', env: { X_HOSTS_0: 'e' }, sources: [{ 'x.hosts[0]': 'b', 'x.hosts[1]': 'c' }] },
  { id: 'T3', target: 'list', field: 'hosts', env: { X_HOSTS: 'e,f' }, sources: [{ 'x.hosts[0]': 'b', 'x.hosts[1]': 'c' }] },
  { id: 'T4', target: 'integer', field: 'a', sources: [{ 'x.a.b': '2' }, { 'x.a': '1' }] },
  { id: 'T5', target: 'list', field: 'hosts', sources: [{ 'x.hosts': 'a, b,,c' }, { 'x.hosts[0]': 'z' }] },
  { id: 'T6', target: 'integer', field: 'max-size', env: { X_MAXSIZE: '9' }, sources: [{ 'x.max-size': '1' }] },
  { id: 'T7', target: 'list', field: 'hosts', sources: [{ 'x.hosts': 'a,b,' }] },
  { id: 'T8', target: 'list', field: 'hosts', sources: [{ 'x.hosts': ' ' }, { 'x.hosts[0]': 'z' }] },
  { id: 'T9', target: 'list', field: 'hosts', sources: [{ 'x.hosts': '' }, { 'x.hosts[0]': 'z' }] },
  { id: 'T10', target: 'list', field: 'hosts', env: { X_HOSTS: '' }, sources: [{ 'x.hosts[0]': 'z' }] },
  { id: 'T11', target: 'integer', field: 'a', sources: [{ 'x.a': '' }, { 'x.a': '5' }] },
  { id: 'T12', target: 'integer', field: 'a', sources: [{ 'x.a': ' ' }, { 'x.a': '5' }] },
];

/** Spring binds list indices into a Map as keys "0".."n-1"; namespace() returns an array. */
function indexMapsToArrays(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(indexMapsToArrays);
  const keys = Object.keys(value);
  const entries = keys.map(key => [key, indexMapsToArrays(value[key])]);
  if (keys.length > 0 && keys.every((key, index) => key === String(index))) return entries.map(([, item]) => item);
  return Object.fromEntries(entries);
}

async function compareProbe() {
  const work = mkdtempSync(join(tmpdir(), 'nest-spring-binder-'));
  try {
    const specs = probeCases.map(({ env = {}, sources, target = 'map', field }) =>
      ({ env, sources, target, prefix: field ? 'x.' + field : 'x' }));
    writeFileSync(join(work, 'cases.json'), JSON.stringify(specs));
    const { stdout: output } = await execute('java', ['-cp', classpath, 'fixture.BindingProbe', join(work, 'cases.json')],
      { env: javaEnv, encoding: 'utf8', timeout: 30000 })
      .catch(error => assert.fail(error.stdout + error.stderr || error.code));
    const spring = fixtureOutput(output, 'FIXTURE_PROBE');
    probeCases.forEach(({ id, env = {}, sources, target = 'map', field }, index) => {
      const snapshot = createSnapshot({}, { status: 'remote', name: 'probe', profiles: ['default'] },
        sources.map((source, position) => ({ name: 'source-' + position, source })), env);
      const node = target === 'list' ? cfg.list(cfg.string(), { optional: true }) : cfg.integer({ optional: true });
      const read = () => target === 'map'
        ? namespaceConfig(snapshot, 'x')
        : Object.values(bindConfig(snapshot, 'x', cfg.object({ [field.replace(/-(.)/g, (_, c) => c.toUpperCase())]: node })))[0];
      if (spring[index]?.error) assert.throws(read, error => error.code === 'validation', 'case ' + id);
      else assert.deepEqual(plain(read()), indexMapsToArrays(spring[index]), 'case ' + id);
    });
    console.log(JSON.stringify({ probe: Object.fromEntries(probeCases.map(({ id }, index) => [id, spring[index]])) }));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Plan section 2.2, cases A–G: environment variables and the server's overrides source. */
async function compareOverrides() {
  const overridden = ['--spring.profiles.active=native',
    '--spring.cloud.config.server.native.search-locations=' + pathToFileURL(repository).href + '/',
    '--spring.cloud.config.server.native.add-label-locations=false'];
  await withServer(overridden, async uri => {
    assert.equal(String((await compareClients(uri, 'fin-knowledge', 'prod')).get('pool.size')), '8');
    assert.equal((await compareClients(uri, 'fin-knowledge', 'prod', undefined, undefined, { env: { POOL_SIZE: '99' } })).get('pool.size'), '99');
    await compareClients(uri, 'fin-knowledge', 'prod', undefined, undefined, { env: { BINDING_MAX_SIZE: '33', BINDING_REPLICAS: 'e1,e2' } });
  });
  await withServer([...overridden, '--spring.cloud.config.server.overrides[pool.size]=77'], async uri => {
    // D: with two phases the Java client keeps the overrides source at its default-phase position.
    assert.equal(String((await compareClients(uri, 'fin-knowledge', 'prod', undefined, undefined, { strings: true })).get('pool.size')), '8');
    assert.equal((await compareClients(uri, 'fin-knowledge', 'prod', undefined, undefined, { env: { POOL_SIZE: '99' } })).get('pool.size'), '99');
    // F: with one phase the overrides source stays first.
    assert.equal((await compareClients(uri, 'fin-knowledge', undefined, undefined, undefined, { strings: true })).get('pool.size'), '77');
    assert.equal((await compareClients(uri, 'fin-knowledge', undefined, undefined, undefined, { env: { POOL_SIZE: '99' } })).get('pool.size'), '99');
  });
}

async function compareGit() {
  const gitRepo = mkdtempSync(join(tmpdir(), 'nest-spring-config-git-'));
  const git = (...args) => execFileSync('git', ['-C', gitRepo, ...args], { stdio: 'pipe' });
  try {
    cpSync(repository, gitRepo, { recursive: true });
    git('init', '-b', 'main');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Seed config');
    git('switch', '-c', 'release/test');
    writeFileSync(join(gitRepo, 'fin-knowledge-prod.yml'), 'pool:\n  size: 42\n');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Change pool size');
    await withServer([
      '--spring.cloud.config.server.git.uri=' + pathToFileURL(gitRepo).href,
      '--spring.cloud.config.server.git.default-label=main',
    ], async uri => {
      assert.equal((await compareClients(uri, 'fin-knowledge', 'prod')).require('pool.size'), 8);
      assert.equal((await compareClients(uri, 'fin-knowledge', 'prod', 'release/test')).require('pool.size'), 42);
      const config = await loadSpringCloudConfig({ name: 'fin-knowledge', uris: uri, profiles: 'prod', labels: ['missing', 'main'] });
      assert.equal(config.require('pool.size'), 8);
      assert.equal(config.metadata().label, 'main');
    });
  } finally {
    rmSync(gitRepo, { recursive: true, force: true });
  }
}

(async () => {
  await withServer([
    '--spring.profiles.active=native',
    '--spring.cloud.config.server.native.search-locations='
      + pathToFileURL(repository).href + '/,' + pathToFileURL(repository).href + '/profiles/{profile}/',
    '--spring.cloud.config.server.native.add-label-locations=false',
  ], async uri => {
    for (const profile of ['default', 'prod', 'prod,postgres', 'postgres,prod']) {
      await compareClients(uri, 'fin-knowledge', profile, 'main');
    }
    const shared = await compareClients(uri, 'nest-fin-knowledge', 'prod', 'main', 'fin-knowledge,shared-db');
    assert.equal(shared.require('pool.size'), 12);
    const appLast = await compareClients(uri, 'nest-fin-knowledge', 'prod', 'main', 'shared-db,fin-knowledge');
    assert.equal(appLast.require('pool.size'), 8);
    const config = await compareClients(uri, 'activation');
    assert.deepEqual(config.metadata().profiles, ['prod']);
    assert.equal(config.require('pool.size'), 21);
  });
  await compareGit();
  await compareOverrides();
  await compareEnvOnly({});
  await compareEnvOnly({
    BINDING_PORT: '6000', BINDING_MAX_SIZE: '30', BINDING_SSL: 'yes', BINDING_MODE: 'replica',
    BINDING_REPLICAS: 'x, y', BINDING_LABELS_TEAM: 'ops', BINDING_POOL_MIN: '3',
  });
  await compareEnvOnly({ BINDING_MAXSIZE: '31', BINDING_REPLICAS_0: 'i0', BINDING_REPLICAS_1: 'i1' });
  await compareProbe();
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
