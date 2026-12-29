import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyApiServer, ONTOLOGY_TOOLS } from '../src/ontology-api.js';
import { OntologyContext } from '../src/ontology.js';

test('every advertised tool is dispatched (never "Unknown tool") when given placeholder args', () => {
  const api = new OntologyApiServer(new OntologyContext());
  for (const t of ONTOLOGY_TOOLS) {
    const args: Record<string, any> = {};
    for (const r of t.inputSchema.required) {
      const spec = t.inputSchema.properties[r];
      args[r] = spec.type === 'object' ? { type: 'x', id: 'y' } : spec.type === 'number' ? 1 : 'x';
    }
    const res = api.handleToolCall({ tool: t.name, arguments: args });
    assert.ok(!/^Unknown tool/.test(res.error || ''), `${t.name} not dispatched`);
  }
});

test('wrong argument types and enum values are rejected before execution', () => {
  const api = new OntologyApiServer(new OntologyContext());
  const a = api.handleToolCall({ tool: 'ontology_get_object', arguments: { typeName: 5, id: 'x' } });
  assert.equal(a.success, false);
  assert.match(a.error!, /must be of type string/);
  const b = api.handleToolCall({ tool: 'ontology_neighbours', arguments: { type: 'A', id: '1', direction: 'sideways' } });
  assert.equal(b.success, false);
  assert.match(b.error!, /must be one of/);
});
