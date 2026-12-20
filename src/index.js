// comtrade-js — zero-dependency COMTRADE (IEEE C37.111 / IEC 60255-24)
// reader/writer: CFG (1991/1999/2013), DAT (ASCII/BINARY/BINARY32/
// FLOAT32) and the 2013 combined CFF container. Sans-I/O: bytes/text in,
// typed objects out. No filesystem, no network.

export class ComtradeError extends Error {
  constructor(message, line = null) {
    super(line == null ? message : `line ${line}: ${message}`);
    this.name = 'ComtradeError';
    this.line = line;
  }
}

const MAX_CHANNELS = 10000;
const MAX_SAMPLES = 100_000_000;
export const DATA_TYPES = Object.freeze(['ASCII', 'BINARY', 'BINARY32', 'FLOAT32']);
// Reserved missing-analog markers: the most negative value of each binary
// type (and 99999 / an empty field in ASCII). They are not samples; they
// parse as NaN and NaN writes back as the marker, byte-exact.
export const MISSING_ANALOG = Object.freeze({
  ASCII: 99999, BINARY: -32768, BINARY32: -2147483648,
  FLOAT32: -3.4028234663852886e38,
});

// ---------- text decoding ----------
// Relay files in the wild are UTF-8 (sometimes BOM'd) or Latin-1.
// Recorders that pad text files like DOS append 0x1A (SUB) after the last
// line; it is an EOF marker, never content.
const stripEofPadding = (text) => text.replace(/(?:[\u001a\0][ \t\r\n]*)+$/, '');

export function decodeText(input) {
  if (typeof input === 'string') return stripEofPadding(input.replace(/^\uFEFF/, ''));
  const bytes = toBytes(input);
  let b = bytes;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
  try {
    return stripEofPadding(new TextDecoder('utf-8', { fatal: true }).decode(b));
  } catch {
    return stripEofPadding(new TextDecoder('iso-8859-1').decode(b));
  }
}

export function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new ComtradeError('expected Uint8Array/ArrayBuffer');
}

// ---------- field helpers ----------
function num(s, line, what) {
  if (s === undefined || s.trim() === '') throw new ComtradeError(`missing ${what}`, line);
  const v = Number(s);
  if (!Number.isFinite(v)) throw new ComtradeError(`invalid ${what}: ${JSON.stringify(s)}`, line);
  return v;
}
function int(s, line, what) {
  const v = num(s, line, what);
  if (!Number.isInteger(v)) throw new ComtradeError(`${what} must be an integer: ${JSON.stringify(s)}`, line);
  return v;
}
const optNum = (s, line, what, dflt) => (s === undefined || s.trim() === '' ? dflt : num(s, line, what));

// dd/mm/yyyy (1999/2013) or mm/dd/yy (1991), hh:mm:ss[.fraction]
export function parseComtradeDate(dateStr, timeStr, revisionYear, line = null) {
  const d = String(dateStr ?? '').trim().split('/');
  const t = String(timeStr ?? '').trim().split(':');
  if (d.length !== 3 || t.length !== 3) throw new ComtradeError(`invalid date/time: ${dateStr},${timeStr}`, line);
  let day, month, year;
  if (revisionYear === 1991 && d[2].length <= 2) {
    month = int(d[0], line, 'month'); day = int(d[1], line, 'day');
    const yy = int(d[2], line, 'year'); year = yy >= 70 ? 1900 + yy : 2000 + yy;
  } else {
    day = int(d[0], line, 'day'); month = int(d[1], line, 'month'); year = int(d[2], line, 'year');
  }
  const hour = int(t[0], line, 'hour'), minute = int(t[1], line, 'minute');
  const secParts = t[2].split('.');
  const second = int(secParts[0], line, 'second');
  const frac = (secParts[1] ?? '').padEnd(9, '0').slice(0, 9);
  if (!/^\d*$/.test(secParts[1] ?? '')) throw new ComtradeError('invalid fractional seconds', line);
  const microsecond = Number(frac.slice(0, 6));
  const nanosecond = Number(frac.slice(6, 9));
  if (year < 0 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60)
    throw new ComtradeError(`date/time out of range: ${dateStr},${timeStr}`, line);
  // Date.UTC maps years 0-99 to 1900-1999; anonymised records carry
  // placeholder dates like 01/01/0001, so set the full year explicitly.
  const chk = new Date(0);
  chk.setUTCFullYear(year, month - 1, day);
  chk.setUTCHours(hour, minute, Math.min(second, 59), Math.floor(microsecond / 1000));
  const ms = chk.getTime();
  if (chk.getUTCDate() !== day || chk.getUTCMonth() !== month - 1)
    throw new ComtradeError(`nonexistent calendar date: ${dateStr}`, line);
  return { year, month, day, hour, minute, second, microsecond, nanosecond, epochMs: ms,
           raw: `${String(dateStr).trim()},${String(timeStr).trim()}` };
}

