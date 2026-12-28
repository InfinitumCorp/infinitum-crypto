import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';

function ctx(): OntologyContext {
  const c = new OntologyContext();
  c.registerObjectType({
    name: 'Wallet', primaryKey: 'address', version: 1,
    properties: {
      address: { name: 'address', type: 'string', required: true },
      label: { name: 'label', type: 'string' }
    }
  });
  return c;
}

test('putObject stores a copy: mutating the input afterwards does not change stored data', () => {
  const c = ctx();
  const input: Record<string, any> = { address: '0xaaa', label: 'a' };
  c.putObject('Wallet', input);
  input.label = 42;
  assert.equal(c.getObject('Wallet', '0xaaa')!.label, 'a');
});

test('getObject returns a copy: mutating the result cannot bypass validation', () => {
  const c = ctx();
  c.putObject('Wallet', { address: '0xaaa', label: 'a' });
  const got = c.getObject('Wallet', '0xaaa')!;
  got.label = 42;
  assert.equal(c.getObject('Wallet', '0xaaa')!.label, 'a');
});

test('putObject with same primary key overwrites a single record', () => {
  const c = ctx();
  c.putObject('Wallet', { address: '0xaaa', label: 'a' });
  c.putObject('Wallet', { address: '0xaaa', label: 'b' });
  assert.equal(c.searchObjects('Wallet', () => true).length, 1);
  assert.equal(c.getObject('Wallet', '0xaaa')!.label, 'b');
});

test('searchObjects returns copies and predicate mutations do not persist', () => {
  const c = ctx();
  c.putObject('Wallet', { address: '0xaaa', label: 'a' });
  const hits = c.searchObjects('Wallet', (o) => { o.label = 99; return true; });
  hits[0].label = 100;
  assert.equal(c.getObject('Wallet', '0xaaa')!.label, 'a');
});
