import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCfg, writeCfg, parseDat, writeDat, parseRecord, parseCff, writeCff,
  scaledValue, primaryValue, sampleTimes, analogSeries, binaryRecordSize,
  parseComtradeDate, ComtradeError } from '../src/index.js';

const CFG2013 = [
  'North Substation,RELAY-7,2013',
  '5,3A,2D',
  '1,IA,A,BAY1,A,0.5,-10,0,-32768,32767,1000,5,S',
  '2,VA,A,BAY1,kV,0.01,0,12.5,-32768,32767,132,0.11,S',
  '3,IN,N,BAY1,A,1,0,0,-100,100,1,1,P',
  '1,BRK_OPEN,,BAY1,0',
  '2,TRIP,,BAY1,0',
  '50',
  '2',
  '4000,4',
  '500,6',
  '17/12/2026,10:30:00.123456',
  '17/12/2026,10:30:00.223456',
  'BINARY',
  '1',
  '+05:30,+05:30',
  '4,0',
].join('\r\n') + '\r\n';

const SAMPLES = [
  { n: 1, timestampUs: 0, analog: [100, 6600, -5], digital: [1, 0] },
  { n: 2, timestampUs: 250, analog: [-100, -6600, 5], digital: [1, 1] },
  { n: 3, timestampUs: 500, analog: [0, 0, 0], digital: [0, 1] },
  { n: 4, timestampUs: 750, analog: [32767, -32767, 100], digital: [0, 0] },
  { n: 5, timestampUs: 2750, analog: [10, 20, 30], digital: [1, 1] },
  { n: 6, timestampUs: 4750, analog: [11, 21, 31], digital: [0, 0] },
];

test('parses 2013 CFG header, channels, rates, times, time codes', () => {
  const cfg = parseCfg(CFG2013);
  assert.equal(cfg.stationName, 'North Substation');
  assert.equal(cfg.recDevId, 'RELAY-7');
  assert.equal(cfg.revisionYear, 2013);
  assert.equal(cfg.analogChannels.length, 3);
  assert.equal(cfg.digitalChannels.length, 2);
  assert.equal(cfg.analogChannels[0].a, 0.5);
  assert.equal(cfg.analogChannels[1].skewUs, 12.5);
  assert.equal(cfg.analogChannels[0].ps, 'S');
  assert.equal(cfg.lineFrequencyHz, 50);
  assert.deepEqual(cfg.sampleRates, [{ rateHz: 4000, endSample: 4 }, { rateHz: 500, endSample: 6 }]);
  assert.equal(cfg.dataType, 'BINARY');
  assert.equal(cfg.timeMult, 1);
  assert.equal(cfg.timeCode, '+05:30');
  assert.equal(cfg.tmqCode, '4');
  assert.equal(cfg.leapSec, 0);
  assert.equal(cfg.startTime.microsecond, 123456);
  assert.equal(cfg.triggerTime.epochMs - cfg.startTime.epochMs, 100);
});

test('scaling: a*x+b and S->primary ratio, P unchanged', () => {
  const cfg = parseCfg(CFG2013);
  assert.equal(scaledValue(cfg.analogChannels[0], 100), 40);
  assert.equal(primaryValue(cfg.analogChannels[0], 100), 40 * 200);
  assert.equal(primaryValue(cfg.analogChannels[2], 7), 7);
  assert.ok(Math.abs(primaryValue(cfg.analogChannels[1], 6600) - 66 * 1200) < 1e-9);
});

test('BINARY DAT exact bytes and round-trip', () => {
  const cfg = parseCfg(CFG2013);
  assert.equal(binaryRecordSize(cfg), 8 + 6 + 2);
  const bytes = writeDat(cfg, SAMPLES);
  assert.equal(bytes.length, 16 * 6);
  // sample1: n=1, ts=0, 100, 6600, -5, digital bits 01
  assert.deepEqual([...bytes.subarray(0, 16)],
    [1,0,0,0, 0,0,0,0, 100,0, 0xC8,0x19, 0xFB,0xFF, 1,0]);
  assert.deepEqual(parseDat(cfg, bytes), SAMPLES);
});

