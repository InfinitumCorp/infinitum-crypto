import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';

const t = (name: string) => ({
  name, primaryKey: 'id', version: 1,
  properties: { id: { name: 'id', type: 'string' as const } }
});

function build(cardinality: 'one-to-one' | 'one-to-many' | 'many-to-one' | 'many-to-many') {
  const ctx = new OntologyContext();
  ctx.registerObjectType(t('A'));
  ctx.registerObjectType(t('B'));
  ctx.registerLinkType({ name: 'a-b', sourceType: 'A', targetType: 'B', cardinality } as any);
  for (const id of ['a1', 'a2']) ctx.putObject('A', { id });
  for (const id of ['b1', 'b2']) ctx.putObject('B', { id });
  return ctx;
}

test('duplicate link is ignored and unknown endpoints are rejected', () => {
  const ctx = build('many-to-many');
  assert.equal(ctx.addLink('a-b', 'a1', 'b1'), true);
  assert.equal(ctx.addLink('a-b', 'a1', 'b1'), false);
  assert.throws(() => ctx.addLink('a-b', 'zz', 'b1'), /source A zz not found/);
  assert.throws(() => ctx.addLink('a-b', 'a1', 'zz'), /target B zz not found/);
  assert.throws(() => ctx.addLink('nope', 'a1', 'b1'), /not registered/);
});

test('one-to-one rejects a second target and a second source', () => {
  const ctx = build('one-to-one');
  ctx.addLink('a-b', 'a1', 'b1');
  assert.throws(() => ctx.addLink('a-b', 'a1', 'b2'), /already has a target/);
  assert.throws(() => ctx.addLink('a-b', 'a2', 'b1'), /already has a source/);
});

test('many-to-one allows shared target but not a second target per source', () => {
  const ctx = build('many-to-one');
  ctx.addLink('a-b', 'a1', 'b1');
  ctx.addLink('a-b', 'a2', 'b1');
  assert.throws(() => ctx.addLink('a-b', 'a1', 'b2'), /already has a target/);
});

test('one-to-many allows many targets per source but not a shared target', () => {
  const ctx = build('one-to-many');
  ctx.addLink('a-b', 'a1', 'b1');
  ctx.addLink('a-b', 'a1', 'b2');
  assert.throws(() => ctx.addLink('a-b', 'a2', 'b1'), /already has a source/);
});
