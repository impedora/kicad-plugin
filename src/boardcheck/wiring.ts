// Wiring mistakes no clearance rule sees: the board is routed exactly as drawn, and what is drawn is
// crossed. USB D+ landing on a chip's D−, a microcontroller's TX wired to a USB-UART bridge's TX, an
// electrolytic capacitor with its + on ground. Read from the pin names KiCad 6 and later write on each pad,
// so a KiCad 5 board without them is left alone.
import type { Board, Part, Pad } from './board';
import { base } from './intent';
import { GND, isPower, type Finding } from './rules';
import { pinNames, viaSeries, CONNECTOR, ESD, ident, ohms, farads, rail } from './design';
import { railVolts } from './ratings';
import { pinouts, sot23Fet } from './pinouts';
import { libPinouts } from './libpins';
import { headers } from './headers';
import { mirrored } from './mirrored';

const live = (n: string) => !!n && !/^unconnected-/i.test(n);
const chipLike = (p: Part) => /^(U|IC|M|MOD)\d/i.test(p.ref) && !CONNECTOR(p) && !ESD.test(ident(p));

// USB data pin names: D+, DP, USB_DP, USB0_DP, UDP, DP1 (a hub's port 1), D1+; and the D− forms.
const PLUS = /^(U?USB\d*_?)?D(\+|P)\d*$|^U?DP$|^DPLUS$|^D\d\+$|^USB\d*_?D_?P$/;
const MINUS = /^(U?USB\d*_?)?D(-|M|N)\d*$|^U?D[MN]$|^DMINUS$|^D\d-$|^USB\d*_?D_?[MN]$/;
/** Chips that can swap D+ and D− themselves (a setting or strap): hubs, PHYs, some controllers. */
const SWAPPABLE = /HUB|USB25\d\d|USB33\d\d|USB49\d\d|USB57\d\d|USB7\d{3}|TUSB\d|CH334|CH335|FE1\.1|GL85\d|GL3\d{3}|CYUSB|VL8\d\d|RTS54|USB3300|USB3320|USB3343|TUSB1210/i;

function usbData(b: Board): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const j of b.parts.filter((p) => CONNECTOR(p) && /USB/i.test(`${p.value} ${p.lib}`))) {
    const side = (re: RegExp, nums: string[]) => [...new Set(j.pads.filter((q) => live(q.net) && (pinNames(q).some((t) => re.test(t)) || (!q.fn && nums.includes(q.num)))).map((q) => q.net))];
    const usbc = j.pads.some((q) => q.num === 'A6');
    const dp = side(PLUS, usbc ? ['A6', 'B6'] : []), dm = side(MINUS, usbc ? ['A7', 'B7'] : []);
    if (dp.length !== 1 || dm.length !== 1 || dp[0] === dm[0]) continue;
    const reachP = new Set([...viaSeries(b, dp[0], 100)]), reachM = new Set([...viaSeries(b, dm[0], 100)]);
    // A USB switch or mux passes the lines through to a chip beyond it, where a swap on one side can be undone on the other: not judged.
    const MUX = /PI3USB|TS3USB|FSUSB|MAX49\d\d|TS5USB|NX3DV|HD3SS|TUSB10|TUSB54|USB.?SW|MUX|SWITCH|CBTL|PTN3/i;
    for (const u of b.parts.filter((p) => p !== j && chipLike(p) && !MUX.test(ident(p)))) {
      const onP = u.pads.filter((q) => reachP.has(q.net)), onM = u.pads.filter((q) => reachM.has(q.net));
      if (!onP.length || !onM.length) continue;
      const crossed = onP.some((q) => pinNames(q).some((t) => MINUS.test(t))) && onM.some((q) => pinNames(q).some((t) => PLUS.test(t))) && !onP.some((q) => pinNames(q).some((t) => PLUS.test(t)));
      if (!crossed || seen.has(`${j.ref}|${u.ref}`)) continue;
      seen.add(`${j.ref}|${u.ref}`);
      const swap = SWAPPABLE.test(ident(u));
      const pin = (qs: Pad[], re: RegExp) => pinNames(qs.find((q) => pinNames(q).some((t) => re.test(t)))!).find((t) => re.test(t));
      out.push({
        rule: 'wiring', severity: swap ? 'warn' : 'fail', title: `${j.ref} to ${u.ref}: USB D+ and D− swapped`,
        detail: `${j.ref}'s D+ (${base(dp[0])}) reaches ${u.ref} (${u.value}) at its ${pin(onP, MINUS)} pin, and its D− (${base(dm[0])}) at ${pin(onM, PLUS)}. USB is polarised: crossed, the host sees no device at all (a full-speed device is told apart by its pull-up on D+). ${swap ? `${u.value} may be set to swap them (many hubs and PHYs have a port-swap setting or strap): if that was the plan, check it is set; if not, uncross them.` : 'Uncross them in the schematic.'}`,
        nets: [dp[0], dm[0]], at: onP[0].at,
      });
    }
  }
  return out;
}

// UART pin names: TX, TXD, U0TXD, UART1_TX, USART2_TX, SCI_TXD; and the RX forms. RTS/CTS are not checked.
const TX = /^(U?S?ART\d*_?|U\d_?|SCI\d*_?|LP?UART\d*_?)?TXD?\d*$/;
const RX = /^(U?S?ART\d*_?|U\d_?|SCI\d*_?|LP?UART\d*_?)?RXD?\d*$/;
/** Parts that pass a line through without a direction of their own: buffers, shifters, isolators, muxes, transceivers. */
const PASS = /TXS0|TXB0|TXU0|NTS0|NTB0|LSF0|SN74|74[A-Z]*\d|ISO\d|ADUM|SI86|PCA954\d|PCA9306|PCA951\d|TS3|TS5|MAX3\d{3}|SP3\d{3}|ADM3|THVD|SN65|LTC28|MAX48|MAX13|TCAN|MCP25[5-6]\d|MCP2542|TJA\d|CA-IS30|ESD|USBLC/i;

/**
 * A module's socket (a Jetson or Compute Module SODIMM, an M.2 slot, a SOM's board-to-board connector): its
 * pins are named from the module's side (UART2_TXD is the module's output), so they count as a chip's.
 */
const moduleSocket = (p: Part) => CONNECTOR(p) && (/SODIMM|JETSON|\bSOM\b|SOM[-_]|CM[345]\b|COMPUTE.?MODULE|M\.2/i.test(ident(p)) || p.pads.filter((q) => /(^|[^A-Z])U(S)?ART\d*_(TX|RX)D?\d?$/i.test(q.fn ?? '')).length >= 2);

function uartCrossings(b: Board): Finding[] {
  const out: Finding[] = [];
  const role = (q: Pad): 'tx' | 'rx' | null => {
    const ns = pinNames(q), t = ns.some((x) => TX.test(x)), r = ns.some((x) => RX.test(x));
    return t && !r ? 'tx' : r && !t ? 'rx' : null;
  };
  const done = new Set<string>();
  for (const net of b.nets.filter(live)) {
    if (done.has(net)) continue;
    const nets = viaSeries(b, net, 2200);
    nets.forEach((n) => done.add(n));
    // A parallel bus (MII and RGMII: TXD0 to TXD3 on both MAC and PHY, named from the MAC's side) is not a UART.
    const bus = (p: Part) => p.pads.filter((q) => pinNames(q).some((x) => /^(TX|RX)D?[0-9]$/.test(x))).length >= 3;
    const pins = b.parts.filter((p) => (chipLike(p) || moduleSocket(p)) && !PASS.test(ident(p)) && !bus(p)).flatMap((p) => p.pads.filter((q) => nets.has(q.net)).map((q) => ({ p, q, r: role(q) }))).filter((x) => x.r);
    const chips = new Set(pins.map((x) => x.p));
    if (chips.size < 2) continue;
    for (const r of ['tx', 'rx'] as const) {
      const same = pins.filter((x) => x.r === r);
      if (new Set(same.map((x) => x.p)).size < 2 || pins.some((x) => x.r !== r)) continue;
      const [a, c] = [same[0], same.find((x) => x.p !== same[0].p)!];
      const nameOf = (x: typeof a) => pinNames(x.q).find((t) => (r === 'tx' ? TX : RX).test(t));
      out.push({
        rule: 'wiring', severity: 'warn', title: `${a.p.ref} ${nameOf(a)} wired to ${c.p.ref} ${nameOf(c)}`,
        detail: `${base(net)} joins ${a.p.ref}'s ${nameOf(a)} (${a.p.value}) to ${c.p.ref}'s ${nameOf(c)} (${c.p.value}): ${r === 'tx' ? 'two outputs driving each other, and neither side hears the other' : 'two inputs, with nothing driving the line'}. A UART crosses over: one side's TX goes to the other's RX. Unless one of them names its pins from the other side's view (a few modems and debug probes do: check its datasheet), cross them.`,
        nets: [net], at: a.q.at,
      });
    }
  }
  return out;
}

/** An electrolytic or tantalum capacitor (+ on pad 1, KiCad's convention, or on a pin named +) the wrong way round. */
function polarity(b: Board): Finding[] {
  const out: Finding[] = [];
  let negative: boolean | undefined;
  const polar = (p: Part) => /^C\d/.test(p.ref) && /CP_|C_Pol|CPol|CP_Elec|Elec|Tantal|Polari[sz]ed|CAE|Electrolytic|\bTAJ|\bTPS[A-E]\b|Radial_D|PANASONIC_[A-Z]\d|SMD_Aluminum/i.test(`${p.lib} ${p.value}`);
  for (const c of b.parts.filter(polar)) {
    const pads = c.pads.filter((q) => live(q.net));
    if (new Set(pads.map((q) => q.net)).size !== 2) continue;
    const plus = pads.find((q) => q.fn === '+') ?? pads.find((q) => q.num === '1'), minus = pads.find((q) => q.net !== plus?.net);
    if (!plus || !minus) continue;
    if (!GND.test(base(plus.net)) || /^-|VEE|NEG|VSS/i.test(base(minus.net))) continue;
    // − on a supply by its voltage or its name (+BATT, VDD_MOD); or, on a board with no negative rail, on any
    // node that is not a ground: nothing on such a board sits below ground for its − to go to.
    const v = railVolts(minus.net);
    const supply = (v !== null && v > 0) || isPower(base(minus.net)) || /(^|[_+])(VBATT?|BATT?|VBUS|VIN|VSYS|VMOT|VDD|VCC)([_+\d]|$)/i.test(base(minus.net));
    if (!supply && (negative ??= b.nets.some((n) => /^-|^V?NEG|VEE|^-?\d+V\d*N$|_N\d+V|-\d+V/i.test(base(n)) || /^-/.test(base(n))))) continue;
    if (!supply && GND.test(base(minus.net))) continue;
    // A charge pump's or inverter's output (VOUT, V−, CAP−) is a negative rail whatever the net is called.
    if (!supply && b.parts.some((p) => p !== c && p.pads.some((q) => q.net === minus.net && /^(V?OUT|V-|VNEG|NEG|CAP-|C-|VEE|VSS|CP-|CN|FLY)/i.test(q.fn ?? '')))) continue;
    out.push({
      rule: 'wiring', severity: supply ? 'fail' : 'warn', title: `${c.ref}: + on ${base(plus.net)}, − on ${base(minus.net)}`,
      detail: `${c.ref} (${c.value}) is polarised, and its + pad (pad ${plus.num}) sits on ${base(plus.net)} while its − pad sits on ${base(minus.net)}: reversed, an electrolytic leaks, heats and can vent, and a tantalum fails short and burns. Swap its pins in the schematic (or rotate the footprint, if the symbol is right and the footprint's pad 1 is not its +).`,
      nets: [plus.net, minus.net], at: plus.at,
    });
  }
  return out;
}

/**
 * I2C SDA to SCL, and SPI MOSI to MISO (or to a device's data output, SDO/DOUT/SO): pin names from two chips
 * on one net that cannot both be right. MOSI to MOSI and MOSI to SDI are; a pin named with both (an
 * alternate-function list) says nothing.
 */
function busCrossings(b: Board): Finding[] {
  const out: Finding[] = [];
  const roles: [string, RegExp][] = [
    ['SDA', /^(I2C\d*_?)?SDA\d*$/], ['SCL', /^(I2C\d*_?)?SCL\d*$/],
    ['MOSI', /^(SPI\d*_?)?(MOSI|COPI)\d*$/], ['MISO', /^(SPI\d*_?)?(MISO|CIPO)\d*$/],
    ['SDI', /^(SPI\d*_?)?(SDI|DIN|SI)$/], ['SDO', /^(SPI\d*_?)?(SDO|DOUT|SO)$/],
  ];
  const roleOf = (q: Pad) => { const ns = pinNames(q); const rs = roles.filter(([, re]) => ns.some((t) => re.test(t))).map(([r]) => r); return rs.length === 1 ? rs[0] : null; };
  // Pairs that cannot share a net: what a clock or data line would be joined to by mistake.
  const clash: [string, string, string][] = [['SDA', 'SCL', 'I2C data and clock'], ['MOSI', 'MISO', 'SPI MOSI and MISO'], ['MOSI', 'SDO', "the controller's MOSI and a device's data output"], ['MISO', 'SDI', "the controller's MISO and a device's data input"]];
  const done = new Set<string>(), said = new Set<string>();
  for (const net of b.nets.filter(live)) {
    if (done.has(net)) continue;
    const nets = viaSeries(b, net, 1000);
    nets.forEach((n) => done.add(n));
    const pins = b.parts.filter((p) => chipLike(p) && !PASS.test(ident(p))).flatMap((p) => p.pads.filter((q) => nets.has(q.net)).map((q) => ({ p, q, r: roleOf(q) }))).filter((x) => x.r);
    for (const [a, c, what] of clash) {
      const x = pins.find((y) => y.r === a), y = pins.find((z) => z.r === c && z.p !== x?.p);
      if (!x || !y) continue;
      const key = [x.p.ref, y.p.ref].sort().join('|') + what;
      if (said.has(key)) break;
      said.add(key);
      const nm = (z: typeof x) => pinNames(z.q).find((t) => roles.find(([r]) => r === z.r)![1].test(t));
      out.push({ rule: 'wiring', severity: 'fail', title: `${x.p.ref} ${nm(x)} wired to ${y.p.ref} ${nm(y)}`, detail: `${base(net)} joins ${x.p.ref}'s ${nm(x)} (${x.p.value}) to ${y.p.ref}'s ${nm(y)} (${y.p.value}): ${what} crossed. The bus cannot work this way round; swap the two lines between the chips.`, nets: [net], at: x.q.at });
      break;
    }
  }
  return out;
}

/**
 * A second ground (AGND, DGND, PGND, GNDA) that nothing joins to the main one: no net tie, 0 Ω link,
 * ferrite or jumper, and no pour of both. Its parts float. Isolated grounds (behind an isolator,
 * optocoupler or transformer, or named ISO) and chassis or earth are meant to stay apart.
 */
