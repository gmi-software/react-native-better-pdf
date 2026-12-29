package com.margelo.nitro.betterpdf.outline.security

import java.text.Normalizer

/**
 * The SASLprep profile of stringprep (RFC 4013) that revision 6 applies to
 * passwords, without its checks: the mapping (non-ASCII spaces to a space,
 * characters commonly mapped to nothing removed) and NFKC normalization. A
 * password with prohibited or mixed-direction characters, which SASLprep
 * rejects, is used as mapped.
 */
internal object SaslPrep {
  fun prepare(password: String): String {
    val mapped = StringBuilder(password.length)
    for (char in password) {
      when {
        isMappedToNothing(char) -> Unit
        isNonAsciiSpace(char) -> mapped.append(' ')
        else -> mapped.append(char)
      }
    }
    return Normalizer.normalize(mapped, Normalizer.Form.NFKC)
  }

  /** RFC 3454 table B.1. */
  private fun isMappedToNothing(char: Char): Boolean = when (char.code) {
    0x00AD, 0x034F, 0x1806, in 0x180B..0x180D, in 0x200B..0x200D, 0x2060, in 0xFE00..0xFE0F, 0xFEFF -> true
    else -> false
  }

  /** RFC 3454 table C.1.2 (U+200B is in B.1 too, and removed). */
  private fun isNonAsciiSpace(char: Char): Boolean = when (char.code) {
    0x00A0, 0x1680, in 0x2000..0x200A, 0x202F, 0x205F, 0x3000 -> true
    else -> false
  }
}
