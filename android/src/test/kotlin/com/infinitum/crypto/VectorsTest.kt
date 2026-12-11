package com.infinitum.crypto

import org.json.JSONObject
import java.io.File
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
}
