import {createStructuredAppend} from '@kubohiroya/qrcode-structured-append';
import {createPairingCodes, type PairingCodes} from '../../src/qr/courier.js';
import {MessageCollector, type CodeRead} from './collect.js';
import {formatStatus, newFaceId, parseStatus} from './face-status.js';
import type {Role} from './record.js';

/** A code stays this long unless the other device says earlier that it has it. */
const TURN_MS = 700;
/** Without a readable code for this long, the devices are no longer facing each other. */
const LOST_MS = 3000;

/**
 * `aligning`: looking for each other. `exchanging`: both have read each other.
 * `connecting`: every code has arrived, and WebRTC takes over.
 */
export type FacePhase = 'aligning' | 'exchanging' | 'connecting';

export interface Shown {
  readonly svg: string;
  readonly read: CodeRead;
}

export interface FaceOptions {
  readonly page: string;
  readonly maxVersion: number;
  createOffer(): Promise<string>;
  acceptOffer(payload: string): Promise<string>;
  acceptAnswer(payload: string): Promise<void>;
  show(code: Shown): void;
  onChange(): void;
  onCodes(codes: PairingCodes): void;
  onRead(received: number, required: number, whole: boolean): void;
  /** The other device started again, so this one has to as well. */
  onRestart(): void;
  onError(error: unknown): void;
  now?(): number;
}

/**
 * Two equal devices facing each other. Each shows one code at a time and reads the other's,
 * so whatever is shown also tells what has been read, and nothing has to be shown twice.
 */
export class FaceHandshake {
  public readonly id: string;
  public phase: FacePhase = 'aligning';
  /** The device recognised; fixed once it has recognised this one too. */
  public peer = '';
  public lost = false;
  /**
   * What is being collected, by the sequence the codes name. The pair beside may be in view as well,
   * and its codes must not push out what was read. Undefined while no message is expected.
   */
  private collectors: Map<string, MessageCollector> | undefined;
  private replyTo = '';
  private got = 0;
  private read = 0;
  private codes: PairingCodes | undefined;
  /** Codes the other device has read, one bit each. */
  private delivered = 0;
  private current = -1;
  private turnedAt = 0;
  private seenAt = 0;
  private lastText = '';
  private stopped = false;
  private readonly now: () => number;

  public constructor(private readonly options: FaceOptions, id = newFaceId()) {
    this.id = id;
    this.now = options.now ?? (() => performance.now());
    this.display();
  }

  /** Both devices come to the same answer without asking each other. */
  public get role(): Role {
    return this.id > this.peer ? 'show' : 'read';
  }

  public stop(): void {
    this.stopped = true;
  }

  /** To be called about ten times a second. */
  public tick(): void {
    if (this.stopped) return;
    if (this.phase === 'exchanging' && !this.lost && this.now() - this.seenAt > LOST_MS) {
      this.lost = true;
      this.options.onChange();
    }
    if (this.missing().length > 1 && this.now() - this.turnedAt >= TURN_MS) this.turn();
  }

  public async see(code: CodeRead): Promise<void> {
    if (this.stopped) return;
    const status = code.sequenceSize < 2 ? parseStatus(new TextDecoder().decode(code.bytes), this.options.page) : undefined;
    if (status) {
      // A mirror or a window may show this device its own code.
      if (status.from !== this.id) this.hear(status);
      return;
    }
    const {collectors} = this;
    if (!collectors) return;
    const collector = collectors.get(code.sequenceId) ?? this.newCollector();
    collectors.set(code.sequenceId, collector);
    const message = await collector.add(code);
    if (this.stopped || collectors !== this.collectors) return;
    const {received, required, missing} = collector.progress;
    if (!message && !received) collectors.delete(code.sequenceId);
    // The first few codes may not tell yet whose they are. That matters only with others in view.
    if (!message && (!received || (collectors.size > 1 && !collector.verified))) return;
    this.seen();
    // Its codes say that the other device has recognised this one.
    this.lock();
    // An answer is made only from the whole offer.
    if (this.role === 'show') this.delivered = -1;
    this.got = bits(required, missing);
    if (received !== this.read) {
      this.read = received;
      this.options.onRead(received, required, message !== undefined);
    }
    if (message) {
      this.collectors = undefined;
      this.got = bits(required, []);
    }
    this.display();
    if (message) this.take(message.payload, message.header.messageId, message.header.sessionId);
  }

