import type {Role} from './record.js';

/** C major in close position: each device rings two of the four voices. High enough for a phone's speaker. */
export const VOICES: Record<Role, readonly [number, number]> = {
  show: [523.25, 659.26],
  read: [783.99, 1046.5]
};
/** Long enough for the word to reach the other device, too short to be felt as a delay. */
export const LEAD_MS = 200;
const RING_SECONDS = 2.4;
/** Overtone and its share of the loudness: a sine wave alone sounds like a test tone, not a bell. */
const PARTIALS = [[1, 0.26], [2, 0.07], [3, 0.03]] as const;

export type ChimeResult = '鳴らした' | '音の許可がない' | '使えない';

/** Draws the two voices of one device into the context, starting at the given time of its clock. */
export function ring(context: BaseAudioContext, role: Role, at: number): void {
  for (const pitch of VOICES[role]) {
    for (const [multiple, loudness] of PARTIALS) {
      const tone = context.createOscillator();
      const level = context.createGain();
      tone.frequency.value = pitch * multiple;
      level.gain.setValueAtTime(0, at);
      level.gain.linearRampToValueAtTime(loudness, at + 0.008);
      level.gain.exponentialRampToValueAtTime(0.0001, at + RING_SECONDS / multiple);
      tone.connect(level).connect(context.destination);
      tone.start(at);
      tone.stop(at + RING_SECONDS / multiple);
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