function formatDate(dt, revisionYear) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const frac = p(dt.microsecond ?? 0, 6) + (dt.nanosecond ? p(dt.nanosecond, 3) : '');
  const time = `${p(dt.hour)}:${p(dt.minute)}:${p(dt.second)}.${frac}`;
  return revisionYear === 1991
    ? `${p(dt.month)}/${p(dt.day)}/${p(dt.year % 100)},${time}`
    : `${p(dt.day)}/${p(dt.month)}/${p(dt.year, 4)},${time}`;
}

// ---------- CFG ----------
export function parseCfg(input) {
  const text = decodeText(input);
  const lines = text.split(/\r\n|\r|\n/).map((l) => l.replace(/[\u001a\0]+$/, ''));
  // Drop trailing blank lines only; interior blanks are errors via field checks.
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  if (lines.length < 2) throw new ComtradeError('CFG too short', 1);
  let i = 0;
  const next = () => {
    if (i >= lines.length) throw new ComtradeError('unexpected end of CFG', i + 1);
    return { fields: lines[i].split(','), line: i + 1, raw: lines[i++] };
  };

  const head = next();
  const stationName = (head.fields[0] ?? '').trim();
  const recDevId = (head.fields[1] ?? '').trim();
  let revisionYear = 1991;
  if (head.fields[2] !== undefined && head.fields[2].trim() !== '') {
    revisionYear = int(head.fields[2], head.line, 'revision year');
    if (![1991, 1999, 2013].includes(revisionYear))
      throw new ComtradeError(`unsupported revision year ${revisionYear}`, head.line);
  }

  const counts = next();
  const total = int(counts.fields[0], counts.line, 'total channels');
  const parseCount = (s, suffix) => {
    const m = /^\s*(\d+)\s*([AD])?\s*$/i.exec(s ?? '');
    if (!m || (m[2] && m[2].toUpperCase() !== suffix))
      throw new ComtradeError(`invalid channel count: ${JSON.stringify(s)}`, counts.line);
    return Number(m[1]);
  };
  const nAnalog = parseCount(counts.fields[1], 'A');
  const nDigital = parseCount(counts.fields[2], 'D');
  if (total !== nAnalog + nDigital)
    throw new ComtradeError(`channel counts disagree: ${total} != ${nAnalog}+${nDigital}`, counts.line);
  if (total > MAX_CHANNELS) throw new ComtradeError(`too many channels: ${total}`, counts.line);

  const analogChannels = [];
  for (let k = 0; k < nAnalog; k++) {
    const { fields: f, line } = next();
    if (f.length < 10) throw new ComtradeError(`analog channel needs >=10 fields, got ${f.length}`, line);
    const ps = (f[12] ?? 'P').trim().toUpperCase() || 'P';
    if (ps !== 'P' && ps !== 'S') throw new ComtradeError(`PS flag must be P or S: ${ps}`, line);
    analogChannels.push({
      index: int(f[0], line, 'analog index'), id: (f[1] ?? '').trim(),
      phase: (f[2] ?? '').trim(), component: (f[3] ?? '').trim(), unit: (f[4] ?? '').trim(),
      a: num(f[5], line, 'a'), b: num(f[6], line, 'b'), skewUs: optNum(f[7], line, 'skew', 0),
      min: num(f[8], line, 'min'), max: num(f[9], line, 'max'),
      primary: optNum(f[10], line, 'primary', 1), secondary: optNum(f[11], line, 'secondary', 1),
      ps,
    });
  }
  const digitalChannels = [];
  for (let k = 0; k < nDigital; k++) {
    const { fields: f, line } = next();
    if (f.length < 2) throw new ComtradeError('digital channel needs >=2 fields', line);
    const y = f[4] === undefined || f[4].trim() === '' ? 0 : int(f[4], line, 'normal state');
    if (y !== 0 && y !== 1) throw new ComtradeError(`normal state must be 0/1: ${y}`, line);
    digitalChannels.push({
      index: int(f[0], line, 'digital index'), id: (f[1] ?? '').trim(),
      phase: (f[2] ?? '').trim(), component: (f[3] ?? '').trim(), normalState: y,
    });
  }

  const freqLine = next();
  const lineFrequencyHz = optNum(freqLine.fields[0], freqLine.line, 'line frequency', 0);
  const nratesLine = next();
  const nrates = int(nratesLine.fields[0], nratesLine.line, 'nrates');
  if (nrates < 0 || nrates > 1000) throw new ComtradeError(`invalid nrates ${nrates}`, nratesLine.line);
  const sampleRates = [];
  for (let k = 0; k < nrates; k++) {
    const { fields: f, line } = next();
    const rateHz = num(f[0], line, 'sampling rate');
    const endSample = int(f[1], line, 'endsamp');
    if (rateHz <= 0) throw new ComtradeError('sampling rate must be > 0', line);
    if (endSample < 1) throw new ComtradeError('endsamp must be >= 1', line);
    if (sampleRates.length && endSample <= sampleRates[sampleRates.length - 1].endSample)
      throw new ComtradeError('endsamp must strictly increase', line);
    sampleRates.push({ rateHz, endSample });
  }

  const start = next(), trigger = next();
  const startTime = parseComtradeDate(start.fields[0], start.fields[1], revisionYear, start.line);
  const triggerTime = parseComtradeDate(trigger.fields[0], trigger.fields[1], revisionYear, trigger.line);

  let dataType = 'ASCII', timeMult = 1, timeCode = null, localCode = null, tmqCode = null, leapSec = null;
  if (i < lines.length && lines[i].trim() !== '') {
    const ft = next();
    dataType = (ft.fields[0] ?? '').trim().toUpperCase();
    if (!DATA_TYPES.includes(dataType)) throw new ComtradeError(`unknown data type: ${dataType}`, ft.line);
  }
  if (i < lines.length && lines[i].trim() !== '') {
    const tm = next();
    timeMult = num(tm.fields[0], tm.line, 'timemult');
    if (timeMult <= 0) throw new ComtradeError('timemult must be > 0', tm.line);
  }
  if (revisionYear === 2013 && i < lines.length && lines[i].trim() !== '') {
    const tc = next();
    timeCode = (tc.fields[0] ?? '').trim(); localCode = (tc.fields[1] ?? '').trim();
    if (i < lines.length && lines[i].trim() !== '') {
      const tq = next();
      tmqCode = (tq.fields[0] ?? '').trim();
      leapSec = tq.fields[1] === undefined || tq.fields[1].trim() === '' ? null : int(tq.fields[1], tq.line, 'leapsec');
    }
  }
  const extraLines = lines.slice(i).filter((l) => l.trim() !== '');

  return { stationName, recDevId, revisionYear, analogChannels, digitalChannels,
           lineFrequencyHz, sampleRates, startTime, triggerTime, dataType, timeMult,
           timeCode, localCode, tmqCode, leapSec, extraLines };
}

