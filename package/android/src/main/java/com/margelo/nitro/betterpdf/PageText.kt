package com.margelo.nitro.betterpdf

/**
 * Joins a page's text runs as the platform returns them, with "\r\n" line
 * ends normalised to "\n" (as for selections) and without blank space around
 * the text or at a line's end, where the platform leaves a space for each
 * wrapped line; empty pages yield "".
 */
internal fun joinPageText(runs: List<String>): String =
  runs.joinToString("").replace(Regex("\r\n?"), "\n")
    .split('\n').joinToString("\n") { it.trimEnd() }
    .trim()
