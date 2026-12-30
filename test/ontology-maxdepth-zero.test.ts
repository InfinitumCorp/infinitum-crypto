import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';
import { findPaths } from '../src/ontology-query.js';

test('findPaths: depth 0 and depth 7 are rejected', () => {
  const c = new OntologyContext();
  c.registerObjectType({ name: 'A', primaryKey: 'id', version: 1, properties: { id: { name: 'id', type: 'string', required: true } } });
  c.putObject('A', { id: 'x' });
  c.putObject('A', { id: 'y' });
  for (const d of [0, 7]) {
    assert.throws(() => findPaths(c, { type: 'A', id: 'x' }, { type: 'A', id: 'y' }, d), /maxDepth must be an integer 1\.\.6/);
  }
});