const fmtNum = (v) => {
  if (!Number.isFinite(v)) throw new ComtradeError(`cannot write non-finite number ${v}`);
  return Number.isInteger(v) ? String(v) : String(v);
};
const cleanField = (s) => String(s ?? '').replace(/[,\r\n]/g, ' ').trim();

export function writeCfg(cfg) {
  const rev = cfg.revisionYear ?? 2013;
  const out = [];
  out.push(rev === 1991 && !cfg.recDevId
    ? cleanField(cfg.stationName)
    : `${cleanField(cfg.stationName)},${cleanField(cfg.recDevId)},${rev}`);
  out.push(`${cfg.analogChannels.length + cfg.digitalChannels.length},${cfg.analogChannels.length}A,${cfg.digitalChannels.length}D`);
  for (const c of cfg.analogChannels) {
    const base = [c.index, cleanField(c.id), cleanField(c.phase), cleanField(c.component),
      cleanField(c.unit), fmtNum(c.a), fmtNum(c.b), fmtNum(c.skewUs ?? 0), fmtNum(c.min), fmtNum(c.max)];
    if (rev !== 1991) base.push(fmtNum(c.primary ?? 1), fmtNum(c.secondary ?? 1), c.ps ?? 'P');
    out.push(base.join(','));
  }
  for (const c of cfg.digitalChannels)
    out.push([c.index, cleanField(c.id), cleanField(c.phase), cleanField(c.component), c.normalState ?? 0].join(','));
  out.push(fmtNum(cfg.lineFrequencyHz ?? 0));
  out.push(String(cfg.sampleRates.length));
  for (const r of cfg.sampleRates) out.push(`${fmtNum(r.rateHz)},${r.endSample}`);
  out.push(formatDate(cfg.startTime, rev), formatDate(cfg.triggerTime, rev));
  if (rev !== 1991 || (cfg.dataType && cfg.dataType !== 'ASCII')) out.push(cfg.dataType ?? 'ASCII');
  if (rev !== 1991) out.push(fmtNum(cfg.timeMult ?? 1));
  if (rev === 2013 && (cfg.timeCode != null || cfg.localCode != null)) {
    out.push(`${cfg.timeCode ?? ''},${cfg.localCode ?? ''}`);
    if (cfg.tmqCode != null || cfg.leapSec != null) out.push(`${cfg.tmqCode ?? ''},${cfg.leapSec ?? ''}`);
  }
  return out.join('\r\n') + '\r\n';
}

