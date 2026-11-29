require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { request } = require('node:http');
const { Controller, Get, Post, Sse, Module, UseGuards, ForbiddenException, InternalServerErrorException, Param, ParseIntPipe, Inject } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const { Observable } = require('rxjs');
const { AopLogModule, AopLogger, HttpLogLifecycle, TraceContextService, installAopLog } = require('../dist');
const delay = ms => new Promise(r => setTimeout(r, ms));
function route(cls, name, decorator) { decorator(cls.prototype, name, Object.getOwnPropertyDescriptor(cls.prototype, name)); }
function createApp(module, platform) {
  const options = { logger: false };
  return platform === 'fastify'
    ? NestFactory.create(module, new FastifyAdapter(), options)
    : NestFactory.create(module, options);
}

async function waitForRecord(records, predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const record = records.find(predicate);
    if (record) return record;
    await delay(10);
  }
  assert.fail('Timed out waiting for an HTTP log record');
}

for (const platform of ['express','fastify']) test(`${platform}: lifecycle and correlation`, { timeout: 10000 }, async () => {
  const records = [];
  let releaseSlowRequest;
  const slowRequest = new Promise(resolve => { releaseSlowRequest = resolve; });
  class Api {
    constructor(logger, context) { this.logger = logger; this.context = context; }
    async ok() { const before = this.context.getRequestId(); await delay(10); this.logger.info('inside'); return { before, after: this.context.getRequestId() }; }
    created() { return { ok: true }; }
    validated(id) { return { id }; }
    error() { throw new InternalServerErrorException('secret'); }
    denied() { return {}; }
    health() { return {}; }
    async slow() { await slowRequest; return {}; }
    stream() { return new Observable(subscriber => { subscriber.next({ data: 'ready' }); }); }
  }
  Inject(AopLogger)(Api, undefined, 0); Inject(TraceContextService)(Api, undefined, 1);
  Controller()(Api);
  for (const name of ['ok','error','denied','health','slow']) route(Api, name, Get(name));
  Param('id', ParseIntPipe)(Api.prototype, 'validated', 0);
  route(Api, 'validated', Get('validated/:id'));
  route(Api, 'created', Post('created'));
  route(Api, 'stream', Sse('stream'));
  route(Api, 'denied', UseGuards({canActivate() { throw new ForbiddenException(); }}));
  const LOG_OPTIONS = Symbol('LOG_OPTIONS');
  class Config {}
  Module({ providers: [{ provide: LOG_OPTIONS, useValue: {
    serviceName: 'test',
    excludePaths: ['/health'],
    slowThresholdMs: 0,
    writer: { write(record) {
      records.push(record);
      if (record.path === '/error') throw new Error('writer');
    } },
  } }], exports: [LOG_OPTIONS] })(Config);
  class App {}
  Module({ controllers: [Api], imports: [AopLogModule.forRootAsync({
    imports: [Config], inject: [LOG_OPTIONS], useFactory: async options => options,
  })] })(App);
  const app = await createApp(App, platform);
  try {
    installAopLog(app);
    app.get(HttpLogLifecycle).install(app);
    await app.listen(0,'127.0.0.1');
    const port = app.getHttpServer().address().port;
    const base = `http://127.0.0.1:${port}`;
    const send = async (path, status, init) => {
      const response = await fetch(base+path, {
        ...init,
        headers: { ...init?.headers, connection: 'close' },
        signal: AbortSignal.timeout(3000),
      });
      assert.equal(response.status,status);
      const id = response.headers.get('x-request-id'); assert.ok(id);
      const body = await response.text();
      if (path !== '/health') await waitForRecord(records, r => r.requestId === id && r.event === 'http.request.completed');
      const events = records.filter(r=>r.requestId===id);
      if(path==='/health') assert.equal(events.length,0);
      else {
        assert.equal(events.filter(r=>r.event==='http.request.started').length,1);
        const end = events.filter(r=>r.event==='http.request.completed'); assert.equal(end.length,1); assert.equal(end[0].statusCode,status); assert.ok(end[0].durationMs>=0);
        assert.equal(end[0].outcome, status >= 500 ? 'server_error' : status >= 400 ? 'client_error' : 'success');
        assert.equal(end[0].slow, true);
        assert.ok(!JSON.stringify(events).includes('secret'));
      }
      return {id,body,events};
    };
    const [a,b] = await Promise.all([send('/ok?token=secret',200,{headers:{'x-request-id':'untrusted'}}),send('/ok',200)]);
    assert.notEqual(a.id,b.id); assert.notEqual(a.id,'untrusted');
    for (const item of [a,b]) { assert.deepEqual(JSON.parse(item.body),{before:item.id,after:item.id}); assert.ok(item.events.some(r=>r.message==='inside')); assert.ok(item.events.some(r=>r.handler==='ok')); }
    await send('/created',201,{method:'POST',headers:{'content-type':'application/json'},body:'{"private":"secret"}'});
    const validation = await send('/validated/invalid',400);
    assert.ok(validation.events.some(r => r.handler === 'validated'));
    await send('/error',500);
    await send('/denied',403);
    await send('/missing',404);
    await send('/health',200);
    await send('/health/details',404);
    await send('/created',400,{method:'POST',headers:{'content-type':'application/json'},body:'{'});
    // Real socket disconnect after server observed started event.
    const client = request(base+'/slow');
    client.on('error',()=>{});
    client.end();
    try {
      await waitForRecord(records, r => r.path === '/slow' && r.event === 'http.request.started');
    } finally {
      client.destroy();
    }
    const earlyClose = await waitForRecord(records, r => r.path === '/slow' && r.event === 'http.request.completed');
    assert.equal(earlyClose.outcome, 'aborted');
    assert.equal(earlyClose.statusCode, undefined);
    releaseSlowRequest();

    const stream = await fetch(base+'/stream', {
      headers: { connection: 'close' }, signal: AbortSignal.timeout(3000),
    });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
    const reader = stream.body.getReader();
    try {
      assert.equal((await reader.read()).done, false);
      assert.ok(!records.some(r => r.path === '/stream' && r.event === 'http.request.completed'));
    } finally {
      await reader.cancel();
    }
    const lateClose = await waitForRecord(records, r => r.path === '/stream' && r.event === 'http.request.completed');
    assert.equal(lateClose.outcome, 'aborted');
    assert.equal(lateClose.statusCode, 200);
    for (const path of ['/slow', '/stream']) {
      assert.equal(records.filter(r => r.path === path && r.event === 'http.request.completed').length, 1);
    }
  } finally {
    releaseSlowRequest();
    await app.close();
  }
});

