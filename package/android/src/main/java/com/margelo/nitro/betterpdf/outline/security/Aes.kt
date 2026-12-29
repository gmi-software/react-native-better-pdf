package com.margelo.nitro.betterpdf.outline.security

import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/** The AES operations of ISO 32000-2 §7.6: CBC without padding, which the callers handle. */
internal object Aes {
  const val BLOCK = 16

  /** A CBC cipher of [key] (16 or 32 bytes) and [iv], without padding. */
  fun cbc(mode: Int, key: ByteArray, iv: ByteArray): Cipher =
    Cipher.getInstance("AES/CBC/NoPadding").apply { init(mode, SecretKeySpec(key, "AES"), IvParameterSpec(iv)) }

  /**
   * Decrypts string or stream data as stored (§7.6.3): a 16-byte IV, then
   * CBC blocks padded as in PKCS #5. Lenient like viewers: a partial last
   * block is dropped and padding that is not valid is kept; data shorter
   * than the IV is empty.
   */
  fun decrypt(key: ByteArray, data: ByteArray): ByteArray {
    val blocks = (data.size - BLOCK).coerceAtLeast(0) / BLOCK * BLOCK
    if (blocks == 0) return ByteArray(0)
    val plain = cbc(Cipher.DECRYPT_MODE, key, data.copyOf(BLOCK)).doFinal(data, BLOCK, blocks)
    return plain.copyOf(plain.size - padding(plain, plain.size))
  }

  /** The PKCS #5 padding at the end of [plain]'s first [size] bytes: 0 when it is not valid. */
  fun padding(plain: ByteArray, size: Int): Int {
    if (size == 0) return 0
    val count = plain[size - 1].toInt() and 0xff
    if (count !in 1..BLOCK || count > size) return 0
    for (n in size - count until size) if ((plain[n].toInt() and 0xff) != count) return 0
    return count
  }

  /** Encrypts whole blocks with CBC, [iv] given (the hash of revision 6). */
  fun encryptBlocks(key: ByteArray, iv: ByteArray, data: ByteArray): ByteArray =
    cbc(Cipher.ENCRYPT_MODE, key, iv).doFinal(data)

  /** Decrypts whole blocks with CBC and a zero IV (`/OE`, `/UE`). */
  fun decryptBlocks(key: ByteArray, data: ByteArray): ByteArray =
    cbc(Cipher.DECRYPT_MODE, key, ByteArray(BLOCK)).doFinal(data)

  /** Decrypts one block with ECB (`/Perms`). */
  fun decryptBlock(key: ByteArray, block: ByteArray): ByteArray =
    Cipher.getInstance("AES/ECB/NoPadding").apply { init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES")) }.doFinal(block)
}
