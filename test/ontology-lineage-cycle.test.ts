import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';

const edge = (u: string, d: string, extra = {}) => ({
  upstreamId: u, upstreamType: 'source', downstreamId: d, downstreamType: 'consumer',
  transformation: 't', timestamp: 1, ...extra
});

test('lineage rejects cycles, self-loops and ignores exact duplicates', () => {
  const ctx = new OntologyContext();
  assert.equal(ctx.addLineage(edge('a', 'b')), true);
  assert.equal(ctx.addLineage(edge('b', 'c')), true);
  assert.equal(ctx.addLineage(edge('a', 'b')), false);
  assert.throws(() => ctx.addLineage(edge('c', 'a')), /cycle/);
  assert.throws(() => ctx.addLineage(edge('a', 'a')), /self-loop/);
});

test('lineage rejects malformed edges and bad maxDepth', () => {
  const ctx = new OntologyContext();
  assert.throws(() => ctx.addLineage(edge('a', 'b', { timestamp: -1 })), /timestamp/);
  assert.throws(() => ctx.addLineage(edge('a', 'b', { timestamp: NaN })), /timestamp/);
  assert.throws(() => ctx.addLineage(edge('', 'b')), /upstreamId/);
  assert.throws(() => ctx.addLineage(edge('a', 'b', { upstreamField: '' })), /upstreamField/);
  ctx.addLineage(edge('a', 'b'));
  assert.throws(() => ctx.getFieldImpact('a', undefined, 0), /maxDepth/);
  assert.throws(() => ctx.getFieldImpact('a', undefined, 65), /maxDepth/);
  assert.equal(ctx.getFieldImpact('a').length, 1);
});