// ---------- scaling ----------
export const scaledValue = (channel, raw) => channel.a * raw + channel.b;
export function primaryValue(channel, raw) {
  const v = scaledValue(channel, raw);
  if (channel.ps !== 'S') return v;
  if (!channel.secondary) throw new ComtradeError('secondary ratio is zero');
  return v * (channel.primary / channel.secondary);
}

// Sample times (seconds from first sample) from the multi-rate table.
// Rate segment k covers samples (prevEnd, endSample]; time carries forward.
export function sampleTimes(cfg, count) {
  const times = new Float64Array(count);
  if (!cfg.sampleRates.length) return times; // non-uniform: use DAT timestamps
  let seg = 0, prevEnd = 0, prevTime = 0;
  for (let n = 1; n <= count; n++) {
    while (seg < cfg.sampleRates.length - 1 && n > cfg.sampleRates[seg].endSample) {
      prevTime += (cfg.sampleRates[seg].endSample - prevEnd) / cfg.sampleRates[seg].rateHz;
      prevEnd = cfg.sampleRates[seg].endSample; seg++;
    }
    times[n - 1] = prevTime + (n - 1 - prevEnd) / cfg.sampleRates[seg].rateHz;
  }
  return times;
}

// ---------- DAT ----------
export function binaryRecordSize(cfg) {
  const analogBytes = cfg.dataType === 'BINARY' ? 2 : 4;
  return 8 + cfg.analogChannels.length * analogBytes + Math.ceil(cfg.digitalChannels.length / 16) * 2;
}

export function parseDat(cfg, input, { strict = false } = {}) {
  return cfg.dataType === 'ASCII' ? parseAsciiDat(cfg, input, strict) : parseBinaryDat(cfg, input, strict);
}

function checkCount(cfg, samples, strict) {
  if (samples.length > MAX_SAMPLES) throw new ComtradeError('too many samples');
  const declared = cfg.sampleRates.length ? cfg.sampleRates[cfg.sampleRates.length - 1].endSample : null;
  if (strict && declared != null && declared !== samples.length)
    throw new ComtradeError(`sample count ${samples.length} != declared endsamp ${declared}`);
  return samples;
}

function parseAsciiDat(cfg, input, strict) {
  const text = decodeText(input);
  const samples = [];
  const rows = text.split(/\r\n|\r|\n/);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r].trim().replace(/[\u001a\0]+$/, '');
    if (row === '') continue;
    const f = row.split(',');
    const need = 2 + cfg.analogChannels.length + cfg.digitalChannels.length;
    if (f.length < need) throw new ComtradeError(`DAT row needs ${need} fields, got ${f.length}`, r + 1);
    const n = int(f[0], r + 1, 'sample number');
    // Empty timestamp = missing in ASCII (4294967295 is a real value here).
    const timestampUs = f[1].trim() === '' ? null : num(f[1], r + 1, 'timestamp') * cfg.timeMult;
    const analog = [], digital = [];
    for (let k = 0; k < cfg.analogChannels.length; k++) {
      const field = f[2 + k].trim();
      // Missing analog: 99999 (1999+), an empty field in 1991.
      const missing = cfg.revisionYear === 1991 ? field === '' : field === '99999';
      analog.push(missing ? NaN : num(field, r + 1, 'analog value'));
    }
    for (let k = 0; k < cfg.digitalChannels.length; k++) {
      const v = int(f[2 + cfg.analogChannels.length + k], r + 1, 'digital value');
      if (v !== 0 && v !== 1) throw new ComtradeError(`digital value must be 0/1: ${v}`, r + 1);
      digital.push(v);
    }
    samples.push({ n, timestampUs, analog, digital });
  }
  return checkCount(cfg, samples, strict);
}