test('digital packing across 16-bit word boundary (17 channels)', () => {
  const cfg = parseCfg(CFG2013.replace('5,3A,2D', '20,3A,17D')
    .replace('2,TRIP,,BAY1,0', Array.from({length:16},(_,i)=>`${i+2},D${i+2},,BAY1,0`).join('\r\n')));
  const digital = Array.from({length:17},(_,i)=> i===0||i===16 ? 1 : 0);
  const s = [{ n:1, timestampUs:0, analog:[1,2,3], digital }];
  const bytes = writeDat(cfg, s);
  assert.equal(binaryRecordSize(cfg), 8 + 6 + 4);
  assert.equal(bytes[14], 1); assert.equal(bytes[15], 0);
  assert.equal(bytes[16], 1); assert.equal(bytes[17], 0);
  assert.deepEqual(parseDat(cfg, bytes), s);
});

test('BINARY32 and FLOAT32 round-trip incl. extremes/NaN', () => {
  for (const type of ['BINARY32', 'FLOAT32']) {
    const cfg = parseCfg(CFG2013.replace('BINARY', type));
    const s = [{ n: 4294967295, timestampUs: null, analog: type==='FLOAT32' ? [1.5, -0.25, NaN] : [2147483647, -2147483647, 0], digital: [1, 0] }];
    const back = parseDat(cfg, writeDat(cfg, s));
    assert.equal(back[0].n, 4294967295);
    assert.equal(back[0].timestampUs, null); // 0xFFFFFFFF = missing in binary
    if (type === 'FLOAT32') { assert.equal(back[0].analog[0], 1.5); assert.ok(Number.isNaN(back[0].analog[2])); }
    else assert.deepEqual(back[0].analog, s[0].analog);
  }
});

test('ASCII DAT: empty timestamp missing, 4294967295 is a real value', () => {
  const cfg = parseCfg(CFG2013.replace('BINARY', 'ASCII'));
  const dat = '1,,100,6600,-5,1,0\r\n2,4294967295,-100,-6600,5,1,1\r\n';
  const s = parseDat(cfg, dat);
  assert.equal(s[0].timestampUs, null);
  assert.equal(s[1].timestampUs, 4294967295);
  assert.deepEqual(parseDat(cfg, writeDat(cfg, s)), s);
});

test('timemult scales timestamps both ways', () => {
  const cfg = parseCfg(CFG2013.replace('\r\nBINARY\r\n1\r\n', '\r\nBINARY\r\n0.001\r\n'));
  const s = parseDat(cfg, writeDat(cfg, [{ n:1, timestampUs: 2.5, analog:[0,0,0], digital:[0,0] }]));
  assert.equal(s[0].timestampUs, 2.5);
});

test('multi-rate sampleTimes carries time across segments', () => {
  const cfg = parseCfg(CFG2013);
  const t = sampleTimes(cfg, 6);
  assert.deepEqual([...t], [0, 0.00025, 0.0005, 0.00075, 0.001, 0.003]);
});

test('CFG write/parse round-trip (2013)', () => {
  const cfg = parseCfg(CFG2013);
  assert.deepEqual(parseCfg(writeCfg(cfg)), cfg);
});

test('1999 CFG without 2013 lines; 1991 minimal CFG', () => {
  const cfg99 = parseCfg(CFG2013.replace(',2013', ',1999').split('\r\n').slice(0, 15).join('\r\n'));
  assert.equal(cfg99.revisionYear, 1999);
  assert.equal(cfg99.timeCode, null);
  const cfg91 = parseCfg([
    'Old Station', '2,1A,1D', '1,IA,A,,A,2,0,0,-10,10', '1,BRK,,',
    '60', '1', '1000,2', '12/17/99,01:02:03.000000', '12/17/99,01:02:03.500000',
  ].join('\n'));
  assert.equal(cfg91.revisionYear, 1991);
  assert.equal(cfg91.dataType, 'ASCII');
  assert.equal(cfg91.startTime.year, 1999);
  assert.equal(cfg91.startTime.month, 12);
  assert.equal(cfg91.analogChannels[0].primary, 1);
  assert.equal(cfg91.digitalChannels[0].normalState, 0);
});

