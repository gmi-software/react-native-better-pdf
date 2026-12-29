package com.margelo.nitro.betterpdf.outline.security

import java.io.ByteArrayOutputStream
import java.security.MessageDigest

/**
 * Revision 3 RC4 encryption written for the tests apart from the code
 * under test, for documents qpdf cannot write (generations other than 0,
 * crafted entries): ISO 32000-2 Algorithms 1–5, step by step. Checked
 * against qpdf by [EncryptionDetailsTest].
 */
internal class TestEncryption(userPassword: String, ownerPassword: String, permissions: Int = -4, val documentId: ByteArray = ByteArray(16) { it.toByte() }) {
  val owner: ByteArray
  val user: ByteArray
  val fileKey: ByteArray

  init {
    var ownerHash = md5(pad(ownerPassword))
    repeat(50) { ownerHash = md5(ownerHash) }
    var o = rc4(ownerHash, pad(userPassword))
    for (round in 1..19) o = rc4(ownerHash.map { (it.toInt() xor round).toByte() }.toByteArray(), o)
    owner = o
    fileKey = fileKey(userPassword, owner, permissions, documentId)
    var u = rc4(fileKey, md5(PADDING, documentId))
    for (round in 1..19) u = rc4(fileKey.map { (it.toInt() xor round).toByte() }.toByteArray(), u)
    user = u + ByteArray(16)
  }

  val dictionary = "<< /Filter /Standard /V 2 /R 3 /Length 128 /O <${owner.hex()}> /U <${user.hex()}> /P $permissions >>"

  val trailerId = "/ID [<${documentId.hex()}> <${documentId.hex()}>]"

  /** [text] as an encrypted hex string of object [number] [generation]. */
  fun string(number: Int, generation: Int, text: ByteArray): String = "<${rc4(objectKey(number, generation), text).hex()}>"

  fun string(number: Int, generation: Int, text: String): String = string(number, generation, text.toByteArray(Charsets.ISO_8859_1))

  fun objectKey(number: Int, generation: Int): ByteArray =
    md5(fileKey, byteArrayOf(number.toByte(), (number shr 8).toByte(), (number shr 16).toByte(), generation.toByte(), (generation shr 8).toByte()))

  companion object {
    val PADDING = "28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a".chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    /** Algorithm 2 for revision 3: the file key of [userPassword]. */
    fun fileKey(userPassword: String, owner: ByteArray, permissions: Int, documentId: ByteArray): ByteArray {
      val p = byteArrayOf(permissions.toByte(), (permissions shr 8).toByte(), (permissions shr 16).toByte(), (permissions shr 24).toByte())
      var key = md5(pad(userPassword), owner.copyOf(32), p, documentId)
      repeat(50) { key = md5(key) }
      return key
    }

    fun pad(password: String): ByteArray = (password.toByteArray(Charsets.ISO_8859_1) + PADDING).copyOf(32)

    fun md5(vararg parts: ByteArray): ByteArray = MessageDigest.getInstance("MD5").run {
      parts.forEach(::update)
      digest()
    }

    fun rc4(key: ByteArray, data: ByteArray): ByteArray {
      val s = IntArray(256) { it }
      var j = 0
      for (i in 0 until 256) {
        j = (j + s[i] + (key[i % key.size].toInt() and 0xff)) and 0xff
        s[i] = s[j].also { s[j] = s[i] }
      }
      var i = 0
      j = 0
      val out = ByteArrayOutputStream()
      for (byte in data) {
        i = (i + 1) and 0xff
        j = (j + s[i]) and 0xff
        s[i] = s[j].also { s[j] = s[i] }
        out.write(byte.toInt() xor s[(s[i] + s[j]) and 0xff])
      }
      return out.toByteArray()
    }

    fun ByteArray.hex(): String = joinToString("") { "%02x".format(it) }
  }
}
