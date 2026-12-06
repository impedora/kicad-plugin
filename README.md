# Impedora Board check for KiCad

Adds an **Impedora Board check** button to KiCad's PCB editor. One click opens your board in [Impedora Board check](https://impedora.com/board-check/), which checks what passes DRC but can still stop a board working:

- **Signal integrity:** the impedance of every USB, Ethernet, HDMI, PCIe, DDR and RF net (2D field solver, with your stackup and solder mask), length matching and lane skew, via stubs and loss, gaps in the reference plane, return vias, crosstalk.
- **First-board mistakes:** USB-C CC resistors, crystal placement, buck converter layout, STM32 BOOT0, ESP32 strapping pins, programming access, I2C pull-ups, LED resistors, decoupling.

Unsaved edits are included, and netclass impedance targets are read from the project file.

## Your board is not uploaded

The plugin saves a copy of the board to your temp folder and opens a small page from there in your browser. When you click **Check this board**, that page opens impedora.com/board-check and hands the board to it inside the browser (`postMessage`). Board check runs in the browser tab. Nothing is sent to a server.

## Install

- **KiCad's Plugin and Content Manager:** search for *Impedora*. *(Once listed.)*
- **From a file:** download `impedora-board-check-<version>.zip` from [Releases](https://github.com/impedora/kicad-plugin/releases), then in KiCad open **Plugin and Content Manager → Install from File…** and pick the zip.

Then open a board in the PCB editor and click the Impedora button on the top toolbar (or **Tools → External Plugins → Impedora Board check**).

KiCad 7 to 10. A version for KiCad 11's new plugin system will follow before KiCad 11 is released.

## Also

- Command line: `npx impedora board.kicad_pcb`
- GitHub Actions: [`impedora/board-check`](https://github.com/marketplace/actions/impedora-board-check)

Findings are estimates from the board file, not a sign-off.
