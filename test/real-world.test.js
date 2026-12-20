// Quirks first seen in real/external records (synthetic minimal fixtures
// derived from them; no sample data is committed here):
// - anonymised OscGrid oscillograms: empty station/device, spaces after
//   commas, Cyrillic units, and placeholder start/trigger dates in year
//   0001, which must not silently become 1901 in epochMs.
// - vendor text files padded with 0x1A (SUB / DOS EOF) after the last
//   CFG line and after the last ASCII DAT row.
// - the standard's missing-analog markers (ASCII 99999, empty in 1991,
//   BINARY -32768, BINARY32 -2147483648, FLOAT32 most-negative float):
//   these are reserved values, not samples, and must surface as NaN so
//   scaling cannot turn them into a plausible-looking fault spike.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCfg, writeCfg, parseDat, writeDat, parseRecord,
  analogSeries, parseComtradeDate } from '../src/index.js';

const ANON_CFG = [
  ', , 2013',
  '3, 2A, 1D',
  '1, I | Bus-1 | phase: A, A, , А, 0.5, 0, 0, -32767, 32767, 40, 1, S',
  '2, U | BusBar-1 | phase: A, A, , В, 0.25, 0, 0, 0, 0, 60, 1, S',
  '1, IFB | Bus-1 | open, , , 0',
  '50',
  '1',
  '2000, 3',
  '01/01/0001, 01:01:01.000000',
  '01/01/0001, 01:01:01.000000',
  'FLOAT32',
  '1',
  '0, 0',
  '0, 0',
].join('\n') + '\n';

test('anonymised record: empty station, Cyrillic units, year-0001 dates stay year 1', () => {
  const cfg = parseCfg(ANON_CFG);
  assert.equal(cfg.stationName, '');
  assert.equal(cfg.recDevId, '');
  assert.equal(cfg.analogChannels[0].unit, 'А');
  assert.equal(cfg.analogChannels[1].min, 0);
  assert.equal(cfg.analogChannels[1].max, 0);
  assert.equal(cfg.startTime.year, 1);
  const d = new Date(cfg.startTime.epochMs);
  assert.equal(d.getUTCFullYear(), 1);
  assert.equal(d.toISOString(), '0001-01-01T01:01:01.000Z');
  assert.equal(cfg.triggerTime.epochMs, cfg.startTime.epochMs);
  // CFG write/parse round-trip keeps the placeholder date intact.
  assert.deepEqual(parseCfg(writeCfg(cfg)), cfg);
  assert.ok(writeCfg(cfg).includes('01/01/0001,01:01:01.000000'));
});

test('epochMs for years 0-99 is not shifted to 1900-1999', () => {
  for (const [raw, year] of [['01/01/0000', 0], ['29/02/0004', 4], ['31/12/0099', 99]]) {
    const d = parseComtradeDate(raw, '00:00:00', 2013);
    assert.equal(new Date(d.epochMs).getUTCFullYear(), year, raw);
  }
  // Ordinary years are unchanged.
  assert.equal(parseComtradeDate('17/12/2026', '10:30:00', 2013).epochMs,
    Date.UTC(2026, 11, 17, 10, 30, 0));
});

test('0x1A padding after last CFG line and last ASCII DAT row is ignored', () => {
  const sub = '\u001a'.repeat(7);
  assert.equal(parseCfg(ANON_CFG.replace(/\n$/, '') + sub).revisionYear, 2013);
  assert.equal(parseCfg(ANON_CFG + sub + '\r\n').leapSec, 0);
  const cfg = parseCfg(ANON_CFG.replace('FLOAT32', 'ASCII'));
  const dat = '1,0,10,20,1\r\n2,500,-10,-20,0' + sub + '\r\n';
  const samples = parseDat(cfg, dat);
  assert.equal(samples.length, 2);
  assert.deepEqual(samples[1].analog, [-10, -20]);
  assert.deepEqual(samples[1].digital, [0]);
});

