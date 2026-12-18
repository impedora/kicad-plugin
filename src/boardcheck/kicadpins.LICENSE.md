# kicadpins.json

`kicadpins.json` is a table of pin numbers, names and roles taken from the
[KiCad symbol library](https://gitlab.com/kicad/libraries/kicad-symbols) (commit 63659d97, December 2026),
built by `scripts/kicadpins.py`. Board check uses it to compare the parts on a board against KiCad's symbols
(`libpins.ts`).

The KiCad libraries are © the KiCad library contributors and licensed under
[Creative Commons CC-BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/legalcode). This table is an
adaptation of them and is shared under the same licence: you may copy and adapt it, with this attribution, under
CC-BY-SA 4.0. The licence covers this file only, not the rest of Impedora.

Changes from the original: only pin numbers and names are kept, each pin is given a role (ground, supply in,
supply out, negative supply, no connect, exposed pad, other), symbols that extend another take its pins, identical
tables are stored once, and generic symbols, connectors, microcontrollers, FPGAs and memories are left out.
