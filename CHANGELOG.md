# Changelog

Each version is a GitHub release with the Windows installer attached
(https://github.com/JaySPX05/vectra-cad/releases). New features go into a new version:
see "Releasing" in the README.

## 0.9.1 — BLOCK shortcut

- `BLOCK` also starts with `BLO` (as well as `B`). `TRIM` (TR) and `MOVE` (M) work as before.

## 0.9.0 — drafting settings, managers, text styles, double-click editing

- New **Drafting Settings** (`DSETTINGS`: DS, SE, DDRMODES) with three tabs: Snap and Grid (F9 snap, F7 grid, spacing, major lines), Polar Tracking (F10, increment and additional angles, absolute or relative to the last segment) and Object Snap.
- Polar tracking: the cursor locks onto the allowed angles from the last point, with a dotted tracking line and a `Polar: distance < angle` tooltip. Polar and Ortho turn each other off, as in ZWCAD.
- New object snaps: Perpendicular, Tangent, Extension and Parallel (rest on an endpoint or a line to acquire it). `-OSNAP` takes PER, TAN, EXT, PAR. `OSNAP` (OS) opens the Object Snap tab.
- New `SNAP` (SN) and `GRID` at the command line. SNAP, GRID and POLAR buttons in the status bar; right-click a button for its settings.
- **Layer Manager** (`LAYER`: LA, DDLMODES): New, Delete, Set Current, search, and On / Freeze / Lock / Color / Linetype / Lineweight / Plot per layer; double-click a name to rename it (its objects move with it). The command-line version is now `-LAYER` (-LA).
- **Linetype Manager** (`LINETYPE`: LT, LTYPE, DDLTYPE): Load…, Delete (unused only), Current, details with the global scale (LTSCALE) and the current object scale (CELTSCALE). Command line: `-LINETYPE` (-LT).
- **Lineweight Settings** (`LWEIGHT`: LW, LINEWEIGHT): current lineweight for new objects, units, display, default. Command line: `-LWEIGHT` (-LW). New objects get the current lineweight and linetype scale; a Lineweight dropdown in Home > Properties.
- **Text Style** (`STYLE`: ST, DDSTYLE): New, Rename, Delete, Set Current; font, height, width factor, oblique angle, backwards, upside down, bold / italic for TrueType, with a preview. Command line: `-STYLE`. The TEXT and MTEXT Style option now switches the style, and new text uses the current one.
- Ribbon: a text style dropdown (Annotate > Text) and a dimension style dropdown (Annotate > Size & style) list every style in the drawing. Home > Utilities gets Layers…, Linetypes…, Lineweights… and Drafting…. The LT scale box moves to View > Display and the Text button to Annotate, so every tab stays one row high.
- **Double-click** text, multiline text or a dimension to edit it in a text box over the object (style, height, °/±/⌀; `<>` is a dimension's measured value). Double-clicking any other object shows its properties. `TEXTEDIT` (ED) uses the same box.

## 0.8.0 — the remaining ZWCAD commands

- New `DIMJOGGED` (JOG): jogged radius dimension. Arc or circle, centre location override, dimension line location, jog location; a small zig-zag at DIMJOGANG. Saved as a radius dimension drawn with the jog (the jog data is Vectra CAD XDATA): it opens anywhere, and Vectra CAD keeps the jog when it redraws it.
- New `REVCLOUD`: `[Arc length/Object/Rectangular/Polygonal/Freehand/Style]` (Calligraphy style); Object turns a circle or polyline into a cloud.
- New `BOUNDARY` (BO): a closed polyline around the area you pick, found from any lines, arcs, circles and polylines (islands too).
- `HATCH` now finds its boundary the same way: areas made of separate lines and arcs work, not only closed polylines and circles.
- New `DIMBREAK`: break dimension and extension lines where objects cross them, `[Multiple]`, objects or `[Auto/Manual/Remove]`.
- Layers: `LOck` / `Unlock` (objects on a locked layer can't be selected for editing) and `stAte` (Save / Restore / Delete, for the session) in `LAYER`; new `LAYLCK` / `LAYULK`.
- `UNDO` `BEgin` / `End`: everything in between is undone in one step.
- `GROUP` `Order`. `POLYGON` `[Multiple/Concentric]`, `CIRCLE` `[Concentric]` (Offset, Multiple, Undo), `RAY` `[Bisect/Horizontal/Vertical/Angle]`.
- `MATCHPROP` also copies a hatch's pattern, scale and angle.

**Still not like ZWCAD:** DIMARC Leader, annotative styles, ELLIPSE Concentric, CHAMFER on polyline arc corners, GROUP / layer states saved in the file.

## 0.7.0 — commands work like ZWCAD (phase 3: utilities, layers, view and new commands)

**New commands (ZWCAD steps and shortcuts)**
- `ELLIPSE` (EL): axis endpoints or `[Arc/Center]`, other axis or `[Rotation]`; arcs by start / end angle, `[Parameter]` or `[Included angle]`.
- `POLYGON` (POL): sides, centre with `[Inscribed in circle/Circumscribed about circle]`, or `[Edge]`.
- `XLINE` (XL): `[Hor/Ver/Ang/Bisect/Offset]`; `RAY`; `DONUT` (DO).
- `CHAMFER` (CHA): `[Undo/Polyline/Distance/Angle/Trim/mEthod/Multiple]`.
- `BREAK` (BR): object, second point or `[First point]`. `LENGTHEN` (LEN): `[DElta/Percent/Total/DYnamic]`.
- `DIVIDE` (DIV) / `MEASURE` (ME): points or `[Block]` (aligned or not).
- `MATCHPROP` (MA): layer, colour, linetype and scale, lineweight, thickness, text style and height, dimension style.
- `DRAWORDER` (DR): `[Above objects/Under objects/Front/Back]`. `OOPS` (OO) brings back the last erased objects.
- `TEXTEDIT` (ED, DDEDIT): edit text, multiline text and dimension text one after another.
- `GROUP` (G): `[?/Order/Add/Remove/Explode/REName/Selectable/Create]`, saved as AutoCAD groups; picking a member selects the group. `UNGROUP`.
- `WBLOCK` (W): the selected objects, a block, or the whole drawing to a new DXF file.
- `PURGE` (PU): unused blocks, layers, linetypes, text and dimension styles, zero-length geometry and empty text, with name patterns and Yes/No per name.
- `AREA` (AA): points or `[Object/Add area/Subtract area]`.
- Layer tools: `LAYOFF`, `LAYON`, `LAYFRZ`, `LAYTHW`, `LAYISO`, `LAYUNISO`, `LAYMCH`, `LAYCUR`.
- `OSNAP` (OS) opens the object snap settings; `-OSNAP` takes END,MID,CEN… at the command line.

**Changed to ZWCAD's steps**
- `ZOOM` (Z): window, `nX`, `[All/Center/Dynamic/Extents/Previous/Scale/Window/Object]`, Enter = real time (drag up / down).
- `LAYER` (LA, -LAYER): `[?/Make/Set/New/ON/OFF/Color/Ltype/Freeze/Thaw]` at the command line (the Layers panel is still on the left).
- `UNDO`: a number of steps or `[Auto/Control/BEgin/End/Mark/Back]`; `U` (and Ctrl+Z) undoes one step.
- `DIST` (DI): `[Multiple points]` and ZWCAD's Distance / Angle / Delta report. `ID` shows X, Y and Z. `ERASE` reports what it found.

**Not yet like ZWCAD:** ELLIPSE / POLYGON Concentric and Multiple, RAY's extra options, CHAMFER of polyline arcs, MATCHPROP Settings dialog and hatch,
GROUP Order, layer Lock / Unlock, Plot and stAte, UNDO BEgin / End grouping, REVCLOUD, BOUNDARY. WBLOCK keeps the original objects in the drawing.

## 0.6.0 — commands work like ZWCAD (phase 2: dimensions)

Dimension commands follow ZWCAD 2026 step by step, with ZWCAD's options and shortcuts.

- `DIMLINEAR` (DLI): first origin or `<select object>` (a line, an arc's ends, a circle's diameter, or a polyline segment), then `[Mtext/Text/Angle/Horizontal/Vertical/Rotated]`.
- New `DIMROTATED`: the angle of the dimension line first, then the origins.
- `DIMALIGNED` (DAL), `DIMRADIUS` (DRA), `DIMDIAMETER` (DDI), `DIMANGULAR` (DAN), `DIMORDINATE` (DOR): `[Mtext/Text/Angle]` (ordinate also `[Xdatum/Ydatum]`). Angle rotates the dimension text.
- New `DIMARC` (DAR): arc length dimension of an arc or a polyline arc segment, `[Mtext/Text/Angle/Partial]`, with the arc symbol (DIMARCSYM). Written as AutoCAD's ARC_DIMENSION (drawings in AutoCAD 2004 format or later).
- New `DIMBASELINE` (DBA) and `DIMCONTINUE` (DCO): from the last dimension (or `[Select]`), `[Undo/Select]`; linear, angular and ordinate. Baseline lines are spaced by DIMDLI.
- `DIMEDIT` (DED): `[Home/New/Rotate/Oblique]` (Oblique slants the extension lines).
- `DIMTEDIT` (DIMTED): drag the text to a new place, or `[Left/Right/Center/Home/Angle]`. The ribbon button is now "Move text".
- New `DIMCENTER` (DCE): center mark from the dimension style (DIMCEN; negative adds centre lines). `CENTERMARK` (CM) stays as before.
- New `DIMOVERRIDE` (DOV): override dimension variables on selected dimensions, or `[Clear overrides]`.
- New `DIMSPACE`: space parallel linear dimensions evenly from a base dimension, by a value or `[Auto]`.
- New `DIMREGEN`: regenerate every dimension.
- `-DIMSTYLE`: `[ANnotative/Save/Restore/STatus/Variables/Apply/?]` (Restore also by selecting a dimension).

**Not yet like ZWCAD:** `DIMJOGGED` (jogged radius) is not available yet, because its file format could not be checked against AutoCAD/ZWCAD output;
DIMARC Leader, DIMBREAK, DIMREASSOCIATE (Vectra CAD dimensions are not associative), annotative styles, and the `DIM` command mode.

## 0.5.0 — commands work like ZWCAD (phase 1: draw and modify)

Drawing and editing commands now follow ZWCAD 2026 step by step: the same prompts in the same order, the same options, and
the same short forms (the capital letters of an option: `CE` = CEnter, `S` = Second pt, `L` = chord Length, `3P`, `COU`…).
Every command answers to ZWCAD's official shortcuts.

**Draw**
- `LINE` (L): `[Angle/Length/Close/Undo]`; Enter at the first point continues from the last point.
- `PLINE` (PL): `[Arc/Close/Halfwidth/Length/Undo/Width]`; arc segments with `[Angle/CEnter/Close/Direction/Halfwidth/Line/Radius/Second pt/Undo/Width]`; widths are kept.
- `RECTANG` (REC): `[Chamfer/Elevation/Fillet/Thickness/Width/Square]`, then `[Area/Dimensions/Rotation]`; the settings are remembered for the next rectangle, as in ZWCAD.
- `CIRCLE` (C): centre with radius / `Diameter` (Enter = last radius), or `[3P/2P/Ttr]` (tangent to two lines, arcs or circles).
- `ARC` (A): three points, or Start / `Center` / `End` with `Angle`, `chord Length`, `Direction` or `Radius`.
- `POINT` (PO) places one point, `[Multiple]` several (as ZWCAD). `SPLINE` (SPL): `[Close/Undo]`.
- `TEXT` (DT): `[Justify/Style]` with all 14 justifications, height, rotation, then one line per Enter.
- New `MTEXT` (T, MT): two corners with `[Height/Justify/Line spacing/Rotation/Style/Width/Columns]`, then the text lines.
- `HATCH` (H, BH): pick several internal points or `[Properties/Select objects]`; Enter makes one hatch of all of them.

**Modify**
- `MOVE` / `COPY`: base point or `[Displacement]`; COPY `[mOde]` (Single / Multiple) and `[Array]` with `[Fit]`, `[Exit/Undo]`.
- `ROTATE` / `SCALE`: `[Copy/Reference]` (Reference with `[Points]`).
- `OFFSET` (O): `[Through/Erase/Layer]`, objects `[Exit/Undo]`, side `[Exit/Multiple/Undo]`.
- `ARRAY` (AR): `[Rectangular/PAth/POlar]`; `ARRAYRECT` `[COUnt/Spacing/COLumns/Rows/eXit]` and `ARRAYPOLAR` `[Items/Angle between/Fill angle/ROWs/ROTate items/eXit]`, with a live preview.
- `ALIGN` (AL): up to three pairs of points, then scale Yes/No.
- `TRIM` (TR) / `EXTEND` (EX): edges or Enter for all, then `[Fence/Crossing/Project/Edge/eRase/Undo]`; Edge = Extend uses edges as if lengthened.
- `FILLET` (F): `[Undo/Polyline/Radius/Trim/Multiple]`; Polyline rounds every corner; No trim keeps the lines.
- `PEDIT` (PE): `[Multiple]`, `[Close/Open/Join/Width/Decurve/Ltype gen/Reverse/Undo]`.
- New `JOIN` (J): collinear lines into one line, arcs of one circle into one arc, anything meeting end to end into a polyline.
- `MLEADER` (MLD, QLEADER LE, LEADER LEAD): `[leader Landing first/Content first/Options]`, Maxpoints.
- `BLOCK` (B): name or `[?]`, base point, objects, `[Retain/Convert to block/Delete]`. `INSERT` (I): `[Basepoint/Scale/X/Y/Z/Rotate]`, X / Y scale, rotation.
- New `REDRAW` (R, RA).

**Not yet like ZWCAD** (later phases or not planned): associative and path arrays, RECTANG Oblique / Concentric, CIRCLE Concentric,
SPLINE tangents / tolerance / CV method, PEDIT Edit vertex / Fit / Spline, FILLET of arcs, TRIM / EXTEND shift-select, MLEADER leader types,
HATCH dialog options other than pattern / scale / angle. Dimensions (phase 2) and view / layer / print commands (phase 3) are next.

### Also in this release — undo in large drawings, DIMUPDATE, dimension values

- **Fixed:** Undo / Redo (and erasing) in drawings with very many objects failed with "Maximum call stack size exceeded".
- Edits that add or remove no objects no longer re-scan the whole drawing (0.45 s → 0.05 s on a 256,000-object drawing).
- Erasing thousands of objects at once is no longer slowed down quadratically.

**Dimensions**
- Dimension settings (DIMTXT, DIMSCALE, dynamic height, Style Manager overrides) are kept: the same for every drawing and remembered after a restart. Before, overrides were lost when another drawing was opened and everything reset when the app closed.
- `DIMUPDATE` (DIMUPD; Annotate → Update; "Update all dimensions" in the Style Manager): dimensions take the current style and settings. Selected dimensions, or Enter / `ALL` for every dimension. Undoable. `DIMUPDATEALL` (DUA) updates every dimension at once without asking.
- DIMTXT, DIMSCALE and DIMDYN with nothing selected ask "Update all N dimension(s)… <Yes>".
- `ALL` at any "Select objects" prompt selects every object.
- Moving a dimension value now takes the dimension line and arrows with it, as in ZWCAD / AutoCAD (DIMTMOVE 0): dragging the value grip of a linear or aligned dimension, or STRETCH with the value inside the window. Before, only the value moved.

**Printing**
- Picking the print window (Page Setup → Window <) snaps to endpoints and the other object snaps, as in ZWCAD.

## 0.4.1 — large drawings

Huge drawings no longer freeze the app. Measured on a 256,000-object, 52 MB DXF:

- **Opening** takes 6.9 s instead of 16.5 s, and the window stays responsive while the display is built (progress on the status bar).
- **Moving the mouse** no longer redraws the drawing: the picture is kept and only the cursor, hover and selection are drawn over it (10 moves: 0.2 s instead of 34 s).
- **Redrawing** takes 0.15–0.35 s instead of 3 s: plain lines of the same colour are drawn together, and objects smaller than a pixel become a dot.
- **Panning and zooming** a slow drawing stretch the last picture at once, then redraw it sharp when you pause.
- **Memory:** in drawings with 2,000+ objects, small circles and arcs use fewer segments (still smooth up to ~300× zoom); 1.4 GB → 0.9 GB here.
- Reading DXF text is about twice as fast, and Roman S font mode no longer builds the display twice on open.

## 0.4.0 — editing commands, Options, printing

**DWG**
- LibreDWG updated 0.8.1 → 0.10.0 (fixes for large and unusual drawings; AutoCAD 2010+ tables are no longer written as empty records).
- Drawings that LibreDWG reads with only warnings (bad checksums, unknown objects) now open instead of failing.

**New commands**
- **Draw:** `SPLINE` (SPL, a smooth curve through the points you pick), `POINT` (PO, as many points as you click),
  `HATCH` (H: pick inside a closed polyline or circle, islands are left open; or select closed objects; ANSI31,
  ANSI32, ANSI37, NET, LINE, DASH, DOTS, CROSS, SOLID), `MLEADER` (MLD: arrow, landing, text), `CENTERMARK` (CM).
- **Modify:** `MIRROR` (MI, text stays readable), `OFFSET` (O, distance or Through), `ARRAY` (AR, rectangular or
  polar), `ALIGN` (AL), `TRIM` (TR) and `EXTEND` (EX) (Enter uses every object as an edge), `FILLET` (F, radius or 0),
  `EXPLODE` (X: polylines, blocks, dimensions), `PEDIT` (PE: close, open, join, width; lines and arcs can be turned into a polyline).
- **Blocks:** `BLOCK` (B) makes a named block from objects; `INSERT` (I) places one with scale and rotation.
- **Selection:** `QSELECT` Quick Select by object type and property (colour, layer, linetype, block name, contents, radius…).
- **View:** `PAN` (P) mode; Pan, Orbit and Regen are on the View tab.
- **Output:** `PLOT` / `PRINT` (Ctrl+P), `PAGESETUP` (paper A4–A0 / Letter / Legal / Tabloid, orientation, extents,
  display or a picked window, fit or 1:N scale, monochrome, lineweights, preview) and `EXPORTPDF` (Convert to PDF).

**STRETCH like ZWCAD**
- A dashed green crossing box follows the cursor; add as many windows as you like and press Enter. Clicking an object
  takes it whole. Then a base point (or **Displacement**) and a second point, with the objects dragged live.

**Options** (`OPTIONS`, Home → Options…, Tools → Options)
- Display, Open and Save, Drafting, Selection and User Preferences tabs.
- **Open and Save:** save drawings as AutoCAD 2000, 2004, 2007, 2010, 2013 or 2018 DXF (up or down), or convert the
  open drawing now; units for new drawings.
- **Drafting:** object snap modes and aperture. **Selection:** pickbox, grip size, hover highlight.
- Background, crosshair size, arc smoothness, UCS icon, Roman S fonts, right-click as Enter.

**Dimensions**
- The label sits **in** the dimension line, with the line running from each arrow up to the value.
- Radius and diameter labels go where you drag them, with the line running out to the value (back to AutoCAD's way).
- Ordinate values sit right at the end of the leader (horizontal labels were pushed away by half their width).

**Other**
- Open and Save As start in the folder used last, also after a restart.
- Properties shows the **Object type** (and **Block name** for blocks).
- Picking an object for a command ignores objects it can't use (a hatch around a circle no longer gets in the way).
- New ribbon tabs: **Insert** (blocks) and **Output** (print, page setup, PDF).

## 0.3.0 — ribbon, drawing tabs, STRETCH

**Workspace**
- **Ribbon tabs.** The toolbar is now grouped into **Home** (Draw, Modify, Properties), **Annotate** (Dimensions,
  Labels, Size & style, Measure) and **View** (Views, Coordinates, Display, Panels). The last tab used is remembered.
- **A tab for every drawing.** New, Open and drawings double-clicked in Explorer open in their own tab, with their own
  view, selection, UCS and undo. `•` marks a modified drawing; `×`, middle-click or **Ctrl+W** closes it and asks to
  save first. **Ctrl+N** opens a new drawing, **Ctrl+Tab** switches. Closing the app saves every modified drawing you choose to keep.

**Commands**
- `STRETCH` (S): crossing window, base point, second point. Points inside move; objects fully inside move whole;
  dimensions re-measure.
- `LTSCALE` (LTS): global linetype scale, also on Home → Properties.
- `VIEWRES`: smoothness of circles and arcs (default 1000), also on View → Display.
- `CURSORSIZE`: crosshair length in % of the drawing area (default 5, 100 = full screen), also on View → Display.
- `COLOR` and `LINETYPE`: colour and linetype for new objects.
- `DIMTEDIT` (Annotate → Centre text): move dimension labels back to the middle of their line.
- `UCS` previews the new X and Y axes while you pick its points, and has a new **OBject** option (align to a line,
  polyline segment, arc or circle), also in the UCS menu.

**Dimensions**
- New dimensions keep their label **aligned with the dimension line** and **centred on it**, whatever the drawing's
  style says. Radius and diameter labels are centred on their line instead of following the click. The Annotate tab's
  **Aligned & centred** toggle switches this off.
- Properties → **Label direction** (aligned / horizontal) and **Centre on line** for existing dimensions.

**Properties**
- Home → Properties shows and changes the **colour** and **linetype** (and layer) of the selection, or sets them for new
  objects when nothing is selected. Standard linetypes (DASHED, HIDDEN, CENTER, PHANTOM…) load when picked.

**Fixes**
- Dragging a dimension with MOVE, COPY, ROTATE or SCALE no longer shifts its saved graphics during the preview (the
  label and lines could end up far from the dimension in the saved file).

**Security updates**
- Electron 44.13.3 (blocks compromised eMudhra certificates), Vite 6.4.6, Vitest 3.2.7, electron-builder 26.18.1, and
  patched cross-spawn, fast-uri and tar for the build tools.

## 0.2.1 — trademark notice

- **Help → About** now states that AutoCAD and DWG are trademarks of Autodesk, Inc. and that Vectra CAD is not
  affiliated with or endorsed by Autodesk. The same notice is in the README and `THIRD_PARTY_NOTICES.md`.
- The installer's copyright field shows a proper copyright notice instead of the licence name.

## 0.2.0 — more drawing space

- **Properties pops up only when something is selected.** It floats over the right edge of the drawing, so selecting
  an object no longer resizes the view. `×` closes it until the next selection; Esc clears the selection and closes it.
- **Ctrl+1**, the toolbar **Properties** toggle or `PROPERTIES` (`PR`) keep Properties open (drawing information when
  nothing is selected).
- **The Layers / Drawing database column can be hidden**: the toolbar **Layers** toggle, the `«` button in its title,
  or **Ctrl+2**. The choice is remembered; `LAYER` (`LA`) shows it again.
- Both are also in the desktop app's **View** menu.

## 0.1.0 — first release

**Viewing**
- Opens DXF files from AutoCAD R12 to 2018+, losslessly: everything the app doesn't edit is saved back unchanged.
- Opens DWG files (2000–2018+) through LibreDWG. Saving writes DXF.
- Draws lines, arcs, polylines, splines, hatches, text and MTEXT, blocks, dimensions, leaders, 3D faces and meshes.
- Parallel 3D views (top, front, isometric and orbit), with wireframe, hidden and shaded styles.
- Uses the Roman Simplex (romans.shx) stroke font for all text.

**Editing**
- Draw, move, copy, rotate, scale and erase; grip editing; undo/redo; raw group-code editing.
- UCS: set the origin, rotate the axes, and use named UCSs.

**Dimensions**
- Linear, aligned, radius, diameter, angular and ordinate dimensions, with labels drawn in the drawing.
- Label height can be automatic, fixed (`DIMTXT`), or dynamic, following the measured value (`DIMDYN`).
- Dimension Style Manager: set current, new, modify, override, compare, rename and delete styles. The edit dialog has all seven AutoCAD tabs (lines, arrows, text, fit, primary units, alternate units, tolerances) and a live preview.

**Desktop app**
- A Windows installer (`Vectra-CAD-Setup-0.1.0.exe`) that installs for your user account only, with no admin rights needed.
- Works fully offline.
- Registers .dxf and .dwg files, so double-clicking a drawing opens it in Vectra CAD.
