import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext } from '../src/ontology.js';
import { neighbours } from '../src/ontology-query.js';

function ctx(): OntologyContext {
  const c = new OntologyContext();
  for (const name of ['A', 'B']) {
    c.registerObjectType({
      name, primaryKey: 'id', version: 1,
      properties: { id: { name: 'id', type: 'string', required: true } }
    });
  }
  c.registerLinkType({ name: 'owns', sourceType: 'A', targetType: 'B', cardinality: 'many-to-many' } as any);
  c.registerLinkType({ name: 'likes', sourceType: 'A', targetType: 'B', cardinality: 'many-to-many' } as any);
  c.putObject('A', { id: 'a1' });
  c.putObject('B', { id: 'b1' });
  c.putObject('B', { id: 'b2' });
  c.addLink('owns', 'a1', 'b1');
  c.addLink('likes', 'a1', 'b2');
  return c;
}

test('neighbours: direction filter separates out and in', () => {
  const c = ctx();
  const outs = neighbours(c, { type: 'A', id: 'a1' }, { direction: 'out' });
  assert.equal(outs.length, 2);
  assert.ok(outs.every(n => n.direction === 'out' && n.node.type === 'B'));
  assert.equal(neighbours(c, { type: 'A', id: 'a1' }, { direction: 'in' }).length, 0);
  const ins = neighbours(c, { type: 'B', id: 'b1' }, { direction: 'in' });
  assert.deepEqual(ins.map(n => [n.linkTypeName, n.node.id]), [['owns', 'a1']]);
});

test('neighbours: linkTypes filter restricts results; unknown type errors', () => {
  const c = ctx();
  const only = neighbours(c, { type: 'A', id: 'a1' }, { linkTypes: ['likes'] });
  assert.deepEqual(only.map(n => n.node.id), ['b2']);
  assert.throws(() => neighbours(c, { type: 'Nope', id: 'x' }), /./);
});
