import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OntologyContext } from '../src/ontology.js';

test('saveToFile: failed rename throws and leaves no temp snapshot behind', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onto-savefail-'));
  try {
    const target = join(dir, 'snap.json');
    mkdirSync(target); // a directory at the target path makes the rename fail
    const ctx = new OntologyContext();
    assert.throws(() => ctx.saveToFile(target));
    assert.deepEqual(readdirSync(dir), ['snap.json']);
    assert.ok(statSync(target).isDirectory());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
