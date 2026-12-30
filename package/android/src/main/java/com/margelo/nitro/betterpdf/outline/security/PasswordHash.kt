package com.margelo.nitro.betterpdf.outline.security

import java.security.MessageDigest

/** The password hashes of revisions 5 and 6 (ISO 32000-2 §7.6.4.3.3, Algorithm 2.B). */
internal object PasswordHash {
  /** Algorithm 2.B ends by round 288: the last byte of E is at most 255. */
  private const val MAX_ROUNDS = 300

  /** The hash of [password] (at most 127 bytes), [salt] (8) and [userKey] (48 or none). */
  fun compute(revision: Int, password: ByteArray, salt: ByteArray, userKey: ByteArray): ByteArray {
    var k = digest("SHA-256", password, salt, userKey)
    if (revision == 5) return k
    var round = 0
    var e = ByteArray(1)
    while (round < 64 || (e.last().toInt() and 0xff) > round - 32) {
      if (round >= MAX_ROUNDS) break
      val unit = password + k + userKey
      val k1 = ByteArray(unit.size * 64)
      for (n in 0 until 64) unit.copyInto(k1, n * unit.size)
      e = Aes.encryptBlocks(k.copyOf(16), k.copyOfRange(16, 32), k1)
      var sum = 0
      for (n in 0 until 16) sum += e[n].toInt() and 0xff
      k = digest(
        when (sum % 3) {
          0 -> "SHA-256"
          1 -> "SHA-384"
          else -> "SHA-512"
        },
        e,
      )
      round++
    }
    return k.copyOf(32)
  }

  fun md5(vararg parts: ByteArray): ByteArray = digest("MD5", *parts)

  private fun digest(algorithm: String, vararg parts: ByteArray): ByteArray {
    val digest = MessageDigest.getInstance(algorithm)
    parts.forEach(digest::update)
    return digest.digest()
  }
}
