package com.infinitum.crypto

import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** inf512-v1 reference (JVM/Android). Byte layout is identical to the TypeScript package; see vectors/. */
class Inf5Exception(msg: String) : Exception(msg)

object Inf5 {
    const val FORMAT_ID = "inf512-v1"
    private val MAGIC = byteArrayOf(0x49, 0x4e, 0x46, 0x35)
    const val ALG_GCM = 1
    const val ALG_XTS = 2
    const val HEADER_LEN = 8
    const val SALT_LEN = 32
    const val NONCE_LEN = 12
    const val TAG_LEN = 16
    const val TWEAK_LEN = 16
    const val MAC_LEN = 64
    const val MASTER_LEN = 64
    const val MAX_INFO_BYTES = 1024
    private val rng = SecureRandom()

    fun header(alg: Int) = MAGIC + byteArrayOf(1, alg.toByte(), 1, 0)

    fun info(product: String, purpose: String, id: String): String {
        require(listOf(product, purpose, id).none { it.isEmpty() }) { "info components must be non-empty" }
        require(listOf(product, purpose, id).none { it.contains('|') }) { "'|' not allowed" }
        return "$FORMAT_ID|$product|$purpose|$id".also {
            require(it.toByteArray(Charsets.UTF_8).size <= MAX_INFO_BYTES) { "info too long" }
            require(Charsets.UTF_8.newEncoder().canEncode(it)) { "info must not contain lone surrogates" }
        }
    }

    /** Validate the 8-byte header and return its alg byte (ALG_GCM or ALG_XTS). */
    private fun parseHeader(env: ByteArray): Int {
        if (env.size < HEADER_LEN || !env.copyOfRange(0, 4).contentEquals(MAGIC)) throw Inf5Exception("bad magic")
        if (env[4].toInt() != 1 || env[6].toInt() != 1 || env[7].toInt() != 0) throw Inf5Exception("unsupported")
        val alg = env[5].toInt()
        if (alg != ALG_GCM && alg != ALG_XTS) throw Inf5Exception("unsupported alg")
        return alg
    }

    private fun checkHeader(env: ByteArray, alg: Int) {
        if (parseHeader(env) != alg) throw Inf5Exception("wrong algorithm")
    }

