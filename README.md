# infinitum-crypto

Shared reference for **inf512-v1** (512-bit key material: AES-256-XTS/GCM, HKDF-SHA-512, HMAC-SHA-512, Argon2id).
Read `SECURITY-ENCRYPTION.md` first. Never write "AES-512".

- `src/` TypeScript: `node.ts` (Node crypto: GCM, XTS+HMAC, Argon2id, migration) and `web.ts` (WebCrypto GCM path)
- `android/` Kotlin (JVM/Android) reference + tests, `ios/` Swift package + tests. All three seal functions reject a salt that is not 32 bytes and a GCM nonce that is not 12 bytes.
- `vectors/inf512-v1.json` cross-language known-answer vectors. Every platform test consumes them.
  Regenerate with `npm run vectors` (deterministic; CI fails if the file drifts). Envelope bytes are frozen.

```ts
import { sealGcm, openGcm, infoString, randomMaster } from "@infinitumcorp/crypto";
const master = randomMaster(); // store in the OS keystore, never in git
const info = infoString("myapp", "notes", "note-42");
const env = sealGcm(master, info, new TextEncoder().encode("hi"));
openGcm(master, info, env);
```

Browsers/Workers: import everything from `@infinitumcorp/crypto/web` (GCM only, async, no `node:` imports; `rewrap()` and `openAny()` are available there too, GCM only; XTS envelopes throw `Inf5Error` because WebCrypto has no AES-XTS, so open them with the Node entry or a native client).
The published package ships only `dist/src/` plus docs (`files` whitelist); `prepare` builds it, and `test/package.test.ts` guards exports and the web import graph.

`npm ci && npm test` (Node >= 24.7). Kotlin: `gradle -p android test`. Swift: `swift test` in `ios/` (macOS).

## Opening and key rotation

`openAny(master, info, envelope)` opens either a GCM or an XTS envelope by its header.
`rewrap(oldMaster, newMaster, info, envelope, newInfo?)` authenticates an envelope under
the old master key and re-seals it under the new one with a fresh salt (and nonce for GCM).
The algorithm is preserved and XTS envelopes keep their tweak. Tampered input or a wrong old
key throws `Inf5Error`. Rewrap needs a different master key or a different `newInfo`.

```ts
import { sealXts, openAny, rewrap, tweakFromSector, infoString, randomMaster, Inf5Error }
  from "@infinitumcorp/crypto";

const oldMaster = randomMaster();
const newMaster = randomMaster();
const info = infoString("myapp", "disk", "volume-1");
const sector = new Uint8Array(512); // XTS needs at least 16 bytes
const env = sealXts(oldMaster, info, sector, tweakFromSector(7n));

const rotated = rewrap(oldMaster, newMaster, info, env);
openAny(newMaster, info, rotated); // the 512 bytes again

try {
  openAny(oldMaster, info, rotated);
} catch (e) {
  if (!(e instanceof Inf5Error)) throw e; // authentication failed
}
```

Kotlin has the same pair, `Inf5.openAny(master, info, envelope)` and
`Inf5.rewrap(oldMaster, newMaster, info, envelope, newInfo)`, for both algorithms. Swift does not yet.
Kotlin also has `Inf5.migrateToGcm(master, info, data)`: data that is already an INF5 envelope is
returned unchanged (a structural check, not authentication), anything else is sealed with AES-GCM.

The Node and web entries export `migrateToGcm(master, info, data)` with the same rule (async on the
web). An existing XTS envelope is also returned unchanged, although the web entry cannot open it.

In browsers and Workers the same calls are async and GCM only:

```ts
import { sealGcm, openAny, rewrap, migrateToGcm, infoString, randomMaster } from "@infinitumcorp/crypto/web";

const oldMaster = randomMaster();
const newMaster = randomMaster();
const info = infoString("myapp", "notes", "note-42");
const env = await sealGcm(oldMaster, info, new TextEncoder().encode("hi"));
const rotated = await rewrap(oldMaster, newMaster, info, env);
await openAny(newMaster, info, rotated);
await migrateToGcm(newMaster, info, new TextEncoder().encode("legacy note")); // sealed
```

## Master key from a password (Node)

`argon2idMaster(password, salt, info, params?)` returns a 64-byte master. Store the salt and
the params next to the data: you need the same values to derive the same key again.

| param | default | limits |
| --- | --- | --- |
| `memory` (KiB) | 65536 | at least 19456, and at least 8 per lane |
| `passes` | 3 | at least 2 |
| `parallelism` | 1 | 1 to 255 |

Values must be positive integers below 2^32, the salt at least 16 bytes and `info` a string. `unsafeLowCost: true` skips
the 19456 KiB / 2 passes floor; it exists for known-answer tests, never for real passwords.

```ts
import { argon2idMaster, sealGcm, infoString } from "@infinitumcorp/crypto";
import { randomBytes } from "node:crypto";

const salt = randomBytes(16); // not secret; store it
const params = { memory: 65536, passes: 3, parallelism: 1 };
const info = infoString("myapp", "vault", "user-1");
const master = argon2idMaster(new TextEncoder().encode("correct horse battery"), salt, info, params);
sealGcm(master, info, new TextEncoder().encode("secret note"));
```

`argon2idMaster` blocks the thread while it runs. On a server use `argon2idMasterAsync`: same
arguments, checks and result, but Argon2 runs off the event loop. It copies `password` and `salt`
before returning, so you may wipe yours right away. Each running call holds `memory` KiB, so limit
how many logins derive at once.

```ts
import { argon2idMasterAsync, infoString } from "@infinitumcorp/crypto";
import { randomBytes } from "node:crypto";

const password = new TextEncoder().encode("correct horse battery");
const salt = randomBytes(16);
const pending = argon2idMasterAsync(password, salt, infoString("myapp", "vault", "user-1"));
password.fill(0);
await pending; // the 64-byte master
```
