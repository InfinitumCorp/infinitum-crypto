import test from 'node:test';
import assert from 'node:assert/strict';
import { createCryptoOntology } from '../src/ontology-domain.js';

const admin = { roles: ['admin'] };

test('action on a missing target object throws and leaves no audit entry', () => {
  const { context: ctx } = createCryptoOntology();
  assert.throws(
    () => ctx.executeAction('label_wallet', '0xMISSING', { newLabel: 'X' }, admin),
    /not found for action label_wallet/
  );
  assert.equal(ctx.auditLog.length, 0);
});

test('dry-run on a missing target also fails and an unknown action name is rejected', () => {
  const { context: ctx } = createCryptoOntology();
  assert.throws(() => ctx.executeAction('track_asset', 'NOPE', { tracked: true }, admin, { dryRun: true } as any), /not found/);
  assert.throws(() => ctx.executeAction('no_such_action', 'x', {}, admin));
  assert.equal(ctx.auditLog.length, 0);
});
