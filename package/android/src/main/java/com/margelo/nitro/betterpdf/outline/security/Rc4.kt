package com.margelo.nitro.betterpdf.outline.security

/**
 * The RC4 stream cipher, by hand: providers name it differently ("ARC4",
 * "RC4", "ARCFOUR") and reject the 40-bit keys of revision 2 documents on
 * some Android releases. Encrypts and decrypts alike; keeps its state
 * between [process] calls, for data read in blocks.
 */
internal class Rc4(key: ByteArray) {
  private val state = IntArray(256) { it }
  private var i = 0
  private var j = 0

  init {
    require(key.isNotEmpty()) { "An RC4 key has at least one byte" }
    var k = 0
    for (n in 0 until 256) {
      k = (k + state[n] + (key[n % key.size].toInt() and 0xff)) and 0xff
      swap(n, k)
    }
  }

  /** Transforms [length] bytes of [data] from [offset] in place. */
  fun process(data: ByteArray, offset: Int = 0, length: Int = data.size - offset) {
    for (n in offset until offset + length) {
      i = (i + 1) and 0xff
      j = (j + state[i]) and 0xff
      swap(i, j)
      data[n] = (data[n].toInt() xor state[(state[i] + state[j]) and 0xff]).toByte()
    }
  }

  private fun swap(a: Int, b: Int) {
    val t = state[a]
    state[a] = state[b]
    state[b] = t
  }

  companion object {
    /** [data] transformed with a fresh cipher of [key]; [data] stays as it was. */
    fun apply(key: ByteArray, data: ByteArray): ByteArray = data.copyOf().also { Rc4(key).process(it) }
  }
}
