require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { Controller, Get, Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const { ExpressAdapter } = require('@nestjs/platform-express');
const { LoggingModule, installHttpLogging } = require('../dist/logging');
const { AccessStatsModule } = require('../dist/access-stats');
const { normalizeOptions } = require('../dist/access-stats/options');
const { AccessEventSender } = require('../dist/access-stats/sender');

const plain = attributes => Object.fromEntries(attributes.map(({ key, value }) => [key, Object.values(value)[0]]));

async function collector(status = 200, delayMs = 0) {
  const received = { events: [], requests: [], resources: [] };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      received.requests.push({ url: req.url, headers: req.headers });
      if (status === 200) for (const { resource, scopeLogs } of JSON.parse(body).resourceLogs) {
        received.resources.push(plain(resource.attributes));
        for (const { scope, logRecords } of scopeLogs) for (const record of logRecords) {
          received.events.push({ scope: scope.name, name: record.eventName, ...plain(record.attributes) });
        }
      }
      setTimeout(() => { res.writeHead(status, { 'content-type': 'application/json' }); res.end('{}'); }, delayMs);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    received, url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
  };
}

async function start(platform, stats) {
  class Users {
    one() { return { ok: true }; }
    health() { return {}; }
  }
  Controller()(Users);
  for (const [name, path] of [['one', 'users/:id'], ['health', 'health']]) {
    Get(path)(Users.prototype, name, Object.getOwnPropertyDescriptor(Users.prototype, name));
  }
  const lines = [];
  class App {}
  Module({ controllers: [Users], imports: [
    LoggingModule.forRoot({
      serviceName: 'test', format: 'json', excludePaths: ['/health'], destination: { write: line => { lines.push(JSON.parse(line)); } },
      resolvePrincipal: req => req.headers['x-user'] ? { id: Number(req.headers['x-user']), name: 'Private Name' } : null,
    }),
    stats,
  ] })(App);
  const app = await NestFactory.create(App, platform === 'fastify' ? new FastifyAdapter() : new ExpressAdapter(), { logger: false });
  app.enableCors();
  installHttpLogging(app);
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  const send = async (path, init = {}) => {
    const response = await fetch(base + path, { ...init, headers: { connection: 'close', ...init.headers }, signal: AbortSignal.timeout(3000) });
    await response.text();
    return response;
  };
  return { app, lines, send };
}
const warnings = lines => lines.filter(line => line.context === 'AccessStats');

for (const platform of ['fastify', 'express']) test(`${platform}: sends one event per request and flushes on close`, { timeout: 15000 }, async () => {
  const target = await collector();
  try {
    const { app, lines, send } = await start(platform, AccessStatsModule.forRootAsync({
      useFactory: async () => ({ serviceName: 'fin-knowledge', endpoint: target.url, headers: { authorization: 'Bearer t' } }),
    }));
    const first = await send('/users/1?token=secret', { headers: { 'x-user': '7' } });
    await send('/users/2');
    await send('/missing/3');
    await send('/health');
    await send('/users/1', { method: 'OPTIONS', headers: { origin: 'http://a.test', 'access-control-request-method': 'GET' } });
    await app.close();

    const { events, requests, resources } = target.received;
    assert.equal(requests[0].url, '/v1/logs');
    assert.equal(requests[0].headers.authorization, 'Bearer t');
    assert.equal(resources[0]['service.name'], 'fin-knowledge');
    assert.equal(events.length, 3, 'health checks and preflights are not counted');
    assert.equal(new Set(events.map(event => event['log.record.uid'])).size, 3);
    const byStatus = event => [event['http.route'], event['http.response.status_code'], event['user.type'], event['user.id'], event.outcome];
    assert.deepEqual(events.map(byStatus), [
      ['/users/:id', 200, 'user', '7', 'success'],
      ['/users/:id', 200, 'anonymous', undefined, 'success'],
      [undefined, 404, 'anonymous', undefined, 'client_error'],
    ]);
    assert.equal(events[0].scope, 'access-stats');
    assert.equal(events[0].name, 'http.access');
    assert.equal(events[0]['request.id'], first.headers.get('x-request-id'));
    assert.equal(events[0]['http.request.method'], 'GET');
    assert.ok(events[0].duration_ms >= 0);
    assert.ok(!/secret|Private Name|\/users\/1|\/missing/.test(JSON.stringify(events)), 'no raw path, query or user name');
    assert.equal(warnings(lines).length, 0);
  } finally { await target.close(); }
});

