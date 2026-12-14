package com.infinitum.crypto

import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec
import com.infinitum.crypto.Inf5.useThenWipe

/**
 * AES-256-XTS (IEEE 1619) over the platform AES block cipher.
 * Neither stock JCE nor Tink ships XTS, so this composes the standard mode from
 * single-block AES (vetted primitive). Validated against vectors/inf512-v1.json
 * (which are produced by OpenSSL via Node). XTS is NOT authenticated: Inf5.sealXts adds HMAC-SHA-512.
 */
object Xts {
    /** Largest plaintext to seal: 2^20 blocks (NIST SP 800-38E), the most Node can open. */
    const val MAX_DATA_LEN = 16 * 1024 * 1024

    private fun aes(key: ByteArray, enc: Boolean) = Cipher.getInstance("AES/ECB/NoPadding").apply {
        init(if (enc) Cipher.ENCRYPT_MODE else Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"))
    }

    private fun mulAlpha(t: ByteArray): ByteArray {
        val o = ByteArray(16); var carry = 0
        for (i in 0 until 16) { val b = t[i].toInt() and 0xff; o[i] = ((b shl 1) or carry).toByte(); carry = b ushr 7 }
        if (carry != 0) o[0] = (o[0].toInt() xor 0x87).toByte()
        return o
    }
    private fun xor(a: ByteArray, b: ByteArray, off: Int = 0) = ByteArray(16) { (a[off + it].toInt() xor b[it].toInt()).toByte() }

    fun crypt(key: ByteArray, tweak: ByteArray, data: ByteArray, enc: Boolean): ByteArray {
        if (key.size != 64) throw Inf5Exception("XTS key must be 64 bytes")
        val equalHalves = key.copyOfRange(0, 32).useThenWipe { a ->
            key.copyOfRange(32, 64).useThenWipe { b -> MessageDigest.isEqual(a, b) }
        }
        if (equalHalves) throw Inf5Exception("XTS key halves are equal")
        if (tweak.size != 16 || data.size < 16) throw Inf5Exception("bad tweak/data length")
        val c1 = key.copyOfRange(0, 32).useThenWipe { aes(it, enc) }
        var t = key.copyOfRange(32, 64).useThenWipe { aes(it, true) }.doFinal(tweak)
        fun blk(src: ByteArray, off: Int, tw: ByteArray) = xor(c1.doFinal(xor(src, tw, off)), tw)
        val out = ByteArray(data.size)
        val full = data.size / 16; val rem = data.size % 16
        val plain = if (rem == 0) full else full - 1
        for (j in 0 until plain) { blk(data, j * 16, t).copyInto(out, j * 16); t = mulAlpha(t) }
        if (rem == 0) return out
        val tPrev = t; val tNext = mulAlpha(t); val o = plain * 16
        if (enc) {
            val cc = blk(data, o, tPrev)
            val pp = data.copyOfRange(o + 16, data.size) + cc.copyOfRange(rem, 16)
            blk(pp, 0, tNext).copyInto(out, o); cc.copyOf(rem).copyInto(out, o + 16)
        } else {
            val pp = blk(data, o, tNext)
            val cc = data.copyOfRange(o + 16, data.size) + pp.copyOfRange(rem, 16)
            blk(cc, 0, tPrev).copyInto(out, o); pp.copyOf(rem).copyInto(out, o + 16)
        }
        return out
    }

    /**
     * 16-byte little-endian tweak from a sector/offset number (IEEE 1619 convention), as in the TS package.
     * Throws [Inf5Exception] for a negative [sector]: Node rejects it, and it usually means an offset overflowed.
     */
    fun tweakFromSector(sector: Long): ByteArray {
        if (sector < 0) throw Inf5Exception("sector must not be negative")
        val t = ByteArray(16); var s = sector
        for (i in 0 until 8) { t[i] = (s and 0xff).toByte(); s = s ushr 8 }
        return t
    }

    fun seal(master: ByteArray, info: String, pt: ByteArray, tweak: ByteArray,
             salt: ByteArray = ByteArray(Inf5.SALT_LEN).also { java.security.SecureRandom().nextBytes(it) }): ByteArray {
        if (master.size != Inf5.MASTER_LEN) throw Inf5Exception("master must be 64 bytes")
        Inf5.checkLen(salt, Inf5.SALT_LEN, "salt")
        Inf5.checkInfo(info)
        if (pt.size > MAX_DATA_LEN) throw Inf5Exception("XTS takes at most $MAX_DATA_LEN bytes")
        return Inf5.hkdfSha512(master, salt, info, 128).useThenWipe { okm ->
            val ct = okm.copyOfRange(0, 64).useThenWipe { crypt(it, tweak, pt, true) }
            val body = Inf5.header(Inf5.ALG_XTS) + salt + tweak + ct
            body + okm.copyOfRange(64, 128).useThenWipe { Inf5.hmacSha512(it, body + info.toByteArray(Charsets.UTF_8)) }
        }
    }

    fun open(master: ByteArray, info: String, env: ByteArray): ByteArray {
        if (master.size != Inf5.MASTER_LEN) throw Inf5Exception("master must be 64 bytes")
        if (env.size < 8 + 32 + 16 + 16 + 64 || env[5].toInt() != Inf5.ALG_XTS || env[4].toInt() != 1 || env[6].toInt() != 1 || env[7].toInt() != 0 ||
            !env.copyOfRange(0, 4).contentEquals(byteArrayOf(0x49, 0x4e, 0x46, 0x35))) throw Inf5Exception("bad envelope")
        return Inf5.hkdfSha512(master, env.copyOfRange(8, 40), info, 128).useThenWipe { okm ->
            val body = env.copyOfRange(0, env.size - 64)
            val want = okm.copyOfRange(64, 128).useThenWipe { Inf5.hmacSha512(it, body + info.toByteArray(Charsets.UTF_8)) }
            if (!MessageDigest.isEqual(want, env.copyOfRange(env.size - 64, env.size))) throw Inf5Exception("authentication failed")
            okm.copyOfRange(0, 64).useThenWipe { crypt(it, body.copyOfRange(40, 56), body.copyOfRange(56, body.size), false) }
        }
    }
}
