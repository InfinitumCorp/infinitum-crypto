import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';

const def = (deprecated: boolean, version: number) => ({
  name: 'Legacy', primaryKey: 'id', version, deprecated,
  properties: { id: { name: 'id', type: 'string' as const }, note: { name: 'note', type: 'string' as const } }
});

test('deprecated object types reject new objects but allow updates', () => {
  const ctx = new OntologyContext();
  ctx.registerObjectType(def(false, 1));
  ctx.putObject('Legacy', { id: 'a', note: 'x' });
  ctx.registerObjectType(def(true, 2));
  assert.throws(() => ctx.putObject('Legacy', { id: 'b', note: 'y' }), /deprecated/);
  ctx.putObject('Legacy', { id: 'a', note: 'updated' });
  assert.equal(ctx.getObject('Legacy', 'a')?.note, 'updated');
  assert.equal(ctx.getObject('Legacy', 'b'), undefined);
});

test('snapshot round-trip restores data of a deprecated type', () => {
  const ctx = new OntologyContext();
  ctx.registerObjectType(def(false, 1));
  ctx.putObject('Legacy', { id: 'a', note: 'x' });
  ctx.registerObjectType(def(true, 2));
  const snap = ctx.toSnapshot();
  const fresh = new OntologyContext();
  fresh.registerObjectType(def(false, 1));
  fresh.registerObjectType(def(true, 2));
  fresh.loadSnapshot(snap);
  assert.equal(fresh.getObject('Legacy', 'a')?.note, 'x');
});