function splitGrounds(b: Board): Finding[] {
  const out: Finding[] = [];
  const isGnd = (n: string) => GND.test(base(n));
  const apart = (n: string) => /ISO|CHASSIS|EARTH|SHIELD|^PE$|^FG$|CGND|GNDPWR|GNDI|PGND_ISO/i.test(base(n));
  const grounds = [...new Set(b.parts.flatMap((p) => p.pads.map((q) => q.net)).filter((n) => live(n) && isGnd(n) && !apart(n)))];
  if (grounds.length < 2) return out;
  const count = (n: string) => b.parts.filter((p) => p.pads.some((q) => q.net === n)).length;
  // The main ground: the one with the most parts, a plain GND winning a tie.
  const main = grounds.reduce((m, n) => (count(n) > count(m) || (count(n) === count(m) && base(n) === 'GND' && base(m) !== 'GND') ? n : m));
  // Joined: a two-pad link (net tie, 0 Ω or ≤ 1 Ω resistor, ferrite, inductor, jumper) between the two.
  const link = (p: Part) => { const ns = [...new Set(p.pads.map((q) => q.net).filter(live))]; return ns.length === 2 && ns.every(isGnd) && (/^(NT|JP|SB|FB|L|R|TP|J)\d/i.test(p.ref) || /NetTie|Net_Tie|Jumper|Bridge/i.test(p.lib)) && (!/^R\d/.test(p.ref) || (ohms(p.value) ?? 9) <= 1); };
  const joined = new Set([main]);
  for (let k = 0; k < 4; k++) for (const p of b.parts.filter(link)) { const ns = p.pads.map((q) => q.net).filter(live); if (ns.some((n) => joined.has(n))) ns.forEach((n) => joined.add(n)); }
  // Isolators, optocouplers, transformers, isolated DC-DC bricks and PoE controllers (their return is isolated by the PoE transformer).
  const ISOLATED = /ISO|ADUM|SI86|SI87|PC817|EL817|LTV|TLP|OPTO|HCPL|ACPL|TRANSFORMER|ISOLAT|B0505|B\d{4}S|ROE|NME|NMA|DCH|MEJ|IB\d{4}|R1SE|TMA|TMR|THN|TEN\d|CRE1|RKZ|HLK|IRM-?\d|AC.?DC|PDQE|PDQ\d|URB\d|ULS|UWE|RECOM|TPS23\d\d|SI34\d\d|LTC42\d\d|AG9\d\d|MAX5\d\d\d.*POE/i;
  for (const g of grounds.filter((n) => !joined.has(n))) {
    if (/\d$/.test(base(g)) && base(g) !== base(main)) continue;
    const on = b.parts.filter((p) => p.pads.some((q) => q.net === g));
    if (on.some((p) => ISOLATED.test(ident(p)) || /^T\d/.test(p.ref))) continue;
    // A connector on it may bring the join from off the board (a test jig grounded through its cable): a warning then.
    const offBoard = on.filter((p) => CONNECTOR(p));
    out.push({ rule: 'wiring', severity: offBoard.length ? 'warn' : 'fail', title: base(g) === base(main) ? `${g} is not joined to ${main}` : `${base(g)} is not joined to ${base(main)}`, detail: `${on.length} ${on.length === 1 ? 'part sits' : 'parts sit'} on ${base(g)} (${on.slice(0, 5).map((p) => p.ref).join(', ')}${on.length > 5 ? '…' : ''}), and nothing on the board joins it to ${base(main)}: no net tie, 0 Ω link, ferrite or jumper. KiCad treats differently named nets as different${base(g) === base(main) ? ' (here a ground label local to its sheet, not the global power symbol)' : ''}, so the copper is never connected and everything on ${base(g)} floats. Add a net tie (or 0 Ω) where the two should meet, usually under the ADC or at the power entry.${offBoard.length ? ` If ${offBoard.map((p) => p.ref).join(', ')} bring${offBoard.length === 1 ? 's' : ''} it joined from off the board, it is fine as it is.` : ''}`, nets: [g, main], at: on[0]?.at });
  }
  return out;
}

/**
 * A CAN transceiver's TXD and RXD are named from the controller's side: the controller's CAN_TX goes to TXD,
 * CAN_RX to RXD. Crossed, the controller hears nothing and drives the transceiver's output.
 */
function canCrossings(b: Board): Finding[] {
  const out: Finding[] = [];
  const XCVR = /TJA1\d{3}|MCP2551|MCP2561|MCP2562|MCP2542|SN65HVD2[3-5]\d|TCAN\d|MAX3051|MAX1305\d|CA-IS30\d\d|ISO1050|ISO1042|ADM305\d|L9616|ATA6561|NCV7342|UJA10\d\d/i;
  for (const x of b.parts.filter((p) => XCVR.test(p.value))) {
    for (const [mine, theirs, other] of [['TXD', /(^|_)TX\d?$|^FDCAN\d?_?TX$|^CAN\d?_?TX$|^TXCAN$/, /(^|_)RX\d?$|^FDCAN\d?_?RX$|^CAN\d?_?RX$|^RXCAN$/], ['RXD', /(^|_)RX\d?$|^FDCAN\d?_?RX$|^CAN\d?_?RX$|^RXCAN$/, /(^|_)TX\d?$|^FDCAN\d?_?TX$|^CAN\d?_?TX$|^TXCAN$/]] as const) {
      const q = x.pads.find((p) => live(p.net) && pinNames(p).some((t) => t === mine || t === mine.slice(0, 2)));
      if (!q) continue;
      const nets = viaSeries(b, q.net, 1000);
      const ctl = b.parts.filter((p) => p !== x && chipLike(p) && !PASS.test(ident(p))).flatMap((p) => p.pads.filter((y) => nets.has(y.net)).map((y) => ({ p, y })));
      const wrong = ctl.find(({ y }) => pinNames(y).some((t) => other.test(t)) && !pinNames(y).some((t) => theirs.test(t)));
      if (!wrong) continue;
      out.push({ rule: 'wiring', severity: 'fail', title: `${x.ref} ${mine} wired to ${wrong.p.ref} ${pinNames(wrong.y).find((t) => other.test(t))}`, detail: `${x.ref} (${x.value}) is a CAN transceiver: its pins are named from the controller's side, so the controller's TX goes to its TXD and RX to its RXD, not crossed as on a UART. ${base(q.net)} joins its ${mine} to ${wrong.p.ref}'s ${pinNames(wrong.y).find((t) => other.test(t))} (${wrong.p.value}). Swap the two lines.`, nets: [q.net], at: q.at });
      break;
    }
  }
  return out;
}

/**
 * A pin on a net named for the opposite line: a sensor's SDA on SCL1, a chip's USB_DM on USB_DP, an SPI
 * device's SDO on MOSI, a CAN transceiver's TXD on CAN_RX. The net names are the designer's intent; the
 * pin names, the chip maker's. Only nets whose name says one line, and chips (not connectors or muxes).
 */
