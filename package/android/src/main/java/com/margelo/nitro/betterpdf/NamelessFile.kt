package com.margelo.nitro.betterpdf

import android.content.Context
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.IOException
import java.util.UUID

/**
 * Files for what a document holds decrypted, in
 * `cacheDir/BetterPdf/nameless`: the name is deleted as soon as the file
 * is open, before anything is written, so nothing else can open it, and its
 * space returns when the last descriptor closes, even after a crash.
 */
internal object NamelessFile {
  private var isSwept = false

  /** An empty file, the caller's to close. */
  fun create(context: Context): ParcelFileDescriptor = synchronized(this) {
    val directory = File(context.cacheDir, "BetterPdf/nameless")
    if (!isSwept) {
      // Left by a crash between creating and deleting a name.
      directory.listFiles()?.forEach { it.delete() }
      isSwept = true
    }
    directory.createDirectories()
    val file = File(directory, "${UUID.randomUUID()}.pdf")
    val descriptor = try {
      ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_WRITE or ParcelFileDescriptor.MODE_CREATE)
    } finally {
      file.delete()
    }
    if (file.exists()) {
      descriptor.closeQuietly()
      throw IOException("The name of a decrypted file cannot be deleted")
    }
    descriptor
  }
}
