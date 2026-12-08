require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TraceContextService, AppLogger } = require('../dist');
test('isolates async contexts and protects reserved log fields', async () => {
  const context = new TraceContextService(), records=[];
  const logger = new AppLogger({serviceName:'test',format:'json',destination:{write:line=>records.push(JSON.parse(line))}},context);
  await Promise.all(['a','b'].map(requestId=>context.run({requestId},async()=>{ await new Promise(r=>setImmediate(r)); logger.info('test',{requestId:'override',service:'override'}); })));
  assert.deepEqual(records.map(r=>r.requestId).sort(),['a','b']); assert.ok(records.every(r=>r.service==='test')); assert.equal(context.get(),undefined);
});
for (const format of ['json', 'text']) test(`${format} destination failure is isolated`, () => {
  const logger = new AppLogger({
    serviceName: 'test', format,
    destination: { write() { throw new Error('broken'); } },
  }, new TraceContextService());
  assert.doesNotThrow(() => logger.info('test'));
});

test('stdout defaults to Spring-style text and supports explicit JSON', t => {
  const lines = [];
  const write = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, 'write', (chunk, ...args) => {
    if (typeof chunk === 'string' && (chunk.includes('[fin-knowledge]') || chunk.includes('"service":"json-fixture"'))) {
      lines.push(chunk);
      return true;
    }
    return write(chunk, ...args);
  });

  const context = new TraceContextService();
  const logger = new AppLogger({ serviceName: 'fin-knowledge' }, context);
  logger.emit('info', 'http.request.completed', {
    method: 'GET', path: '/fin-knowledge/finance/trend-industry', statusCode: 200, durationMs: 124.7,
    principal: { name: 'customer@example.test', id: 'user-42' },
  }, 'req-42');
  logger.emit('warn', 'http.request.completed', { method: 'GET', path: '/orders', durationMs: 1234.1 }, 'req-43');
  logger.emit('info', 'http.request.started', { method: 'GET', path: '/orders' }, 'req-44');
  logger.info('first line\nsecond line', { orderId: 42 });

  const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/;
  for (const line of lines) assert.match(line, timestamp);
  const prefix = (level, id) => ` ${level} ${process.pid} --- [fin-knowledge] [${id}] HttpLogLifecycle                         : `;
  assert.deepEqual(lines.map(line => line.replace(timestamp, '')), [
    `${prefix(' INFO', 'req:req-42')}[200][customer@example.test(user-42)][GET /fin-knowledge/finance/trend-industry][125ms]\n`,
    `${prefix(' WARN', 'req:req-43')}[-][anonymous(-1)][GET /orders][1234ms]\n`,
    `${prefix(' INFO', 'req:req-44')}[http.request.started][GET /orders]\n`,
    `${prefix(' INFO', '-')}[application.log] first line\\u{a}second line {"orderId":42}\n`,
  ]);

  new AppLogger({ serviceName: 'json-fixture', format: 'json' }, context).info('still JSON');
  assert.equal(JSON.parse(lines.at(-1)).msg, 'still JSON');
  assert.equal(JSON.parse(lines.at(-1)).level, 30);

  const records = [];
  const custom = new AppLogger({ serviceName: 'fin-knowledge', format: 'text', destination: {
    write(line) { records.push(line); },
  } }, context);
  custom.info('structured', { orderId: 42 });
  assert.match(records[0], /\[application.log\] structured \{"orderId":42\}\n$/);
  assert.equal(lines.length, 5);
});

test('AppLogger.error keeps stack frames on separate text lines in one write', () => {
  const lines = [];
  const context = new TraceContextService();
  const logger = new AppLogger({
    serviceName: 'fin-knowledge',
    destination: { write(line) { lines.push(line); } },
  }, context);
  const err = new Error('Database timeout');
  err.stack = 'Error: Database timeout\r\n    at loadTrend (trend.service.ts:42:11)\n    at controller\u001b';
  context.run({ requestId: 'req-42' }, () => {
    logger.error('Failed to load industry trend', { err, industryId: 'banking' });
  });

  assert.equal(lines.length, 1);
  assert.match(lines[0], /Z ERROR \d+ --- \[fin-knowledge\] \[req:req-42\]/);
  assert.ok(lines[0].endsWith(
    '[application.log] Failed to load industry trend ' +
    '{"err":{"type":"Error","message":"Database timeout"},"industryId":"banking"}\n' +
    '    Error: Database timeout\n' +
    '        at loadTrend (trend.service.ts:42:11)\n' +
    '        at controller\\u{1b}\n',
  ));

  logger.emit('error', 'finance.trend.failed', { message: 'Failed to load industry trend', err });
  assert.match(lines.at(-1), /\[finance\.trend\.failed\].+\n    Error: Database timeout\n/);

  const redacted = new AppLogger({
    serviceName: 'fin-knowledge',
    redact: { paths: ['err.stack'], remove: true },
    destination: { write(line) { lines.push(line); } },
  }, context);
  redacted.error('Failed to load industry trend', { err });
  assert.equal(lines.at(-1).split('\n').length, 2);
  assert.doesNotMatch(lines.at(-1), /at loadTrend/);

  const json = new AppLogger({
    serviceName: 'fin-knowledge', format: 'json',
    destination: { write(line) { lines.push(line); } },
  }, context);
  json.error('Failed to load industry trend', { err });
  assert.equal(lines.at(-1).split('\n').length, 2);
  assert.equal(JSON.parse(lines.at(-1)).err.stack, err.stack);
});