function nameCrossings(b: Board): Finding[] {
  const out: Finding[] = [];
  const NET: [string, RegExp][] = [
    ['SDA', /(^|[^A-Z])SDA(\d|[^A-Z]|$)/], ['SCL', /(^|[^A-Z])SCL(\d|[^A-Z]|$)/],
    ['D+', /^(.*USB.*?[_-]?)?(D\+|DP|D_P)([_-]?\d)?$|^USB\d*_?P$/], ['D-', /^(.*USB.*?[_-]?)?(D-|DM|DN|D_N|D_M)([_-]?\d)?$|^USB\d*_?N$/],
    ['MOSI', /MOSI|COPI/], ['MISO', /MISO|CIPO/],
  ];
  const PIN: [string, RegExp, string][] = [
    ['SDA', /^(I2C\d*_?)?SDA\d*$/, 'SCL'], ['SCL', /^(I2C\d*_?)?SCL\d*$/, 'SDA'],
    ['D+', PLUS, 'D-'], ['D-', MINUS, 'D+'],
    ['MOSI', /^(SPI\d*_?)?(MOSI|COPI)\d*$/, 'MISO'], ['MISO', /^(SPI\d*_?)?(MISO|CIPO)\d*$/, 'MOSI'],
    // SPI flash names its data pins DO(IO1) and DI(IO0): a device's output and input.
    ['SDO', /^(SPI\d*_?)?(SDO|DOUT|SO)$|^(DO|SO)(\(IO1\))?$|^IO1\((DO|SO)\)$/, 'MOSI'], ['SDI', /^(SPI\d*_?)?(SDI|DIN|SI)$|^(DI|SI)(\(IO0\))?$|^IO0\((DI|SI)\)$/, 'MISO'],
  ];
  const MUX = /PI3USB|TS3USB|FSUSB|MAX49\d\d|TS5USB|NX3DV|HD3SS|TUSB10|TUSB54|USB.?SW|MUX|SWITCH|CBTL|PTN3|PCA954|TCA954|PCA9306|TXS|TXB|LSF|NTS|NTB/i;
  // A mux or switch passes lines through and may name them either way, but its own I2C control pins are I2C.
  for (const p of b.parts.filter((x) => chipLike(x) && !PASS.test(ident(x)))) {
    for (const q of p.pads.filter((x) => live(x.net))) {
      const roles = NET.filter(([, re]) => re.test(base(q.net))).map(([r]) => r);
      if (roles.length !== 1) continue;
      if (MUX.test(ident(p)) && roles[0] !== 'SDA' && roles[0] !== 'SCL') continue;
      const ns = pinNames(q), pr = PIN.filter(([, re]) => ns.some((t) => re.test(t)));
      if (pr.length !== 1 || pr[0][2] !== roles[0]) continue;
      const pin = ns.find((t) => pr[0][1].test(t));
      out.push({ rule: 'wiring', severity: 'warn', title: `${p.ref} ${pin} on ${base(q.net)}`, detail: `${p.ref} (${p.value}) has its ${pin} pin on ${base(q.net)}, a net named for the ${roles[0]} line: ${pr[0][0] === 'SDO' || pr[0][0] === 'SDI' ? `a device's ${pr[0][0] === 'SDO' ? 'data output belongs on MISO' : 'data input belongs on MOSI'}` : `${pr[0][0]} and ${roles[0]} are the two lines of the same bus, crossed`}. Either the wire goes to the wrong pin or the net is misnamed; check against ${p.value}'s datasheet and swap the pair.`, nets: [q.net], at: q.at });
    }
  }
  // CAN transceivers name TXD and RXD from the controller's side: TXD belongs on CAN_TX.
  const XCVR = /TJA1\d{3}|MCP2551|MCP2561|MCP2562|MCP2542|SN65HVD2[3-5]\d|TCAN\d|MAX3051|MAX1305\d|CA-IS30\d\d|ISO1050|ISO1042|ADM305\d|L9616|ATA6561|NCV7342|UJA10\d\d/i;
  for (const x of b.parts.filter((p) => XCVR.test(p.value))) for (const q of x.pads.filter((y) => live(y.net))) {
    const n = base(q.net), ns = pinNames(q);
    const bad = ns.includes('TXD') && /CAN.*RX|RX.*CAN|CANRX/.test(n) && !/TX/.test(n) ? 'TXD' : ns.includes('RXD') && /CAN.*TX|TX.*CAN|CANTX/.test(n) && !/RX/.test(n) ? 'RXD' : '';
    if (bad) out.push({ rule: 'wiring', severity: 'warn', title: `${x.ref} ${bad} on ${n}`, detail: `${x.ref} (${x.value}) is a CAN transceiver, its pins named from the controller's side: TXD takes the controller's CAN_TX, RXD gives its CAN_RX. Its ${bad} is on ${n}: swap the two lines.`, nets: [q.net], at: q.at });
  }
  return out;
}

/**
 * Ethernet MII, RMII and RGMII: MAC and PHY name these pins alike (the MAC's TXD0 goes to the PHY's TXD0),
 * so a net named for one (TXD0, RGMII_RX_CTL, TXD3_R) carrying a pin named for another (RXD3, TX_CTL) is a
 * crossed wire. A MAC wired to a switch's MAC port crosses TX and RX on purpose, so a same-index TX/RX swap
 * counts only on a PHY.
 */
const MII_PHY = /KSZ9\d{3}|KSZ80\d\d|LAN87\d\d|LAN8\d{3}|RTL82\d\d|RTL8201|DP838\d\d|DP83TC|88E1\d{3}|88E3\d{3}|AR803\d|YT85\d\d|JL11\d\d|IP101|BCM54\d\d|VSC85\d\d|ADIN1\d{3}|LAN78\d\d/i;
function miiToken(t: string): string | null {
  const u = t.toUpperCase().replace(/^(RGMII|RMII|MII|ETH|GMII|ENET|EMAC|GMAC|MAC|PHY)\d?_?/, '');
  let m = u.match(/^(T|R)XD_?([0-3])$/);
  if (m) return `${m[1]}XD${m[2]}`;
  if (/^(TX_?CTL|TX_?EN|TXEN|TXCTL)$/.test(u)) return 'TXCTL';
  if (/^(RX_?CTL|RX_?DV|RXDV|RXCTL|CRS_?DV)$/.test(u)) return 'RXCTL';
  if (/^(TXC|TX_?CLK|GTX_?CLK|GTXC|TXCLK)$/.test(u)) return 'TXCLK';
  if (/^(RXC|RX_?CLK|RXCLK)$/.test(u)) return 'RXCLK';
  m = u.match(/^(T|R)X_?ER$/);
  return m ? `${m[1]}XER` : null;
}
/** The MII signal a net's name says: its last part, without a side or series-resistor tag (TXD3_R, RXD3_GPHY). */
function miiNet(n: string): string | null {
  const parts = base(n).toUpperCase().split(/[/.]/).pop()!.split('_');
  for (let i = 0; i < parts.length; i++) for (let j = Math.min(parts.length, i + 3); j > i; j--) { const t = miiToken(parts.slice(i, j).join('_')); if (t) return t; }
  return null;
}
function miiCrossings(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const p of b.parts.filter((x) => /^(U|IC)\d/.test(x.ref))) {
    for (const q of p.pads.filter((x) => live(x.net))) {
      const toks = [...new Set(pinNames(q).map(miiToken).filter((t): t is string => !!t))];
      if (toks.length !== 1) continue;
      const pin = toks[0], net = miiNet(q.net);
      if (!net || net === pin) continue;
      // TX on RX of the same signal: a MAC-to-MAC link crosses them, a PHY never does.
      if (net.slice(1) === pin.slice(1) && !MII_PHY.test(ident(p))) continue;
      out.push({ rule: 'wiring', severity: 'warn', title: `${p.ref} ${pinNames(q).find((t) => miiToken(t)) ?? pin} on ${base(q.net)}`, detail: `${p.ref} (${p.value})'s ${pin} pin sits on ${base(q.net)}, a net named for ${net}. MAC and PHY name their MII and RGMII pins alike (TXD0 to TXD0, RX_CTL to RX_CTL), so the pin and the net should say the same signal: this one looks crossed in the schematic. Check the bus against both datasheets' pin tables.`, nets: [q.net], at: q.at });
    }
  }
  return out;
}

/**
 * An LED the wrong way round: its anode on ground, or its cathode on a supply (straight, or through its
 * resistor) with nothing higher on the anode side. It never lights. A/K come from the pin names, or from
 * KiCad's own LED footprints (pad 1 the cathode). Two LEDs back to back on the same pair of nets (a
 * bicolour pair, a polarity indicator) are left alone.
 */
function ledPolarity(b: Board): Finding[] {
  const out: Finding[] = [];
  const isLed = (p: Part) => /^(D|LED|DS)\d/i.test(p.ref) && /LED/i.test(ident(p)) && !/RGB|WS28|SK68|APA10|SK98|NEOPIXEL|BI.?COLOU?R|DUO|7.?SEG/i.test(ident(p));
  const gnd = (n: string) => GND.test(base(n));
  // A supply whose name gives no voltage (VDD_SW_IN, VCC) is taken as 3.3 V: enough to say which way an LED points.
  // Negative rails (-12V, VEE, -5V_A) count below ground: an LED from GND to -12 V points the right way.
  const volts = (n: string) => {
    const v = railVolts(n), neg = /^-|^V(EE|NEG|SS_?NEG)|NEG/i.test(base(n));
    if (v !== null && v > 0) return neg ? -v : v;
    return /^\+?(VBUS|VCC|VDD|VSYS|VIN)/i.test(base(n)) && !/(DET|SENS|EN|PG|ADC|LED)/i.test(base(n)) ? 3.3 : /^V(EE|NEG)$/i.test(base(n)) ? -5 : null;
  };
  const ends = (p: Part) => {
    const ps = p.pads.filter((q) => live(q.net));
    if (new Set(ps.map((q) => q.net)).size !== 2) return null;
    const role = (q: Pad) => { const t = pinNames(q); return t.some((x) => /^(A|ANODE|\+)$/.test(x)) ? 'a' : t.some((x) => /^(K|C|CATHODE|-)$/.test(x)) ? 'k' : null; };
    let a = ps.find((q) => role(q) === 'a'), k = ps.find((q) => role(q) === 'k');
    if ((!a || !k) && /^LED_(SMD|THT):/i.test(p.lib) && ps.every((q) => !q.fn || /^\d+$/.test(q.fn))) { k = ps.find((q) => q.num === '1'); a = ps.find((q) => q.num === '2'); }
    return a && k && a.net !== k.net ? { a, k } : null;
  };
  // The symbol's anode on pad 1 of a KiCad LED or diode footprint, whose pad 1 is the cathode (the marked
  // end): the part is assembled by the mark, so it goes on the wrong way round whatever the schematic says.
  const flipped = new Set<Part>();
  // KiCad's own libraries, or a copy in a project library that keeps KiCad's footprint names (LED_0603, D_SOD-123).
  // Not KiCad 4's LEDs and Diodes_* libraries, whose symbols and footprints numbered the anode 1 together.
  const kicadDiode = (lib: string) => /^(LED_SMD|LED_THT|Diode_SMD|Diode_THT):/.test(lib) || (!/^(LEDs|Diodes_SMD|Diodes_THT|LED|Diode|Diodes|Device|discret)$/i.test(lib.split(':')[0]) && /^(LED_(0402|0603|0805|1206|1210|D\d)|D_(SOD|SMA|SMB|SMC|MiniMELF|DO-?\d))/i.test(lib.split(':').pop() ?? ''));
  for (const p of b.parts.filter((x) => /^(D|LED|DS)\d/i.test(x.ref) && kicadDiode(x.lib) && x.pads.length === 2)) {
    const q1 = p.pads.find((q) => q.num === '1'), q2 = p.pads.find((q) => q.num === '2');
    if (!q1 || !q2 || !live(q1.net) || !live(q2.net) || q1.net === q2.net) continue;
    if (!pinNames(q1).some((x) => /^(A|ANODE)$/.test(x)) || !pinNames(q2).some((x) => /^(K|C|CATHODE)$/.test(x))) continue;
    flipped.add(p);
    const led = /LED/i.test(p.lib.split(':').pop() ?? '') || /LED/i.test(p.value);
    out.push({ rule: 'wiring', severity: 'fail', title: `${p.ref}: ${led ? 'LED' : 'diode'} reversed (anode on the footprint's cathode pad)`, detail: `${p.ref} (${p.value}) uses ${p.lib.split(':').pop()}, a KiCad footprint whose pad 1 is the cathode, the end the marking shows. Its symbol puts the anode (A) on pad 1 and the cathode on pad 2, so the part is assembled the wrong way round: ${led ? 'the LED never lights' : 'the diode conducts the wrong way'}. Use a symbol with K on pin 1 (KiCad's own LED and diode symbols), or swap the pin numbers.`, nets: [q1.net, q2.net], at: q1.at });
  }
  const leds = b.parts.filter((p) => isLed(p) && !flipped.has(p)).map((p) => ({ p, e: ends(p) })).filter((x) => x.e) as { p: Part; e: { a: Pad; k: Pad } }[];
  const alone = (n: string, keep: Part[]) => b.parts.filter((p) => !keep.includes(p) && p.pads.some((q) => q.net === n));
  for (const { p, e } of leds) {
    if (leds.some((x) => x.p !== p && x.e.a.net === e.k.net && x.e.k.net === e.a.net)) continue;
    const A = e.a.net, K = e.k.net;
    // The rail the cathode side reaches: on it, or through a resistor alone on the node.
    let kRail: number | null = gnd(K) ? null : volts(K), via = '';
    if (kRail === null && !gnd(K)) {
      const on = alone(K, [p]);
      if (on.length === 1 && /^R\d/.test(on[0].ref)) { const o = on[0].pads.find((q) => q.net && q.net !== K)?.net ?? ''; if (!gnd(o) && volts(o) !== null) { kRail = volts(o); via = ` through ${on[0].ref}`; } }
    }
    const aGround = gnd(A) || (() => { const on = alone(A, [p]); return on.length === 1 && /^R\d/.test(on[0].ref) && on[0].pads.some((q) => q.net !== A && gnd(q.net)); })();
    const aLevel = gnd(A) || aGround ? 0 : volts(A);
    const aHigher = aLevel !== null && kRail !== null && aLevel > kRail + 1.5;
    let why = '';
    // On a negative rail the same holds the other way: the anode cannot reach below a grounded cathode.
    let aRail: number | null = gnd(A) ? null : volts(A);
    if (aRail === null && !gnd(A)) { const on = alone(A, [p]); if (on.length === 1 && /^R\d/.test(on[0].ref)) { const o = on[0].pads.find((q) => q.net && q.net !== A)?.net ?? ''; if (!gnd(o)) aRail = volts(o); } }
    if (gnd(A) && !(kRail !== null && kRail < 0)) why = `its anode is on ${base(A)}`;
    else if (aRail !== null && aRail < 0 && (gnd(K) || (kRail !== null && kRail >= 0))) why = `its anode goes to ${aRail} V while its cathode sits ${gnd(K) ? 'on ground' : `at ${kRail} V`}`;
    else if (kRail !== null && kRail > 0 && !aHigher && (aGround || volts(A) === null)) why = `its cathode goes to ${kRail} V${via ? ` (${base(on1(b, K, p))})` : ''}${via} while its anode ${aGround ? 'goes to ground' : `is on ${base(A)}, which sits no higher`}`;
    // Against its neighbours: LEDs sharing a node (a switched ground, a common anode) all meet it the same
    // way, so the one that meets it with the other pin is reversed.
    if (!why) for (const [mine, theirs] of [[A, 'a'], [K, 'k']] as const) {
      const sib = leds.filter((x) => x.p !== p && (x.e.a.net === mine || x.e.k.net === mine));
      const same = sib.filter((x) => (theirs === 'a' ? x.e.a.net : x.e.k.net) === mine), opp = sib.filter((x) => (theirs === 'a' ? x.e.k.net : x.e.a.net) === mine);
      if (gnd(mine) || opp.length < 2 || same.length) continue;
      why = `the ${opp.length} other LEDs on ${base(mine)} (${opp.slice(0, 3).map((x) => x.p.ref).join(', ')}) have their ${theirs === 'a' ? 'cathode' : 'anode'} on it, and ${p.ref} its ${theirs === 'a' ? 'anode' : 'cathode'}`;
    }
    if (!why) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${p.ref}: LED reversed`, detail: `${p.ref} (${p.value}) conducts from anode to cathode, but ${why}: it is the wrong way round and never lights. Swap its anode and cathode (in the symbol, or the footprint's pad 1 if the symbol is right).`, nets: [A, K], at: e.a.at });
  }
  // In a string, LEDs meet anode to cathode: two anodes (or two cathodes) alone on a node block the string.
  // An LED in two such meetings is the reversed one; a single meeting names both.
  const told = new Set(out.map((f) => f.title.split(':')[0]));
  const meets: { x: typeof leds[number]; y: typeof leds[number]; net: string; how: string }[] = [];
  for (const x of leds) for (const y of leds) {
    if (x.p.ref >= y.p.ref) continue;
    for (const [n, how] of [[x.e.a.net, 'anode to anode'], [x.e.k.net, 'cathode to cathode']] as const) {
      if (n !== (how === 'anode to anode' ? y.e.a.net : y.e.k.net) || gnd(n) || volts(n) !== null) continue;
      const on = alone(n, []);
      if (on.length === 2 && on.includes(x.p) && on.includes(y.p)) meets.push({ x, y, net: n, how });
    }
  }
  const twice = (r: string) => meets.filter((m) => m.x.p.ref === r || m.y.p.ref === r).length >= 2;
  for (const m of meets) {
    const bad = twice(m.x.p.ref) ? m.x : twice(m.y.p.ref) ? m.y : null;
    if (bad && told.has(bad.p.ref)) continue;
    if (bad) {
      told.add(bad.p.ref);
      out.push({ rule: 'wiring', severity: 'fail', title: `${bad.p.ref}: LED reversed`, detail: `${bad.p.ref} (${bad.p.value}) sits in a string of LEDs, meeting its neighbours ${meets.filter((z) => z.x === bad || z.y === bad).map((z) => `${(z.x === bad ? z.y : z.x).p.ref} ${z.how}`).join(' and ')}: in a string each LED's cathode meets the next one's anode, so ${bad.p.ref} is the wrong way round and the whole string stays dark. Swap its anode and cathode.`, nets: [bad.e.a.net, bad.e.k.net], at: bad.e.a.at });
    } else if (!told.has(m.x.p.ref) && !told.has(m.y.p.ref)) {
      out.push({ rule: 'wiring', severity: 'fail', title: `${m.x.p.ref}, ${m.y.p.ref}: LEDs back to back`, detail: `${m.x.p.ref} and ${m.y.p.ref} meet ${m.how} on ${base(m.net)}, with nothing else on that node: no current can flow through the pair. One of them is the wrong way round.`, nets: [m.net], at: m.x.e.a.at });
    }
  }
  return out;
}
const on1 = (b: Board, n: string, skip: Part) => { const r = b.parts.find((p) => p !== skip && p.pads.some((q) => q.net === n)); return r?.pads.find((q) => q.net && q.net !== n)?.net ?? n; };

/**
 * A diode that feeds a device port's VBUS from the board: its cathode on the VBUS of a USB-C receptacle with
 * Rd (5.1 kΩ to ground on CC: a sink) or a micro-B, mini-B or B receptacle, its anode on another rail. A
 * device must never drive VBUS: this one back-feeds the host or charger, and the board is not fed from the
 * port. Usually the diode of a power OR (VBUS into +5V) placed the wrong way round.
 */
function vbusBackfeed(b: Board): Finding[] {
  const out: Finding[] = [];
  const two = (p: Part) => new Set(p.pads.map((q) => q.net).filter(live)).size === 2;
  const res = b.parts.filter((p) => /^R\d/.test(p.ref) && two(p));
  const toGnd = (n: string, lo: number, hi: number) => res.some((r) => r.pads.some((q) => q.net === n) && r.pads.some((q) => GND.test(base(q.net))) && (ohms(r.value) ?? 0) >= lo && (ohms(r.value) ?? 0) <= hi);
  const device = (j: Part) => {
    const id = ident(j);
    if (/MICRO|MINI|USB_B|USB-B|TYPE.?B|USB_?B_/i.test(id) && !/USB_?A|TYPE.?A/i.test(id)) return true;
    const cc = j.pads.filter((q) => /^CC\d?$/.test(pinNames(q)[0] ?? '') && live(q.net));
    return /USB.?C|TYPE.?C|USB_C/i.test(id) && cc.length > 0 && cc.every((q) => toGnd(q.net, 4.5e3, 5.7e3));
  };
  const ports = new Map<string, Part>();
  for (const j of b.parts.filter((p) => CONNECTOR(p) && /USB/i.test(ident(p)) && device(p))) for (const q of j.pads) if (live(q.net) && pinNames(q).includes('VBUS')) ports.set(q.net, j);
  for (const d of b.parts.filter((p) => /^D\d/.test(p.ref) && p.pads.length === 2 && two(p) && !/LED|TVS|ESD|ZENER|BZ[TVX]|SMAJ|SMBJ|SMF|PESD|USBLC/i.test(ident(p)) && !/^\s*(DNI|DNP|DNF|NC|NF|NOPOP|NO.?POP|NOT.?FITTED)\b/i.test(p.value))) {
    const k = d.pads.find((q) => pinNames(q).some((t) => /^(K|C|CATHODE)$/.test(t))) ?? (d.pads.every((q) => !q.fn || /^\d+$/.test(q.fn)) && /^Diode_(SMD|THT):/i.test(d.lib) ? d.pads.find((q) => q.num === '1') : undefined);
    const a = d.pads.find((q) => q !== k);
    if (!k || !a || !ports.has(k.net) || GND.test(base(a.net)) || ports.has(a.net)) continue;
    const j = ports.get(k.net)!;
    out.push({ rule: 'wiring', severity: 'fail', title: `${d.ref}: feeds ${j.ref}'s VBUS from ${base(a.net)}`, detail: `${d.ref} (${d.value}) has its cathode on ${base(k.net)}, the VBUS of ${j.ref}, a device port (${/USB.?C|TYPE.?C/i.test(ident(j)) ? 'its CC pins pulled down by 5.1 kΩ: a sink' : 'a micro-B, mini-B or B receptacle'}), and its anode on ${base(a.net)}. It conducts from the board into the port: the board back-feeds the host or charger, and nothing comes in from the cable. A device must never drive VBUS; this looks like the diode of a power OR the wrong way round. Turn it so its anode is on ${base(k.net)}.`, nets: [k.net, a.net], at: k.at });
  }
  return out;
}

/**
 * A USB port joined to nothing: its D+ and D− reach no chip (through series resistors, ferrites or 0 Ω
 * links; test points do not count), while a chip's own USB pins on the board reach no connector or other
 * chip. A pass-through ESD part or common-mode choke left out, or a line not drawn in the schematic: the
 * port is dead. A port wired for power only, with no stray chip USB pins on the board, is left alone.
 */
function usbOpen(b: Board): Finding[] {
  const out: Finding[] = [];
  const TP = (p: Part) => /^(TP|T)\d/i.test(p.ref) || /TestPoint|Test_?Pad|TEST.?PAD/i.test(ident(p));
  const DATA = (t: string) => /^D[AB12]?[+\-PMN]$|^DP\d?$|^DM\d?$/.test(t.replace(/[_{}]/g, '').replace(/[AB]\d+$/, ''));
  const others = (nets: Set<string>, not: Part) => b.parts.filter((p) => p !== not && !TP(p) && p.pads.some((q) => nets.has(q.net)) && !(p.pads.length <= 2 && /^(R|C|L|FB|D)\d/i.test(p.ref)));
  // Named for USB, or plainly D+/D−: an ADC's differential input (ADC0_DP0) is not a USB line.
  const USBPIN = (t: string) => (/USB/.test(t) && (PLUS.test(t) || MINUS.test(t) || /^USB\d*_?[PN]$/.test(t))) || /^(D\+|D-|DP|DM|DN)$/.test(t);
  const USBNET = /USB[A-Z0-9]*_?(D[+-]|DP|DM|DN|D_[PNM]|DATA[+-]|DATA_[PN]|[PN])\d?$|^\/?(.*\/)?(D[+-]|DATA[+-])$/i;
  // Without pin names (KiCad 5), USB A, B, mini-B and micro-B all put D− on pad 2 and D+ on pad 3.
  const dataOf = (j: Part) => {
    const named = [...new Set(j.pads.filter((q) => live(q.net) && pinNames(q).some(DATA)).map((q) => q.net))];
    if (named.length || j.pads.some((q) => q.fn)) return named;
    return [...new Set(j.pads.filter((q) => (q.num === '2' || q.num === '3') && live(q.net) && !GND.test(base(q.net)) && !isPower(base(q.net)) && !/VBUS|VCC|VUSB/i.test(base(q.net))).map((q) => q.net))];
  };
  const dead = b.parts.filter((j) => CONNECTOR(j) && !TP(j) && /USB/i.test(ident(j)) && !/PLUG|HEADER|PinHeader/i.test(ident(j))).filter((j) => {
    const data = dataOf(j);
    return data.length >= 2 && others(new Set(data.flatMap((n) => [...viaSeries(b, n, 100)])), j).length === 0;
  });
  if (!dead.length) return out;
  const stray: { p: Part; q: Pad }[] = [];
  for (const p of b.parts.filter((x) => x.pads.length >= 8 && !CONNECTOR(x) && !TP(x) && !ESD.test(ident(x)))) for (const q of p.pads.filter((x) => live(x.net) && (pinNames(x).some(USBPIN) || USBNET.test(base(x.net))))) {
    if (GND.test(base(q.net)) || isPower(base(q.net)) || /VBUS|ID$/i.test(base(q.net))) continue;
    if (others(viaSeries(b, q.net, 100), p).length === 0) stray.push({ p, q });
  }
  if (stray.length < 2) return out;
  const u = stray[0].p, nets = [...new Set(stray.filter((x) => x.p === u).map((x) => x.q.net))];
  if (nets.length < 2) return out;
  for (const j of dead.slice(0, 1)) {
    const data = dataOf(j);
    out.push({ rule: 'wiring', severity: 'fail', title: `${j.ref}: USB data lines not joined to ${u.ref}`, detail: `${j.ref}'s D+ and D− (${data.map(base).join(', ')}) reach no chip, and ${u.ref} (${u.value})'s USB lines (${nets.map(base).join(', ')}) reach no connector: nothing joins them. A pass-through ESD array or common-mode choke left out of the schematic, or a missing wire, and the port is dead. Join each line to its partner (through the ESD part or choke, if one belongs between).`, nets: [...data, ...nets], at: j.at });
  }
  return out;
}

/**
 * A USB connector's shell left on no net. The shield tabs (the pads repeated around the body, or named SHIELD)
 * carry the ESD of a touch or a plug-in; floating, it finds its way into the data lines and the chip. A footprint
 * whose symbol has no shield pin, or one left unconnected, leaves them on no net, which DRC passes.
 */
function usbShield(b: Board): Finding[] {
  const bad: Part[] = [];
  for (const j of b.parts.filter((x) => CONNECTOR(x) && /USB/i.test(ident(x)) && !/PLUG|HEADER|Pin_?Header|PinSocket/i.test(ident(x)))) {
    const wired = j.pads.filter((q) => live(q.net));
    if (wired.length < 3 || !wired.some((q) => GND.test(base(q.net)))) continue;
    const count = new Map<string, number>();
    for (const q of j.pads) if (q.num) count.set(q.num, (count.get(q.num) ?? 0) + 1);
    // Shield tabs: named so, or a pad number repeated around the body (6 on a micro-B, S1 on a USB-C).
    const shield = j.pads.filter((q) => q.num && (/SHIELD|SHELL|^SH\d*$/i.test(q.fn ?? '') || (!(q.fn ?? '').trim() && ((count.get(q.num) ?? 0) >= 2 || /^(S|SH|MP|M)\d*$/i.test(q.num)))));
    if (shield.length < 2 || shield.some((q) => live(q.net))) continue;
    bad.push(j);
  }
  if (!bad.length) return [];
  const who = bad.map((j) => j.ref).join(', ');
  return [{ rule: 'wiring', severity: 'warn', title: `${who}: USB connector shell not connected`, detail: `The shield tabs of ${who} (${bad[0].value}) are on no net: the symbol has no shield pin, or it was left unconnected, so DRC passes them. A floating shell takes the discharge of a touch or a plug-in with nowhere to go but the data lines. Connect the shield to ground, directly or through a resistor and capacitor (1 MΩ with 4.7 nF is common) or a ferrite.`, nets: [], at: bad[0].at }];
}

/**
 * Debug and bus lines on the wrong pin of a microcontroller whose pins have fixed jobs: SWDIO and SWCLK
 * (by pin name, or an STM32's PA13/PA14), and on an STM32 or RP2040 the I2C and SPI pins the peripheral
 * can only use (STM32: PB6/PB8 SCL, PB7/PB9 SDA, PA7/PB5/PB15 MOSI...; RP2040: SDA on GPIO 0, 2, 4...,
 * MISO on GPIO 0, 4, 8...). A net named for the other line of the pair on it is a swap.
 */
const STM32_AF: Record<string, string> = {
  PA13: 'SWDIO', PA14: 'SWCLK', PB6: 'SCL', PB8: 'SCL', PB10: 'SCL', PB7: 'SDA', PB9: 'SDA', PB11: 'SDA',
  PA7: 'MOSI', PB5: 'MOSI', PB15: 'MOSI', PC3: 'MOSI', PC12: 'MOSI', PA6: 'MISO', PB4: 'MISO', PB14: 'MISO', PC2: 'MISO', PC11: 'MISO',
};
const RP2040_GPIO = [2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 27, 28, 29, 30, 31, 32, 34, 35, 36, 37, 38, 39, 40, 41];
const PAIR: Record<string, string> = { SWDIO: 'SWCLK', SWCLK: 'SWDIO', SDA: 'SCL', SCL: 'SDA', MOSI: 'MISO', MISO: 'MOSI' };
function netRole(n: string): string | null {
  const t = base(n).toUpperCase();
  const r = [
    /SWCLK|SWDCLK|SWD_?CLK|SWCK|(^|[^A-Z])J?TCK([^A-Z]|$)/.test(t) && 'SWCLK',
    /SWDIO|SWD_?IO|SWIO|(^|[^A-Z])SWD\d?$|(^|[^A-Z])J?TMS([^A-Z]|$)/.test(t) && 'SWDIO',
    /(^|[^A-Z])SDA(\d|[^A-Z]|$)/.test(t) && 'SDA', /(^|[^A-Z])SCL(\d|[^A-Z]|$)/.test(t) && 'SCL',
    /MOSI|COPI/.test(t) && 'MOSI', /MISO|CIPO/.test(t) && 'MISO',
  ].filter((x): x is string => !!x);
  return r.length === 1 ? r[0] : null;
}
function pinRoles(p: Part, q: Pad): [string, string] | null {
  const ns = pinNames(q);
  const named = ns.flatMap((t) => [/^(SWCLK|SWDCLK|SWCLK_TCK|J?TCK)(_[A-Z]*\d+)?$|SWCLK/.test(t) && 'SWCLK', /^(SWDIO|SWD|SWDIO_TMS|J?TMS)(_[A-Z]*\d+)?$|SWDIO/.test(t) && 'SWDIO'].filter((x): x is string => !!x));
  if (new Set(named).size === 1) return [named[0], ns.find((t) => /SW|TCK|TMS/.test(t))!];
  if (/STM32|GD32F|AT32F/i.test(p.value)) {
    const pin = ns.find((t) => /^P[A-K]\d+$/.test(t));
    if (pin && STM32_AF[pin]) return [STM32_AF[pin], pin];
  }
  // RP2040 (QFN-56, one package) on a KiCad 5 board without pin names: its SWD and GPIO pads by number.
  if (!ns.length && /^RP2040$/i.test(p.value) && p.pads.length >= 56 && p.pads.length <= 70 && !p.pads.some((x) => x.fn)) {
    if (q.num === '24') return ['SWCLK', 'SWCLK'];
    if (q.num === '25') return ['SWDIO', 'SWD'];
    const g = RP2040_GPIO.indexOf(+q.num);
    if (g >= 0) return [g % 2 === 0 ? 'SDA' : 'SCL', `GPIO${g}`];
  }
  if (/RP2040|RP235\d/i.test(p.value)) {
    const g = ns.map((t) => t.match(/^GPIO(\d+)$/)).find(Boolean);
    if (g) { const n = +g[1]; return [n % 2 === 0 ? 'SDA' : 'SCL', `GPIO${n}`]; }
  }
  return null;
}
function fixedPins(b: Board): Finding[] {
  const out: Finding[] = [];
  // USB lines on a microcontroller pin that has no USB: STM32 (PA12/PA11, or PB15/PB14 on chips with a second
  // USB), ESP32-S2/S3 (GPIO20/19), ESP32-C3 (GPIO19/18), or any chip whose own USB_DP/USB_DM pins are left open.
  const usbRole = (n0: string) => { const n = base(n0).replace(/\)$/, ''); return /USB|^D[+-]$|_D[+-]$/i.test(n) ? (/(D\+|DP|D_P|USB_?P)\d?$/i.test(n) ? '+' : /(D-|DM|DN|D_N|D_M|USB_?N)\d?$/i.test(n) ? '-' : null) : null; };
  for (const p of b.parts.filter((x) => chipLike(x) && x.pads.length >= 16)) {
    const own = p.pads.filter((q) => pinNames(q).some((t) => /^USB_?D[PM]$|^USB_?D[+-]$/.test(t)));
    let ok: ((q: Pad, r: string) => boolean) | null = null;
    if (own.length >= 2) ok = (q, r) => pinNames(q).some((t) => (r === '+' ? /^USB_?D[P+]$/ : /^USB_?D[M-]$/).test(t));
    // Small STM32s (F042, F070, G0 in 20 and 28 pins) can map PA11/PA12 onto the PA9/PA10 pins: "PA10[PA12]".
    else if (/STM32[FGLHUC]/i.test(p.value)) ok = (q, r) => pinNames(q).some((t) => (r === '+' ? ['PA12', 'PB15'] : ['PA11', 'PB14']).some((x) => new RegExp(`(^|[^A-Z0-9])${x}(?!\\d)`).test(t)));
    else if (/ESP32-S[23]/i.test(p.value)) ok = (q, r) => pinNames(q).some((t) => t === (r === '+' ? 'GPIO20' : 'GPIO19') || t === (r === '+' ? 'IO20' : 'IO19'));
    else if (/ESP32-C3/i.test(p.value)) ok = (q, r) => pinNames(q).some((t) => t === (r === '+' ? 'GPIO19' : 'GPIO18') || t === (r === '+' ? 'IO19' : 'IO18'));
    if (!ok || !p.pads.some((q) => q.fn)) continue;
    for (const q of p.pads.filter((x) => live(x.net))) {
      const r = usbRole(q.net);
      if (!r || ok(q, r) || own.includes(q)) continue;
      const swapped = ok(q, r === '+' ? '-' : '+');
      out.push({ rule: 'wiring', severity: 'fail', title: `${p.ref} ${pinNames(q)[0]} on ${base(q.net)}${swapped ? `: it is USB D${r === '+' ? '−' : '+'}` : ''}`, detail: `${base(q.net)} lands on ${p.ref}'s ${pinNames(q)[0]}, which ${swapped ? `is its USB D${r === '+' ? '−' : '+'}: D+ and D− are swapped at the chip, and the host sees nothing (or a low-speed device that fails). Swap the two lines` : 'has no USB'}${swapped ? '. ' : ': '}${p.value}'s USB D${r} is ${/STM32/i.test(p.value) ? (r === '+' ? 'PA12 (PB15 on a second USB)' : 'PA11 (PB14 on a second USB)') : /ESP32-S/i.test(p.value) ? (r === '+' ? 'GPIO20' : 'GPIO19') : /ESP32-C3/i.test(p.value) ? (r === '+' ? 'GPIO19' : 'GPIO18') : `its USB_D${r === '+' ? 'P' : 'M'} pin`}.${swapped ? '' : ' The USB peripheral cannot be moved to another pin, so the port never works. Move the line to the USB pin.'}`, nets: [q.net], at: q.at });
    }
  }
  // A classic ESP32's GPIO34 to 39 (SENSOR_VP, SENSOR_VN) are inputs only: no output driver, no pull-ups. A net
  // that something must drive from there (an LED, a TX, a clock, a chip select, a relay) cannot work.
  for (const p of b.parts.filter((x) => /ESP32-WROOM-32|ESP32-WROVER|ESP32-D0WD|ESP32-SOLO|ESP32-PICO|ESP32-DEVKIT|NODEMCU-32/i.test(ident(x)) && !/ESP32-(S|C|H)\d/i.test(x.value))) {
    for (const q of p.pads.filter((x) => live(x.net) && pinNames(x).some((t) => /^(GPIO|IO)3[4-9]$|^SENSOR_V[PN]$|^SV[PN]$/.test(t)))) {
      const n = base(q.net);
      const drives = /(^|[_/-])(TXD?\d?|LED\w*|SCL|SDA|MOSI|SCK|SCLK|LRCLK|BCLK|WS|DOUT|CS|NSS|RELAY\w*|PWM\w*|BUZZ\w*|MOTOR\w*|DE|RE|EN)(\d|_|$)/i.test(n) && !/RX|IN$|SENS|ADC|BTN|BUTTON|IRQ|INT/i.test(n);
      const led = b.parts.some((x) => /^(D|LED)\d/.test(x.ref) && /LED/i.test(ident(x)) && x.pads.some((y) => y.net === q.net));
      if (!drives && !led) continue;
      out.push({ rule: 'mcu', severity: 'fail', title: `${p.ref} ${pinNames(q)[0]} on ${n}`, detail: `${p.ref}'s ${pinNames(q)[0]} is one of the ESP32's input-only pins (GPIO34 to 39): it has no output driver and no internal pull-up or pull-down. ${n} has to be driven ${led ? '(it lights an LED)' : '(by its name, an output)'}, so it never will be. Move it to an output-capable GPIO; use 34 to 39 for buttons, sensors and ADC inputs.`, nets: [q.net], at: q.at });
    }
  }
  for (const p of b.parts.filter((x) => chipLike(x))) {
    const bad: { q: Pad; role: string; pin: string; net: string }[] = [];
    for (const q of p.pads.filter((x) => live(x.net))) {
      const nr = netRole(q.net), pr = pinRoles(p, q);
      if (!nr || !pr) continue;
      if (PAIR[pr[0]] === nr) bad.push({ q, role: nr, pin: pr[1], net: q.net });
    }
    if (!bad.length) continue;
    const both = bad.length >= 2 && new Set(bad.map((x) => x.role)).size === 2;
    const rp = /RP2040|RP235\d/i.test(p.value);
    for (const x of bad.slice(0, 2)) out.push({ rule: 'wiring', severity: both && !(rp && /^GPIO/.test(x.pin)) ? 'fail' : 'warn', title: `${p.ref} ${x.pin} on ${base(x.net)}`, detail: `${p.ref} (${p.value}) has ${x.pin} on ${base(x.net)}, a net named for ${x.role}, but ${x.pin} is ${p.value}'s ${PAIR[x.role]} pin${rp && /^GPIO/.test(x.pin) ? ' for its I2C blocks (SDA on even GPIOs, SCL on odd); only PIO could drive it this way round' : ''}. ${both ? 'The pair is crossed at this chip: swap the two lines.' : 'Either the wire goes to the wrong pin or the net is misnamed; check against the datasheet.'}`, nets: [x.net], at: x.q.at });
  }
  return out;
}

