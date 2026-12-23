// Sends known requests through a Nest application, the Collector and ClickHouse, then
// compares the counts returned by the queries of the Grafana dashboard.
// Requires Docker. Set KEEP=1 to leave the containers running, and CLICKHOUSE_VERSION,
// COLLECTOR_VERSION or GRAFANA_VERSION to test other image tags.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { Controller, Get, Module, UseGuards } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const { LoggingModule, installHttpLogging } = require('../dist/logging');
const { AccessStatsModule } = require('../dist/access-stats');
const dashboard = require('../deploy/access-stats/grafana/dashboards/access-stats.json');

const COLLECTOR = 'http://127.0.0.1:4319';
const GRAFANA = 'http://127.0.0.1:13000';
const service = `e2e-${Date.now()}`;
const compose = (...args) => execFileSync('docker', ['compose', '-f', join(__dirname, '../deploy/access-stats/docker-compose.yml'), ...args], { stdio: ['ignore', 'ignore', 'inherit'] });

async function startApp() {
  class Users {
    one() { return {}; }
    denied() { return {}; }
    error() { throw new Error('expected'); }
  }
  Controller('users')(Users);
  const route = (name, ...decorators) => decorators.forEach(decorate => decorate(Users.prototype, name, Object.getOwnPropertyDescriptor(Users.prototype, name)));
  route('one', Get(':id'));
  route('denied', Get(':id/denied'), UseGuards({ canActivate: () => false }));
  route('error', Get(':id/error'));
  class App {}
  Module({ controllers: [Users], imports: [
    LoggingModule.forRoot({ serviceName: service, level: 'warn', destination: { write: line => { if (line.includes('AccessStats')) process.stderr.write(line); } },
      resolvePrincipal: req => req.headers['x-user'] ? { id: req.headers['x-user'], name: 'name' } : null }),
    AccessStatsModule.forRoot({ serviceName: service, endpoint: COLLECTOR }),
  ] })(App);
  const app = await NestFactory.create(App, new FastifyAdapter(), { logger: false });
  installHttpLogging(app);
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  return { app, send: (count, path, user) => Promise.all(Array.from({ length: count }, async () => {
    await (await fetch(base + path, { headers: user ? { 'x-user': user } : {} })).text();
  })) };
}

/** Applies the variable and $__conditionalAll handling that Grafana does in the browser. */
function interpolate(sql, filters) {
  const quote = value => `'${value.replaceAll("'", "''")}'`;
  return sql
    .replace(/\$__conditionalAll\((.*?\)), \$(\w+)\)/g, (_, condition, name) => filters[name] ? condition : '1=1')
    .replace(/\$\{(\w+):\w+\}/g, (_, name) => quote(filters[name] ?? ''));
}

async function query(title, filters = {}) {
  const panel = dashboard.panels.find(candidate => candidate.title === title);
  const [target] = panel.targets;
  const response = await fetch(`${GRAFANA}/api/ds/query`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: 'now-1h', to: 'now+1h', queries: [{
      ...target, datasource: { type: target.datasource.type, uid: 'access-stats' }, intervalMs: 60_000, maxDataPoints: 500,
      rawSql: interpolate(target.rawSql, { service, ...filters }),
    }] }),
  });
  const body = await response.json();
  assert.ok(response.ok && !body.results?.A?.error, `${title}: ${JSON.stringify(body).slice(0, 500)}`);
  return body.results.A.frames.flatMap(({ schema, data }) => (data.values[0] ?? []).map((_, row) =>
    Object.fromEntries(schema.fields.map((field, column) => [field.name, data.values[column][row]]))));
}

