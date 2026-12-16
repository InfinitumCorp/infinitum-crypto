# Changelog

All notable changes to `@infinitumcorp/crypto`. The inf512-v1 envelope format is frozen; entries
below change APIs, validation and packaging only, never the byte layout.

## Unreleased

### Added
- `rewrap()` key rotation (Node: GCM and XTS, XTS keeps its tweak; web: GCM only) and `openAny()`
  header dispatcher (Node: GCM and XTS; web: GCM, XTS throws a clear `Inf5Error`).
- Typed conditional exports for `.` and `./web`, `files` whitelist (ships README, SECURITY-ENCRYPTION and CHANGELOG), `prepare` script, `sideEffects: false`.
- Tests: rotation, web/node interop, packaging/exports guard, deterministic envelope fuzzing.
- Kotlin `Inf5.openAny` and `Inf5.rewrap` (GCM and XTS), with the same behaviour as the Node entry.
- Kotlin `Inf5.migrateToGcm`, matching the Node entry.
- Web `migrateToGcm`, matching the Node entry, and `isEnvelope` (structural header and length check).
- `argon2idMasterAsync`: `argon2idMaster` without blocking the event loop (Node entry).
- README usage for `openAny`, `rewrap` (Node and web) and `argon2idMaster` params; a test type-checks
  and runs every README `ts` example so they cannot drift from the API.

### Changed / security
- Web `hmacSha512` throws `Inf5Error` for data that is not a `Uint8Array`. Since it began copying its input
  (below), a string was read as empty, so every string got the same MAC, and wider typed arrays were
  truncated. An `ArrayBuffer` or other view from an untyped caller must now be wrapped in a `Uint8Array`.
- Node open paths, `rewrap` and `hkdfSha512` throw `Inf5Error` for a missing or numeric `info` instead of a
  raw `TypeError`. Inputs that opened before still open.
- TypeScript open paths, `rewrap` and `xtsRaw` throw `Inf5Error` for a missing or non-byte master/XTS key
  (they used to throw raw `TypeError`s). Node open paths still accept a 64-character string, as before.
- TypeScript open paths and `rewrap` throw `Inf5Error` for an envelope that is not a `Uint8Array` (they used
  to throw raw `TypeError`s for a missing one, and web `openGcm` accepted a number array). `xtsRaw` requires
  `Uint8Array` data too; it used to encrypt the UTF-8 bytes of a string.
- `argon2idMaster` and `argon2idMasterAsync` accept a `Uint8Array` password and salt from another realm
  (`vm`, iframe, jsdom-based test runners), as the seal paths do. They used to throw `Inf5Error`.
- TypeScript `isEnvelope` is false for anything but a `Uint8Array`, so `migrateToGcm` (Node and web) throws
  `Inf5Error` for an envelope-shaped number array or wider typed array instead of returning it unsealed.
- Node `hkdfSha512` throws `Inf5Error` for a length outside 0..16320 instead of raw `node:crypto`
  errors, and returns an empty array for 0, matching Kotlin.
- Kotlin `Xts.tweakFromSector` throws `Inf5Exception` for a negative sector, as the Node entry rejects one.
  It used to encode `-1` as sector 2^64-1. Existing envelopes still open (they carry their tweak).
- TypeScript seal paths require a `salt` or `nonce` override to be a `Uint8Array`. Only the element count
  was checked, so on Node a `Uint16Array` of the right length produced an envelope that could not be opened.
- Web `sealGcm`, `openGcm`, `openAny`, `rewrap` and `hmacSha512` copy their byte inputs at call time. A buffer
  reused or wiped while the promise was pending used to change the result; `rewrap` could seal under a
  zeroed new master key.
- Node seal, open and `rewrap` zero their HKDF-derived keys after use, including when the operation fails.
- Kotlin seal and open (and so `rewrap`) do the same, and `hkdfSha512` wipes its intermediate blocks.
- Node envelopes and plaintext are now returned in their own `ArrayBuffer`. Small results used to sit in
  Node's shared `Buffer` pool, so `result.buffer`, `structuredClone` or `postMessage` could expose data from
  other calls. Intermediate cipher output is also zeroed, including after a failed GCM authentication.
