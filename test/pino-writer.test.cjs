const assert = require('node:assert/strict');
const { test } = require('node:test');
const { AppLogger, TraceContextService } = require('../dist');

test('JSON maps Pino levels and application messages and protects reserved keys', () => {
  const lines = [];
  const logger = new AppLogger({
    serviceName: 'fin-knowledge',
    format: 'json',
    redact: ['customer.token'],
    destination: { write(line) { lines.push(line); } },
  }, new TraceContextService());
  const customer = Object.freeze({ token: 'secret', id: 42 });

  for (const level of ['debug', 'info', 'warn', 'error']) {
    logger[level]('Loaded trend', { customer, level: 999, msg: 'ignored' });
  }
  assert.deepEqual(lines.map(line => JSON.parse(line).level), [20, 30, 40, 50]);
  for (const line of lines) {
    assert.equal((line.match(/"level":/g) ?? []).length, 1);
    assert.equal((line.match(/"msg":/g) ?? []).length, 1);
    const { level, timestamp, ...output } = JSON.parse(line);
    assert.match(timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.deepEqual(output, {
      event: 'application.log',
      service: 'fin-knowledge',
      msg: 'Loaded trend',
      customer: { token: '[Redacted]', id: 42 },
    });
  }
  assert.equal(customer.token, 'secret');
  logger.emit('info', 'custom.event', { message: 'event metadata' });
  const custom = JSON.parse(lines.at(-1));
  assert.equal(custom.message, 'event metadata');
  assert.equal(custom.msg, undefined);
  logger.emit('info', 'application.log', { message: { code: 'structured' } });
  assert.deepEqual(JSON.parse(lines.at(-1)).message, { code: 'structured' });
});

test('Pino redaction and level filtering run before Spring-style text formatting', () => {
  const lines = [];
  const options = {
    serviceName: 'fin-knowledge',
    format: 'text',
    loggerName: 'v.a.s.c.security.RequestFilter',
    level: 'warn',
    redact: { paths: ['principal.name', 'customer.token'], censor: '***' },
    destination: { write(line) { lines.push(line); } },
  };
  const logger = new AppLogger(options, new TraceContextService());
  logger.info('filtered');
  logger.warn('slow\noperation', { customer: { token: 'secret-token' } });
  const fields = {
    statusCode: 403, method: 'GET', path: '/fin-knowledge/v2/news/info', durationMs: 384,
    principal: { name: 'private-customer', id: 'user-42' },
  };
  logger.emit('warn', 'http.request.completed', fields, 'req-42');
  logger.emit('warn', 'http.request.completed', { ...fields, principal: undefined }, 'req-43');
  const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/;
  const prefix = id => `  WARN ${process.pid} --- [fin-knowledge] [${id}] v.a.s.c.security.RequestFilter           : `;
  for (const line of lines) assert.match(line, timestamp);
  assert.deepEqual(lines.map(line => line.replace(timestamp, '')), [
    prefix('-') + '[application.log] slow\\u{a}operation {"customer":{"token":"***"}}\n',
    prefix('req:req-42') + '[403][***(user-42)][GET /fin-knowledge/v2/news/info][384ms]\n',
    prefix('req:req-43') + '[403][anonymous(-1)][GET /fin-knowledge/v2/news/info][384ms]\n',
  ]);
  const removing = new AppLogger({
    ...options, redact: { paths: ['principal.name'], remove: true },
  }, new TraceContextService());
  removing.emit('warn', 'http.request.completed', fields, 'req-44');
  assert.match(lines.at(-1), /\[403\]\[anonymous\(-1\)\]/);
});
