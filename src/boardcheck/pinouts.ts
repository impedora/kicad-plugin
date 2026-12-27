// Footprint pinouts checked against the datasheet. A symbol or footprint drawn by hand with its pins in the wrong
// order is routed exactly as drawn: the pin names on the pads agree with the nets, so nothing else looks wrong, but
// on the real part a ground pad lands on the supply or a supply pad on ground. For common parts whose pinout is the
// same from every maker, each pad's job is known by its number; a ground pad on a supply, a supply pad on ground, or
// an output on ground or a supply is a crossed footprint.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { ident, pinNames, rail } from './design';
import { beyond, railVolts } from './ratings';

/** C: a relay coil pad (must be connected when the relay is used). X: an open-drain output (not on a supply; ground is only unused). G: ground. N: the negative supply, ground or a negative rail (not a positive supply). P: supply in. O: a regulator's output (not on ground). D: a signal (not on ground or a supply). -: anything. */
type Role = 'G' | 'N' | 'P' | 'O' | 'D' | 'X' | 'C' | '-';
type Pinout = { name: string; n: number; only?: string; usb?: { dm: string; dp: string }; match: RegExp; not?: RegExp; pads: Record<string, [Role, string]> };
const map = (s: string): Record<string, [Role, string]> => Object.fromEntries(s.split(' ').map((x) => { const [n, r, f] = x.split(':'); return [n, [r as Role, f]]; }));

