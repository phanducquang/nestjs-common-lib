require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { request } = require('node:http');
const { Controller, Get, Post, Sse, Module, UseGuards, ForbiddenException, InternalServerErrorException, UnauthorizedException, Param, ParseIntPipe, Inject } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const { Observable } = require('rxjs');
const { LoggingModule, AppLogger, HttpLogLifecycle, TraceContextService, installHttpLogging } = require('../dist');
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
  Inject(AppLogger)(Api, undefined, 0); Inject(TraceContextService)(Api, undefined, 1);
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
    format: 'json',
    excludePaths: ['/health'],
    slowThresholdMs: 0,
    destination: { write(line) {
      const record = JSON.parse(line);
      records.push(record);
      if (record.path === '/error') throw new Error('destination');
    } },
  } }], exports: [LOG_OPTIONS] })(Config);
  class App {}
  Module({ controllers: [Api], imports: [LoggingModule.forRootAsync({
    imports: [Config], inject: [LOG_OPTIONS], useFactory: async options => options,
  })] })(App);
  const app = await createApp(App, platform);
  try {
    installHttpLogging(app);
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
        assert.equal(end[0].level, status >= 500 ? 50 : 40);
        assert.equal(end[0].outcome, status >= 500 ? 'server_error' : status >= 400 ? 'client_error' : 'success');
        assert.equal(end[0].slow, true);
        assert.ok(!JSON.stringify(events).includes('secret'));
      }
      return {id,body,events};
    };
    const [a,b] = await Promise.all([send('/ok?token=secret',200,{headers:{'x-request-id':'untrusted'}}),send('/ok',200)]);
    assert.notEqual(a.id,b.id); assert.notEqual(a.id,'untrusted');
    for (const item of [a,b]) { assert.deepEqual(JSON.parse(item.body),{before:item.id,after:item.id}); assert.ok(item.events.some(r=>r.msg==='inside' && r.level===30)); assert.ok(item.events.some(r=>r.handler==='ok')); }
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

test('fastify: Pino threshold filters successful requests and honors text start defaults', async () => {
  const lines = [];
  class Api {
    ok() { return { ok: true }; }
  }
  Controller()(Api);
  route(Api, 'ok', Get('ok'));
  class App {}
  Module({
    controllers: [Api],
    imports: [LoggingModule.forRoot({
      serviceName: 'pino-filter',
      format: 'text',
      level: 'warn',
      slowThresholdMs: Number.MAX_SAFE_INTEGER,
      destination: { write(line) { lines.push(line); } },
    })],
  })(App);

  const app = await createApp(App, 'fastify');
  try {
    installHttpLogging(app);
    await app.init();
    const ok = await app.inject('/ok');
    assert.equal(ok.statusCode, 200);
    assert.deepEqual(lines, []);

    const missing = await app.inject('/missing');
    assert.equal(missing.statusCode, 404);
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes(`[req:${missing.headers['x-request-id']}]`));
    assert.match(lines[0], /Z  WARN .+\[404\]\[anonymous\(-1\)\]\[GET \/missing\]/);
  } finally {
    await app.close();
  }
});

