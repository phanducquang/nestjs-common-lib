require('reflect-metadata');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { BaseExceptionFilter, NestFactory } = require('@nestjs/core');
const { BadRequestException, Controller, Get, Logger, Module, UseGuards } = require('@nestjs/common');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const {
  AppLogger, HttpLogLifecycle, LoggingModule, NestLoggerAdapter, TraceContextService, installHttpLogging,
} = require('../dist');
const { normalizeOptions } = require('../dist/logging/options');

function fixture(settings = {}, write) {
  const lines = [];
  const options = normalizeOptions({
    serviceName: 'parity', format: 'json', trustIncomingRequestId: true,
    ...settings,
    destination: { write(line) { lines.push(line); write?.(line); } },
  });
  const context = new TraceContextService();
  const logger = new AppLogger(options, context);
  const lifecycle = new HttpLogLifecycle(options, context, logger);
  function request(url, action = () => {}, statusCode = 200, socket = {}) {
    const raw = { url, method: 'GET', headers: { 'x-request-id': 'same-id' }, socket };
    const res = Object.assign(new EventEmitter(), { statusCode, headersSent: statusCode !== undefined });
    const wrapper = { raw };
    const pending = lifecycle.handle(raw, res, () => action(wrapper), () => {}, wrapper);
    return { res, pending };
  }
  return { context, logger, lifecycle, lines, request, records: () => lines.map(line => JSON.parse(line)) };
}

test('assign merges data fields, protects keys and isolates nested contexts and explicit IDs', () => {
  const { context, logger, records } = fixture({ bindings: { source: 'global' } });
  context.assign({ ignored: true });
  const request = { requestId: 'same-id' };
  context.run(request, () => {
    const nested = { id: 1 };
    const input = {
      source: 'request', nested, requestId: 'fake', statusCode: 999, req: {}, err: {},
      ['__proto__']: { polluted: true }, constructor: 'fake', toJSON: () => assert.fail(),
      get getter() { assert.fail('getter evaluated'); },
    };
    context.assign(input);
    context.assign({ source: undefined, optional: null, nested });
    const snapshot = context.getBindings();
    assert.deepEqual(snapshot, { source: 'request', nested, optional: null });
    assert.equal(snapshot.nested, nested);
    snapshot.source = 'changed';
    context.run({ requestId: 'same-id' }, () => logger.info('nested'));
    logger.withContext('Bound').info('implicit', { source: 'event' });
    logger.emit('info', 'application.log', { message: 'explicit same' }, 'same-id');
    logger.emit('info', 'application.log', { message: 'explicit different' }, 'other-id');
  });
  assert.deepEqual(records().map(r => [r.source, r.nested?.id, r.context, r.requestId]), [
    ['global', undefined, undefined, 'same-id'],
    ['event', 1, 'Bound', 'same-id'],
    ['global', undefined, undefined, 'same-id'],
    ['global', undefined, undefined, 'other-id'],
  ]);
  assert.deepEqual(context.getBindings(), {});
});

test('HTTP bindings are request-specific even with duplicate IDs and close on all terminal paths', async () => {
  for (const settings of [{}, { excludePaths: ['/a'] }, { logRequestEnd: false }]) {
    const { context, logger, records, request } = fixture({
      includeRequestBindingsInAccessLog: true, requestMetadata: { path: true }, ...settings,
    });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let resume;
    const bothStarted = new Promise(resolve => { resume = resolve; });
    const promises = [];
    const active = [];
    const requests = ['/a', '/b'].map(path => request(path, () => {
      context.assign({ caller: path });
      active.push((async () => {
        await bothStarted;
        logger.info('inside', { req: { secret: 'spoof' } });
      })());
      promises.push((async () => {
        await gate;
        context.assign({ caller: 'late' });
        assert.deepEqual(context.getBindings(), {});
        logger.info('late');
      })());
    }));
    resume();
    await Promise.all(active);
    for (const { res } of requests.reverse()) {
      res.emit('finish');
      res.emit('close');
    }
    release();
    await Promise.all(promises);
    const result = records();
    assert.deepEqual(result.filter(r => r.msg === 'inside').map(r => [r.caller, r.req]), [
      ['/a', { path: '/a' }], ['/b', { path: '/b' }],
    ]);
    assert.ok(result.filter(r => r.msg === 'late').every(r => !r.caller && !r.req && r.requestId === 'same-id'));
    assert.ok(result.filter(r => r.event === 'http.request.started').every(r => !r.caller));
    assert.deepEqual(result.filter(r => r.event === 'http.request.completed').map(r => [r.path, r.caller]),
      settings.logRequestEnd === false ? [] : settings.excludePaths ? [['/b', '/b']] : [['/b', '/b'], ['/a', '/a']]);
  }
});

