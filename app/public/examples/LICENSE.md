# Example pieces: sources and licenses

These scores ship with Lento (Practice > Example pieces) so anyone can try the app without a score of their own.
Every piece here is free to copy and share. Both the music itself **and** the edition it was taken from must be
free: a modern publisher's engraving, fingerings and bowings are copyrighted even when the composition is not, so
nothing here is copied from a copyrighted edition.

| Piece | Music | This edition | License of these files |
|---|---|---|---|
| Minuet in G, BWV Anh. 114 (Christian Petzold) | Public domain (1725) | Engraved for Lento by `app/scripts/build_examples.py`, set two octaves lower for cello | CC0 1.0 |
| Prelude from Cello Suite No. 1, BWV 1007 (J. S. Bach) | Public domain | Clean playing edition by [Cellofun.eu](https://cellofun.eu) (2021), [on IMSLP](https://imslp.org/wiki/Cello_Suite_No.1_in_G_major,_BWV_1007_(Bach,_Johann_Sebastian)), where Cellofun.eu dedicated it to the public domain | Public domain |
| Winter, RV 297, movements I–III (Vivaldi) | Public domain | Transcription for cello soloist and strings, in C minor, by [Cellofun.eu](https://cellofun.eu) (2026), [on IMSLP](https://imslp.org/wiki/Violin_Concerto_in_F_minor,_RV_297_(Vivaldi,_Antonio)), where Cellofun.eu dedicated it to the public domain. Split here into its three movements | Public domain |

## How the files are made

- Pieces engraved for Lento are written out in `app/scripts/build_examples.py`. Running it writes the MusicXML and
  renders the PDF from that same MusicXML with Verovio, so the two always hold the same notes.
- Pieces made by others start from their MusicXML, kept unchanged in `app/scripts/example-sources/`. The script fixes
  the title, composer, rights and part names (exports often leave them wrong), can cut out one movement, and renders
  the PDF from the result. These ship as compressed MusicXML (`.mxl`).
- Cellofun.eu's files still carry a "© cellofun.eu" line from their notation program; their own IMSLP upload
  dedicates them to the public domain, and we credit them anyway.
- `index.json` is the list the app reads. It is generated too: change the script, not the JSON.

CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/