test('BOM, LF-only and Latin-1 station names', () => {
  assert.equal(parseCfg('\uFEFF' + CFG2013.replaceAll('\r\n', '\n')).stationName, 'North Substation');
  const latin = new TextEncoder().encode(CFG2013.replace('North Substation', 'Station'));
  latin[7] = 0xe9; // é in Latin-1, invalid UTF-8 alone
  assert.ok(parseCfg(latin).stationName.includes('é'));
});

test('CFF round-trip with HDR/INF and binary DAT', () => {
  const cfg = parseCfg(CFG2013);
  const rec = { cfg, samples: SAMPLES, hdr: 'Fault on feeder 3', inf: '[device]\nmodel=RELAY-7' };
  const back = parseCff(writeCff(rec));
  assert.deepEqual(back.samples, SAMPLES);
  assert.deepEqual(back.cfg, cfg);
  assert.equal(back.hdr, 'Fault on feeder 3');
  assert.equal(back.inf, '[device]\nmodel=RELAY-7');
});

test('CFF ASCII DAT and marker-like bytes inside binary DAT', () => {
  const cfgA = parseCfg(CFG2013.replace('BINARY', 'ASCII'));
  const recA = { cfg: cfgA, samples: SAMPLES, hdr: null, inf: null };
  assert.deepEqual(parseCff(writeCff(recA)).samples, SAMPLES);
  // Binary payload containing the literal marker text must not fake a section:
  // declared byte count is skipped over.
  const cfg = parseCfg(CFG2013);
  const dat = writeDat(cfg, SAMPLES);
  const markerBytes = new TextEncoder().encode('--- file type: CFG ---');
  const payload = new Uint8Array(dat.length + markerBytes.length);
  payload.set(dat); payload.set(markerBytes, dat.length);
  const cff = writeCff({ cfg, samples: SAMPLES, hdr: null, inf: null });
  // Rebuild manually with padded declared length
  const head = new TextEncoder().encode(`--- file type: CFG ---\r\n${writeCfg(cfg)}--- file type: DAT BINARY: ${payload.length} ---\r\n`);
  const full = new Uint8Array(head.length + payload.length);
  full.set(head); full.set(payload, head.length);
  assert.throws(() => parseCff(full), /not a multiple/); // parsed as DAT, not as new CFG
  assert.equal(parseCff(cff).samples.length, 6);
});

test('parseRecord + analogSeries primary/secondary', () => {
  const rec = parseRecord({ cfg: CFG2013, dat: writeDat(parseCfg(CFG2013), SAMPLES) });
  const sec = analogSeries(rec), pri = analogSeries(rec, { primary: true });
  assert.equal(sec[0].values[0], 40);
  assert.equal(pri[0].values[0], 8000);
  assert.equal(sec[0].channel.id, 'IA');
});

test('0x1A tail padding accepted, real truncation rejected', () => {
  const cfg = parseCfg(CFG2013);
  const bytes = writeDat(cfg, SAMPLES);
  const padded = new Uint8Array(bytes.length + 5);
  padded.set(bytes); padded.fill(0x1a, bytes.length);
  assert.equal(parseDat(cfg, padded).length, 6);
  assert.throws(() => parseDat(cfg, bytes.subarray(0, bytes.length - 1)), ComtradeError);
  assert.throws(() => parseDat(cfg, new Uint8Array([1,2,3])), /not a multiple/);
});

