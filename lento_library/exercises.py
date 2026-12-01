"""Generated practice exercises for the library: MusicXML written straight from Python, no notation program needed.

So far there is one kind, the Galamian-style practice day for one key (see `galamian_day`). It follows the layout of
Galamian's scale system: one-string scales, a three-octave scale with bowings, rhythms and accelerations, arpeggios,
the parallel melodic minor, a chromatic scale and double stops. Three-octave scales carry Feuillard's No. 19 fingering.
"""

from __future__ import annotations

LETTERS = "CDEFGAB"
PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def midi(L, a, o):
    return 12 * (o + 1) + PC[L] + a


def dia(L, o):
    return 7 * o + LETTERS.index(L)


# Clefs a cellist reads, each with its bottom staff line as a diatonic step; bass first, then tenor, then treble.
CLEFS = {"bass": ("<clef><sign>F</sign><line>4</line></clef>", dia("G", 2)),
         "tenor": ("<clef><sign>C</sign><line>4</line></clef>", dia("D", 3)),
         "treble": ("<clef><sign>G</sign><line>2</line></clef>", dia("E", 4))}
PREF = {"bass": 0, "tenor": 0.2, "treble": 1.2}  # the cost of reading in each clef
LEDGER_W = 0.6  # the cost of ledger lines (squared)


