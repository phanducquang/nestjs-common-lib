require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AppLogger, TraceContextService } = require('../dist');
const { normalizeOptions, isExcludedPath } = require('../dist/logging/options');

test('exclusion supports exact paths and repeatable regular expressions without mutating caller regex', () => {
  const pattern = /^\/fw(?:\/|$)/g;
  pattern.lastIndex = 2;
  const { excludePaths } = normalizeOptions({ serviceName: 'fixture', excludePaths: ['/health', pattern, /^\/sticky/y] });
  for (let i = 0; i < 3; i++) {
    for (const path of ['/health', '/fw', '/fw/search', '/sticky']) assert.equal(isExcludedPath(path, excludePaths), true);
    for (const path of ['/healthz', '/fw-test', '/other']) assert.equal(isExcludedPath(path, excludePaths), false);
  }
  assert.equal(pattern.lastIndex, 2);
});

test('bindings merge without duplicate or forged system keys, and redaction applies', () => {
  const records = [];
  const logger = new AppLogger({ serviceName: 'fixture', format: 'json',
    bindings: { application: 'fixture', environment: 'dev', service: 'fake', requestId: 'fake', level: 999, context: 'fake', token: 'secret' },
    redact: ['token'], destination: { write: line => records.push(line) },
  }, new TraceContextService());
  logger.info('hello', { environment: 'prod' });
  const record = JSON.parse(records[0]);
  assert.equal(record.application, 'fixture');
  assert.equal(record.environment, 'prod');
  assert.equal(record.service, 'fixture');
  assert.equal(record.context, undefined);
  assert.equal(record.requestId, undefined);
  assert.equal(record.token, '[Redacted]');
  assert.equal(record.level, 30);
  assert.equal((records[0].match(/"level":/g) ?? []).length, 1);
});

test('error serializer retains nested causes and custom properties', () => {
  const lines = [];
  const logger = new AppLogger({ serviceName: 'fixture', format: 'json', redact: ['err.cause.secret'],
    destination: { write: line => lines.push(line) },
  }, new TraceContextService());
  const cause = Object.assign(new Error('broker unavailable'), { broker: 'broker-01', retriable: true, secret: 'token' });
  const err = Object.assign(new Error('connection failed', { cause }), { code: 'ECONNREFUSED' });
  logger.error('failed', { err });
  const actual = JSON.parse(lines[0]).err;
  assert.equal(actual.code, 'ECONNREFUSED');
  assert.equal(actual.cause.broker, 'broker-01');
  assert.equal(actual.cause.retriable, true);
  assert.equal(actual.cause.secret, '[Redacted]');
  assert.match(actual.cause.stack, /broker unavailable/);
});

for (const format of ['json', 'text']) test(format + ' supports trace and fatal with proper threshold', () => {
  const lines = [];
  const options = { serviceName: 'fixture', format, destination: { write: line => lines.push(line) } };
  const context = new TraceContextService();
  const logger = new AppLogger({ ...options, level: 'trace' }, context);
  logger.verbose('verbose'); logger.debug('debug'); logger.info('info'); logger.warn('warn'); logger.error('error'); logger.fatal('fatal');
  assert.equal(lines.length, 6);
  if (format === 'json') assert.deepEqual(lines.map(line => JSON.parse(line).level), [10,20,30,40,50,60]);
  else { assert.match(lines[0], / TRACE /); assert.match(lines[5], / FATAL /); }
  new AppLogger(options, context).verbose('hidden');
  new AppLogger({ ...options, level: 'silent' }, context).fatal('hidden');
  assert.equal(lines.length, 6);
});

test('colorize only emits ANSI in text level and escapes untrusted control characters', () => {
  const lines = [];
  const context = new TraceContextService();
  const options = { serviceName: 'fixture', colorize: true, destination: { write: line => lines.push(line) } };
  new AppLogger({ ...options, format: 'text' }, context).info('input\u001b[31m');
  new AppLogger({ ...options, format: 'json' }, context).info('input');
  assert.match(lines[0], /\x1b\[32m INFO\x1b\[0m/);
  assert.equal((lines[0].match(/\x1b/g) ?? []).length, 2);
  assert.match(lines[0], /input\\u\{1b\}/);
  assert.doesNotMatch(lines[1], /\x1b/);
});

for (const format of ['json','text']) test(format + ' routes each level exactly once to stdout or stderr', t => {
  const stdout = [], stderr = [];
  for (const [stream, output] of [[process.stdout, stdout], [process.stderr, stderr]]) {
    const original = stream.write.bind(stream);
    t.mock.method(stream, 'write', (chunk, ...args) => {
      if (typeof chunk === 'string' && chunk.includes('split-fixture')) { output.push(chunk); return true; }
      return original(chunk, ...args);
    });
  }
  const logger = new AppLogger({ serviceName: 'split-fixture', format, splitErrorStream: true, level: 'trace' }, new TraceContextService());
  for (const level of ['verbose','debug','info','warn','error','fatal']) logger[level](level);
  assert.equal(stdout.length, 4);
  assert.equal(stderr.length, 2);
  if (format === 'json') {
    assert.deepEqual(stdout.map(line => JSON.parse(line).level), [10,20,30,40]);
    assert.deepEqual(stderr.map(line => JSON.parse(line).level), [50,60]);
  } else {
    assert.deepEqual(stdout.map(line => line.match(/Z\s+(TRACE|DEBUG|INFO|WARN) /)?.[1]), ['TRACE','DEBUG','INFO','WARN']);
    assert.deepEqual(stderr.map(line => line.match(/Z\s+(ERROR|FATAL) /)?.[1]), ['ERROR','FATAL']);
  }
});

test('custom destination and splitErrorStream are mutually exclusive', () => {
  const options = { serviceName: 'fixture', splitErrorStream: true, destination: { write() {} } };
  assert.throws(() => normalizeOptions(options), /splitErrorStream/);
  assert.throws(() => new AppLogger(options, new TraceContextService()), /splitErrorStream/);
});

test('text shows nested cause stacks once and honors redaction before formatting', () => {
  const lines = [];
  const options = { serviceName: 'fixture', format: 'text', destination: { write: line => lines.push(line) } };
  const cause = Object.assign(new Error('root'), { code: 'ECONNREFUSED' });
  cause.stack = 'Error: root\n    at root (root.js:1:2)';
  const err = new Error('outer', { cause });
  err.stack = 'Error: outer\n    at outer (outer.js:1:2)';
  new AppLogger(options, new TraceContextService()).error('failed', { err });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Caused by: Error: root\n/);
  assert.equal((lines[0].match(/at root/g) ?? []).length, 1);
  assert.match(lines[0], /ECONNREFUSED/);
  new AppLogger({ ...options, redact: { paths: ['err.cause.stack'], remove: true } }, new TraceContextService()).error('failed', { err });
  assert.doesNotMatch(lines[1], /at root|Caused by: Error: root/);
});
