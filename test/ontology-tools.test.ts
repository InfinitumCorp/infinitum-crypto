import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OntologyApiServer } from '../src/ontology-api.js';
import { OntologyContext } from '../src/ontology.js';

test('listTools describes every tool handled by handleToolCall', () => {
  const api = new OntologyApiServer(new OntologyContext());
  const tools = api.listTools();
  const src = readFileSync(new URL('../../src/ontology-api.ts', import.meta.url), 'utf8');
  const handled = [...src.matchAll(/case '(ontology_[a-z_]+)'/g)].map(m => m[1]).sort();
  assert.deepEqual(tools.map(t => t.name).sort(), handled);
  for (const t of tools) {
    assert.ok(t.description.length > 5);
    assert.equal(t.inputSchema.type, 'object');
    for (const r of t.inputSchema.required) assert.ok(r in t.inputSchema.properties, `${t.name}.${r}`);
  }
});

test('listTools returns copies and unknown tools still fail cleanly', () => {
  const api = new OntologyApiServer(new OntologyContext());
  api.listTools()[0].name = 'x';
  assert.equal(api.listTools()[0].name, 'ontology_get_object');
  assert.equal(api.handleToolCall({ tool: 'nope', arguments: {} }).success, false);
});

test('tool names are unique and prefixed, and a missing required argument fails cleanly', () => {
  const api = new OntologyApiServer(new OntologyContext());
  const names = api.listTools().map(t => t.name);
  assert.equal(new Set(names).size, names.length);
  for (const n of names) assert.match(n, /^ontology_[a-z_]+$/);
  const res = api.handleToolCall({ tool: 'ontology_get_object', arguments: {} });
  assert.equal(res.success, false);
});
