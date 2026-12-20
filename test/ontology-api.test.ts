import test from 'node:test';
import assert from 'node:assert';
import { OntologyContext, ObjectTypeDefinition, LinkTypeDefinition, MetricDefinition, ActionDefinition } from '../src/ontology.js';
import { OntologyApiServer } from '../src/ontology-api.js';

test('OntologyApiServer handles agent tools correctly', () => {
  const ctx = new OntologyContext();

  // Register Wallet object type
  const walletType: ObjectTypeDefinition = {
    name: 'Wallet',
    primaryKey: 'address',
    properties: {
      address: { name: 'address', type: 'address', required: true },
      label: { name: 'label', type: 'string', required: false }
    },
    version: 1
  };
  ctx.registerObjectType(walletType);

  // Register action
  const labelAction: ActionDefinition = {
    name: 'label_wallet',
    targetObjectType: 'Wallet',
    parameters: { label: 'string' },
    policyCheck: (user, obj, params) => user.roles.includes('admin'),
    execute: (obj, params) => ({ ...obj, label: params.label })
  };
  ctx.registerAction(labelAction);

  // Register metric
  const portfolioMetric: MetricDefinition = {
    name: 'portfolio_value',
    targetObjectType: 'Wallet',
    computation: (obj) => obj.value || 1000
  };
  ctx.registerMetric(portfolioMetric);

  // Put a test object
  ctx.putObject('Wallet', { address: '0x123...', label: 'unlabeled', value: 5000 });

  const server = new OntologyApiServer(ctx);

  // 1. Test get object tool
  const getRes = server.handleToolCall({
    tool: 'ontology_get_object',
    arguments: { typeName: 'Wallet', id: '0x123...' }
  });
  assert.strictEqual(getRes.success, true);
  assert.strictEqual(getRes.data.label, 'unlabeled');

  // 2. Test compute metric tool
  const metricRes = server.handleToolCall({
    tool: 'ontology_compute_metric',
    arguments: { metricName: 'portfolio_value', objectId: '0x123...' }
  });
  assert.strictEqual(metricRes.success, true);
  assert.strictEqual(metricRes.data.value, 5000);

  // 3. Test action dry-run (no role admin needed for dryRun? policy check runs regardless)
  const dryRunRes = server.handleToolCall({
    tool: 'ontology_execute_action',
    arguments: { actionName: 'label_wallet', targetId: '0x123...', params: { label: 'whale' }, dryRun: true },
    user: { roles: ['admin'] }
  });
  assert.strictEqual(dryRunRes.success, true);
  assert.strictEqual(dryRunRes.data.label, 'whale');
  // Verify state did not change
  assert.strictEqual(ctx.getObject('Wallet', '0x123...')!.label, 'unlabeled');

  // 4. Test action commit with admin role
  const execRes = server.handleToolCall({
    tool: 'ontology_execute_action',
    arguments: { actionName: 'label_wallet', targetId: '0x123...', params: { label: 'whale' }, dryRun: false },
    user: { roles: ['admin'] }
  });
  assert.strictEqual(execRes.success, true);
  assert.strictEqual(execRes.data.label, 'whale');
  assert.notStrictEqual(execRes.auditEntry, undefined);
  assert.strictEqual(ctx.getObject('Wallet', '0x123...')!.label, 'whale');

  // 5. Test policy denial for non-admin
  const denyRes = server.handleToolCall({
    tool: 'ontology_execute_action',
    arguments: { actionName: 'label_wallet', targetId: '0x123...', params: { label: 'hacker' }, dryRun: false },
    user: { roles: ['guest'] }
  });
  assert.strictEqual(denyRes.success, false);
  assert.match(denyRes.error!, /Policy check failed/);

  // 6. Test unknown tool
  const unknownRes = server.handleToolCall({
    tool: 'nonexistent_tool',
    arguments: {}
  });
  assert.strictEqual(unknownRes.success, false);
  assert.match(unknownRes.error!, /Unknown tool/);
});
