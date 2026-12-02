# Example pieces: sources and licenses

These scores ship with Lento (Practice > Example pieces) so anyone can try the app without a score of their own.
Every piece here is free to copy and share. Both the music itself **and** the edition it was taken from must be
free: a modern publisher's engraving, fingerings and bowings are copyrighted even when the composition is not, so
nothing here is copied from a copyrighted edition. A few pieces come from editions under Creative Commons licenses
that ask for credit (CC BY) or ask that copies stay under the same license (CC BY-SA); those terms carry over to our
files of them, as the table says.

| Piece | Music | This edition | License of these files |
|---|---|---|---|
| Minuet in G, BWV Anh. 114 (Christian Petzold) | Public domain (1725) | Engraved for Lento by `app/scripts/build_examples.py`, set two octaves lower for cello | CC0 1.0 |
| Prelude from Cello Suite No. 1, BWV 1007 (J. S. Bach) | Public domain | Clean playing edition by [Cellofun.eu](https://cellofun.eu) (2021), [on IMSLP](https://imslp.org/wiki/Cello_Suite_No.1_in_G_major,_BWV_1007_(Bach,_Johann_Sebastian)), where Cellofun.eu dedicated it to the public domain | Public domain |
| The Swan (Le Cygne), from The Carnival of the Animals (Saint-Saëns) | Public domain (1886) | Edition for violin and piano in G by Shin-Itchiro Yokoyama, [on IMSLP](https://imslp.org/wiki/Le_carnaval_des_animaux_(Saint-Sa%C3%ABns,_Camille)). The solo line is set an octave lower for cello (Saint-Saëns's own register) and re-engraved for Lento | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/): credit Shin-Itchiro Yokoyama |
| Arioso, Sinfonia from Cantata BWV 156 (J. S. Bach) | Public domain | Arrangement for solo cello by D. S. Zelinsky, [on IMSLP](https://imslp.org/wiki/Ich_steh_mit_einem_Fu%C3%9F_im_Grabe,_BWV_156_(Bach,_Johann_Sebastian)), re-engraved for Lento | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/): credit D. S. Zelinsky; copies and changes stay CC BY-SA 4.0 |
| Cello Concerto in E minor, Op. 85: I. Adagio – Moderato (Elgar) | Public domain (Novello first edition, 1919) | Solo cello part arranged by Duncan McIntyre, [on IMSLP](https://imslp.org/wiki/Cello_Concerto,_Op.85_(Elgar,_Edward)), re-engraved for Lento | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/): credit Duncan McIntyre |
| Winter, RV 297, movements I–III (Vivaldi) | Public domain | Transcription for cello soloist and strings, in C minor, by [Cellofun.eu](https://cellofun.eu) (2026), [on IMSLP](https://imslp.org/wiki/Violin_Concerto_in_F_minor,_RV_297_(Vivaldi,_Antonio)), where Cellofun.eu dedicated it to the public domain. Split here into its three movements | Public domain |
| Symphony No. 9 in D minor, Op. 125, movements I–IV (Beethoven) | Public domain | [OpenScore](https://openscore.org) edition (2019), transcribed by Hansen Wu from the public domain Breitkopf & Härtel score, [on MuseScore](https://musescore.com/user/13033246/scores/5733014). Split here into its four movements, leaving out parts with nothing to play in a movement. Each PDF is the matching pages of OpenScore's own PDF, with its title and credits pages | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/); OpenScore asks to be credited, and we do |

## How the files are made

- Pieces engraved for Lento are written out note by note in `app/scripts/build_examples.py` (bigger ones ship as
  compressed `.mxl`), proofread bar by bar against the edition named above. Running it writes the MusicXML and
  renders the PDF from that same MusicXML with Verovio, so the two always hold the same notes. Each file's
  `<rights>` line and the PDF's footer carry the credit its license asks for.
- Pieces made by others start from their MusicXML, kept unchanged in `app/scripts/example-sources/`. The script fixes
  the title, composer, rights and part names (exports often leave them wrong), can cut out one movement, and renders
  the PDF from the result (or, when the edition comes with its own free PDF, takes that movement's pages from it). These ship as compressed MusicXML (`.mxl`).
- Cellofun.eu's files still carry a "© cellofun.eu" line from their notation program; their own IMSLP upload
  dedicates them to the public domain, and we credit them anyway.
- `index.json` is the list the app reads. It is generated too: change the script, not the JSON.

CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/