function parseBinaryDat(cfg, input, strict) {
  let bytes = toBytes(input);
  // Some recorders pad the tail with 0x1A (Ctrl-Z / DOS EOF).
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0x1a) end--;
  const recSize = binaryRecordSize(cfg);
  if (recSize <= 0) throw new ComtradeError('invalid record size');
  if (end % recSize !== 0) {
    // Only accept the 0x1A trim if it made the length exact; else report truncation.
    if (bytes.length % recSize === 0) end = bytes.length;
    else throw new ComtradeError(`binary DAT length ${bytes.length} is not a multiple of record size ${recSize} (truncated?)`);
  }
  const count = end / recSize;
  if (count > MAX_SAMPLES) throw new ComtradeError('too many samples');
  const view = new DataView(bytes.buffer, bytes.byteOffset, end);
  const samples = new Array(count);
  for (let s = 0; s < count; s++) {
    let o = s * recSize;
    const n = view.getUint32(o, true); o += 4;
    const rawTs = view.getUint32(o, true); o += 4;
    const timestampUs = rawTs === 0xffffffff ? null : rawTs * cfg.timeMult;
    const analog = new Array(cfg.analogChannels.length);
    for (let k = 0; k < analog.length; k++) {
      if (cfg.dataType === 'BINARY') { analog[k] = view.getInt16(o, true); o += 2; }
      else if (cfg.dataType === 'BINARY32') { analog[k] = view.getInt32(o, true); o += 4; }
      else { analog[k] = view.getFloat32(o, true); o += 4; }
      if (analog[k] === MISSING_ANALOG[cfg.dataType]) analog[k] = NaN;
    }
    const digital = new Array(cfg.digitalChannels.length);
    for (let w = 0; w * 16 < digital.length; w++) {
      const word = view.getUint16(o, true); o += 2;
      for (let bit = 0; bit < 16 && w * 16 + bit < digital.length; bit++)
        digital[w * 16 + bit] = (word >> bit) & 1;
    }
    samples[s] = { n, timestampUs, analog, digital };
  }
  return checkCount(cfg, samples, strict);
}

export function writeDat(cfg, samples) {
  if (cfg.dataType === 'ASCII') {
    const rows = samples.map((s) => [
      s.n, s.timestampUs == null ? '' : fmtNum(s.timestampUs / cfg.timeMult),
      ...s.analog.map((v) => Number.isNaN(v)
        ? (cfg.revisionYear === 1991 ? '' : String(MISSING_ANALOG.ASCII)) : fmtNum(v)),
      ...s.digital.map((d) => (d ? 1 : 0)),
    ].join(','));
    return new TextEncoder().encode(rows.join('\r\n') + (rows.length ? '\r\n' : ''));
  }
  const recSize = binaryRecordSize(cfg);
  const buf = new ArrayBuffer(recSize * samples.length);
  const view = new DataView(buf);
  samples.forEach((s, idx) => {
    let o = idx * recSize;
    view.setUint32(o, s.n >>> 0, true); o += 4;
    view.setUint32(o, s.timestampUs == null ? 0xffffffff : Math.round(s.timestampUs / cfg.timeMult) >>> 0, true); o += 4;
    for (const raw of s.analog) {
      const v = Number.isNaN(raw) ? MISSING_ANALOG[cfg.dataType] : raw;
      if (!Number.isFinite(v) && cfg.dataType !== 'FLOAT32')
        throw new ComtradeError(`cannot write non-finite analog value ${raw}`);
      if (cfg.dataType === 'BINARY') { view.setInt16(o, v, true); o += 2; }
      else if (cfg.dataType === 'BINARY32') { view.setInt32(o, v, true); o += 4; }
      else { view.setFloat32(o, v, true); o += 4; }
    }
    for (let w = 0; w * 16 < s.digital.length; w++) {
      let word = 0;
      for (let bit = 0; bit < 16 && w * 16 + bit < s.digital.length; bit++)
        if (s.digital[w * 16 + bit]) word |= 1 << bit;
      view.setUint16(o, word, true); o += 2;
    }
  });
  return new Uint8Array(buf);
}

