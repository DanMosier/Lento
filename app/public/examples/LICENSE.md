# Example pieces: sources and licenses

These scores ship with Lento (Practice > Example pieces) so anyone can try the app without a score of their own.
Every piece here is free to copy and share. Both the music itself **and** the edition it was taken from must be
free: a modern publisher's engraving, fingerings and bowings are copyrighted even when the composition is not, so
nothing here is copied from a copyrighted edition.

| Piece | Music | This edition | License of these files |
|---|---|---|---|
| Minuet in G, BWV Anh. 114 (Christian Petzold) | Public domain (1725) | Engraved for Lento by `app/scripts/build_examples.py`, set two octaves lower for cello | CC0 1.0 |

## How the files are made

- Pieces engraved for Lento are written out in `app/scripts/build_examples.py`. Running it writes the MusicXML and
  renders the PDF from that same MusicXML with Verovio, so the two always hold the same notes.
- `index.json` is the list the app reads. It is generated too: change the script, not the JSON.

CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/
