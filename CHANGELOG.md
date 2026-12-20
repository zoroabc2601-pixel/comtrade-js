# Changelog

## 0.1.1 (unreleased)

Real-world validation against 111 anonymised OscGrid relay oscillograms
(503k samples, FLOAT32) and the python-comtrade sample records found
three gaps, each fixed failing-first:

- Missing-analog markers are now honoured in every DAT encoding
  (ASCII `99999`, empty field in 1991, BINARY `-32768`, BINARY32
  `-2147483648`, FLOAT32 most-negative float): they parse as `NaN`
  instead of scaling into a plausible-looking fault spike, and writing
  a `NaN` analog emits the marker again (byte-exact for binary).
  Exported as `MISSING_ANALOG`. Note `-32768`/`-2147483648` can no
  longer round-trip as real samples — the standard reserves them.
- Placeholder/anonymised dates in years 0-99 (e.g. `01/01/0001`) no
  longer shift to 1900-1999 in `epochMs` (`Date.UTC` maps 0-99 there).
- `0x1A` (SUB) DOS-EOF padding after the last CFG line or ASCII DAT
  row is ignored, as it already was for binary DAT tails.

## 0.1.0 (unreleased)

- Initial release: CFG parser/writer for IEEE C37.111 revisions 1991, 1999
  and 2013 (channels, scaling, PS ratios, multi-rate table, timemult,
  2013 time-code/time-quality lines, BOM and Latin-1 station names).
- DAT reader/writer for ASCII, BINARY (int16), BINARY32 (int32) and
  FLOAT32, including missing-timestamp markers, digital bit packing
  across 16-bit words, and 0x1A tail padding.
- CFF (2013 combined file) reader/writer with CFG/HDR/INF/DAT sections
  and declared binary byte counts.
- Scaling helpers (`scaledValue`, `primaryValue`), multi-rate
  `sampleTimes`, columnar `analogSeries`, strict endsamp checking, and
  `ComtradeError` with CFG/DAT line numbers for malformed input.
