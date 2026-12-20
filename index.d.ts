export class ComtradeError extends Error { line: number | null; }
export type DataType = 'ASCII' | 'BINARY' | 'BINARY32' | 'FLOAT32';
export const DATA_TYPES: readonly DataType[];
/** Reserved missing-analog markers; they parse as NaN and NaN writes back as the marker. */
export const MISSING_ANALOG: Readonly<Record<DataType, number>>;
export interface AnalogChannel { index:number; id:string; phase:string; component:string; unit:string;
  a:number; b:number; skewUs:number; min:number; max:number; primary:number; secondary:number; ps:'P'|'S'; }
export interface DigitalChannel { index:number; id:string; phase:string; component:string; normalState:0|1; }
export interface ComtradeDate { year:number; month:number; day:number; hour:number; minute:number;
  second:number; microsecond:number; nanosecond:number; epochMs:number; raw:string; }
export interface SampleRate { rateHz:number; endSample:number; }
export interface Cfg { stationName:string; recDevId:string; revisionYear:1991|1999|2013;
  analogChannels:AnalogChannel[]; digitalChannels:DigitalChannel[]; lineFrequencyHz:number;
  sampleRates:SampleRate[]; startTime:ComtradeDate; triggerTime:ComtradeDate; dataType:DataType;
  timeMult:number; timeCode:string|null; localCode:string|null; tmqCode:string|null;
  leapSec:number|null; extraLines:string[]; }
export interface Sample { n:number; timestampUs:number|null; analog:number[]; digital:number[]; }
export interface Record_ { cfg:Cfg; samples:Sample[]; hdr:string|null; inf:string|null; }
export type { Record_ as ComtradeRecord };
export function decodeText(input:string|Uint8Array|ArrayBuffer):string;
export function toBytes(input:Uint8Array|ArrayBuffer|ArrayBufferView):Uint8Array;
export function parseComtradeDate(date:string,time:string,revisionYear:number,line?:number|null):ComtradeDate;
export function parseCfg(input:string|Uint8Array|ArrayBuffer):Cfg;
export function writeCfg(cfg:Cfg):string;
export function scaledValue(channel:AnalogChannel,raw:number):number;
export function primaryValue(channel:AnalogChannel,raw:number):number;
export function sampleTimes(cfg:Cfg,count:number):Float64Array;
export function binaryRecordSize(cfg:Cfg):number;
export function parseDat(cfg:Cfg,input:string|Uint8Array|ArrayBuffer,opts?:{strict?:boolean}):Sample[];
export function writeDat(cfg:Cfg,samples:Sample[]):Uint8Array;
export function parseRecord(parts:{cfg:string|Uint8Array;dat:string|Uint8Array;hdr?:string|Uint8Array|null;inf?:string|Uint8Array|null},opts?:{strict?:boolean}):Record_;
export function parseCff(input:Uint8Array|ArrayBuffer,opts?:{strict?:boolean}):Record_;
export function writeCff(record:Record_):Uint8Array;
export function analogSeries(record:Record_,opts?:{primary?:boolean}):{channel:AnalogChannel;values:Float64Array}[];
