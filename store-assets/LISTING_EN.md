# FToolset

## Short description

Offline QR code generator & decoder, link cleaner, text cleaner, color picker, and JSON editor in your Chrome toolbar.

## Detailed description

FToolset helps you prepare links, text, colors, and structured data for copying or sharing from your Chrome toolbar. It includes four everyday tools and an offline JSON editor in the Developer tools collection.

- **QR code generator & decoder**
  - Opens with the current tab's URL when Chrome makes it available, or accepts manual input and right-click commands on links or selected text.
  - Customize dot style (square, dots, rounded, classy), colors, error correction, and a local PNG/JPG/SVG center logo (up to 4 MB and 4096 × 4096 px). Copy as PNG or download 512 × 512 PNG and scalable SVG.
  - Switch to **Decode** to scan QR codes offline from a pasted screenshot (`Ctrl+V`), dropped file, or local image. Decoded links only open when you explicitly click Open link.
- **Link cleaner**
  - Strips common tracking parameters (`utm_*`, `fbclid`, `gclid`, `spm`, `si`, and more) from the current tab URL, pasted links, or right-click links while keeping essential parameters intact.
  - Review every removed parameter, click any chip to restore it if needed, copy the clean link, or hand it straight to the QR code generator.
- **Text cleaner & word counter**
  - Live counts for characters (with and without spaces), words, CJK characters, paragraphs, and estimated reading time.
  - Clean extra spaces, remove blank lines, repair broken PDF line breaks, deduplicate lines, and convert English letter case—with 10-step Undo and Reset. Send selected webpage text straight from the right-click menu.
- **Screen color picker**
  - Sample any pixel on screen using Chrome's native `EyeDropper` API with zero extra permissions.
  - Copy HEX, RGB, or HSL in one click, check white/black text readability with WCAG 2.1 contrast ratios (`AAA` / `AA`), and keep recent picks and favorite swatches locally.
- **JSON editor**
  - Format, validate, minify, or sort JSON. Check syntax errors by line and column or inspect nested data in a collapsible tree.
  - Paste URL query parameters, XML, or common YAML structures to convert them to JSON. Generate XML output or TypeScript interfaces from your JSON.
  - Preview and apply filters using supported JavaScript expressions, such as picking names from a list of matching records.
- **Fast navigation & full-tab workspace**
  - Jump to a pinned tool from the customizable 4-slot quick bar, find tools with inline search (`/` or `Ctrl/Cmd+K`), or browse the Everyday tools and Developer tools collections in **All tools**.
  - Click **Expand** to continue editing the current draft in a full browser tab.

Everything runs locally on your device. FToolset works completely offline after installation, uses no account, analytics, remote code, or cloud sync, and supports English and Simplified Chinese in both light and dark modes.

Requires Chrome 111 or later. If a right-click command doesn't open the popup automatically, click the FToolset toolbar icon to continue.