    fun hmacSha512(key: ByteArray, data: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA512").apply { init(SecretKeySpec(key, "HmacSHA512")) }.doFinal(data)

    fun sha512(d: ByteArray): ByteArray = MessageDigest.getInstance("SHA-512").digest(d)

    /**
     * HKDF-SHA-512 (RFC 5869) built on the platform HMAC. An empty [salt] is allowed, as in the TS package.
     * Throws [Inf5Exception] unless [len] is in 0..16320 (255 blocks), past which the block counter would wrap.
     */
    fun hkdfSha512(ikm: ByteArray, salt: ByteArray, info: String, len: Int): ByteArray {
        if (len < 0 || len > 255 * 64) throw Inf5Exception("HKDF length must be 0..16320")
        // SecretKeySpec refuses an empty key; HMAC zero-pads keys, so RFC 5869's HashLen zeros are identical.
        val prk = hmacSha512(if (salt.isEmpty()) ByteArray(64) else salt, ikm)
        val infoBytes = info.toByteArray(Charsets.UTF_8)
        val out = ByteArray(len) // fixed size: a growable stream would leave unwiped copies of the key behind
        var t = ByteArray(0)
        var done = 0
        var i = 1
        while (done < len) {
            val block = t + infoBytes + byteArrayOf(i.toByte())
            val next = hmacSha512(prk, block)
            block.fill(0); t.fill(0); t = next
            t.copyInto(out, done, 0, minOf(t.size, len - done))
            done += t.size; i++
        }
        t.fill(0); prk.fill(0)
        return out
    }

    /**
     * Run [use] on this secret and zero it afterwards, also when [use] throws. Best effort: the JCE
     * (`SecretKeySpec`, cipher and MAC state) keeps copies that cannot be wiped from here.
     */
    internal inline fun <T> ByteArray.useThenWipe(use: (ByteArray) -> T): T =
        try { use(this) } finally { fill(0) }

    fun randomMaster() = ByteArray(MASTER_LEN).also { rng.nextBytes(it) }
    private fun checkMaster(m: ByteArray) { if (m.size != MASTER_LEN) throw Inf5Exception("master must be 64 bytes") }

    /** Reject wrong-sized salt/nonce before sealing: the envelope could never be opened (parity with the TS package). */
    internal fun checkLen(b: ByteArray, len: Int, name: String) { if (b.size != len) throw Inf5Exception("$name must be $len bytes") }

    /** Refuse to seal what the TS package on Node could never open, or lone surrogates (encoded differently per platform). */
    internal fun checkInfo(info: String) {
        if (info.toByteArray(Charsets.UTF_8).size > MAX_INFO_BYTES) throw Inf5Exception("info must be at most $MAX_INFO_BYTES bytes")
        if (!Charsets.UTF_8.newEncoder().canEncode(info)) throw Inf5Exception("info must not contain lone surrogates")
    }

    fun sealGcm(master: ByteArray, info: String, pt: ByteArray,
                salt: ByteArray = ByteArray(SALT_LEN).also { rng.nextBytes(it) },
                nonce: ByteArray = ByteArray(NONCE_LEN).also { rng.nextBytes(it) }): ByteArray {
        checkMaster(master)
        checkLen(salt, SALT_LEN, "salt")
        checkLen(nonce, NONCE_LEN, "nonce")
        checkInfo(info)
        val h = header(ALG_GCM)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        hkdfSha512(master, salt, info, 32).useThenWipe { key ->
            c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        }
        c.updateAAD(h + info.toByteArray(Charsets.UTF_8))
        return h + salt + nonce + c.doFinal(pt) // JCE appends the tag
    }

    fun openGcm(master: ByteArray, info: String, env: ByteArray): ByteArray {
        checkMaster(master); checkHeader(env, ALG_GCM)
        if (env.size < HEADER_LEN + SALT_LEN + NONCE_LEN + TAG_LEN) throw Inf5Exception("short")
        val salt = env.copyOfRange(8, 40); val nonce = env.copyOfRange(40, 52)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        hkdfSha512(master, salt, info, 32).useThenWipe { key ->
            c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        }
        c.updateAAD(env.copyOfRange(0, HEADER_LEN) + info.toByteArray(Charsets.UTF_8))
        try { return c.doFinal(env, 52, env.size - 52) } catch (e: Exception) { throw Inf5Exception("authentication failed") }
    }

    /**
     * Wrap legacy/plaintext data (parity with the TS `migrateToGcm`): returns [data] unchanged if it is
     * already an INF5 envelope (valid header and at least the minimum length for its alg), else seals it
     * with AES-GCM. This is a structural check only; it does not authenticate the envelope.
     */
    fun migrateToGcm(master: ByteArray, info: String, data: ByteArray): ByteArray {
        val alg = try { parseHeader(data) } catch (e: Inf5Exception) { null }
        val min = when (alg) {
            ALG_GCM -> HEADER_LEN + SALT_LEN + NONCE_LEN + TAG_LEN
            ALG_XTS -> HEADER_LEN + SALT_LEN + TWEAK_LEN + 16 + MAC_LEN // at least one XTS block
            else -> null
        }
        return if (min != null && data.size >= min) data else sealGcm(master, info, data)
    }

    /** Open any inf512-v1 envelope, dispatching on the header alg byte (parity with the TS `openAny`). */
    fun openAny(master: ByteArray, info: String, env: ByteArray): ByteArray =
        if (parseHeader(env) == ALG_GCM) openGcm(master, info, env) else Xts.open(master, info, env)

    /**
     * Key rotation (parity with the TS `rewrap`): authenticate and decrypt [env] under [oldMaster], then
     * re-seal it under [newMaster] with a fresh salt (and nonce for GCM). The alg is preserved and XTS
     * envelopes keep their tweak. Throws [Inf5Exception], returning nothing, if authentication fails or
     * neither the key nor the info changes. The intermediate plaintext is zeroed before returning.
     */
    fun rewrap(oldMaster: ByteArray, newMaster: ByteArray, info: String, env: ByteArray,
               newInfo: String = info): ByteArray {
        checkMaster(oldMaster); checkMaster(newMaster)
        if (MessageDigest.isEqual(oldMaster, newMaster) && newInfo == info) {
            throw Inf5Exception("rewrap needs a different master key or info")
        }
        val alg = parseHeader(env)
        val pt = openAny(oldMaster, info, env)
        try {
            if (alg == ALG_GCM) return sealGcm(newMaster, newInfo, pt)
            val t0 = HEADER_LEN + SALT_LEN
            return Xts.seal(newMaster, newInfo, pt, env.copyOfRange(t0, t0 + TWEAK_LEN))
        } finally {
            pt.fill(0)
        }
    }
}