  private hear(status: {from: string; to: string; got: number}): void {
    if (this.phase === 'aligning') {
      if (status.from !== this.peer) {
        this.peer = status.from;
        this.collect();
        this.options.onChange();
        this.display();
      }
      if (status.to === this.id) this.lock();
      return;
    }
    if (status.from !== this.peer) {
      // Only after losing sight of its partner does a device listen to another.
      if (this.lost && !status.to) this.options.onRestart();
      return;
    }
    this.seen();
    if (status.to !== this.id || !this.codes) return;
    this.delivered |= status.got;
    if (this.missing().length === 0) {
      if (this.role === 'read') this.setPhase('connecting');
      this.display();
    } else if (this.delivered & (1 << this.current)) this.turn();
  }

  private lock(): void {
    if (this.phase !== 'aligning') return;
    this.seenAt = this.now();
    this.setPhase('exchanging');
    if (this.role === 'show') {
      void this.options.createOffer().then((payload) => this.send(payload)).catch((error: unknown) => this.fail(error));
    }
  }

  private take(payload: string, messageId: string, sessionId: string): void {
    const taken =
      this.role === 'show'
        ? this.options.acceptAnswer(payload)
        : this.options.acceptOffer(payload).then((answer) => this.send(answer, {replyTo: messageId, sessionId}));
    if (this.role === 'show') this.setPhase('connecting');
    taken.catch((error: unknown) => this.fail(error));
  }

  private async send(payload: string, reply: {replyTo?: string; sessionId?: string} = {}): Promise<void> {
    if (this.stopped) return;
    const codes = await createPairingCodes(payload, {
      kind: this.role === 'show' ? 'offer' : 'answer',
      senderPeerId: this.id,
      targetPeerId: this.peer,
      maxVersion: this.options.maxVersion,
      ...reply
    });
    if (this.stopped) return;
    this.codes = codes;
    this.delivered = 0;
    if (this.role === 'show') this.collect(codes.messageId);
    this.options.onCodes(codes);
    this.turn();
  }

  private collect(replyTo = ''): void {
    this.replyTo = replyTo;
    this.collectors = this.role === 'show' && !replyTo ? undefined : new Map<string, MessageCollector>();
  }

  private newCollector(): MessageCollector {
    return new MessageCollector(this.role === 'show' ? 'answer' : 'offer', this.replyTo, {from: this.peer, to: this.id});
  }

  private missing(): number[] {
    return (this.codes?.symbols ?? []).map((_, index) => index).filter((index) => !(this.delivered & (1 << index)));
  }

  /** On to the next code the other device still lacks. */
  private turn(): void {
    const missing = this.missing();
    this.current = missing.find((index) => index > this.current) ?? missing[0] ?? -1;
    this.turnedAt = this.now();
    this.display();
  }

  private display(): void {
    const symbols = this.codes?.symbols ?? [];
    const symbol = this.missing().includes(this.current) ? symbols[this.current] : undefined;
    if (symbol) {
      this.lastText = '';
      const many = symbols.length > 1;
      this.options.show({
        svg: this.codes?.svgs[this.current] ?? '',
        read: {
          bytes: symbol.bytes,
          sequenceIndex: many ? symbol.index : -1,
          sequenceSize: many ? symbol.count : -1,
          sequenceId: many ? String(symbol.parity) : ''
        }
      });
      return;
    }
    const text = formatStatus({from: this.id, to: this.peer, got: this.got}, this.options.page);
    if (text === this.lastText) return;
    this.lastText = text;
    // A low limit also makes the code many times faster, and this one changes with every code read.
    const [status] = createStructuredAppend(text, {level: 'M', maxVersion: 10});
    if (!status) return;
    this.options.show({
      svg: status.toSvg(),
      read: {bytes: status.bytes, sequenceIndex: -1, sequenceSize: -1, sequenceId: ''}
    });
  }

  private seen(): void {
    this.seenAt = this.now();
    if (!this.lost) return;
    this.lost = false;
    this.options.onChange();
  }

  private setPhase(phase: FacePhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.lost = false;
    this.options.onChange();
  }

  private fail(error: unknown): void {
    if (!this.stopped) this.options.onError(error);
  }
}

function bits(required: number, missing: readonly number[]): number {
  let value = 0;
  for (let index = 0; index < required; index += 1) if (!missing.includes(index)) value |= 1 << index;
  return value;
}
