# comtrade-js

Zero-dependency JavaScript (ESM, Node >= 18, browser-safe) reader/writer
for **COMTRADE** — IEEE C37.111 / IEC 60255-24, the format protection
relays and disturbance recorders use to save oscillography (phase
currents/voltages plus breaker/trip contacts) when a power-system fault
trips a feeder.

Python (`comtrade`), Rust and C++ all have COMTRADE libraries;
JavaScript — where utility dashboards, Node-RED flows and browser-based
fault viewers live — has had no small standalone library to depend on,
only parsers embedded inside viewer apps. `comtrade-js` fills that gap
with no dependencies and hand-written TypeScript types.

This is a **sans-I/O codec**: bytes/text in, typed objects out. File
picking, upload, plotting and phasor/RMS analysis stay in your code.

> Safety: COMTRADE files describe real grid equipment and fault events.
> Treat records from operational substations as sensitive operational
> data, and never feed parsed values back into protection settings
> without independent engineering review.

## Install

```sh
npm install comtrade-js
```

## Usage

```js
import { parseRecord, parseCff, analogSeries, sampleTimes } from 'comtrade-js';

// Classic pair: .cfg (text) + .dat (bytes or text)
const record = parseRecord({ cfg: cfgText, dat: datBytes });

// Or the 2013 single-file container:
const record2 = parseCff(cffBytes);

console.log(record.cfg.stationName, record.cfg.revisionYear);
console.log(record.samples.length, 'samples');

// Engineering units, converted to the primary side of the CT/VT:
for (const { channel, values } of analogSeries(record, { primary: true }))
  console.log(channel.id, channel.unit, values[0]);

// Seconds from first sample, honouring multi-rate (nrates > 1) tables:
const t = sampleTimes(record.cfg, record.samples.length);
```

Writing (e.g. exporting a trimmed or synthetic record):

```js
import { writeCfg, writeDat, writeCff } from 'comtrade-js';
const cfgText = writeCfg(record.cfg);
const datBytes = writeDat(record.cfg, record.samples);
const cffBytes = writeCff(record); // single file, CFG+HDR+INF+DAT
```

## What's covered

- **CFG** revisions **1991, 1999, 2013**: station/device, analog channels
  (`a`, `b`, skew, min/max, primary/secondary ratios, P/S flag), digital
  channels (normal state), line frequency, multi-rate sampling table,
  start/trigger timestamps (µs and ns fractions), data type, `timemult`,
  and the 2013 time-code/local-code + time-quality/leap-second lines.
  UTF-8 BOM and Latin-1 station names, CRLF or LF.
- **DAT** in all four encodings: `ASCII`, `BINARY` (int16 analogs),
  `BINARY32` (int32), `FLOAT32`; digital states packed 16 per word;
  missing-timestamp markers (`0xFFFFFFFF` binary, empty field ASCII —
  in ASCII that number is a real timestamp); missing-analog markers
  (`99999` ASCII, empty field in 1991, the most negative value of each
  binary type) parse as `NaN` and `NaN` writes back as the marker, so
  a gap never scales into a fake fault spike; `0x1A` tail padding from
  recorders that pad like DOS (CFG, ASCII and binary DAT alike).
- **CFF** combined files: CFG/HDR/INF/DAT sections, declared binary
  byte counts (skipped over, so marker-like bytes inside binary samples
  can't fake a section).
- **Scaling**: `value = a·x + b`, and S-flagged channels converted to
  primary units via `primary/secondary` — miss this and a 132 kV bus
  reads as 66 V.
- **Timing**: multi-rate `sampleTimes` carries time forward across rate
  segments instead of restarting at `i / rate`. Anonymised records with
  placeholder dates (e.g. `01/01/0001`) keep their real year in
  `epochMs` instead of shifting to 1901.
- **Hostile input**: channel/sample caps, count and `endsamp`
  consistency (opt-in `strict`), truncated binary detection, calendar
  validation, and `ComtradeError` carrying the CFG/DAT line number.

## Limits

- HDR/INF sections are returned as text, not parsed (the standard
  leaves HDR human-readable; INF is INI-like and app-specific).
- Proprietary vendor extensions beyond the three revisions are not
  interpreted; unknown trailing CFG lines are preserved in
  `cfg.extraLines`.
- Sample timestamps are exposed as recorded (µs × `timemult`); aligning
  records from different devices using the 2013 time codes is left to
  the caller.

## License

MIT
