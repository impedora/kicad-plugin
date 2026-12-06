# Impedora Board check for KiCad

Adds an **Impedora Board check** button to KiCad's PCB editor. One click checks the board in a window beside the editor with [Impedora Board check](https://impedora.com/board-check/), which finds what passes DRC but can still stop a board working:

- **Signal integrity:** the impedance of every USB, Ethernet, HDMI, PCIe, DDR and RF net (2D field solver, with your stackup and solder mask), length matching and lane skew, via stubs and loss, gaps in the reference plane, return vias, crosstalk.
- **First-board mistakes:** USB-C CC resistors, crystal placement, buck converter layout, STM32 BOOT0, ESP32 strapping pins, programming access, I2C pull-ups, LED resistors, decoupling.

Unsaved edits are included, and netclass impedance targets are read from the project file. Click a finding to highlight its nets in the editor; KiCad 8 and later also zoom to them. **Check again** re-reads the board after you edit it.

## Your board is not uploaded

The checks run inside KiCad, in its built-in web view, and work offline. The plugin saves a copy of the board to your temp folder (your project files are not touched) and loads it into the window with the checks.

**Full report** opens the board on impedora.com/board-check, with the board view and the list of fast nets to adjust. There too, the board is handed to the page inside your browser (`postMessage`) and nothing is sent to a server. Where KiCad has no web view (some Linux packages, and KiCad 7 on Windows without Edge WebView2), the button opens the full report straight away.

## Install

- **KiCad's Plugin and Content Manager:** search for *Impedora*. *(Once listed.)*
- **From a file:** download `impedora-board-check-<version>.zip` from [Releases](https://github.com/impedora/kicad-plugin/releases), then in KiCad open **Plugin and Content Manager → Install from File…** and pick the zip.

Then open a board in the PCB editor and click the Impedora button on the top toolbar (or **Tools → External Plugins → Impedora Board check**).

KiCad 7 to 10. A version for KiCad 11's new plugin system will follow before KiCad 11 is released.

## Also

- Command line: `npx impedora board.kicad_pcb`
- GitHub Actions: [`impedora/board-check`](https://github.com/marketplace/actions/impedora-board-check)

Findings are estimates from the board file, not a sign-off. Refill zones (**B**) before checking, so the planes are in the board.

## Building

`plugins/web/panel.js` is built from Impedora's checks (`npm run kicad` in the Impedora repository). `python3 build.py` makes the install zip and prints the entry for KiCad's add-on repository.