export const PINOUTS: Pinout[] = [
  // WS2812B in the 5 × 5 mm PLCC4, and its 2 × 2 mm version (a different order). Not the WS2812D-F5 and -F8, 5 and 8 mm
  // LEDs on leads (DOUT, VDD, GND, DIN).
  { name: 'WS2812B (5050)', n: 4, match: /WS2812B?(?!.*(2020|1515|MINI|3535|MICRO|NANO|4020|-?S\b|V5))/i, not: /IN-PI55|WS2812D|2020|1515|1615|2427|MINI|3535|1010|4020|SK68|PTH|THT|THROUGH/i, pads: map('1:P:VDD 2:D:DOUT 3:G:VSS 4:-:DIN') },
  // The side-view 4.0 × 2.0 mm WS2812B-4020 (Worldsemi V6 datasheet): DIN, VDD, DOUT, VSS.
  { name: 'WS2812B-4020', n: 4, only: '4 × 2 mm side-view package', match: /WS2812B?-?4020/i, pads: map('1:-:DIN 2:P:VDD 3:D:DOUT 4:G:VSS') },
  { name: 'WS2812B-2020', n: 4, only: '2 × 2 mm 4-pad package', match: /WS2812B?-?2020|LED_WS2812B?-2020/i, pads: map('1:D:DOUT 2:G:GND 3:-:DIN 4:P:VDD') },
  // Semtech SX1261/2/8 (QFN-24).
  { name: 'SX126x', n: 24, match: /SX126[128]/i, not: /MODULE|RA-?0|E22|LLCC68.*MOD|HT-?RA|DRF/i, pads: map('1:P:VDD_IN 2:G:GND 3:D:XTA 5:G:GND 8:G:GND 10:P:VBAT 11:P:VBAT_IO 13:D:DIO1 14:D:BUSY 16:D:MISO 17:-:MOSI 18:-:SCK 19:-:NSS 20:G:GND 23:D:RFO 24:D:VR_PA') },
  // CH340G/C/T in SOP-16.
  { name: 'CH340 (SOP-16)', n: 16, match: /CH340[GCT]/i, pads: map('1:G:GND 2:D:TXD 4:-:V3 5:D:UD+ 6:D:UD- 16:P:VCC') },
  // Regulators: AMS1117/LM1117 (SOT-223), AP2112K and ME6211 (SOT-23-5), XC6206 and MCP1700 (SOT-23), HT73xx (SOT-89).
  { name: 'AMS1117', n: 3, match: /AMS1117|NCP1117|AP1117|TLV1117|LD1117|LM1117(?!.*(DT|S\b|LD))|AZ1117(?!.*H)|SPX1117|LDL1117S|LDL1117-|LDL1117$/i, not: /DPAK|TO-?252|DFN|SOT-?23(-\d)?(_|$|\s)/i, pads: map('1:-:GND/ADJ 2:O:VOUT 3:P:VIN') },
  { name: 'AP2112K', n: 5, match: /AP2112K/i, pads: map('1:P:VIN 2:G:GND 3:-:EN 5:O:VOUT') },
  { name: 'ME6211 (SOT-23-5)', n: 5, match: /ME6211C/i, not: /DFN|SOT-?89/i, pads: map('1:P:VIN 2:G:VSS 3:-:CE 5:O:VOUT') },
  { name: 'XC6206 (SOT-23)', n: 3, match: /XC6206P/i, not: /SOT-?89|USP/i, pads: map('1:G:VSS 2:O:VOUT 3:P:VIN') },
  { name: 'MCP1700/MCP1702 (SOT-23)', n: 3, match: /MCP170[02]T?-\d+.*(TT|SOT-?23)/i, not: /SOT-?89/i, pads: map('1:G:GND 2:O:VOUT 3:P:VIN') },
  // The SOT-89 (MB) and TO-92 (TO) packages put the input in the middle: VSS 1, VIN 2 (and the tab), VOUT 3.
  { name: 'MCP1700/MCP1702 (SOT-89)', n: 3, match: /MCP170[02]T?-\d+.*(\/MB|SOT-?89)/i, pads: map('1:G:VSS 2:P:VIN 3:O:VOUT') },
  // onsemi NCV68061 ideal-diode / reverse-polarity NMOS controller, TSOP-6 (datasheet NCV68061/D, table 1).
  { name: 'NCV68061 (TSOP-6)', n: 6, match: /NCV68061/i, pads: map('2:G:GND 3:-:EN 4:-:D 5:D:G 6:P:S') },
  // Analog Devices (Linear) LT1763 and LT1963 in SO-8: OUT, SENSE/ADJ, GND, BYP (NC on the LT1963), SHDN, GND, GND, IN.
  { name: 'LT1763/LT1963 (SO-8)', n: 8, match: /LT1[79]63/i, not: /DFN|DE\b|TSSOP|SOT|DD-?PAK|TO-?2/i, pads: map('1:O:OUT 3:G:GND 6:G:GND 7:G:GND 8:P:IN') },
  { name: 'TP4056 (SOP-8)', n: 8, match: /TP4056|TC4056/i, pads: map('3:G:GND 4:P:VCC 5:O:BAT 6:X:STDBY 7:X:CHRG') },
  { name: '74HC595 (16-pin)', n: 16, match: /74(HC|HCT|LV|AHC|AHCT|VHC)595(?!.*(BQ|DHV|QFN))/i, pads: map('8:G:GND 9:-:Q7S 10:-:MR 14:-:DS 16:P:VCC') },
  // ST VL53L0X/L1X/L4CD time-of-flight sensors (12-pad LGA).
  { name: 'VL53L0X/L1X', n: 12, only: '12-pad LGA', match: /VL53L[014]/i, not: /MODULE|BREAKOUT|SATEL|GY-?53|\bTOF_/i, pads: map('1:P:AVDDVCSEL 2:G:AVSSVCSEL 3:G:GND 4:G:GND2 6:G:GND3 9:-:SDA 10:-:SCL 11:P:AVDD 12:G:GND4') },
  // Op-amps and comparators in the standard 8- and 14-pin packages (SOIC, DIP, MSOP, TSSOP): the same supply pins from every maker.
  { name: 'dual op-amp (8-pin)', n: 8, match: /^(LM358|LM2904|LMV358|TL072|TL082|TL062|NE5532|SA5532|LM833|MCP6002|MCP6022|MCP602\b|OPA2\d{3,4}|AD8606|AD8620|LM4558|RC4558|JRC4558|NJM4558|NJM2068|OPA1612|OPA1642|TLV2372|TLV9002|TLC2272|LT1013|LM6132|AD822|LMC6482|TSV912|TSV992)/i, not: /SOT-?23|SC-?70|DFN|QFN|X2SON|WSON|UQFN/i, pads: map('4:N:V- 8:P:V+') },
  { name: 'quad op-amp (14-pin)', n: 14, match: /^(LM324|LM2902|LMV324|TL074|TL084|TL064|MCP6004|MCP6024|OPA4\d{3,4}|TLV2374|TLV9004|TLC2274|LM837|AD8608|TSV914|TSV994)/i, not: /QFN|WQFN|UQFN/i, pads: map('4:P:V+ 11:N:V-') },
  { name: 'LM393 (8-pin)', n: 8, match: /^(LM393|LM2903|LMV393|TLV1393)/i, not: /SOT-?23|DFN|QFN/i, pads: map('4:N:GND 8:P:VCC') },
  { name: 'LM339 (14-pin)', n: 14, match: /^(LM339|LM2901|LMV339)/i, not: /QFN/i, pads: map('3:P:VCC 12:N:GND') },
  // Nexperia PRTR5V0U2X (SOT-143B): two ESD lines between a ground and a supply pin.
  { name: 'PRTR5V0U2X', n: 4, only: 'SOT-143B', match: /PRTR5V0U2(?![FK])/i, pads: map('1:G:GND 2:D:I/O1 3:D:I/O2 4:-:VCC') },
  // Espressif modules: ground, 3V3 and, on the S3, the only pins that carry native USB (IO19 D−, IO20 D+).
  { name: 'ESP32-S3-WROOM-1/2', n: 40, usb: { dm: '13', dp: '14' }, match: /ESP32-S3-WROOM-[12]/i, pads: map('1:G:GND 2:P:3V3 40:G:GND') },
  // Omron G5LE and Songle/Sanyou SRD (and KiCad's footprints for them): coil on pads 2 and 5, common 1, NC 4, NO 3.
  { name: 'G5LE / SRD relay', n: 5, match: /G5LE|\bSRD-\d|SANYOU_SRD|SRD_Series/i, pads: map('2:C:coil 5:C:coil') },
  // Raspberry Pi RP2040 (QFN-56, exposed pad 57 is ground): IOVDD on 1, 10, 22, 33, 42, 49; the core supply
  // DVDD on 23 and 50 from the regulator's VREG_VOUT (45); USB on 46 (D−) and 47 (D+). Not the RP2350 (QFN-60/80).
  { name: 'RFM95W/96W/98W', n: 16, match: /RFM9[5-8]C?W/i, not: /ADAFRUIT|FEATHER/i, pads: map('1:G:GND 8:G:GND 10:G:GND 13:P:3.3V 2:D:MISO 3:D:MOSI 4:D:SCK 5:D:NSS') },
  { name: 'RP2040', n: 56, usb: { dm: '46', dp: '47' }, match: /^RP2040(-?B\d)?\b(?![-_ ]?(ZERO|PICO|TINY|XIAO|ITSY|QT|FEATHER|PRO|MODULE|STAMP|BOARD|ONE|PLUS|MATRIX|STICK))/i, pads: map('1:P:IOVDD 10:P:IOVDD 20:D:XIN 21:D:XOUT 22:P:IOVDD 23:P:DVDD 24:D:SWCLK 25:D:SWDIO 33:P:IOVDD 42:P:IOVDD 43:P:ADC_AVDD 44:P:VREG_VIN 45:O:VREG_VOUT 48:P:USB_VDD 49:P:IOVDD 50:P:DVDD 51:D:QSPI_SD3 52:D:QSPI_SCLK 53:D:QSPI_SD0 54:D:QSPI_SD2 55:D:QSPI_SD1 56:D:QSPI_SS') },
  // Bosch BMP280 and BME280, and Goertek's SPL06 (the same 8-pad LGA and pinout): ground on 1 and 7, VDDIO 6, VDD 8.
  { name: 'BMP280/BME280/SPL06 (LGA-8)', n: 8, match: /^(BMP280|BME280|SPL06(-?00[17])?)\b/i, pads: map('1:G:GND 3:D:SDI 4:D:SCK 6:P:VDDIO 7:G:GND 8:P:VDD') },
  // Round 38, each from its datasheet. ST's LSM6 family and Bosch's BMI270 (LGA-14, 2.5 x 3 mm) and TDK's ICM-42688-P:
  // VDDIO 5, ground 6, VDD 8. ST's LIS2DW12 (LGA-12): RES 7 goes to ground.
  { name: 'LSM6DS/BMI270/ICM-42688 (LGA-14)', n: 14, match: /^(LSM6DS|BMI270|ICM-?42688)/i, pads: map('5:P:VDDIO 6:G:GND 8:P:VDD') },
  { name: 'LIS2DW12 (LGA-12)', n: 12, match: /^LIS2DW12/i, pads: map('6:G:GND 7:G:RES 8:G:GND 9:P:VDD 10:P:VDD_IO') },
  // TI's LMP7721: a pinout of its own, with the inputs on 1 and 8 away from the supplies.
  { name: 'LMP7721 (SOIC-8)', n: 8, match: /^LMP7721/i, pads: map('3:N:V- 4:D:VOUT 6:P:V+') },
  { name: 'RDA5807M (MSOP-10)', n: 10, match: /^RDA5807M/i, pads: map('1:G:GND 2:D:FMIN 3:G:GND 4:D:SCLK 5:D:SDIO 7:P:VDD 8:G:GND') },
  // Diodes sells two SOT-223 versions of each: AP2114H and AZ1117CH as the AMS1117, AP2114HA and AZ1117CH2 with the input on 1.
  { name: 'AP2114HA/AZ1117CH2 (SOT-223)', n: 3, match: /^(AP2114HA|AZ1117CH2)/i, pads: map('1:P:VIN 2:-:GND/ADJ 3:O:VOUT') },
  { name: 'AP2114H/AZ1117CH (SOT-223)', n: 3, match: /^(AP2114H(?!A)|AZ1117CH(?!2))/i, pads: map('1:-:GND/ADJ 2:O:VOUT 3:P:VIN') },
  { name: 'ESP32-WROOM-32', n: 38, match: /ESP32-WROOM-32|ESP32-WROVER/i, not: /WROOM-32-?S3|-S2|-C3/i, pads: map('1:G:GND 2:P:3V3 15:G:GND 38:G:GND') },
  { name: 'USBLC6-2SC6', n: 6, only: 'SOT-23-6', match: /USBLC6-2SC6/i, pads: map('1:D:I/O1 2:G:GND 3:D:I/O2 4:D:I/O2 5:P:VBUS 6:D:I/O1') },
  // Round 18: the chips most often found on open-source boards, each pinout from its datasheet. Only the package the
  // numbers are for is matched (the pad count must fit, and a QFN or other package of the same part is left out).
  // SPI NOR flash and SPI PSRAM in SOIC-8, WSON-8 and USON-8: one pinout from every maker (CS 1, DO 2, WP 3, GND 4, DI 5, CLK 6, HOLD 7, VCC 8).
  { name: 'SPI flash (8-pin)', n: 8, match: /^(W25Q|W25X|GD25(L?Q|B|VQ)|MX25[LRUV]|IS25(LP|WP|LQ)|AT25(SF|DF|FF|QF|XE)|S25FL|EN25|XM25|ZB25|P25Q|BY25Q|FM25Q|PY25Q|SST26VF|SST25VF|APS6404|ESP-PSRAM|LY68L6400|IS62WVS)/i, not: /BGA|SOIC-16|WSON-?6|TFBGA|WLCSP/i, pads: map('1:D:CS 4:G:GND 6:D:CLK 8:P:VCC') },
  // I2C EEPROMs (24xx) in SOIC-8, TSSOP-8, MSOP-8, DIP-8 and UDFN-8: A0 1, A1 2, A2 3, VSS 4, SDA 5, SCL 6, WP 7, VCC 8. The 5-pin SOT-23 ones differ.
  { name: '24xx I2C EEPROM (8-pin)', n: 8, match: /^(24(LC|AA|C|FC|CW|CS)\d+|AT24C|CAT24C|CAT24M|M24C|M24M|BL24C|FT24C|K24C|GT24C|HT24LC|BR24G)/i, not: /SOT-?23|SC-?70|WLCSP|CSP|TSOT/i, pads: map('4:G:VSS 5:D:SDA 6:D:SCL 8:P:VCC') },
  // I2C real-time clocks in SO-8/TSSOP-8 (NXP PCF8563, PCF85063A, PCF8523): VSS 4, SDA 5, SCL 6, VDD 8.
  { name: 'PCF8563/PCF85063A/PCF8523 (8-pin)', n: 8, match: /^(PCF8563|PCF85063A|PCF8523)/i, not: /HXSON|DFN|TP\b|PCF85063TP/i, pads: map('4:G:VSS 5:D:SDA 6:D:SCL 8:P:VDD') },
  { name: 'DS3231 (SO-16W)', n: 16, match: /^DS3231/i, not: /DS3231MZ|SO-?8\b|SOIC-8/i, pads: map('2:P:VCC 13:G:GND 15:D:SDA 16:D:SCL') },
  // I2C I/O expanders and PWM drivers.
  { name: 'MCP23017 (SO/SP/SS-28)', n: 28, match: /^MCP23017/i, not: /QFN|ML\b|-E\/ML/i, pads: map('9:P:VDD 10:G:VSS 12:D:SCL 13:D:SDA') },
  { name: 'PCF8574 (16-pin)', n: 16, match: /^PCF8574A?(?!.*(TS|SSOP|TSSOP|20))/i, pads: map('8:G:VSS 14:D:SCL 15:D:SDA 16:P:VDD') },
  { name: 'PCA9685 (TSSOP-28)', n: 28, match: /^PCA9685/i, not: /QFN|HVQFN|BS\b/i, pads: map('14:G:VSS 26:D:SCL 27:D:SDA 28:P:VDD') },
  { name: 'ADS1113/4/5 (MSOP-10)', n: 10, match: /^ADS111[345]/i, not: /QFN|RUG|X2QFN/i, pads: map('3:G:GND 8:P:VDD 9:D:SDA 10:D:SCL') },
  // CAN controller and transceivers. The 8-pin transceivers share TXD 1, GND 2, VCC 3, RXD 4, CANL 6, CANH 7.
  { name: 'MCP2515 (SO/PDIP-18)', n: 18, match: /^MCP2515/i, not: /TSSOP|ST\b|QFN/i, pads: map('9:G:VSS 18:P:VDD') },
  { name: 'CAN transceiver (8-pin)', n: 8, match: /^(TJA10(4[0-9]|5[0-9])|TJA1050|MCP25(51|61|62)|SN65HVD2(3[0-5]|5[0-7])|SN65HVD10(40|50)|TCAN3(3[0-7])|TCAN10(4[2-4]|5[1-7])|TCAN14|SIT10(4[0-9]|5[0-9])|SIT1043|ATA6561|MAX3051|ISO1042)/i, not: /DFN|HVSON|SON|SOT|QFN|ISO10[45]/i, pads: map('1:D:TXD 2:G:GND 3:P:VCC 4:D:RXD 6:D:CANL 7:D:CANH') },
  // RS-485/RS-422 half-duplex transceivers in SOIC-8 and DIP-8: RO 1, RE 2, DE 3, DI 4, GND 5, A 6, B 7, VCC 8.
  // DI may sit on ground: the common automatic-direction circuit ties it low and switches DE and RE from the TX line.
  { name: 'RS-485 transceiver (8-pin)', n: 8, match: /^(MAX(48[1357]|3485|3483|3486|13487|13488|1487|3072|3075|3078)|SP3?485|SP3072|SN75176|SN75LBC176|SN65HVD(7[2-5]|1[01]|0[5-8]|1176)(?!\d)|ST3?485|ADM(48[35]|3485)|THVD14[0-9]0|SIT3?485|SIT3088|MAX22025|LTC485|ISL3?8(3|4)\d\d)/i, not: /DFN|SON|MSOP-10|QFN/i, pads: map('1:D:RO 4:-:DI 5:G:GND 6:D:A 7:D:B 8:P:VCC') },
  // RS-232 charge-pump transceivers (MAX232 family, 16-pin): GND 15, VCC 16.
  { name: 'MAX232 family (16-pin)', n: 16, match: /^(MAX(232|3232|202|3222)|SP3232|SP232|TRS(202|232|3232)|ST3232|ADM3202|HIN232|ICL3232)/i, not: /QFN|SSOP-20|TSSOP-20/i, pads: map('15:G:GND 16:P:VCC') },
  // USB to UART bridges.
  { name: 'FT232RL (SSOP-28)', n: 28, usb: { dm: '16', dp: '15' }, match: /^FT232R(L|NL)?\b|^FT232RL/i, not: /FT232RQ|QFN/i, pads: map('7:G:GND 18:G:GND 21:G:GND 20:P:VCC') },
  { name: 'CP2102 (QFN-28)', n: 28, usb: { dm: '5', dp: '4' }, match: /^CP210[24](?!.*QFN-?24)/i, not: /QFN-?24|CP2102N-A0[12]-GQFN24/i, pads: map('3:G:GND 7:P:REGIN 8:P:VBUS') },
  // Microcontrollers.
  { name: 'ATmega328P (TQFP-32 / QFN-32)', n: 32, match: /^ATMEGA(48|88|168|328)(P|PA|A|V)?(?!B)(-|_|\s|$).*(TQFP|QFN|MLF|VQFN|32)/i, not: /DIP|328PB|PB\b/i, pads: map('3:G:GND 4:P:VCC 5:G:GND 6:P:VCC 18:P:AVCC 21:G:GND') },
  { name: 'ATmega328P (DIP-28)', n: 28, match: /^ATMEGA(48|88|168|328)(P|PA|A|V)?(?!B)(-|_|\s|$).*DIP/i, not: /328PB|QFN|TQFP/i, pads: map('7:P:VCC 8:G:GND 20:P:AVCC 22:G:GND') },
  // NE555 (and 7555, TLC555) in DIP-8/SOIC-8.
  { name: '555 timer (8-pin)', n: 8, match: /^(NE555|SE555|LM555|NA555|SA555|TLC555|LMC555|ICM7555|TS555|MC1455|ALD555)/i, not: /DFN|SOT|DSBGA/i, pads: map('1:G:GND 8:P:VCC') },
  // 74-series logic: the common functions in DIP, SOIC, SSOP and TSSOP. 14-pin: GND 7, VCC 14; 16-pin: GND 8, VCC 16; 20-pin: GND 10, VCC 20.
  { name: '74-series logic (14-pin)', n: 14, match: /^(SN|MC|CD|M)?74(HC|HCT|AHC|AHCT|LS|ALS|AC|ACT|LV|LVC|LVX|VHC|VHCT|ABT|F)?(00|02|04|08|10|11|14|20|21|27|30|32|74|86|125|126|132|164|266|4066|4075)([A-Z]|\b|_|-)/i, not: /QFN|BQA|DQN|RGY|RWD|BQB|SOT|SC-?70/i, pads: map('7:G:GND 14:P:VCC') },
  { name: '74-series logic (16-pin)', n: 16, match: /^(SN|MC|CD|M)?74(HC|HCT|AHC|AHCT|LS|ALS|AC|ACT|LV|LVC|VHC|VHCT|F)?(138|139|151|153|157|158|161|163|165|166|174|175|191|193|238|257|259|4017|4040|4051|4052|4053|4060|4094)([A-Z]|\b|_|-)/i, not: /QFN|BQB|RGY|DHV/i, pads: map('8:G:GND 16:P:VCC') },
  { name: '74-series logic (20-pin)', n: 20, match: /^(SN|MC|CD|M)?74(HC|HCT|AHC|AHCT|LS|ALS|AC|ACT|LV|LVC|LVX|VHC|VHCT|ABT|F)?(240|241|244|245|273|373|374|540|541|573|574|640|645|688)([A-Z]|\b|_|-)/i, not: /QFN|BQB|RGY|RKS|DGS|BGA/i, pads: map('10:G:GND 20:P:VCC') },
  // Single-gate logic in SOT-23-5 / SC-70-5: GND 3, VCC 5.
  { name: '74 single-gate logic (5-pin)', n: 5, match: /^(SN)?74(LVC|AHC|AHCT|AUC|HCT|HC|AUP|LV|LVT)1G(00|02|04|07|08|14|17|32|34|86|125|126|U04|06|09)([A-Z]|\b|_|-)/i, not: /X2SON|DRL|DSF|DRY|YZP|SOT-?563|SOT-?886|SON/i, pads: map('3:G:GND 5:P:VCC') },
  // Darlington drivers: GND on 8 (ULN2003, 16-pin) or 9 (ULN2803, 18-pin); COM is the clamp, tied to the load supply.
  { name: 'ULN2003 (16-pin)', n: 16, match: /^(ULN200[34]|TBD62003|MC1413|ULQ200[34])/i, not: /QFN|TSSOP-?16.*FTG/i, pads: map('8:G:GND') },
  { name: 'ULN2803 (18-pin)', n: 18, match: /^(ULN280[34]|TBD62083|TBD62083A)/i, pads: map('9:G:GND') },
  // Gate drivers.
  // TI UCC27517 gate driver in SOT-23-5 (SLUSAY4), and MEMSIC's MMC5983MA compass in LGA-16.
  { name: 'UCC27517 (SOT-23-5)', n: 5, match: /UCC27517/i, not: /DRS|SON|DFN/i, pads: map('1:P:VDD 2:G:GND 3:-:IN+ 4:-:IN- 5:D:OUT') },
  { name: 'MMC5983MA', n: 16, match: /^MMC5983MA/i, pads: map('1:-:SCL/SCK 2:P:VDD 4:-:CS 5:D:SDO 9:G:GND 10:D:CAP 11:G:GND 13:P:VDDIO 15:D:INT 16:-:SDA/SDI') },
  { name: 'TC4426/7/8 (8-pin)', n: 8, match: /^(TC442[678]|MIC442[3-5]|UCC2732[3-5]|IXDN60[24]|MCP140[2-5])/i, not: /DFN|MSOP-?8.*(UCC)|6x5/i, pads: map('3:G:GND 6:P:VDD') },
  // Regulators and chargers.
  { name: '78xx (TO-220 / DPAK)', n: 3, match: /^(L|LM|MC|UA|KA|CJ)?78(0[5-9]|1[0-8]|2[04])(?!.*(SOT-?89|TO-?92|78L|SOT-?223))/i, not: /78L|78M?\d+.*SOT|TO-?92|SOT-?89|SOT-?223|SOT-?23/i, pads: map('1:P:IN 2:G:GND 3:O:OUT') },
  { name: '78Lxx (TO-92 / SOT-89)', n: 3, match: /^(L|LM|MC|UA|KA|CJ|HT)?78L(0[5-9]|1[0-8]|2[04])/i, not: /SOIC|SO-?8|DIP|SOT-?23\b|SOT-?23-3|TO-?220/i, pads: map('1:O:OUT 2:G:GND 3:P:IN') },
  { name: 'LDO (SOT-23-5: IN 1, GND 2, EN 3, OUT 5)', n: 5, match: /^(RT9013|RT9193|MIC52(19|05|01)|MIC5504|MIC5528|LP2985|LP2992|LP5907|LP5912|TLV700\d\dDBV|TLV7(0|5)5\d+DBV|TLV755\d+P?DBV|TPS731\d+DBV|TPS732\d+DBV|TPS7A0[25]\d*P?DBV|LM3671MF|SPX5205|AP7343|AP7365|LP3985|LP38691|NCP16[29]|XC6219|HX6306|BL9198)/i, not: /SC-?70|DCK|DFN|X2SON|SON|WSON|SOT-?353|SOT-?89|DRV|YFP|YM[TLM]([^A-Z]|$)/i, pads: map('1:P:IN 2:G:GND 5:O:OUT') },
  { name: 'SY8089 (SOT-23-5)', n: 5, match: /^SY808[89]/i, not: /DFN/i, pads: map('2:G:GND 3:O:LX 4:P:IN') },
  { name: 'MCP73831/2 (SOT-23-5)', n: 5, match: /^MCP7383[12]/i, not: /DFN|MC\b|-.MC/i, pads: map('2:G:VSS 3:O:VBAT 4:P:VDD') },
  { name: 'LM2596/LM2576 (TO-263-5 / TO-220-5)', n: 5, match: /^(LM2596|LM2576|LM2575|LM2574HV?S|LM2595|XL1509|LM2596HV)/i, not: /DIP|SOIC|SO-?14|N\b|-N-/i, pads: map('1:P:VIN 2:O:OUT 3:G:GND') },
  { name: 'MP1584 (SOIC-8E)', n: 8, match: /^MP1584/i, not: /QFN/i, pads: map('1:O:SW 5:G:GND 7:P:VIN') },
  // Sensors and protection.
  { name: 'MCP9700/1 (SOT-23)', n: 3, match: /^MCP970[01]A?T?-.*(TT|SOT)|^MCP970[01]A?T(?!O)/i, not: /TO-?92|SC-?70|LT\b/i, pads: map('1:P:VDD 3:G:GND') },
  { name: 'SRV05-4 (SOT-23-6)', n: 6, match: /^SRV05-4/i, pads: map('2:G:GND 5:P:VCC') },
];