for (const platform of ['express', 'fastify']) test(`${platform}: validated inbound IDs when enabled`, { timeout: 10000 }, async () => {
  const records = [];
  class App {}
  Module({ imports: [AopLogModule.forRoot({
    serviceName: 'test',
    trustIncomingRequestId: true,
    logRequestStart: undefined,
    logRequestEnd: undefined,
    writer: { write(record) { records.push(record); } },
  })] })(App);
  const app = await createApp(App, platform);
  try {
    installAopLog(app);
    await app.listen(0, '127.0.0.1');
    const port = app.getHttpServer().address().port;
    for (const [incoming, accepted] of [['proxy.id:42', true], ['invalid/id', false], ['a'.repeat(129), false]]) {
      const response = await fetch(`http://127.0.0.1:${port}/missing`, {
        headers: { 'x-request-id': incoming, connection: 'close' },
        signal: AbortSignal.timeout(3000),
      });
      assert.equal(response.status, 404);
      await response.text();
      const id = response.headers.get('x-request-id');
      if (accepted) assert.equal(id, incoming);
      else assert.match(id, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/);
      await waitForRecord(records, r => r.requestId === id && r.event === 'http.request.completed');
      assert.deepEqual(records.filter(r => r.requestId === id).map(r => r.event), [
        'http.request.started', 'http.request.completed',
      ]);
    }
  } finally {
    await app.close();
  }
});
