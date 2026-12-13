import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

// dist/test/readme.test.js -> repo root
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("every README ts example type-checks against the package and runs", async () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const blocks = [...readme.matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
  assert.ok(blocks.length >= 4, "README lost its usage examples");
  // Inside the package, so the examples import it by name exactly as a consumer would.
  const dir = mkdtempSync(join(root, "dist", "readme-"));
  try {
    const files = blocks.map((code, i) => {
      const file = join(dir, `example${i}.ts`);
      writeFileSync(file, code);
      return file;
    });
    const program = ts.createProgram(files, {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext, strict: true, skipLibCheck: true,
      types: ["node"], typeRoots: [join(root, "node_modules", "@types")], noEmitOnError: true,
    });
    const emitted = program.emit();
    const errors = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics].map((d) =>
      `${d.file?.fileName ?? ""}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
    assert.deepEqual(errors, []);
    for (const file of files) await import(pathToFileURL(file.replace(/\.ts$/, ".js")).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