for (const platform of ['express', 'fastify']) test(`${platform}: validated inbound IDs when enabled`, { timeout: 10000 }, async () => {
  const records = [];
  class App {}
  Module({ imports: [LoggingModule.forRoot({
    serviceName: 'test',
    format: 'json',
    trustIncomingRequestId: true,
    logRequestStart: undefined,
    logRequestEnd: undefined,
    destination: { write(line) { records.push(JSON.parse(line)); } },
  })] })(App);
  const app = await createApp(App, platform);
  try {
    installHttpLogging(app);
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

for (const platform of ['express', 'fastify']) test(`${platform}: text access logs and resolved principals`, { timeout: 15000 }, async t => {
  const lines = [];
  const write = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, 'write', (chunk, ...args) => {
    if (typeof chunk === 'string' && chunk.includes('[fin-knowledge]')) {
      lines.push(chunk);
      return true;
    }
    return write(chunk, ...args);
  });

  const pendingEntered = Promise.withResolvers();
  const releasePending = Promise.withResolvers();
  class Api {
    async order() { await delay(10); return {}; }
    async slow() { await delay(600); return {}; }
    error() { throw new InternalServerErrorException('secret'); }
    async pending() { pendingEntered.resolve(); await releasePending.promise; return {}; }
    stream() { return new Observable(subscriber => { subscriber.next({ data: 'ready' }); }); }
  }
  Controller()(Api);
  route(Api, 'order', Get('orders/:id'));
  route(Api, 'slow', Get('slow'));
  route(Api, 'error', Get('error'));
  route(Api, 'pending', Get('pending'));
  route(Api, 'stream', Sse('stream'));
  const users = {
    alice: { name: 'alice@example.test', id: 'alice-42', secret: 'secret' },
    bob: { name: 'bob', id: 0 },
    forbidden: { name: 'bob', id: 0 },
    escape: { name: 'one\n[two]\r\u001b', id: '(id)' },
    broken: { name: 'broken', id: 2 },
    invalid: { name: '', id: 3 },
  };
  route(Api, 'order', UseGuards({ canActivate(context) {
    const req = context.switchToHttp().getRequest();
    const id = req.params.id;
    req.user = users[id];
    if (id === 'unauthorized') throw new UnauthorizedException();
    if (id === 'forbidden') throw new ForbiddenException();
    return true;
  } }));
  class App {}
  Module({ controllers: [Api], imports: [LoggingModule.forRootAsync({ useFactory: async () => ({
    serviceName: 'fin-knowledge',
    loggerName: 'AccessLog',
    excludePaths: ['/health'],
    slowThresholdMs: 500,
    resolvePrincipal(req) {
      if (req.user?.name === 'broken') throw new Error('secret');
      return req.user;
    },
  }) })] })(App);
  const app = await createApp(App, platform);
  try {
    installHttpLogging(app);
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
    async function send(path, status) {
      const response = await fetch(base + path, {
        headers: { connection: 'close' }, signal: AbortSignal.timeout(3000),
      });
      assert.equal(response.status, status);
      await response.text();
      const id = response.headers.get('x-request-id');
      assert.ok(id);
      const forRequest = line => line.includes(`[req:${id}]`);
      if (path === '/health') {
        assert.equal(lines.filter(forRequest).length, 0);
        return;
      }
      const line = await waitForRecord(lines, forRequest);
      assert.equal(lines.filter(forRequest).length, 1);
      assert.ok(line.includes(` ${process.pid} --- [fin-knowledge] [req:${id}] ${'AccessLog'.padEnd(40)} : [${status}]`));
      return line;
    }
    const [alice, bob] = await Promise.all([send('/orders/alice?token=secret', 200), send('/orders/bob', 200)]);
    assert.ok(alice.includes('[alice@example.test(alice-42)][GET /orders/alice]'));
    assert.ok(bob.includes('[bob(0)][GET /orders/bob]'));
    for (const id of ['guest', 'invalid', 'broken']) {
      assert.ok((await send(`/orders/${id}`, 200)).includes('[anonymous(-1)]'));
    }
    assert.ok((await send('/orders/unauthorized', 401)).includes('[401][anonymous(-1)]'));
    assert.ok((await send('/orders/forbidden', 403)).includes('[403][bob(0)]'));
    assert.match(await send('/missing', 404), /Z  WARN .+\[404\]\[anonymous\(-1\)\]/);
    assert.match(await send('/error', 500), /Z ERROR .+\[500\]/);
    assert.match(await send('/slow', 200), /Z  WARN .+\[200\]/);
    await send('/health', 404);
    const escaped = await send('/orders/escape', 200);
    assert.ok(escaped.includes('[one\\u{a}\\u{5b}two\\u{5d}\\u{d}\\u{1b}(\\u{28}id\\u{29})]'));

    const pending = request(base + '/pending');
    pending.on('error', () => {});
    pending.end();
    try {
      await pendingEntered.promise;
    } finally {
      pending.destroy();
    }
    const early = await waitForRecord(lines, line => line.includes('[GET /pending]'));
    assert.match(early, /Z  WARN .+\[ABORTED\]\[anonymous\(-1\)\]\[GET \/pending\]\[\d+ms\]\n$/);
    releasePending.resolve();

    const stream = request(base + '/stream', response => {
      response.on('error', () => {});
      response.once('data', () => stream.destroy());
    });
    stream.on('error', () => {});
    stream.end();
    try {
      const late = await waitForRecord(lines, line => line.includes('[GET /stream]'));
      assert.match(late, /Z  WARN .+\[200\]\[anonymous\(-1\)\]\[GET \/stream\]\[\d+ms\]\[aborted\]\n$/);
    } finally {
      stream.destroy();
    }
    for (const line of lines) {
      assert.match(line, /^[^\r\n]+\n$/);
      assert.doesNotMatch(line, /secret|http\.request\.started/);
    }
    assert.equal(lines.filter(line => line.includes('[GET /pending]')).length, 1);
    assert.equal(lines.filter(line => line.includes('[GET /stream]')).length, 1);
  } finally {
    releasePending.resolve();
    await app.close();
  }
});

for (const platform of ['express','fastify']) test(platform + ': regex exclusions preserve request ID and application logs', { timeout: 10000 }, async () => {
  const records = [];
  class Api {
    constructor(logger, context) { this.logger = logger; this.context = context; }
    run() { this.logger.info('inside excluded fixture'); return { requestId: this.context.getRequestId() }; }
  }
  Inject(AppLogger)(Api, undefined, 0); Inject(TraceContextService)(Api, undefined, 1);
  Controller()(Api);
  route(Api, 'run', Get(['health', 'fw', 'fw/search', 'fw-test']));
  class App {}
  Module({ controllers: [Api], imports: [LoggingModule.forRoot({
    serviceName: 'regex-fixture', format: 'json', excludePaths: ['/health', /^\/fw(?:\/|$)/g],
    destination: { write: line => records.push(JSON.parse(line)) },
  })] })(App);
  const app = await createApp(App, platform);
  try {
    installHttpLogging(app);
    await app.listen(0, '127.0.0.1');
    const base = 'http://127.0.0.1:' + app.getHttpServer().address().port;
    for (const path of ['/health?check=true', '/fw', '/fw/search', '/fw/search?x=1', '/fw-test']) {
      const response = await fetch(base + path, { headers: { connection: 'close' }, signal: AbortSignal.timeout(3000) });
      assert.equal(response.status, 200);
      const id = response.headers.get('x-request-id');
      assert.ok(id);
      assert.equal((await response.json()).requestId, id);
      assert.ok(records.some(r => r.requestId === id && r.msg === 'inside excluded fixture'));
      if (path === '/fw-test') {
        await waitForRecord(records, r => r.requestId === id && r.event === 'http.request.completed');
        assert.equal(records.filter(r => r.requestId === id && r.event.startsWith('http.request.')).length, 2);
      } else {
        assert.equal(records.filter(r => r.requestId === id && r.event.startsWith('http.request.')).length, 0);
      }
    }
  } finally { await app.close(); }
});

for (const platform of ['express', 'fastify']) test(`${platform}: Nest middleware and early responses run inside the request context`, { timeout: 10000 }, async () => {
  const records = [];
  let logger;
  class Api { ok() { return { ok: true }; } created() { return { ok: true }; } }
  Controller()(Api);
  route(Api, 'ok', Get('ok'));
  route(Api, 'created', Post('ok'));
  class App {
    configure(consumer) {
      consumer.apply((req, res, next) => {
        logger.info('middleware');
        if ((req.originalUrl ?? req.url).startsWith('/denied')) {
          res.statusCode = 401;
          res.end('denied');
          return;
        }
        next();
      }).forRoutes('*path');
    }
  }
  Module({ controllers: [Api], imports: [LoggingModule.forRoot({
    serviceName: 'test', format: 'json', destination: { write: line => records.push(JSON.parse(line)) },
  })] })(App);
  const app = await createApp(App, platform);
  try {
    logger = app.get(AppLogger);
    if (platform === 'fastify') {
      // A plugin hook registered in main.ts, such as a rate limiter, that answers before routing.
      app.getHttpAdapter().getInstance().addHook('onRequest', (req, reply, done) => {
        if (req.url === '/limited') reply.code(429).send('limited');
        else done();
      });
    }
    installHttpLogging(app);
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
    const paths = [['/ok', 'GET', 200], ['/ok', 'POST', 201], ['/denied', 'GET', 401]];
    if (platform === 'fastify') paths.push(['/limited', 'GET', 429]);
    for (const [path, method, status] of paths) {
      const response = await fetch(base + path, {
        method, headers: { 'content-type': 'application/json', connection: 'close' },
        ...(method === 'POST' && { body: '{"a":1}' }), signal: AbortSignal.timeout(3000),
      });
      assert.equal(response.status, status);
      const id = response.headers.get('x-request-id');
      assert.ok(id, `${method} ${path} has x-request-id`);
      await response.text();
      const end = await waitForRecord(records, r => r.requestId === id && r.event === 'http.request.completed');
      assert.equal(end.statusCode, status);
      const events = records.filter(r => r.requestId === id);
      assert.equal(events.filter(r => r.event === 'http.request.started').length, 1);
      if (path !== '/limited') assert.equal(events.filter(r => r.msg === 'middleware').length, 1);
    }
    assert.equal(records.filter(r => r.msg === 'middleware' && !r.requestId).length, 0);
  } finally {
    await app.close();
  }
});

for (const platform of ['express', 'fastify']) test(`${platform}: a late or missing installHttpLogging is reported`, { timeout: 10000 }, async () => {
  const records = [];
  class Api { ok() { return { ok: true }; } }
  Controller()(Api);
  route(Api, 'ok', Get('ok'));
  class App {}
  Module({ controllers: [Api], imports: [LoggingModule.forRoot({
    serviceName: 'test', format: 'json', destination: { write: line => records.push(JSON.parse(line)) },
  })] })(App);
  const app = await createApp(App, platform);
  try {
    await app.init();
    assert.throws(() => installHttpLogging(app), /before app\.init\(\) or app\.listen\(\)/);
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
    for (let index = 0; index < 2; index++) {
      const response = await fetch(base + '/ok', { headers: { connection: 'close' }, signal: AbortSignal.timeout(3000) });
      assert.equal(response.status, 200);
      await response.text();
    }
    assert.deepEqual(records.map(r => [r.level, r.context]), [[40, 'HttpLogLifecycle']]);
    assert.match(records[0].msg, /installHttpLogging\(app\)/);
  } finally {
    await app.close();
  }
});