// atopile calls the ground side of a supply lv: c_viso-power-lv is an isolated supply's own ground.
export const gnd = (n: string) => GND.test(base(n)) || /[-._]power-lv(-\d+)?$/i.test(base(n)) || /(^|[-_ ])(GND|VSS|GROUND)$/i.test(base(n)) || (/^(P|A|D|S|C)?(GND|VSS)[A-Z0-9]*(_[A-Z0-9]+)*$/i.test(base(n)) || /(^|_)GND_\d+V\d*$/i.test(base(n))) && !/SENSE|EN$|DET|SW$/i.test(base(n));
// A signal named for the level it runs at (I2C_SDA_3V3, TX_5V) carries a voltage in its name but is not a supply.
const signalNamed = (n: string) => /(^|[_ ])(I2C\d*|SDA|SCL|SCK|SCLK|TXD?|RXD?|SDI|SDO|N?CS|CLK|CLOCK|MOSI|MISO|DATA?|INT|IRQ|N?RST|RESET|GPIO\d*|IO\d+|PWM|ADC|UART\d*|SPI\d*|SWDIO|SWCLK|TMS|TCK|TDO|TDI|CAN_?[HL]|CAN\d*_?[HL]|LIN|RS485_?[AB]|DRV)\d*([_ ]|$)/i.test(base(n))
  // A USB data line named for its side of an ESD chip or block (USB_CONN_N_POWER_BLOCK, USB_MCU_P): POWER names the block, not the net.
  || (/(^|[_ ])USB\d*[_ ]/i.test(base(n)) && /(^|[_ ])(P|N|M|DP|DM|DN|D[+-])([_ ]|$)/i.test(base(n)) && !/VBUS|VCC|VDD|VIN|\d+V\d*/i.test(base(n)))
  // atopile names a net nobody named after a pad on it, module.part-number (power.usb-3): the words before the dot are the module's.
  || /\w\.\w[\w.[\]]*-\d+$/.test(base(n));