test('a rejecting Collector does not affect responses and is reported once per interval', { timeout: 15000 }, async () => {
  const target = await collector(400);
  try {
    const { app, lines, send } = await start('fastify', AccessStatsModule.forRoot({ serviceName: 'test', endpoint: target.url, headers: { authorization: 'top-secret' } }));
    assert.equal((await send('/users/1')).status, 200);
    assert.equal((await send('/users/2')).status, 200);
    await app.close();
    const reported = warnings(lines);
    assert.equal(reported.length, 1);
    assert.equal(reported[0].failed, 2);
    assert.equal(reported[0].level, 40);
    assert.ok(!JSON.stringify(lines).includes('top-secret'));
  } finally { await target.close(); }
});

test('an unreachable Collector does not block shutdown', { timeout: 15000 }, async () => {
  const target = await collector();
  await target.close();
  const { app, lines, send } = await start('fastify', AccessStatsModule.forRoot({ serviceName: 'test', endpoint: target.url }));
  assert.equal((await send('/users/1')).status, 200);
  const started = performance.now();
  await app.close();
  assert.ok(performance.now() - started < 7000);
  assert.equal(warnings(lines).reduce((sum, line) => sum + line.failed, 0), 1);
});

test('without an endpoint the module is inactive', async () => {
  const { app, lines, send } = await start('fastify', AccessStatsModule.forRoot({ serviceName: 'test', endpoint: undefined }));
  assert.equal((await send('/users/1')).status, 200);
  await app.close();
  assert.equal(warnings(lines).length, 0);
});

test('a burst of 10,000 events fits the default queue', { timeout: 20000 }, async () => {
  const target = await collector(200, 5);
  try {
    const lost = [];
    const sender = new AccessEventSender(normalizeOptions({ serviceName: 'test', endpoint: target.url }), value => lost.push(value));
    for (let i = 0; i < 10_000; i++) sender.send({ 'log.record.uid': String(i) });
    await sender.shutdown();
    assert.equal(new Set(target.received.events.map(event => event['log.record.uid'])).size, 10_000);
    assert.equal(target.received.events.length, 10_000);
    assert.deepEqual(lost, []);
  } finally { await target.close(); }
});

test('every event above the queue limit is reported as dropped', { timeout: 20000 }, async () => {
  const target = await collector(200, 5);
  try {
    let dropped = 0;
    const sender = new AccessEventSender(normalizeOptions({ serviceName: 'test', endpoint: target.url, maxQueueSize: 1000 }), value => { dropped += value.dropped; });
    for (let i = 0; i < 3000; i++) sender.send({ 'log.record.uid': String(i) });
    await sender.shutdown();
    assert.equal(dropped, 2000);
    assert.equal(target.received.events.length, 1000);
  } finally { await target.close(); }
});

test('options are validated and the endpoint is completed', () => {
  const options = { serviceName: 'test' };
  assert.equal(normalizeOptions({ ...options, endpoint: '' }).endpoint, undefined);
  assert.equal(normalizeOptions({ ...options, endpoint: 'http://otel:4318' }).endpoint, 'http://otel:4318/v1/logs');
  assert.equal(normalizeOptions({ ...options, endpoint: 'https://otel/custom/v1/logs' }).endpoint, 'https://otel/custom/v1/logs');
  for (const endpoint of ['otel:4318', 'nonsense', 'grpc://otel:4317']) assert.throws(() => normalizeOptions({ ...options, endpoint }), /endpoint/);
  assert.throws(() => normalizeOptions({ serviceName: ' ' }), /serviceName/);
  for (const maxQueueSize of [0, 511, 1.5, 1_000_001]) assert.throws(() => normalizeOptions({ ...options, maxQueueSize }), /maxQueueSize/);
});
