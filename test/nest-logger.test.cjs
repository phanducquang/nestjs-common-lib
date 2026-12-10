require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Logger, Module, Controller, Get } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const { LoggingModule, AppLogger, NestLoggerAdapter, TraceContextService, installHttpLogging } = require('../dist');

test('class-bound loggers share request context but never mutate class context', async () => {
  const context = new TraceContextService(), lines = [];
  const logger = new AppLogger({ serviceName: 'fixture', format: 'json', destination: { write: line => lines.push(JSON.parse(line)) } }, context);
  const a = logger.withContext('A'), b = logger.withContext('B');
  await Promise.all([[a, 'A', 'one'], [b, 'B', 'two']].map(([bound, name, requestId]) =>
    context.run({ requestId }, async () => {
      await new Promise(resolve => setImmediate(resolve));
      bound.info(name, { context: 'wrong' });
    }),
  ));
  logger.info('unbound');
  assert.deepEqual(lines.slice(0, 2).map(r => [r.msg, r.context, r.requestId]).sort(), [['A','A','one'],['B','B','two']]);
  assert.equal(lines[2].context, undefined);
  assert.equal(lines[2].requestId, undefined);
});

test('adapter preserves levels, class context, structured objects, params and stacks', () => {
  const records = [];
  const logger = new AppLogger({ serviceName: 'fixture', format: 'json', level: 'trace',
    destination: { write: line => records.push(JSON.parse(line)) } }, new TraceContextService());
  const adapter = new NestLoggerAdapter(logger);
  adapter.verbose('trace', 'Service');
  adapter.debug('debug', 'Service');
  adapter.log('hello', { id: 42 }, 'Service');
  adapter.warn({ key: 1 }, 'Service');
  const stack = 'Error: boom\n    at Service.run (file.js:1:2)';
  adapter.error('boom', stack, 'Service');
  adapter.fatal(new Error('fatal', { cause: new Error('root') }), 'Service');
  assert.deepEqual(records.map(r => r.level), [10,20,30,40,50,60]);
  assert.ok(records.every(r => r.context === 'Service'));
  assert.deepEqual(records[2].params, [{ id: 42 }]);
  assert.deepEqual(records[3].data, { key: 1 });
  assert.equal(records[4].err.stack, stack);
  assert.equal(records[5].err.cause.message, 'root');
  adapter.error('direct', stack);
  assert.equal(records.at(-1).err.stack, stack);
  assert.equal(records.at(-1).context, undefined);
});

test('explicit stacks share the err.stack redaction path and preserve the original error', () => {
  const error = Object.assign(new TypeError('outer', { cause: new Error('inner') }), { code: 'FAILED' });
  error.stack = 'TypeError: outer\n    at originalFrame';
  const stack = 'TypeError: outer\n    at suppliedFrame';

  for (const format of ['json', 'text']) {
    for (const redact of [undefined, { paths: ['err.stack'], remove: true }]) {
      const lines = [];
      const logger = new AppLogger({ serviceName: 'fixture', format, redact,
        destination: { write: line => lines.push(line) } }, new TraceContextService());
      const adapter = new NestLoggerAdapter(logger);
      adapter.error(error, stack, 'Service');
      adapter.error('operation failed', error, stack, 'Service');
      adapter.error('operation failed', stack, 'Service');
      assert.equal(lines.length, 3);
      for (const line of lines) {
        assert.doesNotMatch(line, /originalFrame/);
        if (redact) assert.doesNotMatch(line, /suppliedFrame/);
        else assert.equal(line.match(/suppliedFrame/g)?.length, 1);
      }
      if (format === 'json') {
        for (const line of lines.slice(0, 2)) {
          const record = JSON.parse(line);
          assert.equal(record.err.type, 'TypeError');
          assert.equal(record.err.code, 'FAILED');
          assert.equal(record.err.cause.message, 'inner');
          assert.equal(record.err.stack, redact ? undefined : stack);
          assert.equal(Object.hasOwn(record, 'stack'), false);
        }
      }
    }
  }
  assert.equal(error.stack, 'TypeError: outer\n    at originalFrame');
});

test('text uses bound class context and preserves configured HTTP logger name', () => {
  const lines = [];
  const logger = new AppLogger({ serviceName: 'fixture', format: 'text', loggerName: 'Access',
    destination: { write: line => lines.push(line) } }, new TraceContextService());
  logger.withContext('FinanceService').info('hello');
  logger.emit('info', 'http.request.completed', { context: 'Wrong', method: 'GET', path: '/', statusCode: 200, durationMs: 1 });
  assert.match(lines[0], /FinanceService\s+: \[application.log\]/);
  assert.match(lines[1], /Access\s+: \[200\]/);
  assert.doesNotMatch(lines[0], /"context"/);
});

test('Nest bootstrap and native Logger use the adapter with Fastify request correlation', { timeout: 10000 }, async () => {
  const records = [];
  class Api {
    run() {
      new Logger(Api.name).log('inside');
      return { ok: true };
    }
  }
  Controller()(Api);
  Get('run')(Api.prototype, 'run', Object.getOwnPropertyDescriptor(Api.prototype, 'run'));
  class Root {}
  Module({ controllers: [Api], imports: [LoggingModule.forRoot({ serviceName: 'fixture', format: 'json',
    destination: { write: line => records.push(JSON.parse(line)) } })] })(Root);
  const app = await NestFactory.create(Root, new FastifyAdapter(), { bufferLogs: true });
  try {
    app.useLogger(app.get(NestLoggerAdapter));
    installHttpLogging(app);
    await app.init();
    // HTTP apps flush automatically on listen(), not on init() in NestJS 11.
    // Detach the startup buffer before handling requests to preserve ALS context.
    app.flushLogs();
    assert.ok(records.some(r => r.context === 'NestFactory'), 'startup logs should be flushed before requests');
    const response = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: '/run' });
    assert.equal(response.statusCode, 200);
    const id = response.headers['x-request-id'];
    assert.ok(id, 'response must include x-request-id');
    const inside = records.filter(r => r.msg === 'inside');
    assert.equal(inside.length, 1, 'native Logger should emit exactly once during request');
    assert.equal(inside[0].context, 'Api');
    assert.equal(inside[0].requestId, id);
    assert.ok(records.some(r => r.event === 'http.request.completed' && r.requestId === id));
  } finally {
    try {
      await app.close();
    } finally {
      Logger.flush();
      Logger.overrideLogger(true);
    }
  }
});
