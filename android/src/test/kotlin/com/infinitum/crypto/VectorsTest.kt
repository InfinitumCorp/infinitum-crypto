package com.infinitum.crypto

import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import kotlin.test.*

class VectorsTest {
    private val v = JSONObject(File("../vectors/inf512-v1.json").readText())
    private fun h(s: String) = s.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    private fun x(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    @Test fun hashes() {
        val s = v.getJSONArray("sha512").getJSONObject(0)
        assertEquals(s.getString("digest"), x(Inf5.sha512(h(s.getString("input")))))
        val m = v.getJSONArray("hmacSha512").getJSONObject(0)
        assertEquals(m.getString("mac"), x(Inf5.hmacSha512(h(m.getString("key")), h(m.getString("data")))))
        val a = v.getJSONArray("hkdfSha512")
        for (i in 0 until a.length()) { val k = a.getJSONObject(i)
            assertEquals(k.getString("okm"), x(Inf5.hkdfSha512(h(k.getString("master")), h(k.getString("salt")), k.getString("info"), k.getInt("length")))) }
    }

    @Test fun gcm() {
        val a = v.getJSONArray("gcm")
        for (i in 0 until a.length()) { val k = a.getJSONObject(i)
            val m = h(k.getString("master")); val info = k.getString("info"); val pt = h(k.getString("plaintext"))
            val env = Inf5.sealGcm(m, info, pt, h(k.getString("salt")), h(k.getString("nonce")))
            assertEquals(k.getString("envelope"), x(env))
            assertContentEquals(pt, Inf5.openGcm(m, info, env))
            val bad = env.copyOf(); bad[env.size - 1] = (bad[env.size - 1].toInt() xor 1).toByte()
            assertFailsWith<Inf5Exception> { Inf5.openGcm(m, info, bad) } }
    }

    @Test fun xts() {
        val r = v.getJSONArray("xtsRaw").getJSONObject(0)
        assertEquals(r.getString("ciphertext"), x(Xts.crypt(h(r.getString("key")), h(r.getString("tweak")), h(r.getString("plaintext")), true)))
        val a = v.getJSONArray("xtsEnvelope")
        for (i in 0 until a.length()) { val k = a.getJSONObject(i)
            val m = h(k.getString("master")); val info = k.getString("info"); val pt = h(k.getString("plaintext"))
            val env = Xts.seal(m, info, pt, h(k.getString("tweak")), h(k.getString("salt")))
            assertEquals(k.getString("envelope"), x(env))
            assertContentEquals(pt, Xts.open(m, info, env))
            val bad = env.copyOf(); bad[60] = (bad[60].toInt() xor 1).toByte()
            assertFailsWith<Inf5Exception> { Xts.open(m, info, bad) } }
        assertFailsWith<Inf5Exception> { Xts.crypt(h(v.getJSONObject("negative").getString("xtsEqualHalvesKey")), ByteArray(16), ByteArray(32), true) }
    }

    @Test fun openAnyAndRewrapVectorEnvelopes() {
        val next = ByteArray(Inf5.MASTER_LEN) { (it + 7).toByte() }
        for (name in listOf("gcm", "xtsEnvelope")) {
            val a = v.getJSONArray(name)
            for (i in 0 until a.length()) { val k = a.getJSONObject(i)
                val m = h(k.getString("master")); val info = k.getString("info"); val pt = h(k.getString("plaintext"))
                val env = h(k.getString("envelope"))
                assertContentEquals(pt, Inf5.openAny(m, info, env))
                val out = Inf5.rewrap(m, next, info, env)
                assertEquals(env[5], out[5])
                assertEquals(env.size, out.size)
                assertFalse(env.copyOfRange(8, 40).contentEquals(out.copyOfRange(8, 40)), "salt must be fresh")
                if (name == "xtsEnvelope") assertContentEquals(env.copyOfRange(40, 56), out.copyOfRange(40, 56))
                assertContentEquals(pt, Inf5.openAny(next, info, out))
                assertFailsWith<Inf5Exception> { Inf5.openAny(m, info, out) }
                val moved = Inf5.rewrap(m, m, info, env, "moved")
                assertContentEquals(pt, Inf5.openAny(m, "moved", moved))
            }
        }
    }

    @Test fun rewrapRejectsBadInput() {
        val m = ByteArray(Inf5.MASTER_LEN) { it.toByte() }; val next = ByteArray(Inf5.MASTER_LEN) { (it + 7).toByte() }
        val env = Inf5.sealGcm(m, "i", ByteArray(32))
        assertFailsWith<Inf5Exception> { Inf5.rewrap(m, m.copyOf(), "i", env) }
        assertFailsWith<Inf5Exception> { Inf5.rewrap(next, m, "i", env) }
        assertFailsWith<Inf5Exception> { Inf5.rewrap(m, ByteArray(32), "i", env) }
        assertFailsWith<Inf5Exception> { Inf5.rewrap(ByteArray(32), next, "i", env) }
        assertFailsWith<Inf5Exception> { Inf5.rewrap(m, next, "i", env, "a\uD800") }
        val tampered = env.copyOf(); tampered[env.size - 1] = (tampered[env.size - 1].toInt() xor 1).toByte()
        assertFailsWith<Inf5Exception> { Inf5.rewrap(m, next, "i", tampered) }
        val unknownAlg = env.copyOf(); unknownAlg[5] = 3
        assertFailsWith<Inf5Exception> { Inf5.openAny(m, "i", unknownAlg) }
        for (short in listOf(ByteArray(0), env.copyOf(7), env.copyOf(8))) {
            assertFailsWith<Inf5Exception> { Inf5.openAny(m, "i", short) }
        }
    }

    @Test fun migrateToGcmKeepsEnvelopesAndSealsLegacyData() {
        val m = ByteArray(Inf5.MASTER_LEN) { it.toByte() }
        for (name in listOf("gcm", "xtsEnvelope")) {
            val a = v.getJSONArray(name)
            for (i in 0 until a.length()) {
                val env = h(a.getJSONObject(i).getString("envelope"))
                assertContentEquals(env, Inf5.migrateToGcm(m, "i", env))
            }
        }
        // Plaintext, a bare magic, a truncated header and an unknown alg are all legacy data.
        val gcm = Inf5.sealGcm(m, "i", ByteArray(0)) // exactly the minimum GCM envelope
        val unknownAlg = gcm.copyOf().also { it[5] = 3 }
        for (legacy in listOf(ByteArray(0), "hello".toByteArray(), gcm.copyOf(4), gcm.copyOf(8), gcm.copyOf(gcm.size - 1), unknownAlg)) {
            val out = Inf5.migrateToGcm(m, "i", legacy)
            assertContentEquals(legacy, Inf5.openGcm(m, "i", out))
            assertContentEquals(out, Inf5.migrateToGcm(m, "i", out))
        }
        // The XTS minimum is longer than the GCM one.
        val xts = Xts.seal(m, "i", ByteArray(16), ByteArray(16))
        assertContentEquals(xts, Inf5.migrateToGcm(m, "i", xts))
        val cut = xts.copyOf(xts.size - 1)
        assertContentEquals(cut, Inf5.openGcm(m, "i", Inf5.migrateToGcm(m, "i", cut)))
    }

    @Test fun migrateToGcmRejectsBadSealInput() {
        val m = ByteArray(Inf5.MASTER_LEN) { it.toByte() }
        assertFailsWith<Inf5Exception> { Inf5.migrateToGcm(ByteArray(32), "i", ByteArray(8)) }
        assertFailsWith<Inf5Exception> { Inf5.migrateToGcm(m, "a\uD800", ByteArray(8)) }
    }

    @Test fun rejectsOverSizeXtsPlaintextOnSeal() {
        val m = ByteArray(Inf5.MASTER_LEN) { it.toByte() }
        assertFailsWith<Inf5Exception> { Xts.seal(m, "i", ByteArray(Xts.MAX_DATA_LEN + 1), ByteArray(16)) }
    }

    @Test fun rejectsOverLongInfoOnSeal() {
        val m = ByteArray(Inf5.MASTER_LEN) { it.toByte() }; val pt = ByteArray(32)
        val long = "x".repeat(Inf5.MAX_INFO_BYTES + 1)
        Inf5.sealGcm(m, "x".repeat(Inf5.MAX_INFO_BYTES), pt)
        assertFailsWith<Inf5Exception> { Inf5.sealGcm(m, long, pt) }
        assertFailsWith<Inf5Exception> { Xts.seal(m, long, pt, ByteArray(16)) }
        assertFailsWith<IllegalArgumentException> { Inf5.info("p", "q", long) }
    }

    @Test fun rejectsLoneSurrogatesInInfoOnSeal() {
        val m = ByteArray(Inf5.MASTER_LEN) { it.toByte() }; val pt = ByteArray(32)
        for (bad in listOf("a\uD800", "\uDC00a", "a\uDC00\uD800")) {
            assertFailsWith<Inf5Exception> { Inf5.sealGcm(m, bad, pt) }
            assertFailsWith<Inf5Exception> { Xts.seal(m, bad, pt, ByteArray(16)) }
            assertFailsWith<IllegalArgumentException> { Inf5.info("p", "q", bad) }
        }
        Inf5.sealGcm(m, Inf5.info("p", "q", "\uD83D\uDE00"), pt)
    }

    /** Expected values come from Node's crypto.hkdfSync. */
    @Test fun hkdfMatchesNodeAtTheEdges() {
        val ikm = ByteArray(64) { 7 }
        assertEquals("a039f19c53bf3f85a59f93d171d64a8158b440373f029ec0a76b12fdcd8b933e" +
            "949982f20282a42fad78fad13db239761cb72baacea919db15adff385b5f20f0",
            x(Inf5.hkdfSha512(ikm, ByteArray(0), "ctx", 64)))
        assertEquals("ec3e246d996ca8f7785423a09d13c4fb71f9c228af2bdeedd14d232f36e06d6b",
            x(MessageDigest.getInstance("SHA-256").digest(Inf5.hkdfSha512(ikm, ByteArray(0), "ctx", 16320))))
        for (n in listOf(-1, 16321)) assertFailsWith<Inf5Exception> { Inf5.hkdfSha512(ikm, ByteArray(0), "ctx", n) }
    }

    /** Node's tweakFromSector rejects negative sectors; a negative Long is usually an overflowed offset. */
    @Test fun tweakFromSectorRejectsNegativeSectors() {
        for (bad in listOf(-1L, Long.MIN_VALUE)) assertFailsWith<Inf5Exception> { Xts.tweakFromSector(bad) }
        assertContentEquals(ByteArray(16), Xts.tweakFromSector(0L))
        assertContentEquals(h("0807060504030201" + "00".repeat(8)), Xts.tweakFromSector(0x0102030405060708L))
        assertContentEquals(h("ffffffffffffff7f" + "00".repeat(8)), Xts.tweakFromSector(Long.MAX_VALUE))
    }

    @Test fun useThenWipeZeroesTheSecretAlsoOnFailure() {
        with(Inf5) {
            val ok = ByteArray(32) { 7 }
            assertEquals(224, ok.useThenWipe { k -> k.sumOf { it.toInt() } })
            assertContentEquals(ByteArray(32), ok)
            val failed = ByteArray(32) { 7 }
            assertFailsWith<Inf5Exception> { failed.useThenWipe<Unit> { throw Inf5Exception("boom") } }
            assertContentEquals(ByteArray(32), failed)
        }
    }

    @Test fun xtsCryptLeavesTheCallersKeyIntact() {
        val key = ByteArray(64) { it.toByte() }; val tweak = ByteArray(16); val pt = ByteArray(33) { 5 }
        val ct = Xts.crypt(key, tweak, pt, true)
        assertContentEquals(ByteArray(64) { it.toByte() }, key)
        assertContentEquals(pt, Xts.crypt(key, tweak, ct, false))
    }

    /**
     * Same inputs and digest as test/xts-lengths.test.ts (from OpenSSL). The vector file has only a few XTS
     * lengths, so this pins every ciphertext-stealing remainder and a long tweak chain.
     */
    @Test fun xtsMatchesOpenSslAcrossLengths() {
        val key = ByteArray(64) { it.toByte() }; val tweak = ByteArray(16) { (0xf0 + it).toByte() }
        val all = MessageDigest.getInstance("SHA-256")
        for (n in (16..80) + listOf(511, 512, 4095, 4096, 4097, 4111)) {
            val pt = ByteArray(n) { (it * 31 + 7).toByte() }
            val ct = Xts.crypt(key, tweak, pt, true)
            assertEquals(n, ct.size)
            assertContentEquals(pt, Xts.crypt(key, tweak, ct, false))
            all.update(ct)
        }
        assertEquals("930e8b150330785f2786284de965ee84c0d249bf9638e2aea1dd3e6671eca1cd", x(all.digest()))
    }

    @Test fun rejectsBadSaltAndNonceLengths() {
        val m = ByteArray(Inf5.MASTER_LEN) { it.toByte() }; val info = Inf5.info("test", "len", "1"); val pt = ByteArray(32)
        for (n in listOf(0, 31, 33)) {
            assertFailsWith<Inf5Exception> { Inf5.sealGcm(m, info, pt, ByteArray(n), ByteArray(Inf5.NONCE_LEN)) }
            assertFailsWith<Inf5Exception> { Xts.seal(m, info, pt, ByteArray(16), ByteArray(n)) }
        }
        for (n in listOf(0, 11, 13, 16)) assertFailsWith<Inf5Exception> { Inf5.sealGcm(m, info, pt, ByteArray(Inf5.SALT_LEN), ByteArray(n)) }
        val env = Inf5.sealGcm(m, info, pt, ByteArray(Inf5.SALT_LEN), ByteArray(Inf5.NONCE_LEN))
        assertContentEquals(pt, Inf5.openGcm(m, info, env))
    }
}
