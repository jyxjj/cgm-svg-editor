# Illustration Editor

Browser technical-illustration editor for a first-phase subset of Cortona2D Editor Pro-style work. Draw constrained vector artwork, keep layers and hotspots, then export SVG, binary CGM, and a 300 PPI GIF.

This is a web editor. It is not Cortona2D Editor Pro, and it does not call Larson, SDI, Aspose, or other commercial CGM SDKs.

## Run

```bash
npm install
npm run dev
```

Open the local URL Vite prints. Use **Import** for SVG or CGM, and the three export buttons for SVG, CGM, and GIF.

```bash
npm test
npm run build
```

Sample CGM files live in `public/samples/` after `npm run generate-samples`.

## What this phase does

- Document model for technical illustration: physical page size, layers, grouped objects, hotspots, solid fill, and hatch as an object property.
- Canvas editing: select, move, resize, rotate, delete, snap to grid, object points, and object segments.
- Path and polyline node editing: select a node, drag it, add a point on a segment, and delete a selected point.
- Tools: polyline, rectangle, ellipse, arc, bezier/path, text.
- Layers: show/hide and reorder.
- Group / ungroup.
- Hotspots with id, link, and screentip.
- SVG import and export that keep layers, hotspots, and hatch metadata when the file uses this editor’s constrained SVG (`data-layer-*`, `data-hotspot-*`, `data-fill="hatch"`).
- Binary CGM export for the primitives this editor supports, aimed at a WebCGM-oriented subset: geometry, text, fill, hatch, layer APS, and grobject hotspot APS (`linkuri`, `screentip`, `name`).
- CGM import that reopens files this editor exported, plus a small set of simple binary CGM files (integer VDC, direct colour, rectangle, polyline, polygon, ellipse, text, and the APS this exporter writes). Gzip-compressed CGM is accepted when the browser can inflate it.
- GIF export whose pixel size is physical size × 300. GIF cannot store PPI; the file only contains pixels. Palette quantization uses median cut and no dithering, which suits line art better than photographic dithering.

Default page is 200 mm × 150 mm. A 25.4 mm square therefore exports as a 300 × 300 GIF, not a 96 × 96 CSS-pixel capture.

## CGM fidelity limits

The CGM writer and reader are original code in this repository. They cover a documented subset, not the whole of ISO/IEC 8632 or WebCGM 2.1.

Known limits versus a configuration-grade CGM tool:

- Not a certified WebCGM 2.1, ATA GREXCHANGE, S1000D, or CALS writer. There is no profile validator.
- One picture per file. Clear-text CGM is not read or written.
- Import is reliable for this editor’s own exports and for simple binary files using integer or real VDC, indexed or direct colour, and the primitives listed above. Arbitrary legacy files may drop unsupported elements (NURBS, cell arrays, tiles, patterns, GDP, segments, restricted text, colour tables beyond a basic read, Hershey fonts).
- Hatch is written as interior style hatch plus a negative hatch-style definition that stores this editor’s angle, spacing, and crosshatch flag. Other viewers may still draw the hatch with their own line weight. WebCGM itself treats predefined hatch 1–6 as imprecise unless a style definition is present.
- Rotation of rectangles is exported as polygons. Ellipse and arc rotation is written with conjugate diameters and read back as object rotation.
- Paths are written as CGM polybeziers, including straight segments, so reopening this editor’s CGM keeps a path object. A straight cubic is restored as a line segment.
- Fonts are written as Helvetica / Times-Roman / Courier indexes. Browser font metrics will not match every CGM viewer. Text position and character height round to the 0.01 mm VDC grid.
- Hotspots become WebCGM `grobject` APS. A hotspot on a single object is restored onto that object. Multi-object hotspots stay groups. Region-only hotspots, `para` / `subpara` text search attributes, and XCF companion files are not edited.
- Layer names, visibility, and order written by this editor are restored on re-import. Hidden layers stay hidden.
- Layer order is the APS order this editor writes. Continued APS (obsolete in WebCGM 2.1) is not supported.
- Line width is exported in the editor’s VDC scale (0.01 mm). Some viewers interpret default scaled line width differently.
- No commercial converter is used, so round-trip through Cortona2D, IsoDraw, or Larson is not claimed.

If a public library is added later, its license and fidelity limits must be documented here. This phase uses none.

## Gaps versus Cortona2D Editor Pro

Out of scope for this phase, and not implemented:

- Property bundles and selection by bundle
- Slicing, logical merge, Offset Path, join lines, split path
- Isometric grid, protection regions, masks, magnifier
- Callout auto-numbering, prefixes, suffixes
- Parametric library objects and tables
- Raster underlay editing and OCR
- Batch conversion
- RapidAuthor round-trip
- ATA / S1000D profile coverage as a product setting
- CGM Version 4 features beyond the subset above (full APS DOM, XCF, ACI)

Cortona2D Editor Pro remains a Windows desktop CGM authoring tool. This project is a browser editor with constrained SVG as the working view and a first-party CGM subset for exchange.

## GIF notes

- Pixel size = physical width and height × 300.
- The GIF89a file has no PPI/DPI field. Other software may display it at 72 or 96 PPI even though the pixel count matches 300 PPI at the document’s physical size.
- Hotspots, layers, and live text do not survive rasterization.
- Very large pages can exceed GIF’s 65535-pixel side limit or the browser canvas limit.
