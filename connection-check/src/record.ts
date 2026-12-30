import type {ChimeResult} from './chime.js';
import type {Vibration} from './feedback.js';
import {messages, type Messages} from './i18n.js';
import type {CandidateKind} from './signal.js';

export type Role = 'show' | 'read';

export interface SpeedResult {
  /** Median and worst round trip, in milliseconds. */
  readonly rttMedian: number;
  readonly rttMax: number;
  readonly megabytesPerSecond: number;
}

export interface CheckRecord {
  readonly startedAt: Date;
  /** Which attempt this is since the page was opened, and how long after opening it began. */
  readonly attempt: number;
  readonly secondsSinceOpened: number;
  /** The page was opened from the other device's QR code. */
  readonly openedByLink: boolean;
  /** The devices faced each other and did the rest by themselves. */
  readonly face?: boolean;
  role: Role;
  readonly ice: 'lan' | 'stun';
  readonly maxVersion: number;
  readonly cameraBeforeCode: boolean;
  userAgent: string;
  peerUserAgent?: string;
  camera: string;
  /** How this device could tell the user that codes were read. */
  vibration?: Vibration;
  /** Whether this device rang on success. A device that is muted cannot be told from here. */
  chime?: ChimeResult;
  ownCodes?: number;
  readCodes?: number;
  gatheringCompleted?: boolean;
  candidates?: Partial<Record<CandidateKind, number>>;
  /** Seconds from the start of the attempt. */
  readonly times: {
    pageLinkDone?: number;
    cameraReady?: number;
    aligned?: number;
    codeShown?: number;
    codeHidden?: number;
    firstCodeRead?: number;
    codeRead?: number;
    connected?: number;
    finished?: number;
  };
  /** How often the devices lost sight of each other after they were aligned. */
  lost?: number;
  /** How large this device showed its codes when it stopped showing them, in percent of the room for them. */
  codeSize?: number;
  selectedPair?: string;
  sent?: SpeedResult;
  peerSent?: SpeedResult;
  result: 'connected' | 'failed' | 'incomplete';
  error?: string;
}

/** The record as Markdown for an issue comment. Holds no address and no pairing code. */
export function formatRecord(record: CheckRecord, network: string, note: string, {rearMode, faceMode, record: text}: Messages = messages): string {
  const {times} = record;
  const seconds = (value: number | undefined): string => (value === undefined ? '—' : text.seconds(value.toFixed(1)));
  const speed = (value: SpeedResult | undefined): string =>
    value
      ? text.speed(value.rttMedian.toFixed(1), value.rttMax.toFixed(1), value.megabytesPerSecond.toFixed(1))
      : text.unchecked;
  const candidates =
    Object.entries(record.candidates ?? {})
      .map(([kind, count]) => `${kind} ${count}`)
      .join(', ') || '—';
  const rows: [string, string][] = [
    [text.date, record.startedAt.toISOString()],
    [text.begin, text.began(record.secondsSinceOpened.toFixed(1), record.attempt, record.openedByLink)],
    [text.result, text.results[record.result] + (record.error ? `: ${record.error}` : '')],
    [text.mode, record.face ? faceMode : rearMode],
    [text.role, record.role === 'show' ? text.showsFirst : text.readsFirst],
    [text.device, record.userAgent],
    [text.peer, record.peerUserAgent ?? '—'],
    [text.network, network],
    ['ICE', record.ice],
    [text.camera, record.camera],
    [text.vibration, record.vibration ? text.vibrations[record.vibration] : '—'],
    [text.chime, record.chime ? text.chimes[record.chime] : '—'],
    [text.cameraFirst, record.cameraBeforeCode ? text.yes : text.no],
    [text.maxVersion, String(record.maxVersion)],
    [text.codeSize, record.codeSize === undefined ? '—' : `${record.codeSize}%`],
    [text.codes, `${record.ownCodes ?? '—'}・${record.readCodes ?? '—'}`],
    [text.candidates, candidates],
    [text.gathering, record.gatheringCompleted === undefined ? '—' : record.gatheringCompleted ? text.gathered : text.notGathered],
    [text.path, record.selectedPair ?? '—'],
    [text.pageLinkDone, seconds(times.pageLinkDone)],
    [text.cameraReady, seconds(times.cameraReady)],
    [text.aligned, seconds(times.aligned)],
    [text.lost, record.lost === undefined ? '—' : String(record.lost)],
    [text.codeShown, seconds(times.codeShown)],
    [text.codeHidden, seconds(times.codeHidden)],
    [text.firstCodeRead, seconds(times.firstCodeRead)],
    [text.codeRead, seconds(times.codeRead)],
    [text.reading, seconds(between(times.firstCodeRead, times.codeRead))],
    [text.connected, seconds(times.connected)],
    [text.finished, seconds(times.finished)],
    [text.sent, speed(record.sent)],
    [text.peerSent, speed(record.peerSent)],
    [text.note, note]
  ];
  const cell = (value: string): string =>
    value.trim().replace(/\\/gu, '\\\\').replace(/\|/gu, '\\|').replace(/\s*\n\s*/gu, '<br>') || '—';
  return [`| ${text.item} | ${text.content} |`, '|---|---|', ...rows.map(([key, value]) => `| ${key} | ${cell(value)} |`)].join('\n');
}

function between(from: number | undefined, to: number | undefined): number | undefined {
  return from === undefined || to === undefined ? undefined : to - from;
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}
