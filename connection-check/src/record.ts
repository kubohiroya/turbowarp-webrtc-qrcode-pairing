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
  vibration?: string;
  /** Whether this device rang on success. A device that is muted cannot be told from here. */
  chime?: string;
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
export function formatRecord(record: CheckRecord, network: string, note: string): string {
  const seconds = (value: number | undefined): string =>
    value === undefined ? '—' : `${value.toFixed(1)} 秒`;
  const speed = (value: SpeedResult | undefined): string =>
    value
      ? `成功（往復 中央値 ${value.rttMedian.toFixed(1)} ms・最大 ${value.rttMax.toFixed(1)} ms、${value.megabytesPerSecond.toFixed(1)} MB/秒）`
      : '未確認';
  const candidates =
    Object.entries(record.candidates ?? {})
      .map(([kind, count]) => `${kind} ${count}`)
      .join('、') || '—';
  const results = {connected: '接続成立', failed: '失敗', incomplete: '途中'};
  const rows: [string, string][] = [
    ['日時', record.startedAt.toISOString()],
    ['開始', `ページを開いてから ${record.secondsSinceOpened.toFixed(1)} 秒後・${record.attempt} 回目${record.openedByLink ? '（相手の QR から開いた）' : ''}`],
    ['結果', results[record.result] + (record.error ? `: ${record.error}` : '')],
    ['方式', record.face ? '前面カメラ向かい合わせモード' : '背面カメラ併用モード'],
    ['この端末の役割', record.role === 'show' ? '先に見せる側' : '先に読む側'],
    ['この端末', record.userAgent],
    ['相手の端末', record.peerUserAgent ?? '—'],
    ['ネットワーク', network],
    ['ICE', record.ice],
    ['カメラ', record.camera],
    ['振動', record.vibration ?? '—'],
    ['チャイム', record.chime ?? '—'],
    ['QR を作る前にカメラを許可', record.cameraBeforeCode ? 'はい' : 'いいえ'],
    ['QR の version 上限', String(record.maxVersion)],
    ['QR の大きさ', record.codeSize === undefined ? '—' : `${record.codeSize}%`],
    ['QR の枚数（表示・読取り）', `${record.ownCodes ?? '—'}・${record.readCodes ?? '—'}`],
    ['この端末の接続候補', candidates],
    [
      '接続候補の収集',
      record.gatheringCompleted === undefined ? '—' : record.gatheringCompleted ? '完了' : '完了を待たずに進めた'
    ],
    ['使われた経路', record.selectedPair ?? '—'],
    ['ページを開く QR から進むまで', seconds(record.times.pageLinkDone)],
    ['カメラが映るまで', seconds(record.times.cameraReady)],
    ['位置が合うまで', seconds(record.times.aligned)],
    ['位置がずれた回数', record.lost === undefined ? '—' : String(record.lost)],
    ['QR を表示するまで', seconds(record.times.codeShown)],
    ['QR の表示を終えるまで', seconds(record.times.codeHidden)],
    ['相手の QR の1枚目を読むまで', seconds(record.times.firstCodeRead)],
    ['相手の QR を読み終えるまで', seconds(record.times.codeRead)],
    ['1枚目から読み終えるまでの時間', seconds(between(record.times.firstCodeRead, record.times.codeRead))],
    ['接続するまで', seconds(record.times.connected)],
    ['送受信の確認が終わるまで', seconds(record.times.finished)],
    ['この端末からの送信', speed(record.sent)],
    ['相手からの送信', speed(record.peerSent)],
    ['備考', note]
  ];
  const cell = (value: string): string =>
    value.trim().replace(/\\/gu, '\\\\').replace(/\|/gu, '\\|').replace(/\s*\n\s*/gu, '<br>') || '—';
  return ['| 項目 | 内容 |', '|---|---|', ...rows.map(([key, value]) => `| ${key} | ${cell(value)} |`)].join('\n');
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
