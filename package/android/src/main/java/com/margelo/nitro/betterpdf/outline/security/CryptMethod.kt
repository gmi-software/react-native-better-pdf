package com.margelo.nitro.betterpdf.outline.security

/** How a crypt filter encrypts (ISO 32000-2 §7.6.6, `/CFM`). */
internal enum class CryptMethod {
  /** Not encrypted: `/Identity`, `/CFM /None`. */
  IDENTITY,

  /** RC4 with a key per object: `/V2`, and every document before crypt filters. */
  RC4,

  /** AES-128 with a key per object: `/AESV2`. */
  AES_128,

  /** AES-256 with the file key: `/AESV3`. */
  AES_256,
}
