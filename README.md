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

## Key rotation (Node)

`rewrap(oldMaster, newMaster, info, envelope, newInfo?)` authenticates an envelope under
the old master key and re-seals it under the new one with a fresh salt/nonce. The algorithm
is preserved and XTS envelopes keep their tweak. Tampered input or a wrong old key throws
`Inf5Error`. `openAny(master, info, envelope)` opens either GCM or XTS envelopes by header.