test('hostile/malformed CFG rejected with line numbers', () => {
  const bad = [
    CFG2013.replace('5,3A,2D', '6,3A,2D'),                 // count mismatch
    CFG2013.replace('5,3A,2D', '10001,10001A,0D'),         // channel cap
    CFG2013.replace(',2013', ',2050'),                     // bad revision
    CFG2013.replace('0.5,-10', 'x,-10'),                   // bad a
    CFG2013.replace(',S\r\n2,VA', ',X\r\n2,VA'),           // bad PS
    CFG2013.replace('4000,4', '4000,4\r\n3000,4'),         // endsamp not increasing (via nrates mismatch path)
    CFG2013.replace('17/12/2026,10:30:00.123456', '31/02/2026,10:30:00.0'), // nonexistent date
    CFG2013.replace('BINARY', 'ZIP'),                      // bad data type
    'only-one-line',
    '',
  ];
  for (const b of bad) assert.throws(() => parseCfg(b), ComtradeError, JSON.stringify(b.slice(0, 40)));
  try { parseCfg(bad[3]); assert.unreachable(); } catch (e) { assert.equal(e.line, 3); }
});

test('hostile DAT rejected; strict endsamp check', () => {
  const cfgA = parseCfg(CFG2013.replace('BINARY', 'ASCII'));
  assert.throws(() => parseDat(cfgA, '1,0,1,2\r\n'), /needs 7 fields/);
  assert.throws(() => parseDat(cfgA, '1,0,1,2,3,2,0\r\n'), /0\/1/);
  assert.throws(() => parseDat(cfgA, 'x,0,1,2,3,0,0\r\n'), ComtradeError);
  const cfg = parseCfg(CFG2013);
  assert.throws(() => parseDat(cfg, writeDat(cfg, SAMPLES.slice(0, 3)), { strict: true }), /endsamp/);
  assert.equal(parseDat(cfg, writeDat(cfg, SAMPLES), { strict: true }).length, 6);
});

test('CFF malformed: no markers, missing DAT, truncated declared section', () => {
  assert.throws(() => parseCff(new TextEncoder().encode('hello')), /no CFF/);
  assert.throws(() => parseCff(new TextEncoder().encode(`--- file type: CFG ---\r\n${writeCfg(parseCfg(CFG2013))}`)), /no DAT/);
  assert.throws(() => parseCff(new TextEncoder().encode(
    `--- file type: CFG ---\r\n${writeCfg(parseCfg(CFG2013))}--- file type: DAT BINARY: 9999 ---\r\nabc`)), /truncated/);
});

test('date parsing: nanoseconds, leap second clamp, invalid', () => {
  const d = parseComtradeDate('01/01/2027', '00:00:00.123456789', 2013);
  assert.equal(d.microsecond, 123456);
  assert.equal(d.nanosecond, 789);
  assert.equal(parseComtradeDate('31/12/2026', '23:59:60.000000', 2013).second, 60);
  assert.throws(() => parseComtradeDate('32/01/2027', '00:00:00', 2013), ComtradeError);
  assert.throws(() => parseComtradeDate('01/13/2027', '00:00:00', 2013), ComtradeError);
});

test('empty DAT, zero digital channels, nrates=0', () => {
  const cfg = parseCfg(CFG2013.replace('5,3A,2D', '3,3A,0D')
    .replace('1,BRK_OPEN,,BAY1,0\r\n2,TRIP,,BAY1,0\r\n', '')
    .replace('2\r\n4000,4\r\n500,6', '0'));
  assert.equal(cfg.sampleRates.length, 0);
  assert.deepEqual(parseDat(cfg, new Uint8Array(0)), []);
  assert.deepEqual([...sampleTimes(cfg, 3)], [0, 0, 0]);
  const s = [{ n: 1, timestampUs: 0, analog: [1, 2, 3], digital: [] }];
  assert.deepEqual(parseDat(cfg, writeDat(cfg, s)), s);
});
