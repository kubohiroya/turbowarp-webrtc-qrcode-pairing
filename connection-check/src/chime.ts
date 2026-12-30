import type {Role} from './record.js';

const [DO, MI, SO, HIGH_DO] = [523.25, 659.26, 783.99, 1046.5];
const STEP_SECONDS = 0.28;
/** The devices take turns up the chord, and then sound it together. High enough for a phone's speaker. */
export const MELODY: readonly {readonly role: Role; readonly pitch: number; readonly step: number}[] = [
  {role: 'show', pitch: DO, step: 0},
  {role: 'read', pitch: MI, step: 1},
  {role: 'show', pitch: SO, step: 2},
  {role: 'read', pitch: HIGH_DO, step: 3},
  {role: 'show', pitch: DO, step: 4},
  {role: 'show', pitch: SO, step: 4},
  {role: 'read', pitch: MI, step: 4},
  {role: 'read', pitch: HIGH_DO, step: 4}
];
/** Long enough for the word to reach the other device, too short to be felt as a delay. */
export const LEAD_MS = 300;
const NOTE_SECONDS = 0.9;
const CHORD_SECONDS = 2.4;
/** Overtone and its share of the loudness: a sine wave alone sounds like a test tone, not a bell. */
const PARTIALS = [[1, 0.24], [2, 0.06], [3, 0.03]] as const;

export type ChimeResult = '鳴らした' | '音の許可がない' | '使えない';

/** Draws the part of one device into the context, with the melody starting at the given time of its clock. */
export function ring(context: BaseAudioContext, role: Role, start: number): void {
  for (const note of MELODY.filter((each) => each.role === role)) {
    const at = start + note.step * STEP_SECONDS;
    const seconds = note.step === 4 ? CHORD_SECONDS : NOTE_SECONDS;
    for (const [multiple, loudness] of PARTIALS) {
      const tone = context.createOscillator();
      const level = context.createGain();
      tone.frequency.value = note.pitch * multiple;
      level.gain.setValueAtTime(0, at);
      level.gain.linearRampToValueAtTime(loudness, at + 0.008);
      level.gain.exponentialRampToValueAtTime(0.0001, at + seconds / multiple);
      tone.connect(level).connect(context.destination);
      tone.start(at);
      tone.stop(at + seconds / multiple);
    }
  }
}

/**
 * Browsers keep a page silent until the user has touched it. The second device may never be touched,
 * as it opens from a QR code, but Safari and Firefox also allow sound while the camera is in use.
 */
export class Chime {
  private context: AudioContext | undefined;

  public constructor(private readonly onReady: (ready: boolean) => void) {}

  public get ready(): boolean {
    return this.context?.state === 'running';
  }

  /** To be called on every touch, and while the camera is on. */
  public unlock(): void {
    if (typeof AudioContext === 'undefined') return;
    if (!this.context) {
      this.context = new AudioContext();
      this.context.onstatechange = () => this.onReady(this.ready);
    }
    if (!this.ready) void this.context.resume().catch(() => undefined);
    this.onReady(this.ready);
  }

  public async play(role: Role, inMs: number): Promise<ChimeResult> {
    const due = performance.now() + inMs;
    if (typeof AudioContext === 'undefined') return '使えない';
    this.unlock();
    const context = this.context;
    if (!context) return '使えない';
    // A refused request to start stays open for ever.
    while (!this.ready && performance.now() < due) await new Promise((resolve) => setTimeout(resolve, 10));
    if (!this.ready) return '音の許可がない';
    const latency = context.outputLatency || context.baseLatency || 0;
    ring(context, role, context.currentTime + Math.max(0, (due - performance.now()) / 1000 - latency));
    return '鳴らした';
  }
}
