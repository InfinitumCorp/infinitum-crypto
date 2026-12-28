import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, statSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  OntologyContext,
  verifyAuditChain,
  hashAuditEntry,
  canonicalJson,
  GENESIS_HASH,
  ONTOLOGY_SNAPSHOT_FORMAT,
  type OntologySnapshot
} from '../src/ontology.js';

function seeded(): OntologyContext {
  const ctx = new OntologyContext();
  ctx.registerObjectType({
    name: 'Wallet', primaryKey: 'address', version: 2,
    properties: {
      address: { name: 'address', type: 'address', required: true },
      label: { name: 'label', type: 'string' }
    }
  });
  ctx.registerObjectType({
    name: 'Asset', primaryKey: 'symbol', version: 1,
    properties: { symbol: { name: 'symbol', type: 'string', required: true } }
  });
  ctx.registerLinkType({ name: 'holds', sourceType: 'Wallet', targetType: 'Asset', cardinality: 'many-to-many' });
  ctx.registerAction({
    name: 'label_wallet', targetObjectType: 'Wallet', parameters: { label: 'string' },
    policyCheck: user => user.roles.includes('analyst'),
    execute: (obj, params) => ({ ...obj, label: params.label })
  });
  return ctx;
}

function populate(ctx: OntologyContext): void {
  ctx.putObject('Wallet', { address: '0xaaa', label: 'unlabeled' });
  ctx.putObject('Wallet', { address: '0xbbb' });
  ctx.putObject('Asset', { symbol: 'ETH' });
  ctx.addLink('holds', '0xaaa', 'ETH');
  ctx.addLineage({ upstreamId: 'rpc:eth', upstreamType: 'source', downstreamId: '0xaaa', downstreamType: 'Wallet', transformation: 'ingest', timestamp: 1 });
  ctx.executeAction('label_wallet', '0xaaa', { label: 'treasury' }, { roles: ['analyst'] });
  ctx.executeAction('label_wallet', '0xbbb', { label: 'exchange' }, { roles: ['analyst'] });
}

test('audit chain: SHA-256 linked from genesis and verifiable', () => {
  const ctx = seeded();
  populate(ctx);
  assert.equal(ctx.auditLog.length, 2);
  assert.equal(ctx.auditLog[0].previousHash, GENESIS_HASH);
  assert.equal(ctx.auditLog[1].previousHash, ctx.auditLog[0].currentHash);
  for (const e of ctx.auditLog) {
    assert.match(e.currentHash, /^[0-9a-f]{64}$/);
    const { currentHash, ...rest } = e;
    assert.equal(hashAuditEntry(rest), currentHash);
    assert.equal(
      currentHash,
      createHash('sha256').update(canonicalJson(rest)).digest('hex')
    );
  }
  assert.deepEqual(verifyAuditChain(ctx.auditLog), { valid: true });
  assert.deepEqual(verifyAuditChain([]), { valid: true });
});

test('audit chain: entries are immutable and caller params are not frozen', () => {
  const ctx = seeded();
  ctx.putObject('Wallet', { address: '0xaaa' });
  const params = { label: 'cold' };
  const user = { roles: ['analyst'] };
  const { auditEntry } = ctx.executeAction('label_wallet', '0xaaa', params, user);
  assert.ok(auditEntry);
  assert.ok(Object.isFrozen(auditEntry));
  assert.ok(Object.isFrozen(auditEntry.payload));
  assert.throws(() => { (auditEntry as any).actionName = 'x'; }, TypeError);
  assert.throws(() => { (auditEntry.payload as any).params.label = 'hot'; }, TypeError);
  assert.equal(Object.isFrozen(params), false);
  assert.equal(Object.isFrozen(user), false);
  params.label = 'mutated';
  assert.equal(auditEntry.payload.params.label, 'cold');
});

