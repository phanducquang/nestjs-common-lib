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
