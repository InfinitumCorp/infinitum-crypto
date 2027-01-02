import test from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'node:net';
import { OntologyApiServer } from '../src/ontology-api.js';
import { OntologyContext } from '../src/ontology.js';
import { createOntologyHttpServer } from '../src/ontology-http.js';

test('http: non-object arguments are rejected with 400 and a clear error', async () => {
  const api = new OntologyApiServer(new OntologyContext());
  const srv = createOntologyHttpServer(api, () => ({ roles: ['agent'] }));
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    for (const args of [null, 5, 'x', true, [], [1]]) {
      const r = await fetch(`${base}/ontology/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool: 'x', arguments: args }) });
      assert.equal(r.status, 400, JSON.stringify(args));
      const body = (await r.json()) as any;
      assert.equal(body.success, false);
      assert.equal(body.error, 'arguments must be an object');
    }
  } finally { srv.close(); }
});