/**
 * A reset or enable pin held off for good: an active-low reset (NRST, ~RESET, RESET_N, MCLR) or an enable
 * (EN, CHIP_PU, RUN) whose only resistor goes to ground, with no pull-up and nothing else (another chip, a
 * transistor, a switch to a rail) that could pull it the other way. A pull-up drawn to GND instead of the
 * rail: the chip never leaves reset, the regulator never starts.
 */
function heldOff(b: Board): Finding[] {
  const out: Finding[] = [];
  const RESET = /^(~\{?|N|X|\/)(RST|RESET|RES|MCLR|SRST)\}?$|^(RST|RESET|MCLR)(_?N|#|_B)$|^MCLR$/;
  const ENABLE = /^(EN|CHIP_PU|CHIP_EN|RUN|ENABLE|PWR_?EN|EN_?\d)$/;
  const said = new Set<string>();
  const isR = (p: Part) => /^R\d/.test(p.ref) && p.pads.filter((q) => live(q.net)).length === 2;
  for (const u of b.parts.filter((p) => chipLike(p) && p.pads.length >= 4)) {
    for (const q of u.pads.filter((x) => live(x.net) && !GND.test(base(x.net)) && !isPower(base(x.net)) && (railVolts(x.net) ?? 0) <= 0)) {
      const fn = (q.fn ?? '').toUpperCase().replace(/_\d+$/, '');
      const kind = RESET.test(fn) ? 'reset' : ENABLE.test(fn) ? 'enable' : null;
      if (!kind || said.has(q.net)) continue;
      const others = b.parts.filter((p) => p !== u && p.pads.some((x) => x.net === q.net));
      const down = others.filter((p) => isR(p) && p.pads.some((x) => GND.test(base(x.net))) && (ohms(p.value) ?? 0) >= 100);
      if (!down.length) continue;
      // Anything that could pull it high: a resistor anywhere else, another chip, a transistor or diode, a
      // switch or jumper not to ground, a supply output, or another pin of the same chip (a PG output).
      const pullsUp = others.some((p) => (isR(p) && !down.includes(p)) || chipLike(p) || /^(Q|T|D|U|IC|K|RN)\d/i.test(p.ref) || (/^(SW|S|JP|BTN|K)\d/i.test(p.ref) && p.pads.some((x) => live(x.net) && x.net !== q.net && !GND.test(base(x.net)))))
        || u.pads.some((x) => x !== q && x.net === q.net && (x.fn ?? '').replace(/_\d+$/, '') !== (q.fn ?? '').replace(/_\d+$/, '')) || b.parts.some((p) => p.pads.some((x) => x.net === q.net && x.type === 'power_out'));
      if (pullsUp) continue;
      said.add(q.net);
      const conn = others.find((p) => CONNECTOR(p) && !/^TP\d/i.test(p.ref) && !/TestPoint/i.test(p.lib));
      const pin = (q.fn ?? '').replace(/[~{}]/g, '');
      const what = kind === 'reset' ? `${u.ref} stays in reset` : `${u.ref} stays disabled`;
      out.push({ rule: 'mcu', severity: conn ? 'info' : 'fail', title: `${u.ref} (${u.value}): ${pin} pulled to ground by ${down[0].ref}`, detail: `${u.ref}'s ${pin} pin (${base(q.net)}) has ${down[0].ref} (${down[0].value}) to ground and nothing that pulls it up${conn ? `, unless something on ${conn.ref} drives it` : ''}. ${kind === 'reset' ? `${pin} is active low: held low, ${what} and never runs.` : `Held low, ${what}: it never starts.`} If ${down[0].ref} was meant as the pull-up, its other end belongs on the supply, not ground.`, nets: [q.net], at: q.at });
    }
  }
  return out;
}

/**
 * Shorts drawn into the schematic: a capacitor, resistor or inductor with both ends on one net (it does
 * nothing: a decoupling capacitor that decouples nothing, a feedback resistor shorted out); a chip's supply pin
 * on ground while its other pins of that name are on a rail (the rail is shorted to ground through the chip's
 * own bond wires); a USB connector's VBUS on a 3.3 V rail; a one-way TVS diode on a supply put in backwards.
 */
function shorts(b: Board): Finding[] {
  const out: Finding[] = [];
  const swapped = new Set<string>();
  for (const p of b.parts.filter((x) => /^(C|R|L|FB)\d/.test(x.ref) && x.pads.length <= 4 && x.pads.filter((q) => q.net).length === 2)) {
    const [a, z] = p.pads.filter((q) => q.net).map((q) => q.net);
    if (!live(a) || a !== z || GND.test(base(a)) || /^\s*(DNP|DNF|DNI|NC|NOPOP|N\.C\.)\b|[\s_(]DNP\b/i.test(p.value)) continue;
    const what = /^C/.test(p.ref) ? 'capacitor' : /^R/.test(p.ref) ? 'resistor' : 'inductor';
    out.push({ rule: 'wiring', severity: 'warn', title: `${p.ref} (${p.value}): both ends on ${base(a)}`, detail: `Both pads of ${p.ref}, a ${what}, are on ${base(a)}: it is shorted out and does nothing${what === 'capacitor' ? ' (a decoupling capacitor needs its other end on ground)' : what === 'resistor' ? ' (a divider or pull-up drawn to the wrong net: a feedback divider with its top resistor shorted puts the output on the feedback pin)' : ''}. Check where its other end was meant to go.`, nets: [a], at: p.at });
  }
  // A ground pin on a supply while the chip's other ground pins are on ground: the supply is shorted through the chip.
  for (const u of b.parts.filter((p) => chipLike(p))) {
    const gp = u.pads.filter((q) => live(q.net) && /^(GND|VSS|DGND|PGND|AGND|SGND|VSSA|GNDA|GNDD)\d*$/.test(pinNames(q)[0] ?? ''));
    const on = gp.filter((q) => GND.test(base(q.net))), bad = gp.filter((q) => !GND.test(base(q.net)) && ((railVolts(q.net) ?? 0) > 0 || rail(q.net)));
    if (!on.length || !bad.length) continue;
    out.push({ rule: 'mcu', severity: 'fail', title: `${u.ref} (${u.value}): a ${pinNames(bad[0])[0]} pin on ${base(bad[0].net)}`, detail: `${u.ref}'s ${pinNames(bad[0])[0]} pin (pad ${bad[0].num}) is on ${base(bad[0].net)} while its other ground pins are on ${base(on[0].net)}. Ground pins are joined inside the chip, so this shorts ${base(bad[0].net)} to ground through it at power-up. Put it on ground.`, nets: [bad[0].net, on[0].net], at: bad[0].at });
  }
  const SUPPLY = /^(VDD|VCC|DVDD|AVDD|IOVDD|VDDIO|VDDA|VCCIO|VDD33|VDDQ|VCCINT|VCCAUX|VCCA|VDDD|VDDCORE|3V3)\d*$/;
  // Supply and ground swapped: every supply pin on ground and every ground pin on a supply (V_DD and V_SS wired the wrong way round).
  for (const u of b.parts.filter((p) => chipLike(p))) {
    const sp = u.pads.filter((q) => live(q.net) && SUPPLY.test(pinNames(q)[0] ?? ''));
    const gp = u.pads.filter((q) => live(q.net) && /^(GND|VSS|DGND|PGND|AGND|VSSA|GNDA)\d*$/.test(pinNames(q)[0] ?? ''));
    if (!sp.length || !gp.length || !sp.every((q) => GND.test(base(q.net))) || !gp.every((q) => !GND.test(base(q.net)) && ((railVolts(q.net) ?? 0) > 0 || rail(q.net)))) continue;
    swapped.add(u.ref);
    out.push({ rule: 'mcu', severity: 'fail', title: `${u.ref} (${u.value}): supply and ground swapped`, detail: `${u.ref}'s ${pinNames(sp[0])[0]} pin${sp.length > 1 ? 's are' : ' is'} on ${base(sp[0].net)} and its ${pinNames(gp[0])[0]} pin${gp.length > 1 ? 's are' : ' is'} on ${base(gp[0].net)}: the chip is powered backwards, which destroys it at power-up (its protection diodes short the supply). Swap the two nets.`, nets: [sp[0].net, gp[0].net], at: u.at });
  }
  for (const u of b.parts.filter((p) => chipLike(p) && !swapped.has(p.ref))) {
    const byName = new Map<string, Pad[]>();
    for (const q of u.pads.filter((x) => live(x.net))) { const n = pinNames(q)[0]; if (n && SUPPLY.test(n)) byName.set(n, [...(byName.get(n) ?? []), q]); }
    for (const [n, qs] of byName) {
      const g = qs.filter((q) => GND.test(base(q.net))), r = qs.filter((q) => !GND.test(base(q.net)));
      if (!g.length) continue;
      if (!r.length) {
        // Every pin of this supply on ground while the chip's other supplies are powered: that part of it is dead.
        const fed = [...byName].filter(([m, xs]) => m !== n && xs.some((q) => !GND.test(base(q.net)))).map(([m, xs]) => [m, xs.find((q) => !GND.test(base(q.net)))!] as const);
        if (fed.length) out.push({ rule: 'mcu', severity: 'warn', title: `${u.ref} (${u.value}): ${n} on ${base(g[0].net)}`, detail: `${u.ref}'s ${n} ${g.length > 1 ? 'pins are' : 'pin is'} on ${base(g[0].net)} while its ${fed[0][0]} is on ${base(fed[0][1].net)}. A supply pin on ground leaves that part of the chip (its analog side, one I/O bank, one side of an isolator) unpowered, and most chips do not start or draw current through their protection diodes like that. Unless its datasheet says ${n} may be grounded when unused, put it on its supply.`, nets: [g[0].net], at: g[0].at });
        continue;
      }
      out.push({ rule: 'mcu', severity: 'fail', title: `${u.ref} (${u.value}): a ${n} pin on ${base(g[0].net)}`, detail: `${u.ref} has ${g.length === 1 ? `one ${n} pin (pad ${g[0].num})` : `${g.length} ${n} pins`} on ${base(g[0].net)} while ${r.length === 1 ? 'another is' : `${r.length} others are`} on ${base(r[0].net)}. Pins of one name are joined inside the chip, so this shorts ${base(r[0].net)} to ground through it: the rail collapses or the chip burns at power-up. Put every ${n} pin on ${base(r[0].net)}.`, nets: [g[0].net, r[0].net], at: g[0].at });
    }
  }
  for (const j of b.parts.filter((p) => CONNECTOR(p) && /USB/i.test(ident(p)) && !/PLUG|HEADER|PinHeader/i.test(ident(p)))) {
    const dg = j.pads.find((x) => GND.test(base(x.net)) && /^D[+\-PMN]$/.test((pinNames(x)[0] ?? '').replace(/[_{}]/g, '').replace(/[AB]\d+$/, '')));
    if (dg) out.push({ rule: 'wiring', severity: 'fail', title: `${j.ref}: ${pinNames(dg)[0]} on ${base(dg.net)}`, detail: `${j.ref}'s ${pinNames(dg)[0]} data pin is on ${base(dg.net)}. A data line held at ground looks like a disconnected or broken device to the host (or a charger's short on D+ and D−), so it never enumerates. D+ and D− go to the chip's USB pins (through its ESD and series resistors), never to ground.`, nets: [dg.net], at: dg.at });
    const gs = j.pads.filter((x) => /^(GND|SHIELD|SH|S)\d*$/.test(pinNames(x)[0] ?? ''));
    const vb = j.pads.find((x) => live(x.net) && pinNames(x)[0] === 'VBUS');
    const gnds = gs.filter((x) => /^GND/.test(pinNames(x)[0] ?? ''));
    if (vb && gnds.length && !gnds.some((x) => live(x.net))) out.push({ rule: 'wiring', severity: 'fail', title: `${j.ref}: no ground pin connected`, detail: `${j.ref}'s VBUS is on ${base(vb.net)}, but none of its ground pins has a net${gs.some((x) => live(x.net)) ? ' (only the shield is joined, and the shield is not the return)' : ''}. Power and data then have no return through the cable: the board gets no power, or it finds ground through the data lines' protection diodes. Join every GND pin to ground.`, nets: [vb.net], at: vb.at });
  }
  for (const j of b.parts.filter((p) => CONNECTOR(p) && /USB/i.test(ident(p)))) {
    // A USB socket used as some other link (a split keyboard's 3.3 V and serial line): no CC pin wired, or data pins on non-USB nets.
    const cc = j.pads.filter((x) => /^CC\d?$/.test(pinNames(x)[0] ?? ''));
    if (cc.length && !cc.some((x) => live(x.net))) continue;
    const data = j.pads.filter((x) => live(x.net) && /^D[+\-PMN]$/.test((pinNames(x)[0] ?? '').replace(/[_{}]/g, '')));
    if (data.some((x) => !/USB|D[+\-PMN]\d?$|DATA/i.test(base(x.net)))) continue;
    const q = j.pads.find((x) => live(x.net) && pinNames(x).some((t) => /^VBUS$/.test(t)) && (railVolts(x.net) ?? 0) > 1 && (railVolts(x.net) ?? 0) < 4.5);
    if (q) out.push({ rule: 'wiring', severity: 'fail', title: `${j.ref}: VBUS on ${base(q.net)}`, detail: `${j.ref}'s VBUS pin is on ${base(q.net)}, a ${railVolts(q.net)} V rail. The cable brings 5 V there: it goes straight into every ${railVolts(q.net)} V part and back into the regulator, and kills them. VBUS belongs on the 5 V input that feeds the regulator.`, nets: [q.net], at: q.at });
  }
  // A push button with one side on a supply and the other on ground: pressing it shorts the supply.
  for (const sw of b.parts.filter((p) => /^(SW|S|BTN|K|KEY)\d/i.test(p.ref) && !/RELAY|SLIDE|SPDT|DPDT|TOGGLE|DIP|ROTARY|ENCODER/i.test(ident(p)))) {
    const ns = [...new Set(sw.pads.map((q) => q.net).filter(live))];
    if (ns.length !== 2) continue;
    const g = ns.find((n) => GND.test(base(n))), r = ns.find((n) => !GND.test(base(n)) && ((railVolts(n) ?? 0) > 0 || rail(n)));
    if (!g || !r) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${sw.ref}: a button between ${base(r)} and ${base(g)}`, detail: `${sw.ref} (${sw.value}) joins ${base(r)} straight to ${base(g)}: pressing it shorts the supply, which resets the board at best and burns a trace or the regulator at worst. A reset or boot button goes between the pin (with its pull-up to ${base(r)}) and ground.`, nets: [r, g], at: sw.at });
  }
  // An exposed pad (the chip's largest pad, or one named EP, PAD or GND) with no net while the chip's other
  // grounds are connected: it carries the heat, and on many chips (an RP2040, most QFN regulators) ground too.
  for (const u of b.parts.filter((p) => chipLike(p) && p.pads.length >= 6)) {
    const area = (q: Pad) => q.w * q.h;
    const big = [...u.pads].sort((x, y) => area(y) - area(x));
    const rest = Math.max(...big.slice(1).map(area));
    // Only a pad the symbol gives a pin: named as ground, or (EP, PAD) on a chip with no other ground pin. A pad
    // the symbol leaves out, or an EP its datasheet lets float (SPI flash), is not judged.
    const grounded = u.pads.some((q) => GND.test(base(q.net)));
    const ep = big.find((q) => area(q) > 3 * rest && !!q.fn && /^unconnected-/i.test(q.net) && q.type !== 'no_connect' && (/^(GND|VSS|PGND|AGND|DGND|GND_EP|VSS_EP)\d*$/i.test(pinNames(q)[0] ?? '') || (!grounded && /^(EP|EPAD|PAD|THERMAL|TAB|SLUG)\d*$/i.test(pinNames(q)[0] ?? ''))));
    if (!ep || big.filter((q) => area(q) > 3 * rest).some((q) => live(q.net))) continue;
    out.push({ rule: 'mcu', severity: 'warn', title: `${u.ref} (${u.value}): exposed pad not connected`, detail: `${u.ref}'s exposed pad (pad ${ep.num}) has no net ${grounded ? ' while its ground pins are on ground' : ', and the chip has no other ground pin'}. The pad under a QFN is its main path for heat and, on many parts, its ground (an RP2040 has no other): unsoldered to the ground plane it runs hot, and may not work at all. Put it on ground with vias into the plane, unless its datasheet says to leave it floating.`, nets: [], at: ep.at });
  }
  // A switching regulator whose SW pin reaches no inductor: the inductor left out or wired to the wrong net.
  for (const u of b.parts.filter((p) => chipLike(p) && p.pads.length >= 5 && p.pads.some((q) => /^(V?FB|VOS|BST|BS|BOOT|CB)$/.test((pinNames(q)[0] ?? '').replace(/[_{}]/g, ''))))) {
    const sw = u.pads.find((q) => live(q.net) && /^(SW|LX|PH)$/.test(pinNames(q)[0] ?? ''));
    if (!sw) continue;
    // The inductor by its ref (L), or any two-pad part there that is not a capacitor, resistor or diode (some libraries give inductors a U ref).
    const ind = b.parts.some((p) => p !== u && p.pads.some((q) => q.net === sw.net) && (/^L\d/.test(p.ref) || (p.pads.filter((q) => live(q.net)).length === 2 && !/^(C|R|D|TP|FB)\d/i.test(p.ref))));
    if (ind) continue;
    out.push({ rule: 'power', severity: 'fail', title: `${u.ref} (${u.value}): no inductor on ${pinNames(sw)[0]}`, detail: `${u.ref}'s switch pin (${base(sw.net)}) reaches no inductor. A buck or boost converter needs its inductor from SW to the output (or the input, for a boost): without it the output never comes up, and the switch may be destroyed by the open node. Add the inductor the datasheet asks for, or check where its pad went.`, nets: [sw.net], at: sw.at });
  }
  // A regulator's enable pin left floating: on no net, or on a net that reaches nothing else (a label that was
  // never wired). Most regulators' datasheets say not to leave EN open: it picks up noise and the output turns
  // on and off at random. Modules (a Pololu regulator) pull their EN up inside and are left out.
  {
    const count = new Map<string, number>();
    for (const p of b.parts) for (const q of p.pads) if (live(q.net)) count.set(q.net, (count.get(q.net) ?? 0) + 1);
    for (const u of b.parts.filter((p) => chipLike(p) && !/POLOLU|MODULE|BREAKOUT|BOARD/i.test(ident(p)) && p.pads.some((q) => /^(V?OUT\d?|SW\d?|LX\d?|VO)$/i.test((q.fn ?? '').trim())))) {
      const en = u.pads.find((q) => /^(EN|ENABLE|CE|SHDN|EN\d|ON)$/i.test((q.fn ?? '').trim().replace(/[~{}]/g, '')));
      if (!en || (live(en.net) && (count.get(en.net) ?? 0) > 1) || u.pads.filter((q) => live(q.net)).length < 3) continue;
      const name = (en.fn ?? '').trim().replace(/[~{}]/g, '');
      out.push({ rule: 'power', severity: 'warn', title: `${u.ref} (${u.value}): ${name} left floating`, detail: `${u.ref}'s enable pin (${name}, pad ${en.num}) ${live(en.net) ? `is on ${base(en.net)}, which reaches nothing else` : 'is on no net'}. Left open, an enable input picks up noise and the regulator turns on and off at random (only some have a pull-up or pull-down inside, and their datasheets still say not to float it). Tie it to the input supply for always on, or to the pin that controls it, with a pull-down if that pin starts as an input.`, nets: live(en.net) ? [en.net] : [], at: en.at });
    }
  }
  // A battery holder or battery connector with pins named + and −, put in backwards.
  for (const t of b.parts.filter((p) => (/^(BT|BAT|B)\d/i.test(p.ref) || /BATT|BATTERY|LIPO|LI-?ION|CELL|CR\d{4}|COIN/i.test(ident(p))) && p.pads.length <= 4 && p.pads.some((q) => /^\+$|^BAT\+$|^VBAT\+?$/.test((q.fn ?? '').trim())) && p.pads.some((q) => /^-$|^−$|^BAT-$/.test((q.fn ?? '').trim())))) {
    const plus = t.pads.find((q) => /^\+$|^BAT\+$|^VBAT\+?$/.test((q.fn ?? '').trim()))!, minus = t.pads.find((q) => /^-$|^−$|^BAT-$/.test((q.fn ?? '').trim()))!;
    if (!live(plus.net) || !live(minus.net) || !GND.test(base(plus.net)) || GND.test(base(minus.net))) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${t.ref}: + on ${base(plus.net)}, − on ${base(minus.net)}`, detail: `${t.ref} (${t.value})'s + terminal is on ${base(plus.net)} and its − on ${base(minus.net)}: the battery is in backwards. It drives ${base(minus.net)} below ground, straight through every chip's protection diodes and any charger, and can burn them (or the cell). Swap the two nets.`, nets: [plus.net, minus.net], at: t.at });
  }
  // A capacitor between two different supplies: a decoupling capacitor whose ground end went to another rail.
  for (const c of b.parts.filter((p) => /^C\d/.test(p.ref) && p.pads.filter((q) => live(q.net)).length === 2)) {
    const [a, z] = c.pads.filter((q) => live(q.net)).map((q) => q.net);
    const rv = (n: string) => railVolts(n) ?? (/VBUS/i.test(base(n)) && !/DET|SENS|SNS|MON|ADC|DIV/i.test(base(n)) ? 5 : null);
    const va = rv(a), vz = rv(z);
    if (a === z || va === null || vz === null || va <= 0 || vz <= 0 || va === vz || /DNP|DNF|NC$/i.test(c.value)) continue;
    out.push({ rule: 'wiring', severity: 'warn', title: `${c.ref} (${c.value}): between ${base(a)} and ${base(z)}`, detail: `${c.ref} sits between two supplies, ${base(a)} and ${base(z)}, not from a supply to ground. As decoupling it does nothing for either rail (it only couples one's noise onto the other), and at power-up it pulls the later rail up with the first. Its other end belongs on ground.`, nets: [a, z], at: c.at });
  }
  // A bootstrap diode reversed: a gate driver's or buck's BST/BOOT capacitor is charged from a supply through a
  // diode whose cathode is on the BST node. With the anode on BST and the cathode on the supply, the capacitor
  // never charges (and when the switch node rises, BST pulls the supply up through the diode).
  const BST = /(^|[_/])(BST|BOOT|BOOTSTRAP|CBOOT|HB|VB)([_-]?[A-Z]|[_-]?\d{1,2}|_[A-Z0-9]{2})?$/i;
  for (const d of b.parts.filter((p) => /^D\d/.test(p.ref) && !/LED/i.test(ident(p)) && p.pads.filter((q) => live(q.net)).length === 2 && !/SMAJ|SMBJ|SMCJ|SMF\d|P6KE|P4SMA|1SMA|SM6T|TVS/i.test(ident(p)))) {
    const byFn = (re: RegExp) => d.pads.find((q) => re.test((q.fn ?? '').toUpperCase()));
    const k = byFn(/^(K|C|CATHODE)$/) ?? (d.pads.some((q) => q.fn) ? undefined : d.pads.find((q) => q.num === '1'));
    const a = byFn(/^(A|ANODE)$/) ?? (d.pads.some((q) => q.fn) ? undefined : d.pads.find((q) => q.num === '2'));
    if (!k || !a || !live(k.net) || !live(a.net) || !BST.test(base(a.net)) || BST.test(base(k.net))) continue;
    if (!((railVolts(k.net) ?? 0) > 0 || rail(k.net))) continue;
    // The BST node must reach a chip, and a capacitor to the switch node (not to ground), as a bootstrap node does.
    const on = (p: Part) => p.pads.some((q) => q.net === a.net);
    if (!b.parts.some((p) => /^C[A-Z_]*\d/i.test(p.ref) && on(p) && p.pads.some((q) => live(q.net) && q.net !== a.net && !GND.test(base(q.net)) && !rail(q.net))) || !b.parts.some((p) => p !== d && chipLike(p) && on(p))) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${d.ref} (${d.value}): bootstrap diode reversed on ${base(a.net)}`, detail: `${d.ref} has its anode on ${base(a.net)}, a bootstrap node, and its cathode on ${base(k.net)}. A bootstrap diode charges the BST capacitor from the supply, so its cathode (the band) goes on the BST node and its anode on the supply. This way round the capacitor never charges, the high-side switch never fully turns on, and when the switch node rises the BST node drives ${base(k.net)} through the diode.`, nets: [a.net, k.net], at: d.at });
  }
  // A bootstrap capacitor between the supply and a half-bridge's switch node (PHASE_A, SW): the cap belongs between
  // the driver's BST/BOOT pin and the switch node. Tied to the supply, it never charges above it, so the high-side
  // gate never gets above its source; the high side never turns on fully (and the BST pins on the supply see it all).
  {
    const SWN = /(^|[_/])(PHASE|SW|LX|SH)[_-]?([A-C]|[UVW]|\d)?$/i;
    const bstCap = new Set(b.parts.filter((c) => /^C\d/.test(c.ref) && c.pads.some((q) => live(q.net) && BST.test(base(q.net)))).flatMap((c) => c.pads.map((q) => q.net)));
    const bad: Part[] = [];
    for (const c of b.parts.filter((p) => /^C\d/.test(p.ref) && p.pads.filter((q) => live(q.net)).length === 2)) {
      const [x, y] = c.pads.filter((q) => live(q.net)).map((q) => q.net);
      const sw = SWN.test(base(x)) ? x : SWN.test(base(y)) ? y : null, sup = sw === x ? y : x;
      const f = farads(c.value);
      if (!sw || sw === sup || bstCap.has(sw) || (f !== null && (f < 10e-9 || f > 2.2e-6)) || /DNP|DNF|NC$/i.test(c.value)) continue;
      if (!((railVolts(sup) ?? 0) > 3 && !GND.test(base(sup)))) continue;
      // The switch node must reach a chip (the driver or converter) and a switch: a transistor or an inductor.
      const chips = b.parts.filter((p) => chipLike(p) && p.pads.some((q) => q.net === sw));
      if (!chips.length || !(b.parts.some((p) => /^(Q|L)\d/i.test(p.ref) && p.pads.some((q) => q.net === sw)) || chips.some((p) => p.pads.some((q) => q.net === sup)))) continue;
      bad.push(c);
    }
    bad.sort((p, q) => p.ref.localeCompare(q.ref, undefined, { numeric: true }));
    if (bad.length) {
      const c = bad[0], sw = c.pads.map((q) => q.net).find((n) => SWN.test(base(n)))!, sup = c.pads.map((q) => q.net).find((n) => n !== sw)!;
      const who = bad.length === 1 ? `${c.ref} (${c.value})` : `${bad.map((p) => p.ref).slice(0, 3).join(', ')}${bad.length > 3 ? '…' : ''}`;
      out.push({ rule: 'wiring', severity: 'warn', title: `${who}: bootstrap capacitor from ${base(sup)} to ${base(sw)}`, detail: `${c.ref} runs from the supply ${base(sup)} to the switch node ${base(sw)}${bad.length > 1 ? ` (and ${bad.length - 1} more the same way)` : ''}. A bootstrap capacitor goes between the driver's BST/BOOT pin and the switch node, so it rides above the switch node and lifts the high-side gate above the supply. From the supply it never charges above it: the high-side switch never turns fully on. Connect it to the BST pin (and check that pin is not tied to the supply).`, nets: [sup, sw], at: c.at });
    }
  }
  const TVS = /SMAJ|SMBJ|SMCJ|SMF\d|P6KE|P4SMA|1SMA|SM6T|SD05|SD12|SD24|ESD5V|PESD5V0S1|ESD9|TVS/i;
  for (const d of b.parts.filter((p) => /^D\d/.test(p.ref) && p.pads.filter((q) => live(q.net)).length === 2 && TVS.test(ident(p)) && !/\dCA|CA$|BIDIR|_BI|-BI/i.test(p.value))) {
    const byFn = (re: RegExp) => d.pads.find((q) => re.test((q.fn ?? '').toUpperCase()));
    const k = byFn(/^(K|C|CATHODE)$/) ?? (d.pads.some((q) => q.fn) ? undefined : d.pads.find((q) => q.num === '1'));
    const a = byFn(/^(A|ANODE)$/) ?? (d.pads.some((q) => q.fn) ? undefined : d.pads.find((q) => q.num === '2'));
    // The anode on a supply, or on a net named as one (VBUS_PROT, VIN_RAW): not a negative rail.
    const pos = (n: string) => (railVolts(n) ?? 0) > 0 || rail(n) || (/(^|[_/])(VBUS|VIN|VCC|VDD|VBAT|VSYS|VMOT|VM|PWR|POWER)([_/]|$)/i.test(base(n)) && !/NEG|VEE|^-/i.test(base(n)) && (railVolts(n) ?? 0) >= 0);
    if (!k || !a || !GND.test(base(k.net)) || !pos(a.net)) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${d.ref} (${d.value}): reversed, cathode on ${base(k.net)}`, detail: `${d.ref} is a one-way TVS diode with its cathode on ${base(k.net)} and its anode on ${base(a.net)}. Backwards it conducts at 0.7 V like any diode: it shorts ${base(a.net)} to ground and burns, or holds the rail at 0.7 V. The cathode (the band) goes on the supply, the anode on ground.`, nets: [a.net, k.net], at: d.at });
  }
  return out;
}

/**
 * Transistors and relay diodes the wrong way round. An N-MOSFET with its drain on ground and source on the load
 * (its body diode conducts, and it never switches off); a P-MOSFET high-side switch whose gate pull-up goes to
 * the drain on the supply (source and drain swapped, the same); an NPN with its collector on ground; a transistor's
 * base driven straight from a chip pin with no resistor; a relay's flyback diode with its anode on the supply.
 */
const NMOS = /Q_NMOS|NMOS|N-?CH|PMV\d+(EN|UN|XN|ENE|UNE)|AO340[0-2]|SI230[02]|2N7002|BSS138|IRLML2502|IRLML6344|DMN\d|NTR4003|FDN337|IRLZ|AO440[0-6]|BSS123|NTK3134|IRF[0-9]|IRLB|SI2312/i;
const PMOS = /Q_PMOS|PMOS|P-?CH|PMV\d+(XP|UP|EP|XPE|UPE)|AO340[17]|SI230[15]|DMG2305|DMP\d|IRLML6401|IRLML2244|NTR1P|FDN340|BSS84|SI2343|AO4407|WPM\d/i;
const NPN = /Q_NPN|NPN|BC8[14][6-9]|BC5[45][6-9]|2N3904|MMBT3904|2N2222|MMBT2222|S8050|SS8050|BC817|BC337|MMBT4401|2N4401|PMBT3904|2SC\d/i;
// Transistors with their base resistors built in (bias-resistor or "digital" transistors: ROHM DTC, onsemi MUN/LMUN, Nexperia PDTC).
const DIGITAL = /DTC\d|DTA\d|[LM]?MUN\d|NSVMUN|PDTC|PDTA|DDTC|DDTA|RN[12]\d{3}|BCR\d|NSBC|EMH\d|UMH\d|PUMH|PEMH|PUMD|EMD\d|UMD\d|IMH\d|RT1N|RT1P|BRT\d/i;
function transistors(b: Board): Finding[] {
  const out: Finding[] = [];
  const pin = (p: Part, n: string) => p.pads.find((q) => live(q.net) && pinNames(q)[0] === n);
  const isR = (p: Part) => /^R\d/.test(p.ref) && p.pads.filter((q) => live(q.net)).length === 2;
  // A ground-like source: another ground (a reverse-polarity FET in the return), or a negative input. Not a switched
  // return such as LED_GND or MOTOR_GND, which is what a low-side switch's drain goes to.
  const groundish = (n: string) => GND.test(base(n)) || /^(P|A|D|S|E|CHASSIS_?|SYS_?)?GND(PWR|_?IN|_?RAW|_?BAT|_?ISO|\d)?$|^GND_?(P|PWR|IN|RAW|BAT)$|^VSS|BATT?_?-|BAT_?N(EG)?$|NEG|-$|^V-|^(V|VIN|BAT|BATT|PWR|POWER|IN|INPUT|SUPPLY|DC)\w*_N$/i.test(base(n));
  for (const q of b.parts.filter((p) => /^(Q|T|M)\d/i.test(p.ref))) {
    const id = ident(q), named = pin(q, 'G') && pin(q, 'D') && pin(q, 'S');
    // Without pin names, a SOT-23 MOSFET of a known part read by its JEDEC pad numbers.
    const j = named ? null : sot23Fet(q);
    const g = j?.g ?? pin(q, 'G'), d = j?.d ?? pin(q, 'D'), s = j?.s ?? pin(q, 'S');
    // A source on a battery's terminal is the reverse-polarity FET in the battery's return: drain to ground is right there.
    const onCell = (n: string) => b.parts.some((p) => /^(BT|BAT|B)\d/i.test(p.ref) && p.pads.some((x) => x.net === n));
    if (g && d && s && NMOS.test(id) && !PMOS.test(id) && GND.test(base(d.net)) && !groundish(s.net) && !onCell(s.net)) {
      out.push({ rule: 'wiring', severity: 'warn', title: `${q.ref} (${q.value}): drain on ${base(d.net)}, source on ${base(s.net)}`, detail: `${q.ref} is an N-channel MOSFET with its drain on ground and its source on ${base(s.net)}. As a low-side switch it is in backwards: its body diode (source to drain) conducts whenever ${base(s.net)} is above ground, so the load is always on, and the gate, driven against ground, does nothing. Source to ground, drain to the load. (In a reverse-polarity FET in the ground return, the source goes to the input's negative.)`, nets: [d.net, s.net], at: q.at });
    }
    if (g && d && s && PMOS.test(id) && ((railVolts(d.net) ?? 0) > 0 || rail(d.net)) && !((railVolts(s.net) ?? 0) > 0 || rail(s.net))) {
      const up = b.parts.find((r) => isR(r) && r.pads.some((x) => x.net === g.net) && r.pads.some((x) => x.net === d.net));
      if (up) out.push({ rule: 'wiring', severity: 'warn', title: `${q.ref} (${q.value}): source on ${base(s.net)}, drain on ${base(d.net)}`, detail: `${q.ref} is a P-channel MOSFET switching ${base(d.net)}, with its gate pulled up (${up.ref}) to the drain. A high-side switch has its source on the supply: this way round its body diode (drain to source) feeds ${base(s.net)} all the time, and the gate pull-up to the drain cannot turn it off. Swap source and drain.`, nets: [d.net, s.net], at: q.at });
    }
    const bb = pin(q, 'B'), e = pin(q, 'E'), c = pin(q, 'C');
    if (bb && e && c && NPN.test(id) && !/PNP/i.test(id) && GND.test(base(c.net)) && !GND.test(base(e.net))) {
      out.push({ rule: 'wiring', severity: 'warn', title: `${q.ref} (${q.value}): collector on ${base(c.net)}, emitter on ${base(e.net)}`, detail: `${q.ref} is an NPN transistor with its collector on ground and its emitter on ${base(e.net)}. As a low-side switch it is in backwards: the emitter goes to ground and the collector to the load. Reversed it has a gain of a few at best, so the load barely turns on, and the base-collector junction conducts from the base drive.`, nets: [c.net, e.net], at: q.at });
    }
    // The base straight on a supply, or on ground beside the emitter: the base-emitter diode across the supply, or a transistor that never turns on.
    if (bb && e && c && (NPN.test(id) || /PNP|BC85|BC80|2N3906|MMBT3906|MMBT5401|S8550/i.test(id)) && !DIGITAL.test(id) && GND.test(base(e.net)) && !GND.test(base(c.net))) {
      const sup = (railVolts(bb.net) ?? 0) > 0.8 || (rail(bb.net) && !/PG|GOOD|EN|SENSE|FB/i.test(base(bb.net)));
      if (sup || GND.test(base(bb.net))) {
        out.push({ rule: 'wiring', severity: 'warn', title: `${q.ref} (${q.value}): base on ${base(bb.net)}`, detail: sup ? `${q.ref}'s base is straight on ${base(bb.net)} and its emitter on ground: the base-emitter junction, a diode, sits across the supply with nothing to limit its current. It shorts ${base(bb.net)} (or burns out) and the transistor is never switched. The base goes to the drive signal through a resistor.` : `${q.ref}'s base and emitter are both on ground, so it never turns on and ${base(c.net)} is never pulled low. The base goes to the drive signal, through a resistor.`, nets: [bb.net], at: q.at });
        continue;
      }
    }
    // The base straight on a microcontroller pin: nothing limits the base current, which loads the pin and can damage it.
    // With the emitter on ground, or on another pin of the same chip (the cross-coupled auto-reset pair on a USB-serial chip).
    const drv = bb && e ? b.parts.find((p) => p !== q && chipLike(p) && p.pads.length >= 8 && p.pads.some((x) => x.net === bb.net)) : undefined;
    if (bb && e && drv && !DIGITAL.test(id) && (GND.test(base(e.net)) || (live(e.net) && e.net !== bb.net && drv.pads.some((x) => x.net === e.net)))) {
      // A resistor from the base to ground or a supply is a pull, not a limit; one to a signal is a series resistor.
      const pull = (r: Part) => r.pads.some((x) => x.net !== bb.net && (GND.test(base(x.net)) || (railVolts(x.net) ?? 0) > 0 || rail(x.net)));
      const lim = b.parts.some((p) => p !== q && p.pads.some((x) => x.net === bb.net) && ((isR(p) && !pull(p)) || /^(D|LED|FB|L)\d/i.test(p.ref) || (/^(Q|T)\d/i.test(p.ref) && p.pads.some((x) => x.net === bb.net && !/^[EB]$/.test(pinNames(x)[0])))));
      if (drv && !lim) out.push({ rule: 'wiring', severity: 'warn', title: `${q.ref} (${q.value}): base driven straight from ${drv.ref}`, detail: `${q.ref}'s base is on ${base(bb.net)}, straight on ${drv.ref}'s pin with no resistor. A base is a diode to the emitter: at 0.7 V it takes whatever current the pin can give, overloading the pin (and the chip's supply) and possibly damaging it. Put a resistor in series with the base (1 to 10 kΩ for a few mA of load; size it from the load current and the transistor's gain), or use a transistor with built-in resistors.`, nets: [bb.net], at: q.at });
    }
  }
  // A reverse-polarity P-FET in the supply line, the wrong way round. Its gate is held at ground (a resistor, often
  // with a zener to the source), so it only protects: the input must be on the drain, the load on the source, and
  // then the body diode (drain to source) lets power in at first while a reversed input leaves it blocking. With the
  // source on the input connector, the body diode conducts a reversed supply straight into the board.
  for (const q of b.parts.filter((p) => /^(Q|T|M)\d/i.test(p.ref) && PMOS.test(ident(p)))) {
    const named = pin(q, 'G') && pin(q, 'S') && pin(q, 'D') ? { g: pin(q, 'G')!, s: pin(q, 'S')!, d: pin(q, 'D')! } : sot23Fet(q);
    if (!named || !live(named.g.net) || !live(named.s.net) || !live(named.d.net)) continue;
    const { g, s, d } = named;
    if (new Set([g.net, s.net, d.net]).size !== 3 || GND.test(base(s.net)) || GND.test(base(d.net))) continue;
    // Everything on the gate: resistors to ground, or a zener/diode to the source. Nothing that drives it.
    // The gate node, and a node one series resistor away (gate resistor, then the zener and pull-down).
    const cl = new Set([g.net]);
    for (const r of b.parts.filter((p) => isR(p) && p.pads.some((x) => x.net === g.net))) for (const x of r.pads) if (live(x.net) && !GND.test(base(x.net)) && x.net !== s.net && x.net !== d.net) cl.add(x.net);
    const onGate = b.parts.filter((p) => p !== q && p.pads.some((x) => cl.has(x.net)));
    const outside = (p: Part) => p.pads.filter((x) => live(x.net) && !cl.has(x.net)).map((x) => x.net);
    const okPart = (p: Part) => (isR(p) || /^(D|ZD|DZ|C)\d/i.test(p.ref)) && p.pads.filter((x) => live(x.net)).length === 2 && outside(p).every((n) => GND.test(base(n)) || n === s.net);
    const okGate = GND.test(base(g.net)) || (onGate.some((p) => isR(p) && outside(p).some((n) => GND.test(base(n)))) && onGate.every(okPart));
    if (!okGate) continue;
    const conn = (n: string) => b.parts.some((p) => p !== q && CONNECTOR(p) && !/^TP\d/i.test(p.ref) && p.pads.some((x) => x.net === n));
    if (!conn(s.net) || conn(d.net)) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${q.ref} (${q.value}): reverse-polarity FET backwards`, detail: `${q.ref} is a P-channel MOSFET in the supply line with its gate held at ground: a reverse-polarity guard. Such a FET goes with its drain on the input and its source on the load, so its body diode (drain to source) lets the supply in until the FET turns on, and blocks a reversed one. Here the source is on ${base(s.net)}, the input connector, and the drain on ${base(d.net)}: the body diode points into the board, and a supply plugged in the wrong way round goes straight through it. Swap drain and source.`, nets: [s.net, d.net], at: s.at });
  }
  const flagged = new Set<string>();
  // Relay flyback diodes: both ends on the relay's pins, the cathode on the supply side of the coil.
  for (const k of b.parts.filter((p) => /^(K|RL|RLY)\d/i.test(p.ref) || /RELAY/i.test(ident(p)))) {
    const kn = new Set(k.pads.map((q) => q.net).filter(live));
    for (const d of b.parts.filter((p) => /^D\d/.test(p.ref) && !/LED|TVS|ZENER|SMAJ|SMBJ/i.test(ident(p)))) {
      const a = d.pads.find((q) => /^A$/i.test((q.fn ?? '').trim())), kk = d.pads.find((q) => /^K$/i.test((q.fn ?? '').trim()));
      if (!a || !kk || !live(a.net) || !live(kk.net) || a.net === kk.net || !kn.has(a.net) || !kn.has(kk.net)) continue;
      const sup = (n: string) => (railVolts(n) ?? 0) > 0 || rail(n);
      if (!(sup(a.net) && !sup(kk.net) && !GND.test(base(kk.net))) && !(GND.test(base(kk.net)) && !sup(a.net) && !GND.test(base(a.net)))) continue;
      flagged.add(d.ref);
      out.push({ rule: 'wiring', severity: 'fail', title: `${d.ref} (${d.value}): flyback diode on ${k.ref} reversed`, detail: `${d.ref} sits across ${k.ref}'s coil with its anode on ${base(a.net)} and its cathode on ${base(kk.net)}: backwards. The moment the driver turns on it shorts the coil's supply through the diode, burning the diode or the driver, and the relay never pulls in. The cathode (band) goes to the supply end of the coil, the anode to the switched end.`, nets: [a.net, kk.net], at: d.at });
    }
    // A zener in series with the diode (a faster turn-off): the plain diode must still point from the switched
    // end of the coil toward the supply end, or the pair blocks the spike and the transistor takes it.
    const sup = (n: string) => (railVolts(n) ?? 0) > 0 || rail(n);
    for (const d of b.parts.filter((p) => /^D\d/.test(p.ref) && !/LED|TVS|ZENER|SMAJ|SMBJ|BZT|BZX|MMSZ|ZMM/i.test(ident(p)))) {
      const a = d.pads.find((q) => /^A$/i.test((q.fn ?? '').trim())), kk = d.pads.find((q) => /^K$/i.test((q.fn ?? '').trim()));
      if (!a || !kk || !live(a.net) || !live(kk.net) || a.net === kk.net || flagged.has(d.ref)) continue;
      const [end, mid] = kn.has(a.net) && !kn.has(kk.net) ? [a, kk] : kn.has(kk.net) && !kn.has(a.net) ? [kk, a] : [null, null];
      if (!end || !mid) continue;
      const others = b.parts.filter((p) => p !== d && p.pads.some((q) => q.net === mid.net));
      const z = others.length === 1 && /^(D|ZD|DZ)\d/i.test(others[0].ref) && others[0].pads.filter((q) => live(q.net)).length === 2 ? others[0] : null;
      const far = z?.pads.find((q) => q.net !== mid.net)?.net;
      if (!z || !far || !kn.has(far) || far === end.net || sup(end.net) === sup(far)) continue;
      // The diode's end on the switched (non-supply) side of the coil must be its anode.
      if (sup(end.net) ? end === kk : end === a) continue;
      flagged.add(d.ref);
      out.push({ rule: 'wiring', severity: 'fail', title: `${d.ref} (${d.value}): flyback diode on ${k.ref} reversed`, detail: `${d.ref} and ${z.ref} (${z.value}) in series clamp ${k.ref}'s coil, but ${d.ref} has its ${end === a ? 'anode' : 'cathode'} on ${base(end.net)}, the ${sup(end.net) ? 'supply' : 'switched'} end: the pair cannot conduct from the switched end of the coil toward the supply. The moment the transistor turns off, the coil's spike has nowhere to go but through the transistor. Turn ${d.ref} round.`, nets: [end.net, mid.net], at: end.at });
    }
  }
  // Clamp diodes on any load a low-side switch drives (a solenoid, motor or coil on a connector): anode on the supply,
  // cathode on the switch's drain or collector. The moment the switch turns on, the supply shorts through the diode
  // and the switch. Diode ends by pin name, or by KiCad's diode footprints (pad 1 the cathode); switch ends by pin
  // name, or pad 3 of a SOT-23 transistor (drain, collector).
  const ends = (d: Part) => {
    const byName = (re: RegExp) => d.pads.find((q) => re.test((q.fn ?? '').trim()));
    const a = byName(/^A$/i), k = byName(/^K$/i);
    if (a && k) return { a, k };
    if (d.pads.length === 2 && /(^|:)D_|Diode_SMD|Diode_THT/i.test(d.lib ?? '') && !d.pads.some((q) => /^[AK]\d?$/i.test((q.fn ?? '').trim()))) return { k: d.pads.find((q) => q.num === '1'), a: d.pads.find((q) => q.num === '2') };
    return {};
  };
  const sinks = (n: string) => b.parts.filter((q) => /^(Q|T)\d/i.test(q.ref) && q.pads.some((x) => x.net === n && (/^(D|C)$/.test(pinNames(x)[0] ?? '') || (q.pads.length === 3 && x.num === '3' && !/^[GSBE]$/.test(pinNames(x)[0] ?? '')))) && q.pads.some((x) => GND.test(base(x.net))));
  const sup = (n: string) => (railVolts(n) ?? 0) > 0 || rail(n);
  for (const d of b.parts.filter((p) => /^D\d/.test(p.ref) && !flagged.has(p.ref) && !/LED|TVS|ZENER|SMAJ|SMBJ|ESD|BZX|MMSZ|PESD|USBLC/i.test(ident(p)))) {
    const { a, k } = ends(d);
    if (!a || !k || !live(a.net) || !live(k.net) || a.net === k.net || !sup(a.net) || sup(k.net) || GND.test(base(k.net))) continue;
    const sw = sinks(k.net);
    if (!sw.length) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${d.ref} (${d.value}): clamp diode reversed on ${base(k.net)}`, detail: `${d.ref} has its anode on ${base(a.net)} and its cathode on ${base(k.net)}, which ${sw[0].ref} (${sw[0].value}) switches to ground. When ${sw[0].ref} turns on, ${base(a.net)} shorts to ground through ${d.ref} and ${sw[0].ref}, burning one of them, and the load never sees its supply. A clamp across a switched load has its cathode (band) on the supply and its anode on the switched end.`, nets: [a.net, k.net], at: d.at });
  }
  // A reset capacitor's discharge diode reversed: anode on the supply, cathode on the reset line (with its capacitor
  // to ground). The diode then holds reset at the supply from the first instant, so the RC never asserts it.
  const RST = /(^|[^A-Z])(N?RST|N?RESET|RES|CLR|CLEAR|MCLR|POR|MR)(_?N|_B|#)?$/i;
  for (const d of b.parts.filter((p) => /^D\d/.test(p.ref) && !flagged.has(p.ref) && !/LED|TVS|ZENER|ESD|BZX|MMSZ|PESD/i.test(ident(p)))) {
    const { a, k } = ends(d);
    if (!a || !k || !live(a.net) || !live(k.net) || !sup(a.net) || !RST.test(base(k.net).replace(/^~\{?|\}$/g, ''))) continue;
    const c = b.parts.find((p) => /^C\d/.test(p.ref) && p.pads.some((x) => x.net === k.net) && p.pads.some((x) => GND.test(base(x.net))));
    if (!c) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${d.ref} (${d.value}): reset diode reversed on ${base(k.net)}`, detail: `${d.ref} has its anode on ${base(a.net)} and its cathode on ${base(k.net)}, which ${c.ref} holds to ground at power-up. Forward-biased from the supply, the diode pulls ${base(k.net)} up at once and the reset never happens. The diode across a reset resistor discharges the capacitor at power-off: its cathode goes to the supply and its anode to the reset line.`, nets: [a.net, k.net], at: d.at });
  }
  return out;
}

/** PS/2 clock and data are open-collector, both ends: with no pull-up on the board, neither line ever goes high. */
/**
 * A transistor or chip placed with none of its pins on a net: the schematic never wired it (KiCad names each open
 * pin "unconnected-(…)"), or its symbol's pin numbers match none of the footprint's pads. On the board it does nothing.
 */
function unwired(b: Board): Finding[] {
  const out: Finding[] = [];
  if (b.parts.filter((p) => p.pads.some((q) => live(q.net))).length < 4) return out;
  for (const p of b.parts.filter((x) => /^(Q|U|IC)\d/.test(x.ref) && !CONNECTOR(x) && x.pads.length >= 3 && x.pads.length <= 64)) {
    if (p.pads.some((q) => live(q.net)) || !p.pads.some((q) => /^unconnected-/i.test(q.net))) continue;
    out.push({ rule: 'wiring', severity: 'warn', title: `${p.ref} (${p.value}): not connected, no pin has a net`, detail: `Every pin of ${p.ref} is open in the schematic: it sits on the board but nothing reaches it. Wire it in the schematic (or check that its symbol's pin numbers match the footprint's pads), then update the board. If it is a part left for later, mark it do-not-populate.`, nets: [], at: p.at });
  }
  // A chip's ground pin on a net that reaches only capacitors: the ground symbol was left off, so the chip and
  // its capacitors float together on a net of their own.
  if (b.parts.some((p) => p.pads.some((q) => live(q.net) && GND.test(base(q.net))))) {
    for (const p of b.parts.filter((x) => /^(U|IC|VR|PS)\d/.test(x.ref) && !CONNECTOR(x))) {
      for (const q of p.pads.filter((x) => live(x.net) && /^(GND|VSS|AGND|DGND|PGND)$/.test(pinNames(x)[0] ?? '') && (/^NET-\(/i.test(base(x.net)) || (!GND.test(base(x.net)) && !/GND|VSS|^0V|COM|RTN|RETURN|NEG|-/i.test(base(x.net)))))) {
        const others = b.parts.filter((o) => o !== p && o.pads.some((x) => x.net === q.net));
        if (p.pads.some((x) => x !== q && x.net === q.net && !/^(GND|VSS|AGND|DGND|PGND|EP|PAD)$/.test(pinNames(x)[0] ?? ''))) continue;
        if (!others.length || !others.every((o) => /^C\d/.test(o.ref) && o.pads.filter((x) => live(x.net)).length === 2)) continue;
        out.push({ rule: 'wiring', severity: 'fail', title: `${p.ref} (${p.value}): ground pin not connected to ground`, detail: `${p.ref}'s ${pinNames(q)[0]} pin is on ${base(q.net)}, a net that reaches only ${others.map((o) => o.ref).join(', ')}: it never meets the board's ground. The chip has no return, and its capacitors decouple nothing. Put a ground symbol on that net in the schematic.`, nets: [q.net], at: q.at });
        break;
      }
    }
    // A connector's ground pin (an SD socket's VSS) on a net named after that very pin, with only resistors or
    // capacitors on it: the ground symbol was left off.
    for (const j of b.parts.filter((x) => /^(J|P|CN|X)\d/i.test(x.ref))) {
      // VSS only: a connector's GND pin may go to a ground of its own through a resistor (HDMI's CEC/DDC ground).
      for (const q of j.pads.filter((x) => live(x.net) && /^VSS$/.test(pinNames(x)[0] ?? '') && new RegExp(`^NET-\\(${j.ref}-VSS`, 'i').test(base(x.net)))) {
        const others = b.parts.filter((o) => o !== j && o.pads.some((x) => x.net === q.net));
        if (!others.length || !others.every((o) => /^(R|C)\d/.test(o.ref) && o.pads.filter((x) => live(x.net)).length === 2)) continue;
        if (j.pads.some((x) => x !== q && x.net === q.net)) continue;
        out.push({ rule: 'wiring', severity: 'fail', title: `${j.ref} (${j.value}): ground pin not connected to ground`, detail: `${j.ref}'s ${pinNames(q)[0]} pin (pad ${q.num}) is on ${base(q.net)}, a net that reaches only ${others.map((o) => o.ref).join(', ')}: it never meets the board's ground. Put a ground symbol on that pin in the schematic.`, nets: [q.net], at: q.at });
        break;
      }
    }
  }
  return out;
}

/**
 * Chips whose supply pins are joined only to each other: a chain of addressable LEDs, or a row of the same chip,
 * with VDD (or VSS) on a net KiCad named after one of their own pins and nothing else on it but capacitors. The
 * rail's label was left off in the schematic, so nothing powers them.
 */
function unpowered(b: Board): Finding[] {
  const out: Finding[] = [];
  const SUP = /^(VDD|VCC|V\+|VS|VIN|5V|VLED)$/, RET = /^(VSS|GND|V-)$/;
  const byNet = new Map<string, { p: Part; q: Pad }[]>();
  for (const p of b.parts) for (const q of p.pads) if (live(q.net)) (byNet.get(q.net) ?? byNet.set(q.net, []).get(q.net)!).push({ p, q });
  for (const [net, on] of byNet) {
    if (!/^NET-\(/i.test(base(net))) continue;
    const chips = on.filter((x) => /^(U|IC|D|LED)\d/i.test(x.p.ref) && x.p.pads.length >= 4);
    const kind = chips.every((x) => SUP.test(pinNames(x.q)[0] ?? '')) ? 'supply' : chips.every((x) => RET.test(pinNames(x.q)[0] ?? '')) ? 'ground' : null;
    if (!kind || new Set(chips.map((x) => x.p.ref)).size !== chips.length || chips.length < 2 || chips.some((x, i) => chips.findIndex((y) => y.p === x.p) !== i) || new Set(chips.map((x) => x.p.value)).size !== 1) continue;
    if (!on.every((x) => chips.includes(x) || (/^C\d/.test(x.p.ref) && x.p.pads.filter((y) => live(y.net)).length === 2))) continue;
    const refs = chips.map((x) => x.p.ref).sort((a, c) => a.localeCompare(c, undefined, { numeric: true })), pin = pinNames(chips[0].q)[0];
    out.push({ rule: 'wiring', severity: 'fail', title: `${refs.length} × ${chips[0].p.value} (${refs.slice(0, 3).join(', ')}${refs.length > 3 ? '…' : ''}): ${pin} pins joined only to each other`, detail: `The ${pin} pins of ${refs.join(', ')} are on ${base(net)}, a net named after one of their own pins, with nothing else on it${on.length > chips.length ? ' but capacitors' : ''}: no ${kind === 'supply' ? 'supply feeds it' : 'ground reaches it'}, so none of them has power. The ${kind === 'supply' ? 'rail' : 'ground'} label was left off in the schematic: put it on that net.`, nets: [net], at: chips[0].q.at });
  }
  return out;
}

/**
 * A dev board (an ESP32 DevKit, a Pico, a Nano) fed on its VIN pin from 3.3 V while its own 3.3 V pin is open:
 * VIN goes into the module's regulator, which needs about 5 V, so the chip sees well under 3.3 V, or nothing.
 */
function devVin(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const m of b.parts.filter((p) => p.pads.filter((q) => /^(GPIO|IO|GP|D)\d+/.test(pinNames(q)[0] ?? '') || /^GPIX\d+/.test(pinNames(q)[0] ?? '')).length >= 10)) {
    const vin = m.pads.find((q) => /^(VIN|5V|VBUS)$/.test(pinNames(q)[0] ?? '') && live(q.net));
    const v33 = m.pads.filter((q) => /^(3V3|3\.3V|3V)$/.test(pinNames(q)[0] ?? ''));
    if (!vin || !v33.length || v33.some((q) => live(q.net))) continue;
    const v = railVolts(vin.net);
    if (v === null || v <= 0 || v > 3.6) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${m.ref} (${m.value}): ${pinNames(vin)[0]} fed from ${base(vin.net)}, its 3.3 V pin open`, detail: `${m.ref}'s ${pinNames(vin)[0]} pin goes into its own regulator, which needs about 5 V; fed from ${base(vin.net)} (${v} V), it puts out well under 3.3 V, and the chip browns out or never starts. Its 3.3 V pin, where a 3.3 V supply goes, is left open. Move ${base(vin.net)} to the 3.3 V pin, or feed ${pinNames(vin)[0]} from 5 V.`, nets: [vin.net], at: vin.at });
  }
  return out;
}

