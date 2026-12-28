import test from 'node:test';
import assert from 'node:assert/strict';
import { ONTOLOGY_TOOLS } from '../src/ontology-api.js';

test('every tool descriptor has a description and required fields declared in properties', () => {
  for (const t of ONTOLOGY_TOOLS) {
    assert.ok(t.description.length > 0, t.name);
    assert.equal(t.inputSchema.type, 'object');
    for (const r of t.inputSchema.required) {
      assert.ok(r in t.inputSchema.properties, `${t.name}: required "${r}" missing from properties`);
    }
  }
});
