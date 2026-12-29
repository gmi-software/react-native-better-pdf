package com.margelo.nitro.betterpdf.outline

/** The file is encrypted, and a read cannot decrypt it. */
sealed class EncryptedPdfException(message: String) : PdfFormatException(message) {
  /** No password was given, and the document needs one. */
  class PasswordRequired : EncryptedPdfException("This PDF is password protected")

  /** The password given is neither the user's nor the owner's. */
  class InvalidPassword : EncryptedPdfException("The password is incorrect")

  /** A security handler or parameters this reader does not implement (certificates, say). */
  class Unsupported(message: String) : EncryptedPdfException(message)
}
