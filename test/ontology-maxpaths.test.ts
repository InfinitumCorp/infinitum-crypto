import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';
import { findPaths, MAX_PATHS } from '../src/ontology-query.js';

function diamond(): OntologyContext {
  const c = new OntologyContext();
  for (const n of ['A', 'B', 'C']) {
    c.registerObjectType({ name: n, primaryKey: 'id', version: 1, properties: { id: { name: 'id', type: 'string', required: true } } });
  }
  c.registerLinkType({ name: 'ab', sourceType: 'A', targetType: 'B', cardinality: 'many-to-many' } as any);
  c.registerLinkType({ name: 'bc', sourceType: 'B', targetType: 'C', cardinality: 'many-to-many' } as any);
  c.putObject('A', { id: 'a' });
  c.putObject('C', { id: 'c' });
  for (const b of ['b1', 'b2', 'b3']) {
    c.putObject('B', { id: b });
    c.addLink('ab', 'a', b);
    c.addLink('bc', b, 'c');
  }
  return c;
}

test('findPaths: returns all shortest paths by default', () => {
  const paths = findPaths(diamond(), { type: 'A', id: 'a' }, { type: 'C', id: 'c' }, 2);
  assert.equal(paths.length, 3);
  assert.ok(paths.every((p) => p.steps.length === 2));
});

test('findPaths: maxPaths caps the result count', () => {
  const paths = findPaths(diamond(), { type: 'A', id: 'a' }, { type: 'C', id: 'c' }, 2, { maxPaths: 2 });
  assert.equal(paths.length, 2);
});

test('findPaths: rejects maxPaths outside 1..MAX_PATHS', () => {
  const c = diamond();
  const a = { type: 'A', id: 'a' };
  const t = { type: 'C', id: 'c' };
  for (const m of [0, -1, 1.5, MAX_PATHS + 1, NaN]) {
    assert.throws(() => findPaths(c, a, t, 2, { maxPaths: m }), /maxPaths must be/);
  }
});
