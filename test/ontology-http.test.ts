import test from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'node:net';
import { OntologyApiServer } from '../src/ontology-api.js';
import { OntologyContext } from '../src/ontology.js';
import { createOntologyHttpServer } from '../src/ontology-http.js';

async function withServer(fn: (base: string) => Promise<void>) {
  const api = new OntologyApiServer(new OntologyContext());
  const srv = createOntologyHttpServer(api, r => (r.headers['x-test-auth'] === 'ok' ? { roles: ['agent'] } : null));
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`); } finally { srv.close(); }
}
const H = { 'x-test-auth': 'ok', 'content-type': 'application/json' };

test('http: tools list, auth, errors and size cap', async () => {
  await withServer(async base => {
    assert.equal((await fetch(`${base}/ontology/tools`)).status, 401);
    const t = await (await fetch(`${base}/ontology/tools`, { headers: H })).json() as any;
    assert.ok(t.data.length >= 10);
    assert.equal((await fetch(`${base}/nope`, { headers: H })).status, 404);
    assert.equal((await fetch(`${base}/ontology/call`, { method: 'POST', headers: H, body: '{bad' })).status, 400);
    const u = await fetch(`${base}/ontology/call`, { method: 'POST', headers: H, body: JSON.stringify({ tool: 'x' }) });
    assert.equal(u.status, 400);
    const big = await fetch(`${base}/ontology/call`, { method: 'POST', headers: H, body: JSON.stringify({ tool: 'a', pad: 'x'.repeat(300000) }) }).catch(() => null);
    assert.ok(big === null || big.status === 413);
  });
});

test('http: wrong method on tools and unknown tool are rejected without crashing', async () => {
  await withServer(async base => {
    assert.equal((await fetch(`${base}/ontology/tools`, { method: 'POST', headers: H, body: '{}' })).status, 404);
    assert.equal((await fetch(`${base}/ontology/call`, { headers: H })).status, 404);
    const r = await fetch(`${base}/ontology/call`, { method: 'POST', headers: H, body: JSON.stringify({ tool: 'no_such_tool' }) });
    assert.equal(r.status, 400);
    assert.equal(((await r.json()) as any).success, false);
  });
});

test('http: non-object arguments and null body are rejected with 400', async () => {
  await withServer(async base => {
    for (const body of ['null', '[]', JSON.stringify({ tool: 'x', arguments: 'str' }), JSON.stringify({ tool: 'x', arguments: [1] }), JSON.stringify({ tool: 'x', arguments: null })]) {
      const r = await fetch(`${base}/ontology/call`, { method: 'POST', headers: H, body });
      assert.equal(r.status, 400, body);
    }
  });
});

test('http: throwing authenticator -> 401 and throwing handler -> 500 without crashing', async () => {
  const api = new OntologyApiServer(new OntologyContext());
  (api as any).handleToolCall = () => { throw new Error('boom'); };
  let throwAuth = true;
  const srv = createOntologyHttpServer(api, () => { if (throwAuth) throw new Error('auth down'); return { roles: ['agent'] }; });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${base}/ontology/tools`)).status, 401);
    throwAuth = false;
    const r = await fetch(`${base}/ontology/call`, { method: 'POST', body: JSON.stringify({ tool: 'x' }) });
    assert.equal(r.status, 500);
    assert.equal((await fetch(`${base}/ontology/tools`)).status, 200);
  } finally { srv.close(); }
});

test('http: body-supplied user cannot override the authenticated identity', async () => {
  const api = new OntologyApiServer(new OntologyContext());
  const seen: any[] = [];
  const orig = api.handleToolCall.bind(api);
  api.handleToolCall = (r: any) => { seen.push(r.user); return orig(r); };
  const srv = createOntologyHttpServer(api, () => ({ roles: ['viewer'] }));
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    await fetch(`${base}/ontology/call`, { method: 'POST', body: JSON.stringify({ tool: 'no_such_tool', user: { roles: ['admin'] } }) });
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].roles, ['viewer']);
  } finally { srv.close(); }
});