def ledgers(n, c):
    """Ledger lines a note needs in a clef."""
    p = dia(n[0], n[2]) - CLEFS[c][1]
    return max(0, (p - 8) // 2) if p > 8 else max(0, (-p) // 2)


D = 48  # divisions per quarter note
BAR = 4 * D
TYPE_OF={192:("whole",0),144:("half",1),96:("half",0),72:("quarter",1),48:("quarter",0),36:("eighth",1),24:("eighth",0),18:("16th",1),12:("16th",0),6:("32nd",0),3:("64th",0)}
ACC={-2:"flat-flat",-1:"flat",0:"natural",1:"sharp",2:"double-sharp"}
def P(s):
    L=s[0]; r=s[1:]; a=0
    while r and r[0] in "#b": a+=1 if r[0]=="#" else -1; r=r[1:]
    o=int(r); return (L,a,o,midi(L,a,o))
def run(start, count, steps):
    """count notes of a scale from start (letter, octave); steps = semitone pattern per degree from the tonic."""
    out=[]; L0,o0=start
    li=LETTERS.index(L0); base=midi(L0,0,o0)
    for d in range(count):
        L=LETTERS[(li+d)%7]; oc=o0+(li+d)//7
        t=base+12*(d//7)+steps[d%7]
        out.append((L,t-midi(L,0,oc),oc,t))
    return out
MAJ=[0,2,4,5,7,9,11]; MEL=[0,2,3,5,7,9,11]; NAT=[0,2,3,5,7,8,10]
def updown(up,down=None):
    down=down if down is not None else up
    return up+down[-2::-1]
SPEC={2:(24,"eighth",None,0,1),3:(16,"eighth",(3,2),3,1),4:(12,"16th",None,0,2),6:(8,"16th",(6,4),6,2),
      8:(6,"32nd",None,0,3),12:(4,"32nd",(6,4),6,3),24:(2,"64th",(6,4),6,4)}
MAJOR_KEYS={"c":("C","C",0,0,("C",0,-3)),"g":("G","G",0,1,("G",0,-2)),"d":("D","D",0,2,("D",0,-1)),"a":("A","A",0,3,("A",0,0)),
 "e":("E","E",0,4,("E",0,1)),"b":("B","B",0,5,("B",0,2)),"f-sharp":("F♯","F",1,6,("F",1,3)),"d-flat":("D♭","D",-1,-5,("C",1,4)),
 "a-flat":("A♭","A",-1,-4,("G",1,5)),"e-flat":("E♭","E",-1,-3,("E",-1,-6)),"b-flat":("B♭","B",-1,-2,("B",-1,-5)),"f":("F","F",0,-1,("F",0,-4))}
NAME={("C",1):"C♯",("G",1):"G♯",("F",1):"F♯",("E",-1):"E♭",("B",-1):"B♭",("D",-1):"D♭",("A",-1):"A♭"}
def nm(L: str, a: int) -> str: return NAME.get((L, a), L)
KEYS = list(MAJOR_KEYS)


def galamian_day(key: str) -> tuple[str, str]:
    """The practice day for one major key (one of KEYS): returns (title, MusicXML text)."""
    sections = []
    def finish(ev, fin, slur_from_last=False):
        t=sum(e["dur"] for e in ev); rem=(-t)%D
        if rem:
            a=dict(n=[fin],dur=rem,tie="start")
            if slur_from_last: a["slur"]="stop"
            ev.append(a); ev.append(dict(n=[fin],dur=D,tie="stop"))
        else: ev.append(dict(n=[fin],dur=D))
    def grouped(label,tempo,notes,N,slur=True,artic=None,accent_shift=False,fing=None):
        """N notes per beat; slur=True slurs each beat; artic: 'staccato' or 'accent' on every note."""
        unit,typ,tm,tg,beams=SPEC[N]; ev=[]; body=notes[:-1]
        for i,n in enumerate(body):
            g=i//N; k=i%N; grp=body[g*N:(g+1)*N]; last=(k==len(grp)-1)
            e=dict(n=[n],dur=unit,type=typ,tm=tm,beams=beams,
                   beam=("begin" if k==0 else "end" if last else "continue") if len(grp)>1 else None)
            if slur and len(grp)>1:
                if k==0: e["slur"]="start"
                elif last and len(grp)==N: e["slur"]="stop"
            if tm:
                kk=k%tg; e["tup"]="start" if kk==0 else ("stop" if kk==tg-1 or last else None)
            a=[]
            if artic: a.append(artic)
            if accent_shift and k==g%N: a.append("accent")
            if a: e["artic"]=a
            if fing and fing[i]: e["fing"]=fing[i]
            ev.append(e)
        partial=len(body)%N
        finish(ev,notes[-1],slur_from_last=slur and partial>1)
        if slur and partial==1: ev[-3 if ev[-1].get("tie") else -2].pop("slur",None)
        sections.append((label,tempo,ev))
    def dotted(label,tempo,notes,snap=False,fing=None):
        ev=[]; body=notes[:-1]
        for i,n in enumerate(body):
            first=(i%2==0)
            long_=(first and not snap) or (not first and snap)
            e: dict=dict(n=[n],dur=36 if long_ else 12,beams=2 if not long_ else 1)
            e["beam"]="begin" if first else "end"
            if not long_: e["hook"]="backward hook" if not first else "forward hook"
            if fing and fing[i]: e["fing"]=fing[i]
            ev.append(e)
        finish(ev,notes[-1]); sections.append((label,tempo,ev))
    def chords(label,tempo,pairs,dur,clef=None):
        ev=[dict(n=list(p),dur=dur,fixclef=clef) for p in pairs]
        sections.append((label,tempo,ev))
    KNAME,TL,TA,FIFTHS,(ML,MA,MFIFTHS)=MAJOR_KEYS[key]
    MNAME=nm(ML,MA)
    def oct_at_least(L,a,lo):
        o=0
        while midi(L,a,o)<lo: o+=1
        return o
    def note(L0,a0,o0,d,semis):
        li=LETTERS.index(L0); L=LETTERS[(li+d)%7]; oc=o0+(li+d)//7
        t=midi(L0,a0,o0)+semis
        return (L,t-midi(L,0,oc),oc,t)
    def scale_run(L0,a0,o0,count,steps,start_deg=0):
        return [note(L0,a0,o0,d,12*(d//7)+steps[d%7]) for d in range(start_deg,start_deg+count)]
    TO=oct_at_least(TL,TA,36)                       # lowest tonic on the cello
    SC3=updown(scale_run(TL,TA,TO,22,MAJ))
    # Feuillard, Daily Exercises No. 19: 3 octaves = finger 1 on the 2nd note, then a new position every three notes;
    # coming down, 4 starts each group of three.
    FING3=[("1" if i>=1 and (i-1)%3==0 else "4" if i==21 else "") for i in range(22)]+[("4" if (42-j)%3==0 and 42-j>=3 else "") for j in range(22,43)]
    MO=oct_at_least(ML,MA,36)
    MIN3=scale_run(ML,MA,MO,22,MEL)+scale_run(ML,MA,MO,22,NAT)[-2::-1]
    def chord_arp(L0,a0,o0,degs):  # degs: list of (degree, semitones) within one octave, from the tonic
        up=[]
        for o in range(3):
            for d,sm in degs: up.append(note(L0,a0,o0,d+7*o,sm+12*o))
        up.append(note(L0,a0,o0,21,36))
        return updown(up)
    def chrom(L0,a0,o0):
        scale={}
        for d in range(15):
            n=note(L0,a0,o0,d,12*(d//7)+MAJ[d%7]); scale[n[3]]=n
        SH=[("C",0),("C",1),("D",0),("D",1),("E",0),("F",0),("F",1),("G",0),("G",1),("A",0),("A",1),("B",0)]
        FL=[("C",0),("D",-1),("D",0),("E",-1),("E",0),("F",0),("G",-1),("G",0),("A",-1),("A",0),("B",-1),("B",0)]
        base=midi(L0,a0,o0); up=[]; dn=[]
        for k in range(25):
            m=base+k
            for lst,out in ((SH,up),(FL,dn)):
                if m in scale: out.append(scale[m])
                else:
                    L,a=lst[m%12]; oc=(m-PC_[L]-a)//12-1; out.append((L,a,oc,m))
        return up+dn[::-1][1:]
    PC_={'C':0,'D':2,'E':4,'F':5,'G':7,'A':9,'B':11}
    OPEN=[("C",36),("G",43),("D",50),("A",57)]
    def from_string(lo):   # one octave of the key's notes from the lowest scale note at or above the open string
        for d in range(0,40):
            n=note(TL,TA,TO,d,12*(d//7)+MAJ[d%7])
            if n[3]>=lo: return [note(TL,TA,TO,dd,12*(dd//7)+MAJ[dd%7]) for dd in range(d,d+8)]
    for i,(st,lo) in enumerate(OPEN):
        lab=("Part 1 · Scales. 1. Sul "+st+", one octave on one string") if i==0 else ("1. Sul "+st)
        grouped(lab,60 if i==0 else None,updown(from_string(lo)),2,slur=True)
    grouped("2. Three-octave scale, détaché (fingering: Feuillard No. 19)",None,SC3,4,slur=False,fing=FING3)
    grouped("3. Martelé (stop the bow after each note)",None,SC3,2,slur=False,artic="accent",fing=FING3)
    grouped("4. Spiccato (off the string)",None,SC3,4,slur=False,artic="staccato",fing=FING3)
    dotted("5. Dotted rhythm (long–short)",None,SC3,fing=FING3)
    dotted("6. Reversed dotted rhythm (short–long)",None,SC3,snap=True,fing=FING3)
    grouped("7. Moving accent (1st note, then 2nd, 3rd, 4th)",None,SC3,4,slur=False,accent_shift=True,fing=FING3)
    for N in (2,3,4,6,8,12,24):
        grouped(f"8. Acceleration, {N} notes per beat, one slur per beat",40 if N==2 else None,SC3,N,fing=FING3)
    def spell(degs): return "–".join(nm(n[0],n[1]) for n in [note(TL,TA,TO,d,sm) for d,sm in degs])
    ARPS=[("Major triad",[(0,0),(2,4),(4,7)],3),("6 chord",[(0,0),(2,4),(5,9)],3),("6/4 chord",[(0,0),(3,5),(5,9)],3),
          ("Dominant 7th",[(0,0),(2,4),(4,7),(6,10)],4),("Diminished 7th",[(0,0),(2,3),(4,6),(5,9)],4)]
    for i,(lab,degs,N) in enumerate(ARPS):
        grouped(("Part 2 · Arpeggios. 9. " if i==0 else "9. ")+f"{lab} ({spell(degs)})",60 if i==0 else None,chord_arp(TL,TA,TO,degs),N)
    KEYCHANGE=len(sections)
    grouped(f"Part 3 · {MNAME} minor. 10. Melodic minor scale, 3 octaves",None,MIN3,4,fing=FING3)
    INV=[("root position",[(0,0),(2,3),(4,7)]),("first inversion",[(2,3),(4,7),(7,12)]),("second inversion",[(4,7),(7,12),(9,15)])]
    for lab,degs in INV:
        n0=[note(ML,MA,MO,d,sm) for d,sm in degs]
        names="–".join(nm(n[0],n[1]) for n in n0)
        grouped(f"11. {MNAME} minor arpeggio, {lab} ({names})",None,chord_arp(ML,MA,MO,degs),3)
    BACK=len(sections)
    grouped("Part 4 · Chromatic. 12. Chromatic scale, 2 octaves",None,chrom(TL,TA,TO),4)
    def ds(o0,start_deg,count,interval):
        lows=[note(TL,TA,o0,d,12*(d//7)+MAJ[d%7]) for d in range(start_deg,start_deg+count)]
        out=[]
        for d,n in zip(range(start_deg,start_deg+count),lows):
            e=d+interval; out.append((n,note(TL,TA,o0,e,12*(e//7)+MAJ[e%7])))
        return out+out[-2::-1]
    def first_deg_at_least(o0,lo):
        d=0
        while note(TL,TA,o0,d,12*(d//7)+MAJ[d%7])[3]<lo: d+=1
        return d
    T3=oct_at_least(TL,TA,43)   # thirds: tonic at or above G2 (lower note on the G string)
    chords("Part 5 · Double stops, by ear. 13. Thirds",None,ds(T3,0,8,2),48)
    chords("14. Sixths",None,ds(TO,0,8,5),48)
    chords("15. Octaves, thumb position (G and D strings)",None,ds(TO,first_deg_at_least(TO,55),5,7),96,clef="tenor")
    SECTION_KEY=[MFIFTHS if KEYCHANGE<=i<BACK else FIFTHS for i in range(len(sections))]
    # ---------------- layout ----------------
    def lowest(e): return min(e["n"],key=lambda n:n[3])
    def clefs_for(ev):
        names=list(CLEFS); t=0; pos=[]
        for e in ev: pos.append(0 if t%BAR==0 else 1 if t%D==0 else 2); t+=e["dur"]
        c0=lambda e,c: max(ledgers(n,c) for n in e["n"])
        cost=[{c:LEDGER_W*c0(ev[0],c)**2+PREF[c]+(0 if c=="bass" else 4) for c in names}]; back=[{}]
        for i in range(1,len(ev)):
            ch=(2.5,4.0,8.0)[pos[i]]
            if ev[i].get("tie")=="stop": ch=1e9
            row={}; br={}
            for c in names:
                b=min(names,key=lambda p: cost[-1][p]+(0 if p==c else ch))
                row[c]=cost[-1][b]+(0 if b==c else ch)+LEDGER_W*c0(ev[i],c)**2+PREF[c]; br[c]=b
            cost.append(row); back.append(br)
        c=min(names,key=lambda k: cost[-1][k]+(0 if k=="bass" else 4)); out=[c]
        for i in range(len(ev)-1,0,-1): c=back[i][c]; out.append(c)
        return out[::-1]
    meas=[]; mno=0; cur=None; curkey=None
    def key_alters(f):
        alt={L:0 for L in LETTERS}
        for L in ("FCGDAEB"[:f] if f>0 else "BEADGCF"[:-f]): alt[L]=1 if f>0 else -1
        return alt
    for si,(label,tempo,ev) in enumerate(sections):
        for e,c in zip(ev,clefs_for(ev)): e["clef"]=e.get("fixclef") or c
        t=sum(e["dur"] for e in ev); r=(-t)%BAR
        if r<D: r+=BAR
        while r:
            take=min(r,BAR-(t%BAR)); ev.append(dict(rest=True,dur=take)); t+=take; r-=take
        t=0; bars=[[]]
        for e in ev:
            if t and t%BAR==0: bars.append([])
            bars[-1].append(e); t+=e["dur"]
        for bi,b in enumerate(bars):
            mno+=1; x=f'<measure number="{mno}">'
            if bi==0 and si>0: x+='<print new-system="yes"/>'
            fk=SECTION_KEY[si]; attr=''
            if mno==1: attr+=f'<divisions>{D}</divisions>'
            if bi==0 and fk!=curkey: attr+=f'<key><fifths>{fk}</fifths><mode>{"minor" if KEYCHANGE<=si<BACK else "major"}</mode></key>'; curkey=fk
            if mno==1: attr+='<time><beats>4</beats><beat-type>4</beat-type></time>'
            if attr: x+='<attributes>'+attr+'</attributes>'
            if bi==0:
                main,_,sub=label.partition(" | ")
                x+=f'<direction placement="above"><direction-type><words font-weight="bold">{main}</words></direction-type></direction>'
                if sub: x+=f'<direction placement="below"><direction-type><words font-style="italic">{sub}</words></direction-type></direction>'
                if tempo: x+=f'<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>{tempo}</per-minute></metronome></direction-type><sound tempo="{tempo}"/></direction>'
            state={}; KA=key_alters(SECTION_KEY[si])
            for e in b:
                if e.get("rest"):
                    d=e["dur"]
                    if d==BAR: x+=f'<note><rest measure="yes"/><duration>{d}</duration><voice>1</voice></note>'
                    else:
                        while d:
                            p=96 if d>=96 and (BAR-d)%96==0 else 48
                            ty,_=TYPE_OF[p]; x+=f'<note><rest/><duration>{p}</duration><voice>1</voice><type>{ty}</type></note>'; d-=p
                    continue
                if e["clef"]!=cur: x+='<attributes>'+CLEFS[e["clef"]][0]+'</attributes>'; cur=e["clef"]
                for j,n in enumerate(sorted(e["n"],key=lambda n:n[3])):
                    L,alt,o,_=n
                    s='<note>'+('<chord/>' if j else '')+f'<pitch><step>{L}</step>'+(f'<alter>{alt}</alter>' if alt else '')+f'<octave>{o}</octave></pitch><duration>{e["dur"]}</duration>'
                    if e.get("tie"): s+=f'<tie type="{e["tie"]}"/>'
                    ty,dots=(e["type"],0) if "type" in e else TYPE_OF[e["dur"]]
                    s+=f'<voice>1</voice><type>{ty}</type>'+'<dot/>'*dots
                    prev=state.get((L,o),KA[L])
                    if alt!=prev and e.get("tie")!="stop": s+=f'<accidental>{ACC[alt]}</accidental>'
                    state[(L,o)]=alt
                    if e.get("tm"): s+=f'<time-modification><actual-notes>{e["tm"][0]}</actual-notes><normal-notes>{e["tm"][1]}</normal-notes></time-modification>'
                    if j==0 and e.get("beam"):
                        for lv in range(1,e["beams"]+1):
                            s+=f'<beam number="{lv}">{e["hook"] if lv==2 and e.get("hook") else e["beam"]}</beam>'
                    no=''
                    if j==0:
                        if e.get("tie"): no+=f'<tied type="{e["tie"]}"/>'
                        if e.get("slur"): no+=f'<slur type="{e["slur"]}" number="1"/>'
                        if e.get("tup"): no+=f'<tuplet type="{e["tup"]}" bracket="no"/>'
                        if e.get("artic"): no+='<articulations>'+''.join(f'<{a}/>' for a in e["artic"])+'</articulations>'
                        if e.get("fing"): no+=f'<technical><fingering>{e["fing"]}</fingering></technical>'
                    if no: s+='<notations>'+no+'</notations>'
                    x+=s+'</note>'
            if bi==len(bars)-1: x+=f'<barline location="right"><bar-style>{"light-heavy" if si==len(sections)-1 else "light-light"}</bar-style></barline>'
            meas.append(x+'</measure>')
    title=f"Galamian-Style Day in {KNAME} Major"
    xml=('''<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0"><work><work-title>'''+title+'''</work-title></work>
<identification><creator type="composer">Exercise</creator><encoding><software>Lento (generated)</software></encoding></identification>
<part-list><score-part id="P1"><part-name>Cello</part-name><score-instrument id="P1-I1"><instrument-name>Cello</instrument-name></score-instrument><midi-instrument id="P1-I1"><midi-program>43</midi-program></midi-instrument></score-part></part-list>
<part id="P1">'''+"\n".join(meas)+'</part></score-partwise>\n')
    return title, xml



# ---- filing into the library ----

KEY_NAMES = {k: v[0] for k, v in MAJOR_KEYS.items()}


def piece_id(key: str) -> str:
    return f"exercises_galamian-day-{key}-major"


def write_galamian_days(lib, keys: list[str], musescore: str | None = None, overwrite: bool = False,
                        say=print) -> list[str]:
    """Writes the practice day for each key into the library (pieces/<id>/<id>__score.musicxml), adds a catalog row
    for any that has none, makes PDFs with MuseScore when it is installed, and rebuilds library.json.
    Returns the piece ids written."""
    import datetime

    from lento_library import musescore as ms
    from lento_library.library import COLUMNS

    written: list[str] = []
    known = {r["piece_id"] for r in lib.catalog()}
    rows = []
    for key in keys:
        pid = piece_id(key)
        xml_path = lib.pieces / pid / f"{pid}__score.musicxml"
        if xml_path.exists() and not overwrite:
            say(f"{pid}: already in the library (add --overwrite to write it again)")
            continue
        title, xml = galamian_day(key)
        xml_path.parent.mkdir(parents=True, exist_ok=True)
        xml_path.write_text(xml, encoding="utf-8")
        written.append(pid)
        say(f"{pid}: wrote {xml_path.relative_to(lib.root)}")
        if pid not in known:
            _, _, _, _, (ml, ma, _) = MAJOR_KEYS[key]
            row = {c: "" for c in COLUMNS}
            row.update(piece_id=pid, file=f"{pid}__score.pdf", variant="score", composer="Exercises", title=title,
                       key=f"{KEY_NAMES[key]} major, {nm(ml, ma)} minor", clefs="bass, tenor, treble",
                       added=datetime.date.today().isoformat(),
                       notes="Generated by lento-library exercise: one-string scales, bowings and rhythms, "
                             "accelerations 2-24, arpeggios, parallel melodic minor, chromatic, double stops "
                             "(listening check cannot judge double stops)",
                       genre="Exercises, scales and arpeggios", instrumentation="Cello solo")
            rows.append(row)
    lib.append_catalog(rows)
    if written:
        exe = ms.find(musescore)
        if exe:
            say(f"making PDFs with MuseScore ({len(written)} file(s))...")
            done = ms.export(exe, [lib.pieces / p / f"{p}__score.musicxml" for p in written], exts=(".pdf",))
            for src, ok in done.items():
                say(f"{src.stem}: {'PDF made' if ok else 'PDF FAILED'}")
        else:
            say("MuseScore not found, so no PDFs were made (the app plays and shows the MusicXML without one). "
                "Install MuseScore, or give --musescore, and run again with --overwrite to add PDFs.")
    return written
