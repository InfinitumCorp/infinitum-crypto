import test from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'node:net';
import { OntologyApiServer } from '../src/ontology-api.js';
import { OntologyContext } from '../src/ontology.js';
import { createOntologyHttpServer } from '../src/ontology-http.js';

test('http: non-string, empty and prototype-named tool fields are rejected with 400 and success=false', async () => {
  const api = new OntologyApiServer(new OntologyContext());
  const srv = createOntologyHttpServer(api, () => ({ roles: ['agent'] }));
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    for (const tool of [1, true, null, {}, [], '', '__proto__', 'constructor', 'toString']) {
      const r = await fetch(`${base}/ontology/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool, arguments: {} }) });
      assert.equal(r.status, 400, JSON.stringify(tool));
      assert.equal(((await r.json()) as any).success, false);
    }
  } finally { srv.close(); }
});
