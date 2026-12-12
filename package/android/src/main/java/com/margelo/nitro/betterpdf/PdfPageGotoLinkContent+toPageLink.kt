package com.margelo.nitro.betterpdf

import android.graphics.pdf.content.PdfPageGotoLinkContent
import android.os.Build
import androidx.annotation.RequiresExtension

// The platform reports a missing coordinate as 0: (0, 0), also /Fit, is taken as no position.
@RequiresExtension(extension = Build.VERSION_CODES.S, version = 13)
internal fun PdfPageGotoLinkContent.toPageLink(): PageLink.Goto {
  val x = destination.xCoordinate
  val y = destination.yCoordinate
  val positioned = (x != 0f || y != 0f) && x.isFinite() && y.isFinite()
  return PageLink.Goto(
    bounds.map { it.toPageRect() },
    destination.pageNumber,
    x = x.takeIf { positioned },
    y = y.takeIf { positioned },
  )
}
