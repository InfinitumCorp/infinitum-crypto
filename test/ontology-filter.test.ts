import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesFilter, validateFilter } from '../src/ontology-query.js';

test('matchesFilter: missing, inherited and mismatched-type values', () => {
  const o = { a: 5, s: 'Hello', n: null };
  assert.equal(matchesFilter(o, { property: 'constructor', op: 'exists' }), false);
  assert.equal(matchesFilter(o, { property: 'n', op: 'exists' }), false);
  assert.equal(matchesFilter(o, { property: 'a', op: 'exists', value: false }), false);
  assert.equal(matchesFilter(o, { property: 'zz', op: 'exists', value: false }), true);
  assert.equal(matchesFilter(o, { property: 'a', op: 'gt', value: '1' }), false);
  assert.equal(matchesFilter(o, { property: 'zz', op: 'lt', value: 1 }), false);
  assert.equal(matchesFilter(o, { property: 's', op: 'contains', value: 'ELL' }), true);
  assert.equal(matchesFilter(o, { property: 's', op: 'prefix', value: 'hel' }), false);
  assert.equal(matchesFilter(o, { property: 'a', op: 'in', value: [1, 5] }), true);
  assert.equal(matchesFilter(o, { property: 'zz', op: 'neq', value: 1 }), true);
});

test('validateFilter rejects malformed filters', () => {
  assert.throws(() => validateFilter(null as any), /property name/);
  assert.throws(() => validateFilter({ property: '', op: 'eq' }), /property name/);
  assert.throws(() => validateFilter({ property: 'a', op: 'like' as any }), /Unknown filter op/);
  assert.throws(() => validateFilter({ property: 'a', op: 'in', value: 1 }), /array/);
  assert.throws(() => validateFilter({ property: 'a', op: 'prefix', value: 1 }), /string/);
  assert.throws(() => validateFilter({ property: 'a', op: 'gt', value: true }), /number or string/);
});

test('matchesFilter: string range comparisons and neq on missing property', () => {
  const o = { name: 'beta' };
  assert.equal(matchesFilter(o, { property: 'name', op: 'gt', value: 'alpha' }), true);
  assert.equal(matchesFilter(o, { property: 'name', op: 'lte', value: 'alpha' }), false);
  assert.equal(matchesFilter(o, { property: 'name', op: 'gte', value: 'beta' }), true);
  assert.equal(matchesFilter(o, { property: 'missing', op: 'neq', value: 'x' }), true);
  assert.equal(matchesFilter(o, { property: 'name', op: 'neq', value: 'beta' }), false);
});

test('matchesFilter: gte/lte boundaries and empty in-list', () => {
  const o = { a: 5 };
  assert.equal(matchesFilter(o, { property: 'a', op: 'gte', value: 5 }), true);
  assert.equal(matchesFilter(o, { property: 'a', op: 'lte', value: 5 }), true);
  assert.equal(matchesFilter(o, { property: 'a', op: 'gt', value: 5 }), false);
  assert.equal(matchesFilter(o, { property: 'a', op: 'in', value: [] }), false);
});

test('matchesFilter: gte/lte are inclusive and NaN never satisfies a range', () => {
  const o = { n: 5 };
  assert.equal(matchesFilter(o, { property: 'n', op: 'gte', value: 5 }), true);
  assert.equal(matchesFilter(o, { property: 'n', op: 'lte', value: 5 }), true);
  assert.equal(matchesFilter(o, { property: 'n', op: 'gt', value: 5 }), false);
  assert.equal(matchesFilter(o, { property: 'n', op: 'lt', value: 5 }), false);
  for (const op of ['gt', 'gte', 'lt', 'lte'] as const) {
    assert.equal(matchesFilter({ n: NaN }, { property: 'n', op, value: 1 }), false);
    assert.equal(matchesFilter(o, { property: 'n', op, value: NaN }), false);
  }
});

test('matchesFilter: contains/prefix reject non-string values; validateFilter requires string operands', () => {
  const o = { n: 123, s: 'abc' };
  assert.equal(matchesFilter(o, { property: 'n', op: 'contains', value: '12' }), false);
  assert.equal(matchesFilter(o, { property: 'n', op: 'prefix', value: '1' }), false);
  assert.equal(matchesFilter(o, { property: 's', op: 'prefix', value: '' }), true);
  assert.equal(matchesFilter(o, { property: 'zz', op: 'eq', value: undefined }), true);
  assert.throws(() => validateFilter({ property: 's', op: 'contains', value: 5 }), /needs a string value/);
  assert.throws(() => validateFilter({ property: 's', op: 'prefix', value: null }), /needs a string value/);
  assert.throws(() => validateFilter({ property: 's', op: 'gt', value: true }), /number or string/);
});
