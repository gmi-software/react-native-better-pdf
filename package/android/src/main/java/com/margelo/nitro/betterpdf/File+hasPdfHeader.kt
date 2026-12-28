package com.margelo.nitro.betterpdf

import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.channels.FileChannel

/**
 * Whether the file starts like a PDF: `%PDF-` within its first 1024 bytes,
 * where readers accept it. Rejects error pages and login forms that servers
 * and captive portals return with a `200` status. Blocking.
 */
internal fun File.hasPdfHeader(): Boolean = inputStream().use { it.channel.hasNearStart("%PDF-", within = 1024) }

/**
 * Whether `PdfRenderer` finds a header in the open file, which stays open and
 * where it is: a stream made from a descriptor does not close it.
 */
internal fun ParcelFileDescriptor.hasPdfHeader(): Boolean =
  FileInputStream(fileDescriptor).use { it.channel.hasRendererHeader() }

internal fun FileChannel.hasRendererHeader(): Boolean = hasNearStart("%PDF", within = 1024 + "%PDF".length)

internal fun FileChannel.hasNearStart(marker: String, within: Int): Boolean {
  val head = ByteBuffer.allocate(within)
  while (head.hasRemaining() && read(head, head.position().toLong()) >= 0) Unit
  return String(head.array(), 0, head.position(), Charsets.ISO_8859_1).contains(marker)
}
