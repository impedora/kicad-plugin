# Impedora Board check for KiCad

![Board check in KiCad, flagging the HDMI pairs on an earlier revision of the open-source MNT Reform Next motherboard](docs/board-check.png)

A one-click check for KiCad's PCB editor. It finds what passes DRC but can still stop a board working: wrong impedance, broken return paths, via stubs, and the usual first-board mistakes. It runs inside KiCad, works offline, and your board is never uploaded.

KiCad 7 to 10. Free and open source (GPL-3.0).

## Install

From KiCad's official plugin list (recommended, gets updates):

1. In KiCad, open **Plugin and Content Manager**.
2. With **KiCad official repository** selected, search for `Impedora`.
3. Click **Install** on *Impedora Board check*, then **Apply Pending Changes**.

New versions then show up under **Updates**, like any other add-on.

Other ways:

- **From a file:** download `impedora-board-check-<version>.zip` from [Releases](https://github.com/impedora/kicad-plugin/releases), then in the Plugin and Content Manager click **Install from File…** and pick the zip.
- **From Impedora's repository:** in the Plugin and Content Manager click **Manage…**, then **+**, and add `https://impedora.com/kicad/repository.json`. New versions appear there on the day they are released, before KiCad's list picks them up.

## Run it

1. Open a board in the PCB editor.
2. Refill zones (**B**) so the planes are in the board.
3. Click the Impedora button on the top toolbar, or use **Tools → External Plugins → Impedora Board check**.

The results open in a window beside the editor. Unsaved edits are included.

## What it checks

**Signal integrity**

- Impedance of every USB, Ethernet, HDMI, PCIe, DDR and RF net, using your stackup and solder mask (closed-form models: Hammerstad-Jensen, Garg-Bahl, Wheeler and Cohn). Netclass impedance targets are read from the project file.
- Length matching and lane skew
- Via stubs and via loss
- Gaps in the reference plane, and return vias
- Crosstalk

**First-board mistakes**

- **Power:** mains spacing, capacitor voltage ratings, regulator feedback dividers against the rail they feed, LDO capacitors and heat, power traces too thin for their fuse or thinner than their netclass, power pins fed by nothing, chips and MOSFET gates given more voltage than they take, unjoined grounds, 5 V on 3.3 V pins, USB VBUS back-feed.
- **Wiring and pinouts:** crossed wiring (USB D+/D−, I2C, SPI, UART, CAN, Ethernet, SD cards), footprints numbered against the datasheet (regulators, transistors, optocouplers, LED drivers, USB chips, EEPROMs, op-amps), standard headers in the wrong order (Qwiic, Raspberry Pi, SWD/JTAG), parts with both ends on one net, port pins joined together, two converters sharing a switch pin, antenna sockets wired backwards, gaps in a chain of addressable LEDs.
- **Parts:** parts in backwards (LEDs, diodes, electrolytics, MOSFETs, batteries), part numbers of another value or package than the board has, missing flyback diodes and bootstrap capacitors, LED resistors and LED currents, I2C pull-ups, USB-C CC resistors, ADC dividers, missing crystals, crystal load capacitance.
- **Microcontrollers:** STM32 BOOT0, ESP32 strapping pins, ESP32 flash and PSRAM pins, resets and enables held off, programming access.
- **Layout and fab:** decoupling, crystal placement, buck converter layout, USB sockets that open into the board, fab limits.

A KiCad 5 board carries no pin names, so they are read from the schematic in the board's folder (the `.sch` files and `-cache.lib`, or the exported `.net`). Without one, KiCad's symbol library and the net names still give many of them.

## Working with the results

- **Click a finding** to highlight it in the editor: the parts it names (a chip and its far capacitor), or the tracks of the nets it is about. KiCad 8 and later also scroll to it when it is off screen. **Esc** clears it.
- **The fix in numbers:** an off-target pair says the width that hits the target at its gap, on that layer of your stackup, ready for **Board Setup → Net Classes**.
- **Check again** (**F5**) re-reads the board after you edit it. Big boards check in the background, so the window keeps scrolling.
- **Checked on:** pick your fab's stackup (JLCPCB, PCBWay, AISLER, Multi-CB, OSH Park) when the file has KiCad's default or none.
- **Ignore** a finding you have accepted. The stackup and the ignored findings are kept in `<board>.impedora.json` next to the board, which `npx impedora` and the GitHub Action read too, so commit it with the board.
- **Wrong?** opens a GitHub issue with the rule name, severity and plugin version only. No net or part names from your board go in the link; you paste what you choose to share.
- **Copy** puts the results on the clipboard as text, for a forum post, an issue or a design review.
- **Before placement** (no tracks, and no outline or the parts beside it), distance checks such as decoupling and crystal placement wait as notes, so a fresh board is not a list of false alarms.
- **Panels:** when the file holds several copies of one board, each copy is checked on its own and a shared mistake is listed once, with the number of copies it is on.
- The window opens where you left it.

## Your board is not uploaded

The checks run inside KiCad, in its built-in web view, and work offline. The plugin saves a copy of the board to your temp folder (your project files are not touched) and loads it into the window with the checks.

**Full report** opens the board on [impedora.com/board-check](https://impedora.com/board-check/), with the board view, the list of fast nets to adjust and field-solved numbers. The board is handed to the page inside your browser (`postMessage`) and nothing is sent to a server.

Where KiCad has no web view (some Linux packages, and KiCad 7 on Windows without Edge WebView2), the button opens the full report straight away.

## Good to know

- Findings are estimates from the board file, not a sign-off.
- The impedance, loss and via numbers come from published closed-form models in `src/kicad/openPhysics.ts`, checked against Impedora's field solver: impedance within about 1.5% for one trace and 3% for a pair on ordinary FR-4 boards, via loss within a few tenths of a dB at 5 GHz. **Full report** runs the field solver.
- KiCad records an undo step whenever an action plugin runs, so after the toolbar button the title shows the board as changed. Board check changes nothing on the board; saving is harmless, and **Check again** adds no further step.
- KiCad 11 drops the Python plugin system this version runs on, so it is listed for KiCad 7 to 10.

## Other ways to run Board check

- In the browser: [impedora.com/board-check](https://impedora.com/board-check/)
- Command line: `npx impedora board.kicad_pcb`
- GitHub Actions: [`impedora/board-check`](https://github.com/marketplace/actions/impedora-board-check)

## Building

Everything the plugin runs is in this repository. `plugins/web/panel.js` is built, unminified, from the TypeScript in `src/` (Board check's rules and the panel):

```
npm ci
npm run build
```

`npm run typecheck` type-checks `src/`. `python3 build.py` makes the install zip and prints the entry for KiCad's add-on repository.

## Testing

`tests/test_panel.py` and `tests/test_real_board.py <board>` run the window in a real wx web view with KiCad's own Python module (KiCad 7 to 10), the way KiCad runs it. On Linux, run them under `xvfb-run -a`.

## License

GPL-3.0 (see `LICENSE`). `src/boardcheck/kicadpins.json`, `src/boardcheck/mcupins.json` and `src/boardcheck/stm32buses.json` are derived from KiCad's symbol libraries and are CC-BY-SA 4.0, see `src/boardcheck/kicadpins.LICENSE.md`.

Issues and fixes are welcome at [github.com/impedora/kicad-plugin/issues](https://github.com/impedora/kicad-plugin/issues).