- Kotlin `Inf5.hkdfSha512` accepts an empty salt like the Node entry (it used to crash) and throws
  `Inf5Exception` for lengths outside 0..16320 (longer output silently wrapped the block counter).
- `argon2idMaster` checks the `info` length before running Argon2, throws `Inf5Error` (not a raw
  `RangeError`) for `memory` or `passes` >= 2^32, and zeroes the intermediate Argon2 tag.
- Seal rejects salt != 32 bytes and GCM nonce != 12 bytes in TypeScript, Kotlin and Swift.
- `migrateToGcm` rejects truncated headers with `Inf5Error`.
- `tweakFromSector` throws `Inf5Error` (not a raw `RangeError`/`TypeError`) for anything but a `bigint`
  in 0 .. 2^128-1. Tweak bytes for valid sectors are unchanged.
- TypeScript seal paths (and `migrateToGcm`) require a `Uint8Array` plaintext and XTS a
  `Uint8Array` tweak, throwing `Inf5Error`. Untyped callers that passed a string (Node) or an
  `ArrayBuffer` (web) must now convert to bytes first.
- XTS is limited to 16 MiB per envelope (`XTS_MAX_LEN`). Node already failed above that with a raw
  `Error` and now throws `Inf5Error`; Kotlin and Swift seal now refuse it instead of writing envelopes
  Node cannot open. Native open is unchanged.
- `infoString` rejects empty or non-string components (and `|`) with `Inf5Error` instead of a plain
  `Error`; Kotlin `info()` / Swift `info()` also reject empty components. `Inf5Error.name` is `"Inf5Error"`.
- `argon2idMaster` enforces a cost floor (memory >= 19456 KiB, passes >= 2; opt out only with
  `unsafeLowCost: true` for KATs/tests), rejects non-integer/zero/null params, parallelism > 255,
  memory < 8 KiB per lane and non-byte password/salt with `Inf5Error`. Exports `Argon2Params` and the
  `ARGON2_MIN_*` constants.
- `info` is limited to 1024 UTF-8 bytes (`MAX_INFO_BYTES`), Node's HKDF maximum. `infoString` and every
  seal path (TypeScript, Kotlin, Swift) refuse longer values, which Kotlin (and possibly Swift and
  browsers) could previously seal into envelopes Node cannot open. Node and web report it as
  `Inf5Error` instead of a raw platform error. Web/native open is not length-restricted.
- `infoString` and every seal path (TypeScript, Kotlin) reject lone UTF-16 surrogates. UTF-8 encoding
  replaced them (U+FFFD in JavaScript, `?` in Kotlin), so different ids could share one key and AAD and
  platforms disagreed. Open paths are unchanged; `rewrap` of such data needs a clean `newInfo`.
- Every TypeScript seal path rejects a non-string `info` with `Inf5Error`. Untyped callers could
  previously seal with it: the web entry read `undefined` as empty (and `null` / numbers as text), and
  Node turned arrays into bytes such that `["a"]` and `["b"]` shared one key and AAD. Open paths are
  unchanged; data the web entry sealed with an `undefined` info opens with `""`.
- Every TypeScript seal path (and the new key in `rewrap`) requires the master key to be a 64-byte
  `Uint8Array`. Only the length was checked, so Node sealed under a 64-character string, and both
  entries accepted wider typed arrays with 64 elements. Open paths are unchanged; `rewrap` such data
  to a real 64-byte key.
- `argon2idMaster` rejects a non-string `info` with `Inf5Error`. Untyped callers passing `["a"]` or
  `["b"]` got the same master key. Derivation from string `info` is unchanged.
- `./web` entry is self-contained (re-exports format helpers, no `node:` imports).

### Fixed
- `npm test` on Node 24: run `node --test` on the compiled test glob.

## 0.1.0 - 2026-12-05
- inf512-v1 envelope format, Node + WebCrypto implementation, Kotlin and Swift references,
  known-answer vectors (KATs, IEEE 1619, RFC 9106).