function ps2(b: Board): Finding[] {
  const out: Finding[] = [];
  const nets = [...new Set(b.parts.flatMap((p) => p.pads.map((q) => q.net)))].filter((n) => live(n) && /^(PS_?2|KBD|KEYB(OARD)?|MOUSE|MS)_?(CLK|CLOCK|DAT|DATA)$/i.test(base(n)));
  if (!nets.length || !b.parts.some((p) => (CONNECTOR(p) || /^(J|P|PS|CN|X|CON)\d/i.test(p.ref) || /DIN|PS\/?2/i.test(ident(p))) && !chipLike(p) && p.pads.some((q) => nets.includes(q.net)))) return out;
  const pulled = (n: string) => b.parts.some((r) => /^(R|RN)\d/.test(r.ref) && r.pads.some((x) => x.net === n) && r.pads.some((x) => x.net !== n && ((railVolts(x.net) ?? 0) > 0 || rail(x.net))));
  const bare = nets.filter((n) => !pulled(n) && ![...viaSeries(b, n, 1000)].some((m) => m !== n && pulled(m)));
  if (bare.length) out.push({ rule: 'wiring', severity: 'warn', title: `${bare.slice(0, 4).map(base).join(', ')}: no pull-up`, detail: `PS/2 clock and data are open-collector at both ends (the keyboard or mouse only pulls low), so each needs a pull-up to the supply on the host board, typically 4.7 to 10 kΩ to +5 V. With none, the line never goes high and no key or movement is ever read.`, nets: bare });
  return out;
}

export function wiring(b: Board): Finding[] {
  const pins = [...usbData(b), ...uartCrossings(b), ...busCrossings(b), ...canCrossings(b), ...miiCrossings(b), ...fixedPins(b)];
  // A crossing by net name already told pin to pin is not told twice.
  const told = new Set(pins.flatMap((f) => f.title.match(/[A-Z]+\d+/g) ?? []));
  return [...pins, ...nameCrossings(b).filter((f) => !told.has(f.title.split(' ')[0])), ...polarity(b), ...ledPolarity(b), ...vbusBackfeed(b), ...usbOpen(b), ...usbShield(b), ...heldOff(b), ...shorts(b), ...transistors(b), ...pinouts(b), ...libPinouts(b), ...headers(b), ...mirrored(b), ...ps2(b), ...unwired(b), ...unpowered(b), ...devVin(b), ...splitGrounds(b)];
}