// ---------- whole record + CFF ----------
export function parseRecord({ cfg, dat, hdr = null, inf = null }, opts) {
  const config = parseCfg(cfg);
  const samples = parseDat(config, dat, opts);
  return { cfg: config, samples, hdr: hdr == null ? null : decodeText(hdr), inf: inf == null ? null : decodeText(inf) };
}

// CFF (2013): sections headed `--- file type: CFG ---`; a binary DAT
// section declares its byte count: `--- file type: DAT BINARY: 1234 ---`.
export function parseCff(input, opts) {
  const bytes = toBytes(input);
  const sections = {};
  const marker = /---\s*file type:\s*([A-Za-z]+)(?:\s+([A-Za-z0-9]+))?\s*(?::\s*(\d+))?\s*---/g;
  // Scan markers in a Latin-1 view so byte offsets stay 1:1.
  const latin = new TextDecoder('iso-8859-1').decode(bytes);
  // Sequential scan: a declared binary DAT length is skipped over, so
  // marker-like bytes inside binary samples cannot fake a section.
  let pos = 0;
  while (pos < bytes.length) {
    marker.lastIndex = pos;
    const m = marker.exec(latin);
    if (!m) break;
    if (latin.slice(pos, m.index).trim() !== '' && Object.keys(sections).length === 0)
      throw new ComtradeError('garbage before first CFF section');
    const type = m[1].toUpperCase();
    let start = m.index + m[0].length;
    if (latin.startsWith('\r\n', start)) start += 2; else if (latin[start] === '\n' || latin[start] === '\r') start += 1;
    const declared = m[3] !== undefined ? Number(m[3]) : null;
    let end;
    if (declared != null) {
      end = start + declared;
      if (end > bytes.length) throw new ComtradeError(`CFF ${type} section declares ${declared} bytes but file is truncated`);
      pos = end;
    } else {
      marker.lastIndex = start;
      const nxt = marker.exec(latin);
      end = nxt ? nxt.index : bytes.length;
      pos = end;
      while (end > start && (bytes[end - 1] === 0x0a || bytes[end - 1] === 0x0d)) end--;
    }
    sections[type] = bytes.subarray(start, end);
    if (m[2]) sections[`${type}_FORMAT`] = m[2].toUpperCase();
  }
  if (!Object.keys(sections).length) throw new ComtradeError('no CFF section markers found');
  if (!sections.CFG) throw new ComtradeError('CFF has no CFG section');
  if (!sections.DAT) throw new ComtradeError('CFF has no DAT section');
  return parseRecord({ cfg: sections.CFG, dat: sections.DAT, hdr: sections.HDR ?? null, inf: sections.INF ?? null }, opts);
}

export function writeCff(record) {
  const enc = new TextEncoder();
  const cfgText = writeCfg(record.cfg);
  const datBytes = writeDat(record.cfg, record.samples);
  const parts = [enc.encode(`--- file type: CFG ---\r\n${cfgText}`)];
  if (record.hdr != null) parts.push(enc.encode(`--- file type: HDR ---\r\n${record.hdr}\r\n`));
  if (record.inf != null) parts.push(enc.encode(`--- file type: INF ---\r\n${record.inf}\r\n`));
  if (record.cfg.dataType === 'ASCII') {
    parts.push(enc.encode('--- file type: DAT ---\r\n'), datBytes);
  } else {
    parts.push(enc.encode(`--- file type: DAT ${record.cfg.dataType}: ${datBytes.length} ---\r\n`), datBytes, enc.encode('\r\n'));
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Columnar convenience: scaled engineering values per analog channel.
export function analogSeries(record, { primary = false } = {}) {
  return record.cfg.analogChannels.map((ch, k) => {
    const col = new Float64Array(record.samples.length);
    record.samples.forEach((s, i) => { col[i] = primary ? primaryValue(ch, s.analog[k]) : scaledValue(ch, s.analog[k]); });
    return { channel: ch, values: col };
  });
}
