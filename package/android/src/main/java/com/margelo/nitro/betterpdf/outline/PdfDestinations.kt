package com.margelo.nitro.betterpdf.outline

/**
 * Resolves destinations (ISO 32000-1 §12.3.2) to zero-based pages: explicit
 * arrays, PDF 1.1 names in the catalog's `/Dests`, PDF 1.2+ strings in the
 * `/Dests` name tree, and destination dictionaries; and GoTo actions.
 */
class PdfDestinations(
  private val document: PdfDocumentReader,
  private val catalog: PdfObject.Dictionary,
  private val pageIndexByObject: () -> Map<Int, Int>,
) {
  // Read when first needed, inside what a reader lets go ([PdfDocumentReader.releasing]): kept.
  private val pageIndices: Map<Int, Int> by lazy { document.keeping(pageIndexByObject) }
  private val catalogDests: PdfObject.Dictionary? by lazy {
    document.keeping { document.resolve(catalog["Dests"]) as? PdfObject.Dictionary }
  }
  private val nameTreeDests: Map<String, PdfObject> by lazy { document.keeping(::readDestsNameTree) }

  /** The page of a GoTo action's destination; null for other actions. */
  fun pageOfAction(action: PdfObject.Dictionary): Int? = targetOfAction(action)?.page

  fun pageOf(destination: PdfObject?): Int? = targetOf(destination)?.page

  /** A GoTo action's destination; null for other actions. */
  fun targetOfAction(action: PdfObject.Dictionary): Target? {
    if (action["S"] != PdfObject.Name("GoTo")) return null
    return targetOf(action["D"])
  }

  fun targetOf(destination: PdfObject?): Target? = targetOf(destination, hops = 0)

  private fun targetOf(destination: PdfObject?, hops: Int): Target? {
    if (hops > MAX_HOPS) return null
    return when (val value = document.resolve(destination)) {
      is PdfObject.Array -> when (val target = value.items.firstOrNull()) {
        is PdfObject.Reference -> pageIndices[target.number]?.let { positioned(it, value) }
        // Page numbers are meant for remote documents, but some producers use them locally.
        is PdfObject.Number -> target.intValue?.takeIf { it in 0 until pageIndices.size }?.let { positioned(it, value) }
        else -> null
      }
      // PDF 1.1: a name looked up in the catalog's /Dests dictionary.
      is PdfObject.Name -> targetOf(catalogDests?.get(value.value), hops + 1)
      // PDF 1.2+: a string looked up in the /Dests name tree.
      is PdfObject.Str -> targetOf(nameTreeDests[keyOf(value)], hops + 1)
      // A destination dictionary wraps the array in /D.
      is PdfObject.Dictionary -> targetOf(value["D"], hops + 1)
      else -> null
    }
  }

  /** §12.3.2.2; FitR gives its top-left corner. */
  private fun positioned(page: Int, destination: PdfObject.Array): Target {
    fun number(index: Int): Float? =
      (document.resolve(destination.items.getOrNull(index)) as? PdfObject.Number)?.value?.toFloat()?.takeIf { it.isFinite() }
    return when ((destination.items.getOrNull(1) as? PdfObject.Name)?.value) {
      "XYZ" -> Target(page, left = number(2), top = number(3))
      "FitH", "FitBH" -> Target(page, left = null, top = number(2))
      "FitV", "FitBV" -> Target(page, left = number(2), top = null)
      "FitR" -> {
        val left = number(2)
        val bottom = number(3)
        val right = number(4)
        val top = number(5)
        if (left == null || bottom == null || right == null || top == null) {
          Target(page, left = null, top = null)
        } else {
          Target(page, left = minOf(left, right), top = maxOf(bottom, top))
        }
      }
      else -> Target(page, left = null, top = null)
    }
  }

  /** A destination's page, and the [left] and [top] it names in default user space (null: none). */
  data class Target(val page: Int, val left: Float?, val top: Float?)

  /** Name-tree keys are byte strings; compare them byte for byte. */
  private fun keyOf(value: PdfObject.Str): String = value.bytes.toString(Charsets.ISO_8859_1)

  private fun readDestsNameTree(): Map<String, PdfObject> {
    val names = document.resolve(catalog["Names"]) as? PdfObject.Dictionary ?: return emptyMap()
    val result = HashMap<String, PdfObject>()
    val visited = HashSet<Int>()
    fun visit(node: PdfObject?, depth: Int) {
      if (depth > MAX_TREE_DEPTH || result.size >= MAX_NAMED_DESTINATIONS) return
      val reference = node as? PdfObject.Reference
      if (reference != null && !visited.add(reference.number)) return
      document.keep(NAME_BYTES)
      val dictionary = document.resolve(node) as? PdfObject.Dictionary ?: return
      val pairs = (document.resolve(dictionary["Names"]) as? PdfObject.Array)?.items.orEmpty()
      for (pair in 0 until pairs.size / 2) {
        val key = document.resolve(pairs[2 * pair]) as? PdfObject.Str ?: continue
        document.keep(NAME_BYTES + key.bytes.size)
        result.putIfAbsent(keyOf(key), pairs[2 * pair + 1])
      }
      (document.resolve(dictionary["Kids"]) as? PdfObject.Array)?.items?.forEach { visit(it, depth + 1) }
    }
    visit(names["Dests"], depth = 0)
    return result
  }

  private companion object {
    const val MAX_HOPS = 4
    const val MAX_TREE_DEPTH = 64
    const val MAX_NAMED_DESTINATIONS = 1_000_000

    /** What a read keeps ([ScanBudget.keep]) for a node it has visited, and for a name besides its bytes and its destination. */
    const val NAME_BYTES = 96L
  }
}