test('query metadata keeps only allowed keys and rejects malformed or over-budget input', () => {
  const { records, request, logger } = fixture({
    bindings: { req: { stale: true } },
    requestMetadata: {
      path: true, queryString: true, queryAllowlist: ['page', 'size', 'TOKEN', '__proto__', 'TOJSON'],
    },
  });
  request('/find?%70age=1&page=2+3&size=%252F&token=sentinel&TOKEN=sentinel&__proto__=bad&TOJSON=bad&x.y=bad&x%5B0%5D=bad',
    () => logger.info('safe', { req: { stale: true } })).res.emit('finish');
  for (const query of [
    'page=1&ignored=%ff', 'page=%ZZ', Array(9).fill('page=1').join('&'),
    'page=1&' + Array(32).fill('x=2').join('&'), 'page=' + 'あ'.repeat(682),
  ]) request('/find?' + query).res.emit('finish');
  const [start, app, end, ...rejected] = records();
  for (const r of [start, app, end]) {
    assert.deepEqual(r.req, { path: '/find', query: { page: ['1', '2 3'], size: '%2F' } });
    assert.doesNotMatch(JSON.stringify(r), /sentinel|stale|bad/);
  }
  assert.ok(rejected.every(r => r.req.path === '/find' && !r.req.query));
});

test('query UTF-8 raw and serialized budgets and disabled metadata behave independently', () => {
  const bounded = fixture({ requestMetadata: { queryString: true, queryAllowlist: ['p'], maxQueryLength: 32 } });
  bounded.request('/?p=1&x=' + 'a'.repeat(26)).res.emit('finish');
  bounded.request('/?p=1&x=' + 'a'.repeat(27)).res.emit('finish');
  bounded.request('/?p=1&x=' + 'あ'.repeat(9)).res.emit('finish');
  bounded.request('/?p=' + 'a'.repeat(24)).res.emit('finish');
  bounded.request('/?p=' + 'a'.repeat(25)).res.emit('finish');
  assert.deepEqual(bounded.records().filter(r => r.event === 'http.request.completed').map(r => r.req?.query), [
    { p: '1' }, undefined, undefined, { p: 'a'.repeat(24) }, undefined,
  ]);
  const disabled = fixture({ requestMetadata: { queryString: false, queryAllowlist: ['p'] } });
  disabled.request('/?p=sentinel').res.emit('finish');
  assert.ok(disabled.records().every(r => !r.req && r.path === '/'));
  assert.doesNotMatch(disabled.lines.join(''), /sentinel/);
});

