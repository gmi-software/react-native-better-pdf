package com.margelo.nitro.betterpdf

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.IOException

/** [File.mkdirs], which only returns false, with the system's reason for a failure, such as a full disk. */
internal fun File.createDirectories() {
  if (mkdirs() || isDirectory) return
  val missing = generateSequence(this) { it.parentFile }.takeWhile { !it.exists() }.lastOrNull()
  try {
    if (missing != null) Os.mkdir(missing.path, OsConstants.S_IRWXU)
  } catch (error: ErrnoException) {
    throw IOException("Could not create $path", error)
  }
  if (!mkdirs() && !isDirectory) throw IOException("Could not create $path")
}
