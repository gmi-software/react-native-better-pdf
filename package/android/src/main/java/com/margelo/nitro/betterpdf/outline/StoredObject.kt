package com.margelo.nitro.betterpdf.outline

/**
 * An object in the file as [PdfDocumentReader.readStored] reads it: its
 * header's numbers, its [value] with strings decrypted, and whether it was
 * [encrypted] at all (the encryption dictionary and cross-reference streams
 * are not).
 */
internal class StoredObject(val header: PdfObject.Reference, val value: PdfObject, val encrypted: Boolean)
