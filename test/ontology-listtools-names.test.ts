import test from 'node:test';
import assert from 'node:assert/strict';
import { ONTOLOGY_TOOLS } from '../src/ontology-api.js';

test('ONTOLOGY_TOOLS names are non-empty and unique', () => {
  const names = ONTOLOGY_TOOLS.map((t) => t.name);
  assert.ok(names.length > 0);
  assert.equal(new Set(names).size, names.length);
  for (const n of names) assert.match(n, /^[a-z][a-z0-9_.-]*$/i);
});