// A battery's negative terminal (VBAT_N, BAT_NEG) is the protector's ground (a DW01A's GND pin sits on it), not a supply.
// KiCad's name for a net without one holds a part's reference (Net-(RV9-Pad1)), whose V9 is no voltage.
const unref = (n: string) => base(n).replace(/^NET-\([A-Z]+\d+[A-Z]?-/i, 'NET-');
export const supply = (n: string) => !gnd(n) && !signalNamed(n) && !/^V?BATT?_?(N|NEG|MINUS)$/i.test(base(n)) && ((railVolts(n) ?? 0) > 0 || rail(n) || /VBUS|VBAT|V_?IN|VSYS|VCC|VDD|PWR|POWER|^\+|BATT?(_?P(OS)?)?$|\d+V\d*|V\d+/i.test(unref(n)));

/** SOT-23 small-signal transistors: one pinout from every maker (JEDEC TO-236). */
const SOT23_BJT = /^(2N390[46]|2N2222A?|2N2907A?|2N440[13]|2N5551|2N5401|BC8[0-5]\d|BC846|BC847|BC848|BC849|BC856|BC857|BC858|BC859|BC817|BC807|BC818|BC808|MMBT\d{4}|MMBTA\d\d|PMBT\d{4}|SMBT\d{4}|2SC\d{4}|2SA\d{4}|2SCR\d{3}R|2SAR\d{3}R|S80[45]0|S9013|S9014|S9015|S9012|SS80[45]0|MMBT2222|BCW\d\d|BCX7\d|PBSS\d|ZXT\w*|FMMT\d+)/i;
/** TO-92 JFETs with drain, source, gate on pads 1, 2, 3: onsemi 2N5457/8/9 and J201/J202 datasheets. */
const TO92_JFET_DSG = /^(2N545[789]|MMBF545[789]|J20[12]|MMBFJ20[12])\b/i;
const SOT23_FET = /^(2N7002|BSS138|BSS84|BSS123|AO340[0-9]|AO3413|AO3415|AO3416|SI230[0-9]|SI2312|SI2323|SI2333|DMG230\d|DMG2305|DMN\d{4}|DMP\d{4}|IRLML\d{4}|NTR\d{4}|FDN3\d\d|PMV\d+|BSN20|NX\d{4}|RTR\d+|SSM3K\d+|SSM3J\d+)/i;
const GENERIC = /^Q_([NP]MOS_(GDS|SGD|SDG|DGS|DSG)|(NPN|PNP)_(BCE|CBE|CEB|EBC|ECB))\b/i;
function transistorPins(b: Board): Finding[] {
  const out: Finding[] = [];
  const groups = new Map<string, { refs: string[]; p: Part; bad: string[]; want: string; pkg: string; nets: boolean }>();
  // A library that names its footprint for the part (2SCR512RHZG) is told by the three pads.
  const own = (x: Part) => x.pads.length === 3 && !/SOT|SC-?\d|TO-?\d|TSMT|DFN|SON|DIP|THT/i.test(x.lib ?? '') && (x.lib ?? '').toUpperCase().includes(x.value.toUpperCase().replace(/[^A-Z0-9].*$/, ''));
  const sot23 = (x: Part) => (/SOT-?23(?!-?\d)|TO-?236/i.test(x.lib ?? '') || own(x)) && jedec3(x);
  const to92 = (x: Part) => /TO-?92(?!.*(SOT|SMD))/i.test(x.lib ?? '') && x.pads.filter((q) => /^[123]$/.test(q.num)).length === 3;
  for (const p of b.parts.filter((x) => /^(Q|T|U|IC)\d/i.test(x.ref) && x.pads.length === 3 && (sot23(x) || to92(x)))) {
    const pkg = sot23(p) ? 'SOT-23' : 'TO-92';
    const kind = pkg === 'TO-92' ? (TO92_JFET_DSG.test(p.value) ? 'DSG' : null) : SOT23_FET.test(p.value) ? 'GSD' : SOT23_BJT.test(p.value) ? 'BEC'
      // KiCad's generic symbols say the order in their name: Q_NPN_BCE has the collector on pad 2.
      : pkg === 'SOT-23' && GENERIC.test(p.value) ? (/MOS/i.test(p.value) ? 'GSD' : 'BEC') : null;
    if (!kind) continue;
    // A symbol with no pin names still tells the leg by its net when the nets are named for it (Q1D, Q1_GATE).
    const ref = p.ref.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const byNet = (net?: string) => { const n = base(net ?? '').toUpperCase(); return (n.startsWith(ref) && /^[_-]?([DGSBEC]|DRAIN|GATE|SOURCE|BASE|EMITTER|COLLECTOR)$/.exec(n.slice(ref.length))?.[1]?.[0]) || ''; };
    const nets = p.pads.every((q) => !(q.fn ?? '').trim());
    const name = (q: { fn?: string; net?: string }) => (q.fn ?? '').trim() ? (q.fn ?? '').trim().toUpperCase().replace(/_\d+$/, '').replace(/^(GATE|SOURCE|DRAIN|BASE|EMITTER|COLLECTOR)$/, (m) => m[0]) : byNet(q.net);
    const named = p.pads.map((q) => [q.num, name(q)] as const).filter(([, f]) => /^[GSDBEC]$/.test(f));
    if (named.length !== 3 || new Set(named.map(([, f]) => f)).size !== 3 || !named.every(([, f]) => kind.includes(f))) continue;
    // A footprint made for the symbol's own order (SOT23EBC): its pads 1 and 2 sit in each other's place, and so do the pins.
    if (pkg === 'SOT-23' && crossed(p) && named.every(([n, f]) => kind[[1, 0, 2][+n - 1]] === f)) continue;
    const bad = named.filter(([n, f]) => kind[+n - 1] !== f).map(([n, f]) => `pad ${n} is ${kind[+n - 1]}, drawn as ${f}`);
    if (!bad.length) continue;
    const key = `${p.value}|${named.map(([n, f]) => n + f).join('')}`;
    const g = groups.get(key);
    if (g) g.refs.push(p.ref); else groups.set(key, { refs: [p.ref], p, bad, want: kind, pkg, nets });
  }
  for (const { refs, p, bad, want, pkg, nets } of groups.values()) {
    const who = refs.length === 1 ? `${p.ref} (${p.value})` : `${refs.length} × ${p.value} (${[...refs].sort((x, y) => x.localeCompare(y, undefined, { numeric: true })).slice(0, 3).join(', ')}${refs.length > 3 ? '…' : ''})`;
    const full = want === 'GSD' ? 'gate, source, drain' : want === 'DSG' ? 'drain, source, gate' : 'base, emitter, collector';
    if (GENERIC.test(p.value)) {
      out.push({ rule: 'wiring', severity: 'warn', title: `${who}: pin order hardly any SOT-23 has`, detail: `Nearly every transistor in SOT-23 has pad 1, 2, 3 = ${full}. This symbol numbers them otherwise (${bad.join(', ')}), so an ordinary part would land with two legs swapped. Use ${want === 'BEC' ? p.value.replace(/_[BCE]{3}/i, '_BEC') : p.value.replace(/_[GSD]{3}/i, '_GSD')}, or check the pin order in the datasheet of the exact part you will fit.`, nets: [], at: p.at });
      continue;
    }
    out.push({ rule: 'wiring', severity: 'fail', title: `${who}: pin order does not match ${pkg}`, detail: `In ${pkg}, ${p.value} has pad 1, 2, 3 = ${full}; ${nets ? 'the nets named for its legs land otherwise' : 'the symbol numbers them otherwise'} (${bad.join(', ')}), so the board routes each net to the wrong leg. Fix the pin numbers in the symbol (or pick one that matches the footprint) and re-route.`, nets: [], at: p.at });
  }
  return out;
}

/**
 * An M.2 M-key socket (an NVMe SSD), found by its pads: 1 to 58 and 67 to 75, with 59 to 66 cut away for the key.
 * The PCI Express M.2 spec fixes every pin: ground on 1, 3, 9 … 75, 3.3 V on 2, 4, 12 … 74, PERST# on 50, CLKREQ#
 * on 52, PEWAKE# on 54. A symbol drawn one pin off moves the reset and clock request where the SSD has nothing.
 */
const M2_GND = [1, 3, 9, 15, 21, 27, 33, 39, 45, 51, 57, 71, 73, 75], M2_3V3 = [2, 4, 12, 14, 16, 18, 70, 72, 74];
function m2Key(b: Board): Finding[] {
  const out: Finding[] = [];
  const live = (n: string) => !!n && !/^unconnected-/i.test(n);
  for (const p of b.parts) {
    const nums = new Set(p.pads.map((q) => q.num).filter((n) => /^\d+$/.test(n)).map(Number));
    let ok = true;
    for (let i = 1; i <= 75 && ok; i++) if ((i >= 59 && i <= 66) === nums.has(i)) ok = false;
    if (!ok || [...nums].some((n) => n > 77)) continue;
    const net = (n: number) => p.pads.find((q) => q.num === String(n) && live(q.net))?.net ?? '';
    const bad: string[] = [];
    for (const [re, pin, what] of [[/PERST|PCIE_?RE?SE?T|PE_?RST/i, 50, 'PERST#'], [/CLK_?REQ/i, 52, 'CLKREQ#'], [/PE_?WAKE|PCIE_?WAKE/i, 54, 'PEWAKE#']] as const) {
      const at = p.pads.filter((q) => live(q.net) && re.test(base(q.net)) && q.num !== String(pin));
      if (at.length && !re.test(base(net(pin)))) bad.push(`${what} (${base(at[0].net)}) is on pin ${at[0].num}, not pin ${pin}`);
    }
    const gOnSupply = M2_GND.filter((n) => net(n) && supply(net(n))), pOnGnd = M2_3V3.filter((n) => net(n) && gnd(net(n)));
    if (gOnSupply.length) bad.push(`ground pin${gOnSupply.length > 1 ? 's' : ''} ${gOnSupply.join(', ')} on ${base(net(gOnSupply[0]))}`);
    if (pOnGnd.length) bad.push(`3.3 V pin${pOnGnd.length > 1 ? 's' : ''} ${pOnGnd.join(', ')} on ${base(net(pOnGnd[0]))}`);
    if (!bad.length) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${p.ref}: M.2 M-key pinout: ${bad[0]}`, detail: `${p.ref} (${p.value}) is an M.2 M-key socket (pins 59 to 66 are the key). The M.2 spec fixes its pins: ground on ${M2_GND.join(', ')}; 3.3 V on ${M2_3V3.join(', ')}; PERST# on 50, CLKREQ# on 52, PEWAKE# on 54. Here ${bad.join('; ')}: the SSD sees ${bad.some((x) => /PERST/.test(x)) ? 'no reset and never comes up' : 'its pins in the wrong places'}. Renumber the symbol's pins to the spec.`, nets: [], at: p.at });
  }
  return out;
}

/** A SOT-23 MOSFET's gate, source and drain pads by number (JEDEC: 1 G, 2 S, 3 D), for symbols without pin names. */
export function sot23Fet(p: Part): { g: Part['pads'][number]; s: Part['pads'][number]; d: Part['pads'][number] } | null {
  if (!SOT23_FET.test(p.value) || !/SOT-?23(?!-?\d)/i.test(p.lib ?? '') || !jedec3(p)) return null;
  const at = (n: string) => p.pads.find((q) => q.num === n)!;
  return { g: at('1'), s: at('2'), d: at('3') };
}

/** In a 3-pad SOT-23 footprint numbered as JEDEC does, pad 3 is the lone one across from 1 and 2. A library that numbers them otherwise (some put 2 on its own) cannot be read by pad number. */
export function jedec3(p: Part): boolean {
  const q = p.pads.filter((x) => /^[123]$/.test(x.num));
  if (q.length !== 3) return false;
  const d = (a: Part['pads'][number], c: Part['pads'][number]) => Math.hypot(a.at.x - c.at.x, a.at.y - c.at.y);
  const pairs: [number, number, number][] = [[0, 1, 2], [0, 2, 1], [1, 2, 0]];
  const [, , lone] = pairs.reduce((m, x) => (d(q[x[0]], q[x[1]]) < d(q[m[0]], q[m[1]]) ? x : m));
  return q[lone].num === '3';
}

/** A SOT-23 footprint whose pads 1 and 2 have changed places: seen from the top with pad 3 up, pad 1 is on the left. */
export function crossed(p: Part): boolean {
  const at = (n: string) => p.pads.find((q) => q.num === n)!.at, a = at('1'), c = at('2'), d = at('3');
  const turn = (c.x - a.x) * (d.y - a.y) - (c.y - a.y) * (d.x - a.x);
  return p.side === 'B' ? turn < 0 : turn > 0;
}

/**
 * A three-lead regulator (TO-220, TO-252, SOT-223) on a project library's footprint that gives the tab or the
 * middle lead another number than 2 (1, 3 and the tab 2 is JEDEC's; some libraries number the tab 3): the same part
 * with its pads renumbered by where they sit, 1 left, 2 middle and tab, 3 right, seen from above with the tab up.
 * Null when the drawing does not tell left from right (three leads in a row and no tab).
 */
export function relead(p: Part): Part | null {
  const lib = p.lib ?? '';
  const q = p.pads.filter((x) => /^[123]$/.test(x.num));
  if (/^Package_/i.test(lib) || new Set(q.map((x) => x.num)).size !== 3 || p.pads.some((x) => /^\d+$/.test(x.num) && +x.num > 3)) return p;
  const area = (x: Part['pads'][number]) => (x.w || 0) * (x.h || 0);
  const lead = (n: string) => q.filter((x) => x.num === n).sort((a, c) => area(a) - area(c))[0];
  const tab = q.reduce((m, x) => (area(x) > area(m) ? x : m));
  const others = ['1', '2', '3'].filter((n) => n !== tab.num);
  const [a, c] = others.map(lead);
  if (area(tab) < 4 * Math.max(area(a), area(c))) {
    // No tab: leads in a row, the middle one not numbered 2, could be read from either end.
    const [x, y, z] = ['1', '2', '3'].map(lead);
    const d = (i: typeof x, j: typeof x) => Math.hypot(i.at.x - j.at.x, i.at.y - j.at.y);
    const row = Math.abs(d(x, y) + d(y, z) - d(x, z)) < 0.2, other = Math.abs(d(x, z) + d(z, y) - d(x, y)) < 0.2 || Math.abs(d(y, x) + d(x, z) - d(y, z)) < 0.2;
    return !row && other ? null : p;
  }
  if (tab.num === '2') return p;
  if (/TabUp/i.test(lib)) return null;
  const up = { x: tab.at.x - (a.at.x + c.at.x) / 2, y: tab.at.y - (a.at.y + c.at.y) / 2 };
  const right = (x: typeof a) => (-up.y * x.at.x + up.x * x.at.y) * (p.side === 'B' ? -1 : 1);
  const left = right(a) < right(c) ? a.num : c.num;
  const to = (n: string) => (n === tab.num ? '2' : n === left ? '1' : '3');
  return { ...p, pads: p.pads.map((x) => (/^[123]$/.test(x.num) ? { ...x, num: to(x.num) } : x)) };
}

/**
 * A breakout board's header, whatever chip the part is named for: six or more plated holes in one row 2.54 mm apart,
 * or in two rows of different lengths (a CD74HC4067 board's 8 and 16), which no chip's package has.
 */
export function strip(p: Part): boolean {
  const qs = [...new Map(p.pads.filter((q) => /^\d+$/.test(q.num)).map((q) => [+q.num, q])).entries()].sort((x, y) => x[0] - y[0]).map((x) => x[1]);
  const [a, c] = qs;
  if (qs.length < 6 || !a || !c || qs.some((q) => !q.drill) || Math.abs(Math.hypot(c.at.x - a.at.x, c.at.y - a.at.y) - 2.54) > 0.05) return false;
  const rows = new Map<number, number>();
  for (const q of qs) { const off = Math.round(((q.at.x - a.at.x) * (c.at.y - a.at.y) - (q.at.y - a.at.y) * (c.at.x - a.at.x)) / 2.54); rows.set(off, (rows.get(off) ?? 0) + 1); }
  const n = [...rows.values()];
  return n.length === 1 || (n.length === 2 && Math.abs(n[0]! - n[1]!) > 2);
}

/** A ready-made converter: its input and output each come on a + and a − pin, which no regulator chip has. */
export const converterBoard = (p: Part) => {
  const n = p.pads.flatMap((q) => pinNames(q));
  // All four, and no supply pin of its own: an amplifier or a current sensor has IN+ and IN- too.
  return [/^V?IN_?\+$/, /^V?IN_?-$/, /^V?OUT_?\+$/, /^V?OUT_?-$/].every((k) => n.some((t) => k.test(t))) && !n.some((t) => /^(V|P|A|D)?V(CC|DD|S)\d*[+-]?$|^V[+-]$/.test(t));
};

/** A pad the table does not name (or names as a signal) carrying a net of this kind, as its number. */
function elsewhere(p: Part, po: Pinout, kind: (n: string) => boolean): string | undefined {
  const listed = (n: string) => po.pads[n] && po.pads[n][0] !== 'D' && po.pads[n][0] !== '-';
  return p.pads.find((q) => /^\d+$/.test(q.num) && +q.num <= po.n && !listed(q.num) && q.net && !/^unconnected-/i.test(q.net) && kind(q.net))?.num;
}

export function pinouts(b: Board): Finding[] {
  const out: Finding[] = [];
  const groups = new Map<string, { refs: string[]; po: Pinout; p: Part; bad: string[]; wired?: { n: string; fn: string; net: string }[] }>();
  for (const p0 of b.parts) {
    const id = `${ident(p0)} ${p0.lib ?? ''}`;
    const po = PINOUTS.find((x) => x.match.test(id) && !(x.not && x.not.test(id)));
    if (!po) continue;
    const p = po.n === 3 && /^(AMS1117|78xx)/.test(po.name) ? relead(p0) : p0;
    if (!p) continue;
    // A connector or breakout named for what plugs into it (J5 "ADS1115 breakout", J14 "5x5 Matrix led" on a
    // WS2812 matrix footprint): its pads are the board's header, numbered as the module's pins, not the chip's.
    // A regulator module drawn as the chip (an "LM2596 modül", an AMS1117 on an AMS1117_Modul footprint) is its board's header.
    if (/^(J|P|CN|CON|XS)\d/i.test(p.ref) || /BREAKOUT|MATRIX|MOD(U|Ü)L|\bBOARD\b|HW-?\d{3}/i.test(p.value) || /^(Connector|PinHeader|PinSocket)/i.test(p.lib ?? '') || /MOD(U|Ü)L|BREAKOUT|SOCKET_?1X|MINI_?BUCK|PIN_?HEADER|PIN_?SOCKET/i.test((p.lib ?? '').split(':').pop() ?? '')) continue;
    // A converter board named for its chip, with a pin for each end of its input and output (IN+, IN-, OUT+, OUT-).
    if (converterBoard(p)) continue;
    if (po.n >= 6 && /MSOP|SOIC|SOP|QFN|DFN|SOT|LGA/.test(po.name) && strip(p)) continue;
    const nums = new Set(p.pads.map((q) => q.num));
    if (po.n === 3 && p.pads.filter((q) => /^[123]$/.test(q.num)).length === 3 && /SOT-?23(?!-?\d)/i.test(p.lib ?? '') && !jedec3(p)) continue;
    // A part made in one package only, on a footprint with another number of pads: the wrong footprint.
    const count = new Set(p.pads.filter((q) => /^\d+$/.test(q.num)).map((q) => q.num)).size;
    // A sensor's breakout board drawn as the sensor: supply, ground, SDA and SCL, and little else.
    const board4 = count >= 3 && count <= 7 && ['VCC|VIN|VDD|3V3|5V', 'GND', 'SDA', 'SCL'].every((t) => p.pads.some((q) => pinNames(q).some((x) => new RegExp(`^(${t})$`).test(x))));
    if (po.only && !board4 && count && count !== po.n && count !== po.n + 1 && p.pads.some((q) => q.net && !/^unconnected-/i.test(q.net))) {
      out.push({ rule: 'wiring', severity: 'fail', title: `${p.ref} (${p.value}): ${count}-pad footprint for a ${po.n}-pin part`, detail: `${po.name} comes only in a ${po.only} (${po.n} pins), but ${p.ref}'s footprint has ${count} pads, so its pins land on pads meant for others. Use the ${po.only} footprint and check each pin against the datasheet.`, nets: [], at: p.at });
      continue;
    }
    // The package must be the one the table is for: no pad numbered above its pin count (one more for an exposed or tab pad), and every listed pad there.
    if ([...nums].some((n) => /^\d+$/.test(n) && +n > po.n + 1) || Object.keys(po.pads).some((n) => !nums.has(n))) continue;
    const bad: string[] = [];
    for (const [n, [role, fn]] of Object.entries(po.pads)) {
      const q = p.pads.find((x) => x.num === n);
      // A coil pad left open on a relay whose other pads are wired: the coil is drawn on the wrong pads.
      if (role === 'C' && q && (!q.net || /^unconnected-/i.test(q.net)) && p.pads.filter((x) => x.net && !/^unconnected-/i.test(x.net)).length >= 2) { bad.push(`pad ${n} (${fn}) is open`); continue; }
      if (!q || !q.net || /^unconnected-/i.test(q.net)) continue;
      const net = base(q.net);
      // An op-amp between two supplies whose names give no voltage (VCC on V+, VDD on V−): the lower one can be either.
      // Not where another chip's V+ pin sits on that supply: that says which of the two is the upper one.
      if (role === 'N' && railVolts(q.net) === null && !b.parts.some((x) => x !== p && x.pads.some((y) => y.net === q.net && pinNames(y).some((t) => /^V(CC|S|DD)?\+$/.test(t)))) && Object.entries(po.pads).some(([m, [r]]) => r === 'P' && p.pads.some((x) => x.num === m && x.net !== q.net && supply(x.net)))) continue;
      if ((role === 'G' || role === 'N') && supply(q.net) && !((railVolts(q.net) ?? 0) < 0 || /(^|_)-|NEG|V-|\dV\d*-|VEE|VSS/i.test(net))) bad.push(`pad ${n} (${fn}) on ${net}`);
      else if ((role === 'P' || role === 'O') && (gnd(q.net) || (railVolts(q.net) ?? 0) < 0)) bad.push(`pad ${n} (${fn}) on ${net}`);
      // A supply pad on a signal: a net named as a signal, with no capacitor anywhere on it.
      else if (role === 'P' && !supply(q.net) && /(^|_)(ROW|COL|DATA|DAT|CLK|SDA|SCL|TXD?|RXD?|CS|MOSI|MISO|SCK|LED|BTN|GPIO|IO\d+|PWM|INT|IRQ|ADC|DIN|DOUT|SEG)\d*(_|$)/i.test(net) && !b.parts.some((c) => /^C\d/.test(c.ref) && c.pads.some((x) => x.net === q.net))) bad.push(`pad ${n} (${fn}) on ${net}, a signal`);
      // PWR_STDBY, PWR_CHRG: status lines named for the power stage, not supplies.
      else if (role === 'X' && supply(q.net) && !/(^|_)(STD|CHR)_|STDBY|STBY|CHRG|CHG|CHARG|STAT|DONE|FAULT|FLT|GOOD|PG|LED|EN$/i.test(base(q.net))) bad.push(`pad ${n} (${fn}, an open-drain output) on ${net}`);
      // The ground pad on a signal while ground sits on another pad: the pins are numbered from the wrong end.
      else if (role === 'G' && !gnd(q.net) && !supply(q.net) && (elsewhere(p, po, gnd) ?? '')) bad.push(`pad ${n} (${fn}) on ${net}, and ground on pad ${elsewhere(p, po, gnd)}`);
      // The supply pad on a named signal (one with no capacitor on it) while a supply sits on another pad.
      else if (role === 'P' && !gnd(q.net) && !supply(q.net) && !/^(Net-\(|N-0\d+|unconnected)/i.test(net) && !b.parts.some((c) => /^C\d/.test(c.ref) && c.pads.some((x) => x.net === q.net)) && (elsewhere(p, po, supply) ?? '')) bad.push(`pad ${n} (${fn}) on ${net}, and a supply on pad ${elsewhere(p, po, supply)}`);
      // A CAN transceiver that only listens: TXD held high, and S (silent, pad 8) high with it.
      else if (role === 'D' && fn === 'TXD' && /^CAN /.test(po.name) && supply(q.net) && supply(p.pads.find((x) => x.num === '8')?.net ?? '')) continue;
      else if (role === 'D' && (gnd(q.net) || supply(q.net))) bad.push(`pad ${n} (${fn}) on ${net}`);
    }
    // Every ground pad the table names left open, on a package with no exposed pad: the chip has no ground.
    const gp = Object.entries(po.pads).filter(([, [r]]) => r === 'G').map(([n]) => p.pads.find((q) => q.num === n));
    const open = (q?: { net: string }) => !q || !q.net || /^unconnected-/i.test(q.net);
    // Not where the pad's own name is ground: the numbers agree, and the open pin is told as one.
    if (gp.length && gp.every(open) && !(/^(U|IC)\d/.test(p.ref) && gp.some((q) => q && /^[ADPS]?GND|^VSS/.test(pinNames(q)[0] ?? ''))) && !p.pads.some((q) => +q.num > po.n && !open(q) && gnd(q.net)) && p.pads.some((q) => !open(q))) bad.push(`${gp.length > 1 ? 'every ground pad' : `pad ${Object.entries(po.pads).find(([, [r]]) => r === 'G')![0]} (ground)`} left unconnected`);
    // Native USB on the wrong module pins.
    if (po.usb) {
      const DP = /(^|_)(D\+|DP|D_P|USB_?P|USB_?DP)$/i, DM = /(^|_)(D-|DM|DN|D_N|D_M|USB_?[MN]|USB_?D[MN])$/i;
      // Only where the pads carry no pin names: with names, the USB-pin rule in wiring.ts reads them already.
      for (const q of p.pads.filter((x) => x.net && !/^unconnected-/i.test(x.net) && !(x.fn ?? '').trim())) {
        const nm = base(q.net).toUpperCase();
        const want = DP.test(nm) ? po.usb.dp : DM.test(nm) ? po.usb.dm : null;
        if (want && q.num !== want) bad.push(`USB ${DP.test(nm) ? 'D+' : 'D−'} (${base(q.net)}) is on pad ${q.num}, where only pad ${want} carries it`);
      }
    }
    // A regulator's output on a higher supply than its input: in and out swapped.
    const io = (r: Role) => Object.entries(po.pads).filter(([, [x]]) => x === r).map(([n]) => p.pads.find((q) => q.num === n)?.net ?? '').find((n) => n && !/^unconnected-/i.test(n));
    const vi = io('P'), vo = io('O');
    if (vi && vo && beyond(railVolts(vo) ?? 0, railVolts(vi) ?? 99)) bad.push(`the output pad on ${base(vo)} and the input pad on ${base(vi)}`);
    if (!bad.length) continue;
    // Every part of one value is drawn from the same symbol and footprint: told once, naming them all.
    const key = `${po.name}|${p.value}|${p.lib}`;
    const g = groups.get(key);
    // The symbol names these pads as the datasheet does: the numbers are right, and it is the wiring that is wrong.
    const plain = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const wired = bad.map((t) => { const m = /^pad (\S+) \(([^)]*)\) on (\S+)$/.exec(t); const q = m && p.pads.find((x) => x.num === m[1]); return m && q && pinNames(q).some((t2) => plain(t2.replace(new RegExp(`_${m[1]}$`), '')) === plain(m[2])) ? { n: m[1], fn: m[2], net: m[3] } : null; }).filter((x) => !!x);
    if (g) g.refs.push(p.ref); else groups.set(key, { refs: [p.ref], po, p, bad, ...(wired.length === bad.length ? { wired } : {}) });
  }
  out.push(...transistorPins(b));
  out.push(...m2Key(b));
  const onSupply = groundOnSupply(b);
  out.push(...onSupply);
  for (const { refs, po, p, bad, wired } of groups.values()) {
    const who = refs.length === 1 ? `${p.ref} (${p.value})` : `${refs.length} × ${p.value} (${[...refs].sort((x, y) => x.localeCompare(y, undefined, { numeric: true })).slice(0, 3).join(', ')}${refs.length > 3 ? '…' : ''})`;
    if (wired) {
      // Its ground pins on a supply are told already, by the part.
      if (wired.every((w) => /GND|VSS/.test(w.fn)) && refs.every((r) => onSupply.some((f) => f.title.startsWith(`${r} (`)))) continue;
      const cs = wired.length === 1 && /(^|_|~\{?)(CS|SS|CE|NCS|CSN)\}?$/i.test(wired[0].fn) && !gnd(p.pads.find((q) => q.num === wired[0].n)!.net);
      const list = wired.slice(0, 4).map((w) => `pad ${w.n} (${w.fn}) is on ${w.net}`).join(', ');
      out.push({ rule: 'wiring', severity: 'fail', title: `${who}: ${wired.slice(0, 2).map((w) => `${w.fn} on ${w.net}`).join(', ')}`, detail: `On ${p.ref}, ${list}. The symbol and the datasheet agree on what that pin is, so this is how the board is wired. ${cs ? 'A chip select is active low: tied to its supply, the chip is never selected and never answers, and a microcontroller that starts from that flash does not start. Run it to the pin that drives it, with a pull-up of about 10 kΩ to the supply if you want one.' : 'A signal, supply or ground pin tied to the wrong one of these cannot do its job, and may be damaged: check the wire on that pin in the schematic.'}`, nets: [...new Set(wired.map((w) => p.pads.find((q) => q.num === w.n)!.net))], at: p.pads.find((q) => q.num === wired[0].n)!.at });
      continue;
    }
    out.push({ rule: 'wiring', severity: 'fail', title: `${who}: pads do not match the ${po.name} pinout`, detail: `On the real ${po.name}, ${bad.slice(0, 4).join(', ')}${bad.length > 4 ? ` and ${bad.length - 4} more` : ''}${refs.length > 1 ? ` (on ${p.ref}; the same on ${refs.length - 1} more)` : ''}. The symbol or footprint numbers its pins differently from the datasheet, so the board is routed to the wrong pads: check the pin numbers in the symbol and footprint against the datasheet and re-route.`, nets: [], at: p.at });
  }
  return out;
}

/**
 * A chip whose ground pins and supply pins, by their names, are on one supply net: it has no voltage across it (an
 * STM32 with every VSS on +3.3V). Not a chip with another ground pin that is on ground (the L293D's VSS is a supply).
 */
function groundOnSupply(b: Board): Finding[] {
  const out: Finding[] = [];
  const live = (n: string) => !!n && !/^unconnected-/i.test(n);
  for (const p of b.parts) {
    if (!/^(U|IC)\d/i.test(p.ref)) continue;
    // The 16-pin DS3231's pins 5 to 12 are marked N.C., but its datasheet says they must go to ground.
    if (/^DS3231(?!MZ)/i.test(p.value) && new Set(p.pads.map((q) => q.num)).size === 16) {
      const open = p.pads.filter((q) => +q.num >= 5 && +q.num <= 12 && !live(q.net));
      if (open.length) out.push({ rule: 'wiring', severity: 'warn', title: `${p.ref} (${p.value}): N.C. pins not grounded`, detail: `The DS3231 datasheet says its N.C. pins (5 to 12) must be connected to ground, and ${open.length === 1 ? `pin ${open[0].num} is` : `${open.length} of them are`} left open. Connect them to the ground pour.`, nets: [], at: p.at });
    }
    const name = (q: { fn?: string; num: string }) => (q.fn ?? '').toUpperCase().replace(/[~{}\s]/g, '').replace(new RegExp(`_${q.num.replace(/[^A-Z0-9]/gi, '')}$`, 'i'), '');
    const g = p.pads.filter((q) => live(q.net) && /^([ADP]?GND|VSSA?)\d*$/.test(name(q)));
    const v = p.pads.filter((q) => live(q.net) && /^([AD]?V(CC|DD)A?|VDDIO|IOVDD)\d*$/.test(name(q)));
    const net = g[0]?.net;
    if (!net || !v.length || !supply(net) || (railVolts(net) ?? 0) < 0 || g.some((q) => q.net !== net) || !v.some((q) => q.net === net)) continue;
    const nums = [...new Set(g.map((q) => q.num))];
    out.push({ rule: 'wiring', severity: 'fail', title: `${p.ref} (${p.value}): ground pins on ${base(net)}`, detail: `${p.ref}'s ${nums.length > 1 ? `ground pins (${nums.slice(0, 6).join(', ')})` : `ground pin (${nums[0]})`} and its ${name(v.find((q) => q.net === net)!)} pin are both on ${base(net)}, so the chip has no voltage across it and cannot run. Connect the ground pins to ground.`, nets: [net], at: p.at });
  }
  return out;
}

/** The hand-checked pinout for a part, when the table above has one (the KiCad library check then leaves it alone). */
/**
 * An op-amp the table knows, on a footprint of its pin count with no pin names: its supply pads by the datasheet
 * (V+ on 8 of a dual, 4 of a quad). A net named for a voltage on another pad (VREF_1V65 on an input) is a signal.
 */
export function opampSupplies(p: Part): Set<string> | null {
  if (p.pads.some((q) => (q.fn ?? '').trim())) return null;
  const id = `${ident(p)} ${p.lib ?? ''}`;
  const po = PINOUTS.find((x) => / op-amp /.test(` ${x.name} `) && x.match.test(id) && !(x.not && x.not.test(id)));
  if (!po) return null;
  const count = new Set(p.pads.filter((q) => /^\d+$/.test(q.num)).map((q) => q.num)).size;
  if (count !== po.n) return null;
  return new Set(Object.entries(po.pads).filter(([, [r]]) => r === 'P' || r === 'N').map(([n]) => n));
}

export const handPinout = (p: Part): boolean => {
  const id = `${ident(p)} ${p.lib ?? ''}`;
  return PINOUTS.some((x) => x.match.test(id) && !(x.not && x.not.test(id))) || SOT23_FET.test(p.value) || SOT23_BJT.test(p.value);
};