test('text access suffix uses only selected redacted fields across reentrant writes', () => {
  let reentered = false;
  const api = fixture({
    format: 'text', logRequestStart: true, includeRequestBindingsInAccessLog: true,
    bindings: { global: true, caller: 'static' },
    requestMetadata: { queryString: true, queryAllowlist: ['page'] },
    redact: { paths: ['caller', 'req.query.page'], censor: 'masked' },
  }, line => {
    if (line.includes('[200]') && !reentered) {
      reentered = true;
      api.logger.emit('info', 'http.request.completed', { method: 'GET', path: '/nested', caller: 'nested' }, 'nested');
    }
  });
  api.request('/find?page=sentinel&other=secret', () => api.context.assign({ caller: 'dynamic' })).res.emit('finish');
  assert.match(api.lines[0], /\[http.request.started\]\[GET \/find\] \{"req":\{"query":\{"page":"masked"/);
  assert.match(api.lines[1], /\{"caller":"masked","req":\{"query":\{"page":"masked"/);
  assert.match(api.lines[2], /\[GET \/nested\]\[-\]\n$/);
  assert.doesNotMatch(api.lines.join(''), /global|sentinel|secret|dynamic|static/);
  const removed = fixture({ format: 'text', includeRequestBindingsInAccessLog: true,
    requestMetadata: { method: true }, redact: { paths: ['caller', 'req'], remove: true } });
  removed.request('/', () => removed.context.assign({ caller: 'sensitive' })).res.emit('finish');
  assert.match(removed.lines[0], /\[GET \/\]\[\d+ms\]\n$/);
  const defaultAccess = fixture();
  defaultAccess.request('/', () => defaultAccess.context.assign({ caller: 'only-app' })).res.emit('finish');
  assert.ok(defaultAccess.records().every(r => !r.caller));
});

function errorFixture() {
  const cause = new TypeError('cause-secret');
  cause.stack = 'TypeError: cause-secret\n    at causeFrame (cause.js:1:2)';
  const err = new Error('root-secret\n    at injected-title (title.js:1:2)', { cause });
  err.name = 'ServiceFailure';
  err.stack = 'ServiceFailure: ' + err.message + '\n' +
    Array.from({ length: 22 }, (_, i) => `    at rootFrame${i} (service.js:1:2)`).join('\n');
  cause.cause = err;
  err.response = { token: 'response-secret' };
  return err;
}

test('HTTP errors keep a bounded projection, first capture and actual status, with redaction in both formats', () => {
  for (const format of ['json', 'text']) {
    const { lines, lifecycle, request } = fixture({
      format, exceptionLogging: { enabled: true, includeStack: true },
      redact: { paths: ['err.cause.stack'], remove: true },
    });
    const req = request('/fail', wrapper => {
      lifecycle.recordException(wrapper, errorFixture());
      lifecycle.recordException(wrapper.raw, new Error('second'));
    }, 503);
    req.res.emit('finish');
    req.res.emit('close');
    const end = lines.at(-1);
    assert.equal(lines.filter(line => line.includes(format === 'json' ? 'http.request.completed' : '[503]')).length, 1);
    assert.doesNotMatch(end, /secret|causeFrame|second|injected-title|rootFrame2[01]\b/);
    assert.match(end, /ServiceFailure.*Service Unavailable/);
    assert.match(end, /TypeError.*Service Unavailable/);
    assert.equal((end.match(/rootFrame\d+/g) ?? []).length, 20);
    if (format === 'text') assert.match(end, /\n +at rootFrame0/);
    else assert.equal(JSON.parse(end).err.cause.cause, undefined);
  }
});

test('exception policies skip stacks, uncaptured statuses and disabled access paths', () => {
  for (const settings of [
    {}, { exceptionLogging: { enabled: true } }, { exceptionLogging: { enabled: true, minStatusCode: 400 } },
    { exceptionLogging: { enabled: true }, logRequestEnd: false },
    { exceptionLogging: { enabled: true }, excludePaths: ['/bad'] },
  ]) {
    const { lifecycle, request, records } = fixture(settings);
    const err = { name: 'BadInput', get stack() { assert.fail('stack getter evaluated'); } };
    request('/bad', wrapper => lifecycle.recordException(wrapper, err), 400).res.emit('finish');
    const aborted = request('/aborted', wrapper => lifecycle.recordException(wrapper, err), 500);
    aborted.res.headersSent = false;
    aborted.res.emit('close');
    assert.deepEqual(records().filter(r => r.err).map(r => r.err),
      settings.exceptionLogging?.minStatusCode === 400 ? [{ type: 'BadInput', message: 'Bad Request' }] : []);
  }
});

test('logging registration validates new runtime options', () => {
  for (const options of [
    { legacyObjectFirst: 'true' }, { includeRequestBindingsInAccessLog: 1 }, { requestMetadata: null },
    { requestMetadata: { queryString: 'true' } }, { requestMetadata: { maxQueryLength: 8193 } },
    { requestMetadata: { queryAllowlist: ['bad.name'] } }, { exceptionLogging: { minStatusCode: 399 } },
    { exceptionLogging: { includeStack: 'yes' } },
  ]) assert.throws(() => LoggingModule.forRoot({ serviceName: 'parity', ...options }), /Invalid/);
});

function controller(methods) {
  class Api {}
  Controller()(Api);
  for (const [name, run] of Object.entries(methods)) {
    Object.defineProperty(Api.prototype, name, { value: run });
    Get(name)(Api.prototype, name, Object.getOwnPropertyDescriptor(Api.prototype, name));
  }
  return Api;
}

test('native Nest static and instance Logger use the object-first opt-in in Fastify', async () => {
  for (const legacyObjectFirst of [false, true]) {
    const records = [];
    const explicitStack = 'Failure\n    at explicitFrame (worker.js:1:2)';
    const Api = controller({ logs() {
      const logger = new Logger('Worker');
      const fields = { kafka: { id: 42, broker: 'private' }, statusCode: 202, requestId: 'fake', event: 'fake' };
      logger.log(fields, 'heartbeat');
      Logger.warn(fields, 'static warning', 'Worker');
      logger.log({ ambiguous: true });
      logger.error({ code: 'error' }, explicitStack);
      logger.error({ err: new Error('outer', { cause: new Error('inner') }) }, 'explicit message');
      logger.fatal({ state: 'fail' }, 'fatal message');
      logger.verbose({ state: 'trace' }, 'trace message');
      logger.debug({ state: 'debug' }, 'debug message');
      logger.log(['a'], 'array');
      Logger.log({ extra: true }, 'extra', 1, 'Worker');
      return { ok: true };
    } });
    class Root {}
    Module({ controllers: [Api], imports: [LoggingModule.forRoot({
      serviceName: 'parity', format: 'json', level: 'trace', legacyObjectFirst,
      redact: { paths: ['kafka.broker', 'err.stack'], remove: true },
      destination: { write: line => records.push(JSON.parse(line)) },
    })] })(Root);
    const app = await NestFactory.create(Root, new FastifyAdapter(), { logger: false });
    try {
      app.useLogger(app.get(NestLoggerAdapter));
      installHttpLogging(app);
      await app.init();
      const response = await app.getHttpAdapter().getInstance().inject('/logs');
      assert.equal(response.statusCode, 200);
      const logs = records.filter(record => record.context === 'Worker');
      assert.equal(logs.length, 10);
      assert.ok(logs.every(record => record.requestId === response.headers['x-request-id']));
      assert.equal(logs[0].msg, legacyObjectFirst ? 'heartbeat' : undefined);
      assert.deepEqual(logs[0].kafka, legacyObjectFirst ? { id: 42 } : undefined);
      assert.equal(logs[0].statusCode, legacyObjectFirst ? 202 : undefined);
      assert.equal(logs[1].msg, legacyObjectFirst ? 'static warning' : undefined);
      assert.deepEqual(logs[2].data, { ambiguous: true });
      assert.deepEqual(logs[3].data, { code: 'error' });
      assert.equal(logs[3].err.stack, undefined);
      if (legacyObjectFirst) {
        assert.equal(logs[4].err.cause.message, 'inner');
        assert.equal(logs[4].err.stack, undefined);
        assert.deepEqual(logs.slice(5, 8).map(record => [record.level, record.state]), [[60, 'fail'], [10, 'trace'], [20, 'debug']]);
      }
      assert.deepEqual(logs[8].data, ['a']);
      assert.deepEqual(logs[9].params, ['extra', 1]);
    } finally {
      await app.close();
      Logger.overrideLogger(true);
    }
  }
});

test('Fastify filter captures guard errors before reply and preserves handler and validation responses', async () => {
  const records = [];
  const Api = controller({
    guard() { assert.fail('guard should block the handler'); },
    failure() { throw errorFixture(); },
    validation() { throw new BadRequestException('invalid'); },
  });
  UseGuards({ canActivate() { throw new BadRequestException('guarded'); } })(
    Api.prototype, 'guard', Object.getOwnPropertyDescriptor(Api.prototype, 'guard'));
  class Root {}
  Module({ controllers: [Api], imports: [LoggingModule.forRoot({
    serviceName: 'parity', format: 'json', exceptionLogging: { enabled: true, minStatusCode: 400 },
    destination: { write: line => records.push(JSON.parse(line)) },
  })] })(Root);
  const app = await NestFactory.create(Root, new FastifyAdapter(), { logger: false });
  try {
    const lifecycle = app.get(HttpLogLifecycle);
    class Filter extends BaseExceptionFilter {
      catch(error, host) {
        lifecycle.recordException(host.switchToHttp().getRequest(), error);
        super.catch(error, host);
      }
    }
    app.useGlobalFilters(new Filter(app.getHttpAdapter()));
    installHttpLogging(app);
    await app.init();
    const fastify = app.getHttpAdapter().getInstance();
    for (const [path, status, type, message] of [
      ['/guard', 400, 'BadRequestException', 'guarded'], ['/failure', 500, 'ServiceFailure', 'Internal server error'],
      ['/validation', 400, 'BadRequestException', 'invalid'], ['/missing', 404, 'NotFoundException'],
    ]) {
      const response = await fastify.inject(path);
      assert.equal(response.statusCode, status);
      if (message) assert.equal(response.json().message, message);
      const end = records.filter(r => r.path === path && r.event === 'http.request.completed');
      assert.equal(end.length, 1);
      assert.equal(end[0].err.type, type);
      assert.equal(end[0].err.stack, undefined);
    }
    assert.doesNotMatch(JSON.stringify(records), /secret/);
  } finally { await app.close(); }
});

for (const platform of ['fastify', 'express']) {
  test(`${platform} keeps socket peer and adapter-validated client IP separate`, async () => {
    for (const trustProxy of [false, true]) {
      const Api = controller({ address() { return { ok: true }; } });
      const records = [];
      class Root {}
      Module({ controllers: [Api], imports: [LoggingModule.forRoot({
        serviceName: 'parity', format: 'json',
        requestMetadata: { method: true, path: true, remoteAddress: true, clientIp: true },
        destination: { write: line => records.push(JSON.parse(line)) },
      })] })(Root);
      const app = platform === 'fastify'
        ? await NestFactory.create(Root, new FastifyAdapter({ trustProxy }), { logger: false })
        : await NestFactory.create(Root, { logger: false });
      try {
        if (platform === 'express') app.getHttpAdapter().getInstance().set('trust proxy', trustProxy);
        installHttpLogging(app);
        await app.listen(0, '127.0.0.1');
        const { port } = app.getHttpServer().address();
        const response = await fetch(`http://127.0.0.1:${port}/address?token=sentinel`, {
          headers: { 'x-forwarded-for': '192.0.2.42', connection: 'close' },
          signal: AbortSignal.timeout(3000),
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { ok: true });
        assert.deepEqual(records.filter(r => r.path === '/address').map(r => r.req), Array(2).fill({
          method: 'GET', path: '/address', remoteAddress: '127.0.0.1',
          clientIp: trustProxy ? '192.0.2.42' : '127.0.0.1',
        }));
        assert.doesNotMatch(JSON.stringify(records), /sentinel/);
      } finally { await app.close(); }
    }
  });
}
