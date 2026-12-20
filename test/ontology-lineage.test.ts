import assert from 'node:assert';
import { OntologyContext } from '../src/ontology.js';

describe('Ontology Lineage and Impact Analysis', () => {
  it('tracks data lineage and performs accurate downstream impact analysis', () => {
    const ctx = new OntologyContext();

    ctx.registerObjectType({
      name: 'Dataset',
      primaryKey: 'id',
      properties: { id: { name: 'id', type: 'string', required: true } },
      version: 1
    });

    ctx.putObject('Dataset', { id: 'raw_txs' });
    ctx.putObject('Dataset', { id: 'cleaned_txs' });
    ctx.putObject('Dataset', { id: 'wallet_features' });
    ctx.putObject('Dataset', { id: 'risk_model' });

    ctx.addLineage({
      upstreamId: 'raw_txs',
      upstreamType: 'Dataset',
      downstreamId: 'cleaned_txs',
      downstreamType: 'Dataset',
      transformation: 'deduplicate',
      timestamp: Date.now()
    });

    ctx.addLineage({
      upstreamId: 'cleaned_txs',
      upstreamType: 'Dataset',
      downstreamId: 'wallet_features',
      downstreamType: 'Dataset',
      transformation: 'aggregate_wallets',
      timestamp: Date.now()
    });

    ctx.addLineage({
      upstreamId: 'wallet_features',
      upstreamType: 'Dataset',
      downstreamId: 'risk_model',
      downstreamType: 'Dataset',
      transformation: 'ml_scoring',
      timestamp: Date.now()
    });

    const impact = ctx.getImpact('raw_txs');
    assert.strictEqual(impact.length, 3);
    assert.strictEqual(impact[0].downstreamId, 'cleaned_txs');
    assert.strictEqual(impact[1].downstreamId, 'wallet_features');
    assert.strictEqual(impact[2].downstreamId, 'risk_model');

    const partialImpact = ctx.getImpact('cleaned_txs');
    assert.strictEqual(partialImpact.length, 2);
  });
});