const total = async () => Number((await query('Total calls'))[0].calls);
async function waitForTotal(expected) {
  const deadline = Date.now() + 40_000;
  let actual;
  while (Date.now() < deadline) {
    actual = await total().catch(() => undefined);
    if (actual === expected) return;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.equal(actual, expected);
}
const pick = (rows, ...names) => rows.map(row => names.map(name => typeof row[name] === 'string' ? row[name] : Number(row[name])).join(' | ')).sort();

async function main() {
  const { app, send } = await startApp();
  try { await check(send, () => app.close()); }
  finally { await app.close(); }
}

async function check(send, closeApp) {
  await send(3, '/users/1', '7');
  await send(2, '/users/2?token=secret', '7');
  await send(4, '/users/3', "o'8");
  await send(5, '/users/4');
  await send(1, '/users/5/denied', '7');
  await send(1, '/users/6/error');
  await send(2, '/missing/9');
  await waitForTotal(18);

  assert.deepEqual(pick(await query('Calls per API'), 'api', 'calls', 'by_users', 'by_anonymous', 'server_error_rate'), [
    'GET (no route) | 2 | 0 | 2 | 0', 'GET /users/:id | 14 | 9 | 5 | 0', 'GET /users/:id/denied | 1 | 1 | 0 | 0', 'GET /users/:id/error | 1 | 0 | 1 | 1',
  ]);
  assert.deepEqual(pick(await query('Calls per user'), 'caller', 'calls', 'apis'), ['7 | 6 | 2', 'anonymous | 8 | 3', "o'8 | 4 | 1"]);
  assert.deepEqual(pick(await query('Calls per user and API'), 'caller', 'api', 'calls'), [
    '7 | GET /users/:id | 5', '7 | GET /users/:id/denied | 1', 'anonymous | GET (no route) | 2', 'anonymous | GET /users/:id | 5',
    'anonymous | GET /users/:id/error | 1', "o'8 | GET /users/:id | 4",
  ]);
  assert.equal(Number((await query('Active users'))[0].users), 2);
  const sum = (rows, name) => rows.reduce((value, row) => value + Number(row[name]), 0);
  const byType = await query('Calls by user type');
  assert.deepEqual([sum(byType, 'user'), sum(byType, 'anonymous')], [10, 8]);
  const errors = await query('Client and server errors');
  assert.deepEqual([sum(errors, 'client_error'), sum(errors, 'server_error')], [3, 1]);
  for (const title of ['Anonymous share', 'Server error rate']) await query(title);
  assert.equal(Number((await query('Total calls', { user_id: "o'8", user_type: 'user', route: '/users/:id' }))[0].calls), 4);
  console.log('Counts match for every panel and filter.');

  const value = item => typeof item === 'number' ? { intValue: item } : { stringValue: item };
  const attributes = { 'http.request.method': 'GET', 'http.route': '/twice', 'http.response.status_code': 200, 'user.type': 'anonymous', outcome: 'success', 'log.record.uid': randomUUID() };
  const batch = JSON.stringify({ resourceLogs: [{ resource: { attributes: [{ key: 'service.name', value: value(service) }] }, scopeLogs: [{
    scope: { name: 'access-stats' },
    logRecords: [{ timeUnixNano: `${Date.now()}000000`, attributes: Object.entries(attributes).map(([key, item]) => ({ key, value: value(item) })) }],
  }] }] });
  for (let i = 0; i < 2; i++) {
    const response = await fetch(`${COLLECTOR}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: batch });
    assert.ok(response.ok);
    // Deliver the copies in separate inserts.
    if (i === 0) await waitForTotal(19);
  }
  await send(1, '/users/1', '7');
  await waitForTotal(20);
  console.log('A batch delivered twice is counted once.');

  compose('stop', 'clickhouse');
  await send(10, '/users/1', '7');
  await closeApp();
  compose('restart', 'collector');
  compose('up', '-d', '--wait', 'clickhouse');
  await waitForTotal(30);
  console.log('Events sent while ClickHouse was down arrived after a Collector restart.');
}

compose('up', '-d', '--wait');
main().then(() => console.log('Access statistics end-to-end check passed.'), error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => { if (!process.env.KEEP) compose('down', '-v'); });
