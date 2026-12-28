import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';

function build(): OntologyContext {
  const ctx = new OntologyContext();
  ctx.registerObjectType({ name: 'Person', primaryKey: 'id', version: 1, properties: { id: { name: 'id', type: 'string', required: true } } });
  ctx.registerObjectType({ name: 'Passport', primaryKey: 'id', version: 1, properties: { id: { name: 'id', type: 'string', required: true } } });
  ctx.registerLinkType({ name: 'has_passport', sourceType: 'Person', targetType: 'Passport', cardinality: 'one-to-one' });
  for (const id of ['p1', 'p2']) ctx.putObject('Person', { id });
  for (const id of ['x1', 'x2']) ctx.putObject('Passport', { id });
  ctx.addLink('has_passport', 'p1', 'x1');
  return ctx;
}

test('loadSnapshot rejects links that violate cardinality and leaves state untouched', () => {
  const src = build();
  const bad: any = structuredClone(src.toSnapshot());
  bad.links.push({ linkTypeName: 'has_passport', sourceId: 'p1', targetId: 'x2' });
  const target = build();
  const before = target.toSnapshot();
  assert.throws(() => target.loadSnapshot(bad));
  assert.deepEqual(target.toSnapshot(), before);

  const bad2: any = structuredClone(src.toSnapshot());
  bad2.links.push({ linkTypeName: 'has_passport', sourceId: 'p2', targetId: 'x1' });
  assert.throws(() => target.loadSnapshot(bad2));
  assert.deepEqual(target.toSnapshot(), before);
});
