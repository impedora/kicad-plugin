# kicadpins.json

`kicadpins.json` is a table of pin numbers, names and roles taken from the
[KiCad symbol library](https://gitlab.com/kicad/libraries/kicad-symbols) (commit 63659d97, December 2026),
built from it by a script. Board check uses it to compare the parts on a board against KiCad's symbols
(`libpins.ts`).

The KiCad libraries are © the KiCad library contributors and licensed under
[Creative Commons CC-BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/legalcode). This table is an
adaptation of them and is shared under the same licence: you may copy and adapt it, with this attribution, under
CC-BY-SA 4.0. The licence covers this file only, not the rest of Impedora.

Changes from the original: only pin numbers and names are kept, each pin is given a role (ground, supply in,
supply out, negative supply, no connect, exposed pad, other), symbols that extend another take its pins, identical
tables are stored once, and generic symbols, connectors, microcontrollers, FPGAs and memories are left out.

# mcupins.json

`mcupins.json` is the same kind of table for microcontrollers, FPGAs and memories (KiCad symbol library, commit
376356ea, 24 December 2026), built from it by a script. Board check uses it to name the pins of these parts on
boards that carry no pin names (`pinnames.ts`). It is an adaptation of the KiCad libraries too, under CC-BY-SA 4.0
with the same attribution.

Changes from the original: as above, and only the families seen on open-source boards are kept, up to 100 pins; a
symbol for several part numbers (STM32F103C_8-B_Tx) is listed under each of them.

# makerpins.json

`makerpins.json` is not from KiCad. It holds the pin numbers and names of parts that at least two makers named alike
on their own open-source boards. Pin names are the chip maker's, from its datasheet; no board, symbol or drawing is
copied.

# stm32buses.json

`stm32buses.json` lists which SPI and I2C jobs each STM32 pin can do, by family, from the pins' alternate functions in
the KiCad symbol library, built from it by a script. Board check uses it to spot buses on pins that cannot carry
them (`crossed.ts`). It is an adaptation of the KiCad libraries too, under CC-BY-SA 4.0 with the same attribution.
