# Vectra CAD — a clean-room DXF viewer & editor

A browser app that opens AutoCAD drawings (DXF), shows them in full detail and lets you
edit and save them. It was built **clean-room from the public file specifications**
(Autodesk *DXF Reference*). No AutoCAD binaries were inspected or decompiled.

AutoCAD and DWG are trademarks of Autodesk, Inc. Vectra CAD is not affiliated with, sponsored or endorsed by Autodesk.

## Download and install (Windows)

1. Open the **[latest release](https://github.com/JaySPX05/vectra-cad/releases/latest)**. Older versions are on the
   [Releases page](https://github.com/JaySPX05/vectra-cad/releases).
2. Under **Assets**, download **`Vectra-CAD-Setup-<version>.exe`** (about 120 MB).
3. Run it. If Windows SmartScreen says "Windows protected your PC", click **More info → Run anyway**. The installer
   isn't code-signed, so Windows shows this for any unsigned download.
4. Follow the setup wizard. It installs for your user account only, so no admin rights are needed, and you can choose the folder.
5. Start **Vectra CAD** from the Start menu or the desktop shortcut. Double-clicking a **.dxf** or **.dwg** file also opens it.

**Requirements:** Windows 10 or 11, 64-bit. After installing, it works fully offline.

**Updating:** download and run the newer installer; it replaces the installed version. Each release's notes say
what changed (also in [`CHANGELOG.md`](CHANGELOG.md)).

**Uninstalling:** Settings → Apps → Installed apps → **Vectra CAD** → Uninstall.

**From source** (any OS, runs in the browser):

```bash
npm install
npm run dev          # http://localhost:5173 — open a .dxf (Open / drag & drop / Samples)
npm test             # unit tests: lossless round-trip, renderer/transform agreement, editing, dimensions
```

Optional Python tooling (an independent DXF implementation, used for samples and validation):

```bash
python -m venv .venv && .venv/Scripts/pip install ezdxf matplotlib
npm run samples                      # regenerate public/samples/*.dxf
npm run validate -- some.dxf         # ezdxf load + audit of any file (e.g. one saved by the app)
npm run check:browser                # drives the running dev server (port 5199) in headless Edge
```

---

## Desktop app (Windows, works offline)

**Install:** see [Download and install](#download-and-install-windows). The installer adds Start-menu and desktop
shortcuts and registers **.dxf** and **.dwg**, so double-clicking a drawing opens it in Vectra CAD.

**Behaviour:**
- **Offline:** no internet is used or allowed. The app is served from a private `app://` scheme, and every network
  request is blocked.
- **Files:** native Open / Save / Save As dialogs, plus the File, Edit, View and Help menus.
  - Ctrl+S writes back to the opened `.dxf`.
  - For a DWG, Save proposes a `.dxf` next to it.
- **Windows:** a drawing double-clicked while the app is running opens in the existing window.
- **Unsaved changes:** closing with unsaved changes asks Save / Don't Save / Cancel. Just opening a file doesn't count as a change.
- **Security:** the page runs sandboxed under a strict content security policy. Only the DWG-reader worker may
  evaluate code, which LibreDWG's WebAssembly bindings need.

**Build it yourself:**

```bash
npm run app            # build and run the desktop app from source
npm run dist:win       # build the installer -> release/Vectra-CAD-Setup-<version>.exe
npm run check:electron # end-to-end test of the desktop app (open, save in place, DWG, offline)
```

**Releasing.** Every new feature ships as a new version on the Releases page, with notes from `CHANGELOG.md`:

1. Bump the version: `npm version minor --no-git-tag-version` for features, or `patch` for fixes.
2. Add a `## <new version>` section at the top of `CHANGELOG.md` describing the changes.
3. Commit and `git push`.
4. `npm run release` builds the installer, tags `v<version>`, creates the GitHub release and uploads the installer.
   It refuses to run on uncommitted or unpushed code, or for a version that is already released.

The desktop shell is in `electron/`: `main.mjs` (window, `app://` server, dialogs, menus) and `preload.cjs`
(the only bridge the page can use). The page uses it through `src/desktop.ts`, and runs unchanged in a browser.

## Opening DWG files

DWG (AutoCAD's binary format) opens like DXF: use **Open**, drag & drop, or **Samples → DWG: …**.
R13/R14 and AutoCAD 2000–2018 files work.

- **How:** [LibreDWG](https://www.gnu.org/software/libredwg/) is compiled to WebAssembly
  (`@mlightcad/libredwg-web`) and converts the DWG to a DXF of the same version. Our lossless DXF pipeline then
  reads it, so viewing, inspecting and editing all work as usual (`src/dwg/`).
- **Performance:** the converter runs in a Web Worker, a fresh one per file, so a large file doesn't freeze the page
  and a crash can't affect the next file. The 7.9 MB `.wasm` (2.1 MB gzipped) is fetched only the first time a DWG is opened.
- **Saving** writes DXF (`name.dxf`, same AutoCAD version). DWG can't be written back.
- **Known LibreDWG gaps:**
  - Very large or unusual drawings can still crash LibreDWG ("memory access out of bounds"); the error says so and nothing else is affected.
  - Pre-R13 DWG isn't supported.
  - ACIS solids are kept but not drawn, as with DXF.
- **Licence:** LibreDWG is GPL-3.0, so this project is GPL-3.0 (`LICENSE`, `THIRD_PARTY_NOTICES.md`).

## How AutoCAD represents a drawing (what we reproduced)

| Concept | How it works | Where |
|---|---|---|
| **Group codes** | A DXF file is a flat stream of `(code, value)` pairs. The code fixes the type: 0 = record type, 5 = handle, 8 = layer, 10/20/30 = a point's X/Y/Z, 62 = colour, 100 = subclass marker, 1001+ = XDATA. | `src/dxf/groups.ts`, `tokenizer.ts` |
| **Drawing database** | Sections HEADER (system variables such as `$ACADVER`, `$LTSCALE`, `$HANDSEED`), CLASSES, TABLES (LAYER, LTYPE, STYLE, DIMSTYLE, BLOCK_RECORD…), BLOCKS, ENTITIES and OBJECTS (dictionaries, layouts…). Every object has a hex **handle** and an **owner** handle (330). | `src/model/database.ts` |
| **Lossless records** | Each object keeps its exact group list. Typed meaning is decoded on demand, and edits rewrite only individual groups, so unknown objects, XDATA, reactors and proxies survive load → edit → save. | `src/dxf/record.ts`, `writer.ts` |
| **Version differences** | R12 (AC1009) has no subclass markers and often no handles. R13+ adds `100` markers and owners. R2007+ files are UTF-8, while older files use an ANSI code page, so non-ASCII text is written as `\U+XXXX`. | `tokenizer.ts`, `writer.ts`, `edit/create.ts` |
| **OCS / extrusion** | 2D entities (CIRCLE, ARC, LWPOLYLINE, TEXT, INSERT, HATCH…) store coordinates in an *Object Coordinate System* derived from the extrusion vector (210) by the **Arbitrary Axis Algorithm**. LINE, ELLIPSE, SPLINE and MTEXT are in WCS. | `src/geom/ocs.ts` |
| **Property resolution** | Colour, linetype and lineweight can be explicit, **BYLAYER** or **BYBLOCK**. Inside a block, entities on layer **0** take the INSERT's layer, and BYBLOCK takes the INSERT's resolved value. Layer *off* = negative colour; *frozen* = flag bit 1. | `src/render/style.ts` |
| **Blocks** | INSERT = base point, OCS, insertion point, rotation, X/Y/Z scale, plus MINSERT rows/columns. Nesting is recursive. Dimensions and tables are references to anonymous `*D` / `*T` blocks holding their pre-computed graphics. | `src/render/geometry.ts` |
| **Curves** | Bulge = tan(θ/4) per polyline vertex; ellipses use parametric angles; SPLINEs are (rational) NURBS evaluated with de Boor's algorithm. | `src/geom/tessellate.ts` |
| **Linetypes** | LTYPE elements: dash (+), gap (−), dot (0), scaled by `$LTSCALE` × entity scale (48) × block scale. | `render/style.ts`, `canvas.ts` |
| **Hatches** | Boundary loops: polyline (with bulges) or edge lists (line, arc, ellipse, spline). Pattern lines (angle, base, offset, dashes) are already scaled and rotated in the file, and there are gradient fills. Islands use even-odd parity. | `src/render/hatch.ts` |
| **Text** | TEXT has 72/73 justification and second alignment points (aligned/fit), plus `%%c %%d %%p` codes. MTEXT has inline formatting codes (`\P \H \C \f \L \S` …), word wrap to the reference width, and a 1–9 attachment point. Text height is *cap* height. | `src/render/text.ts` |

## 3D viewing

A parallel (orthographic) view is an affine map, so geometry is built once in 3D world coordinates
(`Prim3`) and projected per view into 2D camera space (`projectPrim`). The existing 2D renderer, picking,
snapping, grips and editing all run on the projected geometry, so they work in every view. The top view is
the identity rotation, which gives exactly the same output as before (`src/geom/view.ts`, `src/render/prims.ts`, `src/render/scene.ts`).

- **Views:** Top, Bottom, Front, Back, Left, Right, and the four isometrics (View ribbon tab or `VIEW`). Return to the top view with `PLAN`.
  Orbit with **Shift + middle-drag** or the Orbit toggle (`3DORBIT`). Drawings open in their saved
  `*Active` VPORT view direction.
- **Visual styles** (`VSCURRENT`): 2D Wireframe, Hidden, Shaded, Shaded + edges. Faces are lit with a two-sided headlight.
  Non-wireframe styles draw back to front using the painter's algorithm.
- **3D entities:**
  - 3DFACE with invisible edges.
  - Polygon and polyface meshes (hidden edges via negative indices).
  - **MESH** (AutoCAD 2010+ subdivision mesh, control cage).
  - **Thickness** (group 39) on LINE, CIRCLE, ARC, polylines and POINT.
  - Text and other entities on any plane.
- **Editing in 3D views:** clicks land on the Z = 0 working plane, or on the snapped object's real 3D point.
  Grips move within their own Z plane. Front and side views are edge-on to the XY plane, so use snaps or typed coordinates there.
  A triad in the lower-left corner shows the orientation. The status bar shows X, Y, Z.

## UCS (user coordinate system)

AutoCAD's UCS is a movable frame (origin plus X/Y axes). Typed and picked coordinates, the coordinate readout,
ortho, the drawing plane and dimension directions all use it. Geometry is still stored in WCS/OCS. Here the frame is
`src/model/ucs.ts`.

- **`UCS`**: pick a new origin (Enter to accept), or also pick a point on the new X axis and one in the new XY plane
  (3-point). Other options: World, Previous, View (XY parallel to the screen), X/Y/Z (rotate about an axis), and
  NAmed (Save / Restore / Delete / ? on the UCS table). The View tab's UCS menu offers the same choices.
- While you pick the X-axis and XY-plane points, the new UCS's X and Y axes are previewed, so you can check the picks before clicking.
- **`UCS OBject`** (or UCS menu → Object…): click a line or polyline segment to put the origin at its nearer end with X along
  it, or an arc or circle to put the origin at its centre.
- The current UCS is saved in the drawing (`$UCSORG/$UCSXDIR/$UCSYDIR/$UCSNAME` and the `*Active` viewport). UCS changes can be undone.
- The **UCS icon** sits at the origin. `UCSICON` takes ON, OFF, ORigin or Noorigin.
- In a tilted UCS, entities drawn there get the UCS Z axis as their extrusion and OCS coordinates. MOVE, ROTATE and SCALE use UCS directions.

## Dimensions

Dimensions are real `DIMENSION` entities, like AutoCAD's. Each has definition points plus an anonymous `*D` block holding
the drawn graphics: extension lines, closed-filled arrows, and the **label in the drawing** (MTEXT, or TEXT in R12).
They use the current dimension style (`DIMSTYLE`): text height, arrow size, offsets, decimals, zero suppression, DIMLFAC,
DIMPOST, and whether text sits above the line or centred in it (`src/dims/`).

| Command | What it does |
|---|---|
| `DIMLINEAR` (DLI) | Horizontal or vertical, chosen by cursor position against the UCS axes, or Rotated. Enter selects a LINE. |
| `DIMALIGNED` (DAL) | Parallel to the two points. |
| `DIMRADIUS` (DRA), `DIMDIAMETER` (DDI) | Select an arc or circle, then place the label (`R…`, `⌀…`). |
| `DIMANGULAR` (DAN) | Select an arc, a circle (plus a second point), two lines, or Enter for vertex plus two points. |
| `DIMORDINATE` (DOR) | X or Y distance from the **UCS origin**; the datum follows the leader direction or Xdatum/Ydatum. |
| `DIMEDIT` (DED) | Change the label text of selected (or picked) dimensions; `<>` = measured value. |
| `DIMDYN` | Dynamic label height: labels follow the measured value (ratio, limits, rounding). |
| `DIMSTYLE` (D, DDIM) | The **Dimension Style Manager** (see below). `-DIMSTYLE` lists styles and sets the current one at the command line. |
| `DIMUPDATE` (DIMUPD, Annotate → Update) | Gives dimensions the current style, its overrides and the current text height / DIMSCALE, as new dimensions would get them. Works on the selected dimensions; Enter or `ALL` updates every dimension. Their own text and placed labels are kept. |
| `DIMUPDATEALL` (DUA) | Updates every dimension in the drawing at once, without asking. |

All of these, plus `DIST` and `ID`, are on the **Annotate** ribbon tab, in the Dimensions, Labels, Size & style and Measure groups.

**Label placement.** New dimensions keep their label **aligned with the dimension line**, **in its middle** and **set
in the line** (the line runs from each arrow up to the value), even when the drawing's style says otherwise
(DIMTIH/DIMTOH off, DIMTIX on, DIMTAD 0, saved as per-dimension overrides so AutoCAD shows the same). Radius and
diameter labels go where you drag them, with the line running out to the value. The Annotate tab's
**Aligned & centred** toggle turns this off (remembered) for AutoCAD's own placement.
- `DIMTEDIT` (DIMTED, Annotate → **Centre text**) puts the labels of selected dimensions back in the middle and keeps them there.
- In Properties, a dimension's **Label direction** switches between aligned and horizontal, and **Centre on line** re-centres it.

**Label size.** New dimensions are sized automatically. The label is at least 1/70 of the drawing's extent (other
dimensions excluded), rounded up to a standard height (… 2.5, 3.5, 5, 7 …). It is never smaller than the style's own.
The size is stored the AutoCAD way, as a per-dimension `DIMSCALE` override in `ACAD`/`DSTYLE` XDATA, so text, arrows and
gaps scale together and AutoCAD shows the same size. `DIMSCALE` sets a fixed factor, or `Auto`, for new dimensions and for
selected ones. The Properties panel shows each dimension's text height and lets you edit its scale.

**Resizing labels.**
- **One dimension:** select it and type a height in Properties → **Text height**. Leave it empty to go back to the style's height.
- **Several dimensions:** select them all; Properties then shows one shared **Text height** field.
- **New dimensions:** `DIMTXT` (Annotate → Height…) sets the height used from then on, and also applies it to
  any selected dimensions. `DIMTXT Auto` returns to automatic sizing.
- **Kept and applied to all:** dimension settings (DIMTXT, DIMSCALE, dynamic height, style overrides) are remembered
  on this computer for every drawing, also after a restart. Set with nothing selected, DIMTXT / DIMSCALE / DIMDYN ask
  whether to update every dimension in the drawing; `DIMUPDATE` (or "Update all dimensions" in the Style Manager) does it any time.

Text height only resizes the label: it is stored as a DIMTXT override, divided by DIMSCALE so the height is exact.
To resize the label *and* the arrows/gaps together, use `DIMSCALE` or the **Dim scale** field instead.

**Dynamic label height** (`DIMDYN`, or `DIMTXT` → Dynamic, or Annotate → Dynamic…).
Each label's height follows what its dimension measures:
- **What counts as the measured size:** the length, the radius or diameter, the arc length for angles, or the leader length for ordinates.
- **Formula:** height = size × ratio (default 8 %), kept between a minimum and maximum (defaults: drawing extent / 250 and / 25), then rounded to the nearest standard height (… 2.5, 3.5, 5, 7, 10 …). Rounding can be turned off.
- **Stays live:** the settings are stored on each dimension (`CADWEB`/`DYNTXT` XDATA), so the label resizes again after grip edits and SCALE.
- **Compatibility:** the current height is also saved as a normal DIMTXT override, so AutoCAD and ezdxf show the same size.
- **Properties:** toggle **Dynamic height** and edit **Height ratio %**. Turning it off keeps the current height as a fixed one.

Every command previews live while you place it. `[Text]` sets an override, where `<>` stands for the measured value.
Selecting a dimension shows grips on its definition points and text. Dragging one **re-measures and regenerates** the
dimension, as AutoCAD does. The text override can also be edited in Properties.

## Dimension Style Manager

`DIMSTYLE` (`D`), Annotate → **Style…**, or **Edit style…** next to a selected dimension's style in Properties
opens AutoCAD's Dimension Style Manager (`src/ui/dimstyle-dialog.ts`). It works on the drawing's real DIMSTYLE table,
so styles round-trip to AutoCAD.

**Manager.**
- The style list (All styles / Styles in use) and a live preview and description of the selected style.
- **Set Current** writes `$DIMSTYLE`.
- **New…** starts from a chosen style.
- **Modify…** edits a style. On OK every dimension that uses it is **regenerated**.
- **Override…** sets `<style overrides>`, which apply to new dimensions only (as `DSTYLE` XDATA, as AutoCAD does). They can be saved to the style or cleared.
- **Compare…** lists every differing variable, or all properties of one style.
- **Rename** also updates the dimensions that use the style.
- **Delete** is refused for Standard and for styles that are current or in use.
- Everything is undoable.

**New / Modify / Override dialog.** It has seven tabs with a preview that redraws on every change:
| Tab | Settings (system variable) |
|---|---|
| Lines | Dimension line colour, linetype, lineweight, extension beyond ticks, baseline spacing, suppress 1/2 (DIMCLRD, DIMLTYPE, DIMLWD, DIMDLE, DIMDLI, DIMSD1/2). Extension line colour, linetypes 1/2, lineweight, suppress 1/2, extension, offset, fixed length (DIMCLRE, DIMLTEX1/2, DIMLWE, DIMSE1/2, DIMEXE, DIMEXO, DIMFXLON, DIMFXL). |
| Symbols and Arrows | First / second / leader arrowheads, all 20 AutoCAD types (DIMBLK, DIMBLK1/2, DIMSAH, DIMLDRBLK); arrow and tick size (DIMASZ, DIMTSZ); centre marks None / Mark / Line (DIMCEN); arc length symbol (DIMARCSYM); jog angle (DIMJOGANG). |
| Text | Text style, colour, fill none / background / colour, height, fraction height scale (DIMTXSTY, DIMCLRT, DIMTFILL, DIMTFILLCLR, DIMTXT, DIMTFAC); vertical Centered / Above / Outside / JIS / Below, horizontal position, offset and frame (DIMTAD, DIMJUST, DIMGAP); alignment Horizontal / Aligned / ISO (DIMTIH, DIMTOH). |
| Fit | What moves out when there's no room, keep text inside, suppress arrows (DIMATFIT, DIMTIX, DIMSOXD); text placement beside / over with leader / over without (DIMTMOVE); overall scale (DIMSCALE); manual text, line between extension lines (DIMUPT, DIMTOFL). |
| Primary Units | Scientific, Decimal, Engineering, Architectural (`1'-6 1/2"`), Fractional (stacked), Windows; precision, fraction format, decimal separator, round-off, prefix/suffix, scale factor, zero suppression (DIMLUNIT, DIMDEC, DIMFRAC, DIMDSEP, DIMRND, DIMPOST, DIMLFAC, DIMZIN). Angular: decimal degrees, DMS, grads, radians, precision, zeros (DIMAUNIT, DIMADEC, DIMAZIN). |
| Alternate Units | On/off, format, precision, multiplier, round-off, prefix/suffix, after or below the primary value, zeros (DIMALT, DIMALTU, DIMALTD, DIMALTF, DIMALTRND, DIMAPOST, DIMALTZ). |
| Tolerances | None / Symmetrical / Deviation / Limits / Basic, precision, upper/lower, height scale, vertical position, zeros, alternate-unit tolerance (DIMTOL, DIMLIM, DIMTDEC, DIMTP, DIMTM, DIMTOLJ, DIMTZIN, DIMALTTD, DIMALTTZ). |

**How it maps to the file:**
- Each variable is one entry in `src/dims/vars.ts`, with its group code, defaults (imperial / metric) and the first DXF version that stores it. Reading, writing, overrides, the dialog and Compare all use that table.
- Fields the file's version can't store are greyed out, for example fixed-length extension lines in a 2000 file. Writing skips those codes.
- Text style, linetypes and arrows are stored as handles from R2000. R12 stores arrows by name.
- Arrow blocks such as `_ArchTick` are created in BLOCKS / BLOCK_RECORD the first time a style uses them.
- The builder (`src/dims/build.ts`) honours every setting when it regenerates a dimension's `*D` block:
  - per-part colours, linetypes and lineweights;
  - suppression;
  - all arrow shapes (`src/dims/arrows.ts`);
  - text placement, frame and background mask;
  - the Fit rules;
  - centre marks;
  - unit, alternate-unit and tolerance formatting (`src/dims/format.ts`), including MTEXT stacked fractions and tolerances (`\S…;`), which the renderer draws stacked.
- One gap: the text fill (DIMTFILL / DIMTFILLCLR) has no DIMSTYLE group code of its own, so the style stores it in `CADWEB` XDATA. Dimensions get it as a normal MTEXT background mask, which AutoCAD shows.

## Fonts: Roman S everywhere

All text draws in **Roman Simplex**, the single-stroke design of AutoCAD's `romans.shx`, as vector strokes. This covers TEXT,
MTEXT, attributes, dimension labels and table text (`src/render/romans.ts`). `%%d`, `%%p` and `%%c` give the matching
°, ± and ⌀. Characters the font doesn't have (accented letters, CJK) fall back to a system font.

When a drawing opens, every text style is pointed at `romans.shx`. TrueType family XDATA and MTEXT `` font switches are
removed, so saved files open in AutoCAD with the same font. This is one undoable step ("Roman S fonts").
`ROMANS OFF` shows each style's own font again and is remembered in the browser; `ROMANS ON` switches back.

Glyph data: the Hershey Roman Simplex font (`rowmans.jhf`), converted by `scripts/jhf_to_ts.py`.
*The Hershey Fonts were originally created by Dr. A. V. Hershey while working at the U. S. National Bureau of Standards.
The format of the Font data in this distribution was originally created by James Hurt, Cognition, Inc., 900 Technology
Park Drive, Billerica, MA 01821.*

## Features

**Viewing.** Supported entity types:

- LINE, CIRCLE, ARC, ELLIPSE, LWPOLYLINE (bulges, constant and varying widths)
- POLYLINE: 2D, 3D, polygon mesh, polyface
- SPLINE: control points or fit points
- POINT, SOLID, TRACE, 3DFACE
- TEXT, ATTRIB, ATTDEF, MTEXT
- INSERT: nested, mirrored, arrays, attributes
- HATCH: solid, pattern, gradient
- DIMENSION and ARC_DIMENSION, LEADER, MULTILEADER, ACAD_TABLE
- XLINE, RAY, WIPEOUT, IMAGE frame, MLINE (centre line), TOLERANCE

The viewer also handles layers (on/off, freeze, colour), ACI and true colour, linetypes and lineweights. You can pan, zoom at the cursor and zoom to extents, use dark and light backgrounds, and work with 20k-entity drawings interactively.

**Workspace.**

- **Ribbon** with **Home** (Draw, Modify, Properties), **Annotate** (Dimensions, Labels, Size & style, Measure) and
  **View** (Views, Coordinates, Display, Panels) tabs. The last tab used is remembered.
- **A tab for every drawing.** New and Open (and drawings double-clicked while the app is running) open in their own
  tab, each with its own view, selection, UCS and undo history. Opening a file replaces an untouched new drawing.
  `•` marks a modified drawing; `×`, middle-click or **Ctrl+W** closes it, asking to save if needed. **Ctrl+N** opens a
  new drawing, **Ctrl+Tab** switches. Closing the app asks once and saves every modified drawing. In a browser tab,
  Ctrl+W / Ctrl+N / Ctrl+Tab belong to the browser, so use the tab bar there.
- **Home → Properties** shows the layer, colour and linetype of the selection and changes them, or, with nothing
  selected, sets what new objects get (like AutoCAD's ByLayer / CECOLOR / CELTYPE). Standard linetypes (DASHED, HIDDEN,
  CENTER, PHANTOM, DOT, DASHDOT, DIVIDE, BORDER) are listed under **Load** and are added to the drawing when used, in
  acadiso.lin sizes for metric drawings. **LT scale** is the drawing's `LTSCALE`.

**Options** (`OPTIONS`): Display, Open and Save (save as AutoCAD 2000–2018 DXF, up or down, or convert the open
drawing; units of new drawings), Drafting (snap modes, aperture), Selection (pickbox, grips, hover) and User Preferences.
R12–R14 drawings keep their version. Saving down removes what the older version doesn't have (true colour before 2004,
transparency before 2007) and warns about newer objects.

**Printing.** `PAGESETUP` sets paper, orientation, area (extents, display or a picked window), fit or 1:N scale,
monochrome and lineweights, with a preview. `PLOT` (Ctrl+P) prints through the system dialog; `EXPORTPDF` writes a PDF
(in a browser: the print dialog's Save as PDF). The page is rendered at up to 600 dpi, so a PDF is an image, not vector lines.

**Inspecting.**

- Properties panel with computed geometry (length, area, radius…). It floats over the right edge of the drawing and opens
  only when something is selected; `×` closes it until the next selection. **Ctrl+1**, View → **Properties** or
  `PROPERTIES` (`PR`) keep it open, showing drawing information when nothing is selected.
- The Layers / Drawing database column can be hidden with View → **Layers**, its `«` button or **Ctrl+2**
  (remembered between sessions); `LAYER` (`LA`) brings it back. In a browser tab, Ctrl+1 / Ctrl+2 switch tabs, so use the
  View tab's toggles there.
- Every DXF group shown with its meaning, and **editable in place**.
- Handle links let you follow owners and references (block records, dictionaries…).
- Explorer for header variables, tables, blocks, objects, and entity counts by type.

**Editing** (all undoable, and saved back to the file's own DXF version):

- ZWCAD-style command line (`HELP` lists them all): `LINE PLINE RECTANG CIRCLE ARC SPLINE POINT HATCH TEXT MTEXT MLEADER CENTERMARK MOVE COPY ROTATE SCALE STRETCH MIRROR OFFSET ARRAY ARRAYRECT ARRAYPOLAR ALIGN TRIM EXTEND FILLET EXPLODE PEDIT JOIN ERASE BLOCK INSERT QSELECT UNDO REDO REDRAW ZOOM PAN DIST ID LIST LAYER COLOR LINETYPE LTSCALE PROPERTIES REGEN VIEWRES CURSORSIZE OPTIONS PAGESETUP PLOT EXPORTPDF`.
  The drawing and modify commands follow ZWCAD 2026 step by step: the same prompts in the same order, the same options
  (type the capital letters: `CE` = CEnter, `S` = Second pt, `3P`), and every command answers to ZWCAD's shortcuts
  (L, PL, REC, C, A, T, DT, M, CO, RO, SC, S, MI, O, AR, AL, TR, EX, F, X, PE, J, H, B, I, MLD, LE…). Dimension commands too (DLI, DAL, DRA, DDI, DAN, DOR, DAR, DBA, DCO, DED, DIMTED, DCE, DOV, DIMSPACE). Utilities too: EL, POL, XL, DO, CHA, BR, LEN, DIV, ME, MA, DR, OO, ED, G, W, PU, AA, OS, Z, LA, U, plus the LAYOFF / LAYISO / LAYMCH layer tools. See CHANGELOG 0.5.0, 0.6.0 and 0.7.0 for each command's options.
- TRIM, EXTEND, FILLET, OFFSET, PEDIT and EXPLODE work on lines, arcs, circles and lightweight polylines (with arcs)
  in the world XY plane. FILLET joins two lines. MIRROR keeps text readable (MIRRTEXT 0).
- `HATCH`: pick a point inside a closed polyline or circle (the smallest one around it; closed shapes inside it
  stay open), or Select closed objects. Hatches are not associative.
- `MLEADER` writes a classic LEADER plus MTEXT, which every DXF program reads.
- `STRETCH` (S), like ZWCAD: drag one or more crossing windows (a dashed green box) or click objects to take them whole,
  press Enter, then a base point (or Displacement) and a second point while the objects follow the cursor. Endpoints, vertices and dimension definition
  points inside the window move; objects entirely inside move whole. Circles, text and blocks move when their centre or
  insertion point is inside. A stretched arc keeps its other end and its included angle. A dimension value inside the window
  moves too and, on its own, takes the dimension line and arrows with it (as does dragging the value grip). The print
  window (Page Setup → Window <) is picked with object snaps.
- `LTSCALE` (LTS) sets the global linetype scale. `VIEWRES` (1–20000, default 1000 = 128 segments per circle) sets how
  smooth circles and arcs look. `CURSORSIZE` sets the crosshair length as a percentage of the drawing area (default 5,
  100 = full screen). Both are remembered and are also on View → Display.
- Coordinate input: `x,y`, `@dx,dy`, `@d<angle`, or direct distance entry.
- Object snaps: end, mid, center, quadrant, intersection, insertion, node.
- ORTHO (F8), OSNAP (F3).
- Window and crossing selection; grips (stretch vertices, move, resize).
- Property changes: layer, colour, linetype, lineweight, linetype scale.
- Copies get fresh handles. Copied dimensions get their own anonymous block.

## Verification

- `test/roundtrip.test.ts`: parse → write reproduces the group stream exactly for R12, R14, R2000 and R2018 files, including real AutoCAD output (LibreDWG test data).
- `test/ucs.test.ts` and `test/dims.test.ts`:
  - UCS round trips, persistence (also read by ezdxf), and drawing/MOVE/ROTATE in moved, rotated and vertical UCSs.
  - Every dimension type: measurement, label, render, undo, and grip regeneration.
  - Ordinate dimensions measured from a moved or rotated UCS origin.
  - Measurements also match ezdxf's independent `get_measurement()`.
- `test/view.test.ts`: view math and preset orientations, ray/plane round trips, MESH and polyface faces, thickness,
  text on vertical planes, picking and window selection in isometric views, and MESH transforms.
- `test/dimstyle.test.ts`:
  - every unit, angle, alternate-unit and tolerance format;
  - the builder honouring each setting;
  - create / rename / delete-in-use / compare;
  - version-filtered writing (R12 / 2000 / 2018);
  - regenerating after modify;
  - exact undo.
  ezdxf reads every written style value back.
- `test/modify.test.ts`: TRIM, EXTEND, FILLET, OFFSET, MIRROR, EXPLODE, PEDIT join, spline fit points, hatch read-back
  and DXF version conversion.
- `test/features.test.ts`: STRETCH (lines, polylines, arcs, circles, dimensions, undo), linetype loading and saving,
  LTSCALE, VIEWRES, centred radius/diameter labels and DIMTEDIT.
- `test/edit.test.ts`: for every entity in every sample, transforming the *data* matches transforming the *rendered geometry*, and undo restores the file byte-for-byte.
- All edited outputs pass `ezdxf.audit()` with 0 errors.
- The browser scripts run the real UI (selection, grips, commands, raw edits, save). Screenshots were compared against ezdxf's own renderer (`scripts/ref_render.py`).

## Known limitations

- **DWG** can be read (via LibreDWG) but not written; see "Opening DWG files".
- **Binary DXF** is not read.
- **Paper space** layouts and viewports are not shown.
- **3D views** are parallel projections only (no perspective).
  - Hidden and shaded styles use the painter's algorithm (sorted by face centroid), so faces that intersect or interlock can draw in the wrong order.
  - MESH draws its control cage, without subdivision smoothing.
  - New geometry is drawn in the WCS XY plane (no UCS).
  - Rotation is about the Z axis only.
- **ACIS solids** (REGION, 3DSOLID, BODY, SURFACE) and proxy entities are kept and saved, but not drawn.
- **SHX fonts** are approximated with system fonts. Complex linetypes (embedded text and shapes) draw only their dashes.
- **Dimensions** from other programs are moved, rotated and scaled with their block. They are regenerated only when their style is modified in the Dimension Style Manager, or when they are grip-edited.
- **Commands not implemented:** CHAMFER, BREAK, LENGTHEN, block editing (BEDIT), associative hatches and true MLEADER objects.
- **Printing** renders an image of the page; PDFs are not vector files.
- **Dimensions:**
  - No baseline/continue, jogged or arc-length dimensions (their style settings are stored but unused).
  - No "Use for" child styles (e.g. `Standard$2` for radius only), sub-units, or "Scale dimensions to layout".
  - User-defined arrow blocks are kept and listed, but drawn as closed filled.
- **Tilted UCS:** a few angle-only fields (POINT and MTEXT rotation, dimension text angle) assume rotation about WCS Z.
