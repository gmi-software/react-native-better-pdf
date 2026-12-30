"""Writes the password-protected fixtures of the Android security handler
tests (package/android/src/test/resources/outline/security/), encrypted by
qpdf (through pikepdf), an implementation independent of ours:

    python3 -m venv /tmp/pikepdf && /tmp/pikepdf/bin/pip install pikepdf==9.11.0
    /tmp/pikepdf/bin/python benchmarks/encrypted-fixtures/qpdf-encrypted.py

Every file is the same two-page document: an outline, an information
dictionary, a link, a filled-in text field and XMP metadata. User password
"user-pass", owner password "owner-pass" unless the name says otherwise.
"""
import random
from pathlib import Path

import pikepdf
from pikepdf import Array, Dictionary, Name, ObjectStreamMode, OutlineItem, String

out = Path(__file__).resolve().parents[2] / "package/android/src/test/resources/outline/security"
out.mkdir(parents=True, exist_ok=True)

USER = "user-pass"
OWNER = "owner-pass"


def document(large_stream: bool = False) -> pikepdf.Pdf:
    pdf = pikepdf.new()
    font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica))
    for number, (text, size) in enumerate([("Hello, encrypted page one", (300, 400)), ("Page two", (400, 300))], 1):
        content = f"BT /F1 18 Tf 20 {size[1] - 60} Td ({text}) Tj ET\n0 0 1 rg 20 20 100 50 re f\n".encode()
        page = pikepdf.Page(
            Dictionary(
                Type=Name.Page,
                MediaBox=Array([0, 0, size[0], size[1]]),
                Resources=Dictionary(Font=Dictionary(F1=font)),
                Contents=pdf.make_stream(content),
            )
        )
        pdf.pages.append(page)
    link = pdf.make_indirect(
        Dictionary(
            Type=Name.Annot,
            Subtype=Name.Link,
            Rect=Array([20, 20, 120, 70]),
            Border=Array([0, 0, 0]),
            A=Dictionary(S=Name.URI, URI=String("https://example.com/secret?q=1")),
        )
    )
    field = pdf.make_indirect(
        Dictionary(
            Type=Name.Annot,
            Subtype=Name.Widget,
            FT=Name.Tx,
            T=String("name"),
            V=String("Ada Lovelace"),
            Rect=Array([20, 100, 220, 130]),
            P=pdf.pages[0].obj,
        )
    )
    pdf.pages[0].obj.Annots = Array([link, field])
    pdf.Root.AcroForm = Dictionary(Fields=Array([field]))
    if large_stream:
        # 100 KB that do not compress: more than one block of a stream copy.
        noise = random.Random(17).randbytes(100_000)
        pdf.Root.Noise = pdf.make_stream(noise)
    with pdf.open_outline() as outline:
        chapter = OutlineItem("Chapter 1", 0)
        chapter.children.append(OutlineItem("Kapitel 2 \u2014 \u00dcbersicht", 1))
        outline.root.append(chapter)
    with pdf.open_metadata(set_pikepdf_as_editor=False) as meta:
        meta["dc:title"] = "Geheim"
    # After the XMP metadata, which would set the title.
    pdf.docinfo[Name.Title] = String("Geheim \u2014 \u00dcbersicht")
    pdf.docinfo[Name.Author] = String("qpdf")
    return pdf


def write(name: str, encryption: pikepdf.Encryption, object_streams: bool = False, large_stream: bool = False) -> None:
    mode = ObjectStreamMode.generate if object_streams else ObjectStreamMode.disable
    # A fixed /ID keeps the files the same from run to run (AES IVs still vary).
    document(large_stream).save(out / f"{name}.pdf", encryption=encryption, object_stream_mode=mode, static_id=True)


write("r2-rc4-40", pikepdf.Encryption(owner=OWNER, user=USER, R=2, aes=False, metadata=False))
write("r3-rc4-128", pikepdf.Encryption(owner=OWNER, user=USER, R=3, aes=False, metadata=False))
write("r4-rc4-128-cleartext-metadata", pikepdf.Encryption(owner=OWNER, user=USER, R=4, aes=False, metadata=False))
write("r4-aes-128", pikepdf.Encryption(owner=OWNER, user=USER, R=4, aes=True))
write("r4-aes-128-cleartext-metadata", pikepdf.Encryption(owner=OWNER, user=USER, R=4, aes=True, metadata=False))
write("r4-rc4-128-cleartext-metadata-object-streams", pikepdf.Encryption(owner=OWNER, user=USER, R=4, aes=False, metadata=False), object_streams=True)
write("r5-aes-256", pikepdf.Encryption(owner=OWNER, user=USER, R=5))
write("r6-aes-256", pikepdf.Encryption(owner=OWNER, user=USER, R=6))
write("r6-aes-256-object-streams", pikepdf.Encryption(owner=OWNER, user=USER, R=6), object_streams=True)
write("r6-aes-256-cleartext-metadata", pikepdf.Encryption(owner=OWNER, user=USER, R=6, metadata=False))
# Opens without a password; the owner password lifts the restrictions.
write("r6-owner-only", pikepdf.Encryption(owner=OWNER, user="", R=6))
write("r4-owner-only", pikepdf.Encryption(owner=OWNER, user="", R=4, aes=True))
# pikepdf encrypts metadata only with AES: its RC4 R4 files keep it in the clear.
# Non-ASCII passwords. qpdf does not apply SASLprep: "r6-saslprep" has one
# that SASLprep leaves as it is, "r6-unicode" one it would change (the ligature).
write("r6-saslprep", pikepdf.Encryption(owner="\u00d6wner", user="P\u00e4ssw\u00f6rd file", R=6))
write("r6-unicode", pikepdf.Encryption(owner="\u00d6wner", user="P\u00e4ssw\u00f6rd \ufb01le", R=6))
write("r4-latin1", pikepdf.Encryption(owner="\u00d6wner", user="P\u00e4ssw\u00f6rd", R=4, aes=True))
# Printing not allowed: /P has the high bits set.
write("r3-no-print", pikepdf.Encryption(owner=OWNER, user=USER, R=3, aes=False, metadata=False, allow=pikepdf.Permissions(print_lowres=False, print_highres=False)))
# A stream of 100 KB (/Noise in the catalog), for copies made block by block.
write("r4-aes-128-large-stream", pikepdf.Encryption(owner=OWNER, user=USER, R=4, aes=True), large_stream=True)
write("r3-rc4-128-large-stream", pikepdf.Encryption(owner=OWNER, user=USER, R=3, aes=False, metadata=False), large_stream=True)
# The same document unprotected: what decryption must give.
document().save(out / "plain.pdf", object_stream_mode=ObjectStreamMode.disable, static_id=True)
