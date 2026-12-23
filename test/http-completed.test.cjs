require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { request } = require('node:http');
const { Controller, Get, Module, UseGuards } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const { ExpressAdapter } = require('@nestjs/platform-express');
const { LoggingModule, HttpLogLifecycle, installHttpLogging } = require('../dist/logging');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(condition) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (condition()) return;
    await delay(10);
  }
  assert.fail('Timed out');
}

async function start(platform, logging) {
  class Users {
    one() { return { ok: true }; }
    denied() { return {}; }
    error() { throw new Error('secret'); }
    slow() { return new Promise(() => {}); }
    health() { return {}; }
  }
  Controller()(Users);
  const route = (name, ...decorators) => {
    for (const decorate of decorators) decorate(Users.prototype, name, Object.getOwnPropertyDescriptor(Users.prototype, name));
  };
  route('one', Get('users/:id'));
  route('denied', Get('users/:id/denied'), UseGuards({ canActivate: () => false }));
  route('error', Get('users/:id/error'));
  route('slow', Get('users/:id/slow'));
  route('health', Get('health'));
  const lines = [];
  class App {}
  Module({
    controllers: [Users],
    imports: [LoggingModule.forRoot({
      serviceName: 'test', format: 'json', excludePaths: ['/api/health'], destination: { write: line => { lines.push(JSON.parse(line)); } }, ...logging,
    })],
  })(App);
  const app = await NestFactory.create(App, platform === 'fastify' ? new FastifyAdapter() : new ExpressAdapter(), { logger: false });
  app.setGlobalPrefix('api');
  installHttpLogging(app);
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  return {
    app, base, lines, lifecycle: app.get(HttpLogLifecycle),
    get: async (path, headers = {}) => {
      const response = await fetch(base + path, { headers: { connection: 'close', ...headers }, signal: AbortSignal.timeout(3000) });
      await response.text();
      return response;
    },
  };
}

for (const platform of ['fastify', 'express']) test(`${platform}: completed requests report route template, outcome and principal`, { timeout: 15000 }, async () => {
  let resolved = 0;
  const { app, base, lines, lifecycle, get } = await start(platform, {
    resolvePrincipal: req => { resolved++; return req.headers['x-user'] ? { id: req.headers['x-user'], name: 'n' } : null; },
  });
  try {
    const events = [];
    lifecycle.onRequestCompleted(event => events.push(event));
    const next = async (path, headers) => {
      const count = events.length;
      const response = await get(path, headers);
      await until(() => events.length > count);
      assert.equal(events.at(-1).requestId, response.headers.get('x-request-id'));
      const { requestId, durationMs, ...rest } = events.at(-1);
      assert.ok(durationMs >= 0);
      return rest;
    };
    const base200 = { method: 'GET', statusCode: 200, outcome: 'success' };
    assert.deepEqual(await next('/api/users/1?token=secret', { 'x-user': '7' }), { ...base200, route: '/api/users/:id', principal: { id: '7', name: 'n' } });
    assert.deepEqual(await next('/api/users/2'), { ...base200, route: '/api/users/:id', principal: undefined });
    assert.deepEqual(await next('/api/users/3/denied'), { method: 'GET', statusCode: 403, outcome: 'client_error', route: '/api/users/:id/denied', principal: undefined });
    assert.deepEqual(await next('/api/users/4/error'), { method: 'GET', statusCode: 500, outcome: 'server_error', route: '/api/users/:id/error', principal: undefined });
    assert.deepEqual(await next('/missing/5'), { method: 'GET', statusCode: 404, outcome: 'client_error', route: undefined, principal: undefined });

    const client = request(base + '/api/users/6/slow');
    client.on('error', () => {});
    client.end();
    await until(() => lines.some(line => line.event === 'http.request.started' && line.path === '/api/users/6/slow'));
    client.destroy();
    await until(() => events.length === 6);
    assert.equal(events[5].outcome, 'aborted');
    assert.equal(events[5].route, '/api/users/:id/slow');
    assert.equal(resolved, 6, 'the principal is resolved once per request');

    await get('/api/health');
    await delay(50);
    assert.equal(events.length, 6, 'excluded paths are not reported');
    assert.ok(!lines.some(line => 'route' in line), 'the access log is unchanged');
  } finally { await app.close(); }
});

for (const platform of ['fastify', 'express']) test(`${platform}: listeners are independent of the access log and of each other`, { timeout: 15000 }, async () => {
  const { app, lines, lifecycle, get } = await start(platform, { logRequestEnd: false, level: 'silent' });
  try {
    const events = [];
    lifecycle.onRequestCompleted(() => { throw new Error('observer'); });
    const remove = lifecycle.onRequestCompleted(event => events.push(event));
    assert.equal((await get('/api/users/1')).status, 200);
    await until(() => events.length === 1);
    remove();
    assert.equal((await get('/api/users/1')).status, 200);
    await delay(50);
    assert.equal(events.length, 1);
    assert.equal(lines.length, 0);
  } finally { await app.close(); }
});
