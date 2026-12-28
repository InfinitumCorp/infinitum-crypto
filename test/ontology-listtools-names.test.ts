import test from 'node:test';
import assert from 'node:assert/strict';
import { ONTOLOGY_TOOLS } from '../src/ontology-api.js';

test('ONTOLOGY_TOOLS names are non-empty and unique', () => {
  const names = ONTOLOGY_TOOLS.map((t) => t.name);
  assert.ok(names.length > 0);
  assert.equal(new Set(names).size, names.length);
  for (const n of names) assert.match(n, /^[a-z][a-z0-9_.-]*$/i);
});

test('ONTOLOGY_TOOLS descriptors are well-formed: description set and required keys declared', () => {
  for (const t of ONTOLOGY_TOOLS) {
    assert.ok(t.description.trim().length > 0, `${t.name} needs a description`);
    assert.equal(t.inputSchema.type, 'object');
    for (const r of t.inputSchema.required) {
      assert.ok(Object.prototype.hasOwnProperty.call(t.inputSchema.properties, r), `${t.name} requires undeclared '${r}'`);
    }
  }
});
