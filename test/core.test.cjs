require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TraceContextService, AopLogger } = require('../dist');
test('isolates async contexts and protects reserved log fields', async () => {
  const context = new TraceContextService(), records=[];
  const logger = new AopLogger({serviceName:'test',writer:{write:r=>records.push(r)}},context);
  await Promise.all(['a','b'].map(requestId=>context.run({requestId},async()=>{ await new Promise(r=>setImmediate(r)); logger.info('test',{requestId:'override',service:'override'}); })));
  assert.deepEqual(records.map(r=>r.requestId).sort(),['a','b']); assert.ok(records.every(r=>r.service==='test')); assert.equal(context.get(),undefined);
});
test('writer failure is isolated',()=>{const logger=new AopLogger({serviceName:'test',writer:{write(){throw Error('broken')}}},new TraceContextService());assert.doesNotThrow(()=>logger.info('test'));});

test('stdout formats access and application logs and retains the default JSON output', t => {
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
  const logger = new AopLogger({ serviceName: 'fin-knowledge', format: 'text' }, context);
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

  new AopLogger({ serviceName: 'json-fixture' }, context).info('still JSON');
  assert.equal(JSON.parse(lines.at(-1)).message, 'still JSON');

  const records = [];
  const custom = new AopLogger({ serviceName: 'fin-knowledge', format: 'text', writer: {
    write(record) { records.push(record); },
  } }, context);
  custom.info('structured', { orderId: 42 });
  assert.equal(records[0].event, 'application.log');
  assert.equal(records[0].orderId, 42);
  assert.equal(lines.length, 5);
});