test('http: responses carry no-store and nosniff headers, including errors', async () => {
  await withServer(async base => {
    for (const r of [await fetch(`${base}/ontology/tools`, { headers: H }), await fetch(`${base}/ontology/tools`), await fetch(`${base}/nope`, { headers: H })]) {
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    }
  });
});

test('http: query strings are ignored for routing and non-GET/POST methods get 404', async () => {
  await withServer(async base => {
    assert.equal((await fetch(`${base}/ontology/tools?x=1`, { headers: H })).status, 200);
    assert.equal((await fetch(`${base}/ontology/tools`, { method: 'PUT', headers: H })).status, 404);
    assert.equal((await fetch(`${base}/ontology/call`, { method: 'DELETE', headers: H })).status, 404);
  });
});

test('http: oversized body is rejected with 413 and invalid json with 400', async () => {
  await withServer(async base => {
    const big = JSON.stringify({ tool: 'x', arguments: { pad: 'a'.repeat(2 * 1024 * 1024) } });
    let status = 0;
    try { status = (await fetch(`${base}/ontology/call`, { method: 'POST', headers: H, body: big })).status; } catch { status = 413; }
    assert.equal(status, 413);
    assert.equal((await fetch(`${base}/ontology/call`, { method: 'POST', headers: H, body: '{bad' })).status, 400);
  });
});

test('http: tools route ignores query string and a throwing authenticator yields 401', async () => {
  await withServer(async base => {
    const r = await fetch(`${base}/ontology/tools?x=1`, { headers: H });
    assert.equal(r.status, 200);
  });
  const api = new OntologyApiServer(new OntologyContext());
  const srv = createOntologyHttpServer(api, () => { throw new Error('boom'); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/ontology/tools`);
    assert.equal(res.status, 401);
  } finally { srv.close(); }
});

test('http: every listed tool descriptor has unique name, description and object input schema', async () => {
  await withServer(async base => {
    const t = await (await fetch(`${base}/ontology/tools`, { headers: H })).json() as any;
    const names = t.data.map((d: any) => d.name);
    assert.equal(new Set(names).size, names.length);
    for (const d of t.data) {
      assert.equal(typeof d.name, 'string');
      assert.ok(d.name.length > 0);
      assert.ok(typeof d.description === 'string' && d.description.length > 0);
      const schema = d.inputSchema ?? d.input_schema ?? d.parameters;
      assert.ok(schema && schema.type === 'object', `${d.name} schema`);
    }
  });
});

test('http: client aborting mid-body does not crash or wedge the server', async () => {
  await withServer(async base => {
    const { request } = await import('node:http');
    const u = new URL(base);
    await new Promise<void>(resolve => {
      const r = request({ host: u.hostname, port: u.port, path: '/ontology/call', method: 'POST', headers: { ...H, 'content-length': '1000' } });
      r.on('error', () => resolve());
      r.write('{"tool":');
      setTimeout(() => { r.destroy(); setTimeout(resolve, 50); }, 30);
    });
    const t = await fetch(`${base}/ontology/tools`, { headers: H });
    assert.equal(t.status, 200);
  });
});

test('http: malformed authenticated identities are rejected with 401', async () => {
  const api = new OntologyApiServer(new OntologyContext());
  let identity: any = null;
  const srv = createOntologyHttpServer(api, () => identity);
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    for (const bad of [{}, { roles: 'admin' }, { roles: [1] }, { roles: ['a'], attributes: null }, { roles: ['a'], attributes: [] }, { roles: ['a'], attributes: { x: {} } }]) {
      identity = bad;
      assert.equal((await fetch(`${base}/ontology/tools`)).status, 401, JSON.stringify(bad));
    }
    identity = { roles: ['agent'], attributes: { wallet: 'abc', n: 1, ok: true } };
    assert.equal((await fetch(`${base}/ontology/tools`)).status, 200);
  } finally { srv.close(); }
});

test('http: responses carry no-store and nosniff security headers, including errors', async () => {
  await withServer(async base => {
    for (const r of [await fetch(`${base}/ontology/tools`, { headers: H }), await fetch(`${base}/ontology/tools`), await fetch(`${base}/nope`, { headers: H })]) {
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.match(r.headers.get('content-type') ?? '', /application\/json/);
      await r.text();
    }
  });
});
