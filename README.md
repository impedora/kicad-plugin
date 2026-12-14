# Impedora Board check for KiCad

Adds an **Impedora Board check** button to KiCad's PCB editor. One click checks the board in a window beside the editor with [Impedora Board check](https://impedora.com/board-check/), which finds what passes DRC but can still stop a board working:

- **Signal integrity:** the impedance of every USB, Ethernet, HDMI, PCIe, DDR and RF net (2D field solver, with your stackup and solder mask), length matching and lane skew, via stubs and loss, gaps in the reference plane, return vias, crosstalk.
- **First-board mistakes:** USB-C CC resistors, crystal placement, buck converter layout, STM32 BOOT0, ESP32 strapping pins, programming access, I2C pull-ups, LED resistors, decoupling.

Unsaved edits are included, and netclass impedance targets are read from the project file.

- **Click a finding** to highlight it in the editor: the parts it names (a chip and its far capacitor), or the tracks of the nets it is about. KiCad 8 and later also scroll to it when it is off screen. **Esc** clears it.
- **Check again** (**F5**) re-reads the board after you edit it. Big boards check in the background, so the window keeps scrolling.
- **The fix in numbers:** an off-target pair says the width that hits the target at its gap, on that layer of your stackup, ready for **Board Setup → Net Classes**.
- **Checked on:** pick your fab's stackup (JLCPCB, PCBWay, AISLER, Multi-CB, OSH Park) when the file has KiCad's default or none.
- **Ignore** a finding you have accepted, and **Wrong?** opens a GitHub issue with that finding only. The stackup and the ignored findings are kept in `<board>.impedora.json` next to the board, which `npx impedora` and the GitHub Action read too: commit it with the board.
- **Copy** puts the results on the clipboard as text, for a forum post, an issue or a design review.
- **Before placement** (no tracks, and no outline or the parts beside it), distance checks such as decoupling and crystal placement wait as notes, so a fresh board is not a list of false alarms.
- The window opens where you left it.

## Your board is not uploaded

The checks run inside KiCad, in its built-in web view, and work offline. The plugin saves a copy of the board to your temp folder (your project files are not touched) and loads it into the window with the checks.

**Full report** opens the board on impedora.com/board-check, with the board view and the list of fast nets to adjust. There too, the board is handed to the page inside your browser (`postMessage`) and nothing is sent to a server. Where KiCad has no web view (some Linux packages, and KiCad 7 on Windows without Edge WebView2), the button opens the full report straight away.

## Install

**From Impedora's repository (gets updates):**

1. In KiCad, open **Plugin and Content Manager**.
2. Click **Manage…** next to the repository list, click **+**, paste `https://impedora.com/kicad/repository.json`, then **OK** and **Save**.
3. Pick **Impedora** in the repository list, click **Install** on *Impedora Board check*, then **Apply Pending Changes**.

New versions then show up under **Updates**, like any other add-on.

**From a file:** download `impedora-board-check-<version>.zip` from [Releases](https://github.com/impedora/kicad-plugin/releases), then in KiCad open **Plugin and Content Manager → Install from File…** and pick the zip.

Then open a board in the PCB editor and click the Impedora button on the top toolbar (or **Tools → External Plugins → Impedora Board check**).

KiCad 7 to 10. A version for KiCad 11's new plugin system will follow before KiCad 11 is released.

## Also

- Command line: `npx impedora board.kicad_pcb`
- GitHub Actions: [`impedora/board-check`](https://github.com/marketplace/actions/impedora-board-check)

Findings are estimates from the board file, not a sign-off. Refill zones (**B**) before checking, so the planes are in the board.

## Testing

`tests/test_panel.py` and `tests/test_real_board.py <board>` run the window in a real wx web view with KiCad's own Python module (KiCad 7 to 10), the way KiCad runs it; on Linux under `xvfb-run -a`.

## Building

`plugins/web/panel.js` is built from Impedora's checks (`npm run kicad` in the Impedora repository). `python3 build.py` makes the install zip and prints the entry for KiCad's add-on repository.
