import test from 'node:test';
import assert from 'node:assert/strict';
import { OntologyContext, verifyAuditChain } from '../src/ontology.js';
import { createCryptoOntology } from '../src/ontology-domain.js';

const ALICE = '0xA11CE00000000000000000000000000000000001';
const admin = { roles: ['admin'] };

function ctxWithAudit(): OntologyContext {
  const { context: ctx } = createCryptoOntology();
  ctx.putObject('Wallet', { address: ALICE, label: 'Whale 1', riskScore: 12 });
  ctx.executeAction('label_wallet', ALICE, { newLabel: 'One' }, admin);
  ctx.executeAction('label_wallet', ALICE, { newLabel: 'Two' }, admin);
  return ctx;
}

test('domain audit chain: valid after real actions, and tampered or reordered logs are rejected', () => {
  const ctx = ctxWithAudit();
  assert.equal(ctx.auditLog.length, 2);
  assert.equal(verifyAuditChain(ctx.auditLog).valid, true);

  const copy = JSON.parse(JSON.stringify(ctx.auditLog));
  copy[0].user = 'mallory';
  const tampered = verifyAuditChain(copy);
  assert.equal(tampered.valid, false);
  assert.equal(tampered.brokenAt, 0);

  const reordered = verifyAuditChain([ctx.auditLog[1], ctx.auditLog[0]]);
  assert.equal(reordered.valid, false);

  const dropped = verifyAuditChain(ctx.auditLog.slice(1));
  assert.equal(dropped.valid, false);
});

test('domain audit chain: snapshot with a tampered audit log fails to load', () => {
  const ctx = ctxWithAudit();
  const snap = JSON.parse(JSON.stringify(ctx.toSnapshot()));
  snap.auditLog[1].user = 'mallory';
  const { context: fresh } = createCryptoOntology();
  assert.throws(() => fresh.loadSnapshot(snap));
});