test('audit chain: detects tampering, reordering and deletion', () => {
  const ctx = seeded();
  populate(ctx);
  const log = ctx.toSnapshot().auditLog;

  const tampered = structuredClone(log);
  tampered[0].payload.params.label = 'attacker';
  assert.deepEqual(verifyAuditChain(tampered), { valid: false, brokenAt: 0, reason: 'currentHash does not match entry content' });

  const rehashedOnly = structuredClone(log);
  rehashedOnly[0].targetId = '0xbbb';
  rehashedOnly[0].currentHash = hashAuditEntry(rehashedOnly[0]);
  const v = verifyAuditChain(rehashedOnly);
  assert.equal(v.valid, false);
  assert.equal(v.brokenAt, 1);

  assert.equal(verifyAuditChain([log[1], log[0]]).valid, false);
  assert.equal(verifyAuditChain([log[1]]).valid, false);
});

test('persistence: file round-trip restores objects, links, lineage and audit log', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onto-'));
  try {
    const path = join(dir, 'nested', 'ontology.json');
    const a = seeded();
    populate(a);
    a.saveToFile(path);
    assert.ok(existsSync(path));
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const raw = JSON.parse(readFileSync(path, 'utf8')) as OntologySnapshot;
    assert.equal(raw.format, ONTOLOGY_SNAPSHOT_FORMAT);
    assert.deepEqual(raw.schemaVersions, { Wallet: 2, Asset: 1 });

    const b = seeded();
    b.loadFromFile(path);
    assert.deepEqual(b.toSnapshot(), a.toSnapshot());
    assert.equal(b.getObject('Wallet', '0xaaa')!.label, 'treasury');
    assert.deepEqual(b.traverse('0xaaa', 'holds').map(o => o.symbol), ['ETH']);
    assert.deepEqual(b.getImpact('rpc:eth').map(e => e.downstreamId), ['0xaaa']);
    assert.ok(Object.isFrozen(b.auditLog[0]));

    // The chain continues after reload.
    const { auditEntry } = b.executeAction('label_wallet', '0xbbb', { label: 'hot' }, { roles: ['analyst'] });
    assert.equal(auditEntry!.previousHash, a.auditLog[1].currentHash);
    assert.deepEqual(verifyAuditChain(b.auditLog), { valid: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('persistence: failed saveToFile leaves no temp file behind', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onto-'));
  try {
    const target = join(dir, 'ontology.json');
    mkdirSync(target); // rename onto a directory fails
    assert.throws(() => seeded().saveToFile(target));
    assert.deepEqual(readdirSync(dir), ['ontology.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('persistence: rejects bad snapshots without mutating existing state', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onto-'));
  try {
    const path = join(dir, 'ontology.json');
    const src = seeded();
    populate(src);
    const good = src.toSnapshot();

    const target = seeded();
    target.putObject('Wallet', { address: '0xkeep' });
    const before = target.toSnapshot();

    const cases: [string, (s: any) => void, RegExp][] = [
      ['format', s => { s.format = 'other/v9'; }, /Unsupported ontology snapshot format/],
      ['schema version', s => { s.schemaVersions.Wallet = 1; }, /Schema version mismatch for Wallet/],
      ['objects without schema version', s => { delete s.schemaVersions.Wallet; }, /objects for Wallet but no schema version/],
      ['objects with schemaVersions omitted', s => { delete s.schemaVersions; }, /but no schema version/],
      ['unknown type', s => { s.objects.Ghost = {}; }, /unregistered object type Ghost/],
      ['pk mismatch', s => { s.objects.Wallet['0xaaa'].address = '0xzzz'; }, /does not match primary key/],
      ['missing required', s => { s.objects.Asset.ETH = {}; }, /does not match primary key|Primary key/],
      ['property type violation', s => { s.objects.Wallet['0xaaa'].label = 42; }, /Property label of Wallet/],
      ['invalid address value', s => { s.objects.Wallet['0xbbb'].address = 'not an address'; s.objects.Wallet['not an address'] = s.objects.Wallet['0xbbb']; delete s.objects.Wallet['0xbbb']; }, /Property address of Wallet/],
      ['unknown link type', s => { s.links.push({ linkTypeName: 'owns', sourceId: 'a', targetId: 'b' }); }, /Link type owns not registered/],
      ['non-object schemaVersions', s => { s.schemaVersions = 5; }, /schemaVersions must be an object/],
      ['non-object objects', s => { s.objects = []; }, /objects must be an object/],
      ['non-array links', s => { s.links = {}; }, /links must be an array/],
      ['link missing endpoints', s => { s.links.push({ linkTypeName: s.links[0].linkTypeName }); }, /sourceId and targetId must be strings/],
      ['link numeric endpoint', s => { s.links[0].sourceId = 7; }, /sourceId and targetId must be strings/],
      ['link to missing target object', s => { s.links[0].targetId = 'NOPE'; }, /Link holds: target Asset NOPE not found/],
      ['link from missing source object', s => { s.links[0].sourceId = '0xnone'; }, /Link holds: source Wallet 0xnone not found/],
      ['lineage self-loop', s => { s.lineageEdges.push({ upstreamId: 'x', upstreamType: 't', downstreamId: 'x', downstreamType: 't', transformation: 'id', timestamp: 1 }); }, /Lineage self-loop on x/],
      ['null link entry', s => { s.links.push(null); }, /Snapshot link must be an object/],
      ['null lineage edge', s => { s.lineageEdges.push(null); }, /Invalid lineage edge/],
      ['malformed lineage edge', s => { s.lineageEdges.push({ upstreamId: 'a' }); }, /Lineage edge upstreamType must be a non-empty string/],
      ['non-array lineageEdges', s => { s.lineageEdges = 'x'; }, /lineageEdges must be an array/],
      ['null audit entry', s => { s.auditLog[0] = null; }, /Audit log integrity check failed at entry 0: entry is not an object/],
      ['non-array audit log', s => { s.auditLog = {}; }, /audit log must be an array/],
      ['tampered audit', s => { s.auditLog[1].payload.params.label = 'x'; }, /Audit log integrity check failed at entry 1/]
    ];
    for (const [name, mutate, err] of cases) {
      const snap = structuredClone(good);
      mutate(snap);
      writeFileSync(path, JSON.stringify(snap));
      assert.throws(() => target.loadFromFile(path), err, name);
      assert.deepEqual(target.toSnapshot(), before, `${name}: state must be unchanged`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('persistence: loadFromFile reports corrupt JSON clearly and leaves state untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onto-bad-json-'));
  try {
    const path = join(dir, 'snap.json');
    writeFileSync(path, '{"format": "trunc');
    const target = seeded();
    const before = target.toSnapshot();
    assert.throws(() => target.loadFromFile(path), /not valid JSON/);
    assert.deepEqual(target.toSnapshot(), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('persistence: loadFromFile rejects valid JSON that is not a snapshot object', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onto-toplevel-'));
  try {
    const path = join(dir, 'snap.json');
    const target = seeded();
    target.putObject('Wallet', { address: '0xkeep' });
    const before = target.toSnapshot();
    for (const raw of ['null', '[]', '42', '"str"', 'true', '{}']) {
      writeFileSync(path, raw);
      assert.throws(() => target.loadFromFile(path), /Unsupported ontology snapshot format/, raw);
      assert.deepEqual(target.toSnapshot(), before, `${raw}: state must be unchanged`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('canonicalJson: key order independent, rejects non-finite numbers', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: null, c: 'x' }] }), '{"a":[2,{"c":"x","d":null}],"b":1}');
  assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}');
  assert.throws(() => canonicalJson({ a: NaN }), /Non-finite/);
});

test('verifyAuditChain rejects non-array logs and non-object entries', () => {
  const notArray = verifyAuditChain('nope' as any);
  assert.equal(notArray.valid, false);
  assert.equal(notArray.brokenAt, 0);
  const badEntry = verifyAuditChain([null as any]);
  assert.equal(badEntry.valid, false);
  assert.equal(badEntry.reason, 'entry is not an object');
  assert.deepEqual(verifyAuditChain([]), { valid: true });
});

test('verifyAuditChain rejects non-array logs and non-object entries with the failing index', () => {
  const bad = verifyAuditChain({} as any);
  assert.equal(bad.valid, false);
  assert.equal(bad.brokenAt, 0);
  assert.match(bad.reason || '', /array/);
  for (const entry of [null, [], 'x', 5]) {
    const r = verifyAuditChain([entry as any]);
    assert.equal(r.valid, false);
    assert.equal(r.brokenAt, 0);
    assert.match(r.reason || '', /not an object/);
  }
});
