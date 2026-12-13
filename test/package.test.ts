import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// dist/test/package.test.js -> repo root
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

test("package exports point at built files with types", () => {
  for (const [sub, target] of Object.entries<any>(pkg.exports)) {
    if (sub === "./package.json") continue;
    assert.equal(typeof target, "object", `${sub} must use conditional exports`);
    assert.ok(existsSync(join(root, target.default)), `${sub} default missing: ${target.default}`);
    assert.ok(existsSync(join(root, target.types)), `${sub} types missing: ${target.types}`);
  }
  assert.ok(existsSync(join(root, pkg.main)));
  assert.ok(existsSync(join(root, pkg.types)));
});

test("package files whitelist excludes tests, scripts and sources", () => {
  assert.ok(Array.isArray(pkg.files));
  for (const f of pkg.files as string[]) {
    assert.ok(!/test|scripts|^src|\.env|vectors/.test(f), `unexpected publish entry ${f}`);
  }
});

test("package ships its docs and every whitelisted doc exists", () => {
  const files = pkg.files as string[];
  for (const doc of ["README.md", "SECURITY-ENCRYPTION.md", "CHANGELOG.md"]) {
    assert.ok(files.includes(doc), `${doc} missing from files whitelist`);
  }
  for (const f of files) {
    if (f.endsWith(".md")) assert.ok(existsSync(join(root, f)), `whitelisted ${f} does not exist`);
  }
});

test("self-import resolves both entry points", async () => {
  const name: string = pkg.name;
  const main = await import(name);
  const web = await import(`${name}/web`);
  assert.equal(typeof main.sealGcm, "function");
  assert.equal(typeof web.sealGcm, "function");
  assert.equal(typeof web.rewrap, "function");
});

test("web entry module graph has no node: imports", () => {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = readFileSync(file, "utf8");
    const specs = [...src.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
    for (const s of specs) {
      assert.ok(!s.startsWith("node:"), `${file} imports ${s}`);
      assert.ok(s.startsWith("."), `${file} imports bare specifier ${s}`);
      visit(resolve(dirname(file), s));
    }
  };
  visit(join(root, pkg.exports["./web"].default));
  assert.ok(seen.size >= 2);
});
