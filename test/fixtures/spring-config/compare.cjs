const assert = require('node:assert/strict');
const { spawn, execFile, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { delimiter, join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { loadSpringCloudConfig } = require('../../../dist');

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
async function compareClients(uri, name, profile, label, configName) {
  const args = ['-cp', classpath, 'fixture.ConfigReader',
    '--spring.config.import=configserver:' + uri, '--spring.application.name=' + name,
    '--spring.cloud.config.enabled=true', '--spring.main.banner-mode=off'];
  if (profile) args.push('--spring.profiles.active=' + profile);
  if (label) args.push('--spring.cloud.config.label=' + label);
  if (configName) args.push('--spring.cloud.config.name=' + configName);
  const { stdout: output } = await execute('java', args, { env: javaEnv, encoding: 'utf8', timeout: 30000 })
    .catch(error => assert.fail(error.stdout + error.stderr || error.code));
  const match = /^FIXTURE_VALUES=(.*)$/m.exec(output);
  assert.ok(match, output);
  const spring = JSON.parse(match[1]);
  const nest = await loadSpringCloudConfig({ name: configName ?? name, uris: uri, profiles: profile, labels: label });
  assert.deepEqual(Object.fromEntries(keys.map(key => [key, nest.get(key)])), spring);
  console.log(JSON.stringify({ name: nest.metadata().name, profiles: nest.metadata().profiles, label: nest.metadata().label, values: spring }));
  return nest;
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
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