test('missing-analog markers parse as NaN in every DAT encoding', () => {
  const base = ANON_CFG.replace('2000, 3', '2000, 2');
  // ASCII: 99999 is missing, 99998 is a real (if large) value.
  const cfgA = parseCfg(base.replace('FLOAT32', 'ASCII'));
  const a = parseDat(cfgA, '1,0,99999,99998,0\r\n2,500, 99999 ,-99999,1\r\n');
  assert.ok(Number.isNaN(a[0].analog[0]));
  assert.equal(a[0].analog[1], 99998);
  assert.ok(Number.isNaN(a[1].analog[0]));
  assert.equal(a[1].analog[1], -99999);
  // Scaled series must show a gap, not a*99999+b.
  const rec = parseRecord({ cfg: base.replace('FLOAT32', 'ASCII'),
    dat: '1,0,99999,4,0\r\n2,500,2,4,0\r\n' });
  assert.ok(Number.isNaN(analogSeries(rec)[0].values[0]));
  assert.equal(analogSeries(rec)[0].values[1], 1);

  // Binary encodings: most-negative value of the type is reserved.
  const markers = { BINARY: -32768, BINARY32: -2147483648, FLOAT32: -3.4028234663852886e38 };
  for (const [type, marker] of Object.entries(markers)) {
    const cfg = parseCfg(base.replace('FLOAT32', type));
    const raw = [{ n: 1, timestampUs: 0, analog: [marker, 7], digital: [1] },
                 { n: 2, timestampUs: 500, analog: [8, marker], digital: [0] }];
    // Hand-build via writeDat of the marker values themselves, then read back.
    const back = parseDat(cfg, writeDat(cfg, raw));
    assert.ok(Number.isNaN(back[0].analog[0]), type);
    assert.equal(back[0].analog[1], 7, type);
    assert.ok(Number.isNaN(back[1].analog[1]), type);
  }
});

test('writing NaN analog emits the missing marker, byte-exact round-trip', () => {
  const base = ANON_CFG.replace('2000, 3', '2000, 1');
  const sample = [{ n: 1, timestampUs: 0, analog: [NaN, 7], digital: [1] }];
  const cfgA = parseCfg(base.replace('FLOAT32', 'ASCII'));
  assert.equal(new TextDecoder().decode(writeDat(cfgA, sample)), '1,0,99999,7,1\r\n');
  assert.ok(Number.isNaN(parseDat(cfgA, writeDat(cfgA, sample))[0].analog[0]));

  const expectBytes = {
    BINARY: [1,0,0,0, 0,0,0,0, 0x00,0x80, 7,0, 1,0],
    BINARY32: [1,0,0,0, 0,0,0,0, 0x00,0x00,0x00,0x80, 7,0,0,0, 1,0],
    FLOAT32: [1,0,0,0, 0,0,0,0, 0xff,0xff,0x7f,0xff, 0,0,0xe0,0x40, 1,0],
  };
  for (const [type, bytes] of Object.entries(expectBytes)) {
    const cfg = parseCfg(base.replace('FLOAT32', type));
    assert.deepEqual([...writeDat(cfg, sample)], bytes, type);
    const back = parseDat(cfg, new Uint8Array(bytes));
    assert.ok(Number.isNaN(back[0].analog[0]), type);
    assert.deepEqual([...writeDat(cfg, back)], bytes, `${type} re-write`);
  }
});

test('1991 ASCII DAT: empty analog field is missing, written back empty', () => {
  const cfg91 = parseCfg([
    'Old Station', '2,1A,1D', '1,IA,A,,A,2,0,0,-99998,99998', '1,BRK,,',
    '60', '1', '1000,2', '12/17/99,01:02:03.000000', '12/17/99,01:02:03.500000',
  ].join('\n'));
  const samples = parseDat(cfg91, '1,0,,1\n2,1000,5,0\n');
  assert.ok(Number.isNaN(samples[0].analog[0]));
  assert.equal(samples[1].analog[0], 5);
  assert.equal(new TextDecoder().decode(writeDat(cfg91, samples)),
    '1,0,,1\r\n2,1000,5,0\r\n');
});
