# Viewer fixtures

Real KiCad 10.0.5 output from the stock `pic_programmer` demo, plus small hand-written files. Used by the
gallery (`npm run dev -w @eisler/viewers`) and by `test/viewers.test.tsx`. Total about 9 MB.

| Path | What | Made by |
|---|---|---|
| `schematic/*.svg` | both schematic sheets (root is 2.8 MB) | `sch export svg` |
| `board/<layer>.svg` | ten board layers, full A4 page frame, file coordinates, 1 unit = 1 mm. Copper layers carry drill marks; every other layer is exported without them (`--drill-shape-opt 0`), as the server sends them | `pcb export svg` |
| `footprint/TO-92-<layer>.svg` | one footprint, four layers | `fp export svg` |
| `symbol/*_unit1.svg` | two symbols | `sym export svg` |
| `gerber/*` | copper, mask, silkscreen, paste, outline, one fab drawing, one Excellon drill file | `pcb export gerbers`, `pcb export drill` |
| `model/board.glb`, `model/board-top.png` | 3D model and a still render | `pcb export glb`, `pcb render` |
| `docs/schematic.pdf` | two-page schematic PDF | `sch export pdf` |
| `data/job.json` | the `.gbrjob` written with the gerbers (it is JSON) | `pcb export gerbers` |
| `docs/proposal.md`, `docs/block-diagram.mmd`, `docs/notes.txt`, `data/bom.csv`, `data/decisions.jsonl`, `data/ripple-vs-vin.{svg,csv}` | hand-written | — |
| `records.ts` | analysis summary and runs, check result, review, decisions, feedback | hand-written, type-checked against `@eisler/contracts` |

`records.ts` is TypeScript rather than JSON so that `npm run typecheck -w @eisler/viewers` validates it against the
contract types (a JSON import would widen every string literal and could not be checked).

## Regenerating the KiCad files

Run from `packages/viewers/`. The Flatpak sandbox cannot see `/tmp`, so the work directory is under the package.

```sh
K=../../bin/kicad-cli
KICAD_APP=/var/lib/flatpak/app/org.kicad.KiCad/x86_64/stable/active/files/share/kicad
G=.tmp/gen
rm -rf $G && mkdir -p $G/sch $G/board $G/gerber $G/sym && cp -r $KICAD_APP/demos/pic_programmer $G/demo && chmod -R u+w $G
D=$G/demo/pic_programmer

$K sch export svg --exclude-drawing-sheet -o $G/sch $D.kicad_sch
for L in F.Cu B.Cu; do
  $K pcb export svg --mode-single --exclude-drawing-sheet --layers $L -o $G/board/$L.svg $D.kicad_pcb
done
for L in F.SilkS B.SilkS F.Mask B.Mask F.Fab B.Fab F.CrtYd Edge.Cuts; do
  $K pcb export svg --mode-single --exclude-drawing-sheet --drill-shape-opt 0 --layers $L -o $G/board/$L.svg $D.kicad_pcb
done
$K pcb export gerbers -o $G/gerber/ $D.kicad_pcb
$K pcb export drill   -o $G/gerber/ $D.kicad_pcb
$K pcb export glb -o $G/board.glb $D.kicad_pcb
$K pcb render --side top --width 1200 --height 800 -o $G/board-top.png $D.kicad_pcb
$K sch export pdf -o $G/schematic.pdf $D.kicad_sch
$K sym export svg -o $G/sym -s LT1373 $G/demo/pic_programmer.kicad_sym
$K sym export svg -o $G/sym -s R      $G/demo/pic_programmer.kicad_sym
for L in F.Cu F.SilkS F.Fab F.CrtYd; do
  mkdir -p $G/fp/$L && $K fp export svg -o $G/fp/$L --fp TO-92 --layers $L $G/demo/libs/pic_programmer_fp.pretty
done

cp $G/sch/*.svg fixtures/schematic/
cp $G/board/*.svg fixtures/board/
cp $G/sym/LT1373_unit1.svg $G/sym/R_unit1.svg fixtures/symbol/
for L in F.Cu F.SilkS F.Fab F.CrtYd; do cp $G/fp/$L/TO-92.svg fixtures/footprint/TO-92-$L.svg; done
for f in top_layer.gtl bottom_layer.gbl F_Mask.gts B_Mask.gbs F_Silkscreen.gto B_Silkscreen.gbo F_Paste.gtp B_Paste.gbp Edge_Cuts.gm1 F_Fab.gbr; do
  cp $G/gerber/pic_programmer-$f fixtures/gerber/
done
cp $G/gerber/pic_programmer.drl fixtures/gerber/
cp $G/gerber/pic_programmer-job.gbrjob fixtures/data/job.json
cp $G/board.glb $G/board-top.png fixtures/model/
cp $G/schematic.pdf fixtures/docs/
```

Not every gerber KiCad writes is kept (adhesive, courtyard, margin and user layers are empty or irrelevant here).
The exports embed their creation time, so regenerated files differ byte-for-byte from the committed ones.
