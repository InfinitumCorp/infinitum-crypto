import test from 'node:test';
import assert from 'node:assert/strict';
import { ONTOLOGY_TOOLS } from '../src/ontology-api.js';
import { createCryptoOntology } from '../src/ontology-domain.js';

// Schema-driven: every enum-typed property declared in any tool descriptor must be
// enforced at call time, so descriptors and runtime validation cannot drift.
test('every enum property in ONTOLOGY_TOOLS rejects out-of-enum values', () => {
  const { api } = createCryptoOntology({});
  let checked = 0;
  for (const t of ONTOLOGY_TOOLS) {
    for (const [prop, schema] of Object.entries<any>(t.inputSchema.properties)) {
      if (!Array.isArray(schema?.enum)) continue;
      const args: Record<string, any> = {};
      for (const r of t.inputSchema.required) {
        const ty = (t.inputSchema.properties[r] as any)?.type;
        args[r] = ty === 'object' ? { type: 'Wallet', id: 'x' } : ty === 'number' ? 1 : ty === 'array' ? [] : ty === 'boolean' ? true : 'x';
      }
      args[prop] = '__not_in_enum__';
      const res = api.handleToolCall({ tool: t.name, arguments: args, user: { roles: ['admin'] } });
      assert.equal(res.success, false, `${t.name}.${prop} accepted an invalid enum value`);
      assert.match(res.error || '', /must be one of/, `${t.name}.${prop}`);
      checked++;
    }
  }
  assert.ok(checked >= 4, `expected several enum properties, saw ${checked}`);
});
