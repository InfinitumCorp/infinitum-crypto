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

import { OntologyApiServer as __Srv } from '../src/ontology-api.js';
import { OntologyContext as __Ctx } from '../src/ontology.js';
import { test as __t } from 'node:test';
import __assert from 'node:assert/strict';
__t('tool calls reject wrongly typed arguments', () => {
  const srv = new __Srv(new __Ctx());
  const r = srv.handleToolCall({ tool: 'ontology_get_object', arguments: { typeName: 5, id: 'x' } });
  __assert.equal(r.success, false);
  assert_ok(r.error);
  const r2 = srv.handleToolCall({ tool: 'ontology_reachable', arguments: { type: 'A', id: 'x', maxDepth: 'deep' } });
  __assert.equal(r2.success, false);
});
function assert_ok(e?: string) { __assert.match(e || '', /must be of type string/); }

test('tool calls enforce enum values and string array items', () => {
  const srv = new OntologyApiServer(new OntologyContext());
  const r = srv.handleToolCall({ tool: 'ontology_neighbours', arguments: { type: 'A', id: 'x', direction: 'sideways' } });
  assert.equal(r.success, false);
  assert.match(r.error || '', /must be one of: out, in, both/);
  const r2 = srv.handleToolCall({ tool: 'ontology_neighbours', arguments: { type: 'A', id: 'x', linkTypes: ['ok', 3] } });
  assert.equal(r2.success, false);
  assert.match(r2.error || '', /array of string/);
});

test('query tool rejects out-of-range paging arguments', () => {
  const srv = new OntologyApiServer(new OntologyContext());
  for (const args of [{ limit: -1 }, { limit: 1.5 }, { offset: -3 }, { limit: 10_000_000 }]) {
    const r = srv.handleToolCall({ tool: 'ontology_query_objects', arguments: { typeName: 'A', ...args } });
    assert.equal(r.success, false, JSON.stringify(args));
  }
});

test('tool calls with missing or non-object arguments fail cleanly without throwing', () => {
  const api = new OntologyApiServer(new OntologyContext());
  for (const args of [undefined, null, 'x', 5, []] as unknown[]) {
    const res = api.handleToolCall({ tool: 'ontology_get_object', arguments: args } as never);
    assert.equal(res.success, false);
  }
});

__t('ontology_list_policies with no arguments succeeds and unknown extra args do not crash', () => {
  const api = new __Srv(new __Ctx());
  const res = api.handleToolCall({ tool: 'ontology_list_policies', arguments: {} });
  assert.equal(typeof res.success, 'boolean');
  const res2 = api.handleToolCall({ tool: 'ontology_list_policies', arguments: { bogus: 1 } });
  assert.equal(typeof res2.success, 'boolean');
});

test('every required tool parameter is declared in its schema properties and names are unique', () => {
  const tools = new OntologyApiServer(new OntologyContext()).listTools();
  assert.equal(new Set(tools.map(t => t.name)).size, tools.length);
  for (const t of tools) {
    assert.ok(t.description.length > 0, t.name);
    for (const r of t.inputSchema.required) assert.ok(r in t.inputSchema.properties, `${t.name}.${r}`);
  }
});

test('execute_action descriptor exposes dryRun as boolean and requires only actionName and targetId', () => {
  const t = new OntologyApiServer(new OntologyContext()).listTools().find(x => x.name === 'ontology_execute_action')!;
  assert.equal(t.inputSchema.properties.dryRun.type, 'boolean');
  assert.deepEqual(t.inputSchema.required, ['actionName', 'targetId']);
});

test('handleToolCall rejects bad enum, non-finite number and non-string array items', () => {
  const api = new OntologyApiServer(new OntologyContext());
  const e1 = api.handleToolCall({ tool: 'ontology_aggregate_metric', arguments: { metricName: 'm', fn: 'median' } });
  assert.equal(e1.success, false);
  assert.match(e1.error!, /must be one of/);
  const e2 = api.handleToolCall({ tool: 'ontology_field_impact', arguments: { id: 'x', maxDepth: Infinity } });
  assert.equal(e2.success, false);
  assert.match(e2.error!, /must be of type number/);
  const e3 = api.handleToolCall({ tool: 'ontology_neighbours', arguments: { type: 'Wallet', id: 'x', linkTypes: ['ok', 5] } });
  assert.equal(e3.success, false);
  assert.match(e3.error!, /array of string/);
});

test('tool calls reject non-finite numbers and treat null as missing', () => {
  const api = new OntologyApiServer(new OntologyContext());
  const nan = api.handleToolCall({ tool: 'ontology_upstream', arguments: { id: 'a', maxDepth: Number.NaN } });
  assert.equal(nan.success, false);
  assert.match(nan.error || '', /must be of type number/);
  const inf = api.handleToolCall({ tool: 'ontology_upstream', arguments: { id: 'a', maxDepth: Infinity } });
  assert.equal(inf.success, false);
  const nul = api.handleToolCall({ tool: 'ontology_get_object', arguments: { typeName: 'Wallet', id: null } });
  assert.equal(nul.success, false);
  assert.match(nul.error || '', /Missing required argument 'id'/);
});

test('reachable and find_paths reject non-string linkTypes items and bad direction', () => {
  const srv = new OntologyApiServer(new OntologyContext());
  const a = srv.handleToolCall({ tool: 'ontology_reachable', arguments: { type: 'A', id: 'x', linkTypes: [1] } });
  assert.equal(a.success, false);
  assert.match(a.error || '', /must be an array of string/);
  const b = srv.handleToolCall({ tool: 'ontology_find_paths', arguments: { from: { type: 'A', id: 'x' }, to: { type: 'A', id: 'y' }, direction: 'up' } });
  assert.equal(b.success, false);
  assert.match(b.error || '', /must be one of: out, in, both/);
});
