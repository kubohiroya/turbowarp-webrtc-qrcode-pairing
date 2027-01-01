import {createStructuredAppend} from '@kubohiroya/qrcode-structured-append';
import {createPairingCodes, resplit, type PairingCodes} from '../qr/courier.js';
import {MessageCollector, messageOf, type CodeRead} from './collect.js';
import {formatStatus, newFaceId, parseStatus, SIGHT, type FaceStatus} from './status.js';
import {
  CALL_MS,
  FINE_STALL_MS,
  FINENESS,
  GIVE_UP_MS,
  KEEP_MS,
  LOST_MS,
  MARKS_EACH,
  PEERS,
  PROBE_MS,
  START_MS,
  STALL_MS,
  TURN_MS
} from './protocol.js';

/** The same while the user is still placing the devices, where the screen has to tell what is true now. */
const BLINK_MS = 1200;

/** The same few are shown in turn while aligning. */
const STATUSES_KEPT = 16;

/**
 * The limits for a status, and how many bytes surely fit in one code at each. Making a code takes the longer the higher
 * its limit is, whatever its length: at 20 it holds up the page for a tenth of a second on a slow device, and with it
 * the camera.
 */
const STATUS_LIMITS = [
  {maxVersion: 6, bytes: 100},
  {maxVersion: 10, bytes: 200},
  {maxVersion: 20, bytes: 650}
] as const;

/** `show` makes the offer, and so shows its codes first. */
export type Role = 'show' | 'read';

/**
 * `aligning`: looking for each other. `exchanging`: both see each other, and one of them asked to start.
 * `connecting`: this device has read every code, and has nothing left to show.
 */
export type FacePhase = 'aligning' | 'exchanging' | 'connecting';

export interface Shown {
  readonly svg: string;
  readonly read: CodeRead;
}

export interface FaceOptions {
  /** The address shown while nobody is in sight, so that any camera app can open it. */
  readonly page: string;
  /** Other addresses at which a device may be that does the same. */
  readonly otherPages?: readonly string[];
  /** How fine the codes may be. 0 is as fine as the other device can read. */
  readonly maxVersion: number;
  createOffer(): Promise<string>;
  acceptOffer(payload: string): Promise<string>;
  acceptAnswer(payload: string): Promise<void>;
  show(code: Shown): void;
  /** The camera has a code in view that is not a reflection of the own one. */
  onSight?(): void;
  onChange(): void;
  onCodes(codes: PairingCodes): void;
  onRead(received: number, required: number, whole: boolean): void;
  onError(error: unknown): void;
  now?(): number;
}

/**
 * Two equal devices facing each other. Each shows one code at a time and reads the other's.
 * Each tells the other which codes it has read, and shows only those the other has not, as with the blocks.
 */
export class FaceHandshake {
  public readonly id: string;
  public phase: FacePhase = 'aligning';
  /** The device recognised; fixed once both have started. */
  public peer = '';
  /** The devices had started, and have to find each other again. The connection is prepared anew. */
  public lost = false;
  /** While aligning: this device sees the other, and the other sees this one. */
  public sees = false;
  public isSeen = false;
  /** Asks the other device to start, until that one is out of sight. */
  public ready = false;
  private since = 0;
  /**
   * What is being collected, by the message the codes name. The pair beside may be in view as well,
   * and its codes must not push out what was read. Undefined while no message is expected.
   */
  private collectors: Map<string, MessageCollector> | undefined;
  private replyTo = '';
  private read = 0;
  /** The message that `marks` is about. */
  private reading = '';
  private codes: PairingCodes | undefined;
  /** The codes of the message that was taken. They stay in view, and tell that the other device does. */
  private taken = '';
  private startedAt = 0;
  /** The other device wanted to start, and has not yet. It is told again, in place of the codes. */
  private calling = false;
  /** Counts the starts. What was prepared for an earlier one comes too late. */
  private round = 0;
  /** The code in view. Undefined while the other device needs none, and is told how far this one is. */
  private current: number | undefined;
  /** The code shown last, from which they go on. */
  private last = -1;
  private turnedAt = 0;
  /** Which codes of the other device were read. */
  private marks: readonly boolean[] = [];
  /** The same about the own codes, as the other device tells. */
  private theirMarks: readonly boolean[] = [];
  private theirMarksAt = 0;
  /** What it told last. It goes on telling so until it has read one of the codes now in use. */
  private told = '';
  /** An answer shows that the whole offer was read. */
  private answered = false;
  /** The finest code of the other device that was read, and the finest own one that it has read. */
  private finest = 0;
  private theirFinest = 0;
  /** The device that these two are about. */
  private known = '';
  /** Counts the codes shown while aligning. Every other one finds out how fine they may be. */
  private probes = 0;
  private seenAt = 0;
  private lastText = '';
  private readonly statuses = new Map<string, Shown>();
  private stopped = false;
  private readonly now: () => number;

  private readonly options: FaceOptions;

  public constructor(options: FaceOptions, id = newFaceId()) {
    this.options = options;
    this.id = id;
    this.now = options.now ?? (() => performance.now());
    this.display();
  }

  /** Which codes of the other device were read. Empty before the first. */
  public get readMarks(): readonly boolean[] {
    return this.marks;
  }

  /** Both devices come to the same answer without asking each other. */
  public get role(): Role {
    return this.id > this.peer ? 'show' : 'read';
  }

  /** The user need not wait. One of the two devices is enough. */
  public request(): void {
    if (this.stopped || this.phase !== 'aligning' || !this.isSeen || this.ready) return;
    this.ready = true;
    this.options.onChange();
    this.display();
  }

  public stop(): void {
    this.stopped = true;
  }

  /** To be called about ten times a second. */
  public tick(): void {
    if (this.stopped) return;
    if (this.phase === 'aligning') {
      if (this.sees && this.now() - this.seenAt > BLINK_MS) this.forget();
      else if (this.sees && this.now() - this.turnedAt >= PROBE_MS) {
        this.probes += 1;
        this.turnedAt = this.now();
        this.display();
      }
      return;
    }
    if (this.phase === 'exchanging' && this.now() - this.seenAt > GIVE_UP_MS) this.lose();
    else if (this.now() - this.turnedAt >= TURN_MS) this.turn();
  }

  public async see(code: CodeRead): Promise<void> {
    if (this.stopped) return;
    const status =
      code.sequenceSize < 2
        ? parseStatus(new TextDecoder().decode(code.bytes), [
            this.options.page,
            ...(this.options.otherPages ?? [])
          ])
        : undefined;
    if (status) {
      // A mirror or a window may show this device its own code.
      if (status.from === this.id) return;
      this.options.onSight?.();
      this.hear(status);
      return;
    }
    // A foreign code beside the other device says nothing about where that one is.
    if (code.sequenceSize > 1) this.options.onSight?.();
    const name = messageOf(code);
    if (name === undefined) return;
    if (this.taken && name === this.taken) {
      this.seenAt = this.now();
      return;
    }
    const {collectors} = this;
    if (!collectors || (this.phase === 'aligning' && !this.ready)) return;
    const collector = collectors.get(name) ?? this.newCollector();
    collectors.set(name, collector);
    const message = collector.add(code);
    const {received, required} = collector.progress;
    if (!message && !received) {
      collectors.delete(name);
      if (name === this.reading) {
        // What was read did not fit together. The other device has to know that all of it is needed again.
        this.reading = '';
        this.read = 0;
        this.marks = [];
        this.display();
      }
    }
    // The first few codes may not tell yet whose they are. That matters only with others in view.
    if (!message && (!received || (collectors.size > 1 && !collector.verified))) return;
    // The other device shows its codes only after it has started.
    this.look(SIGHT.started);
    this.reading = name;
    const {missing} = collector.progress;
    this.marks = Array.from(
      {length: required},
      (_, index) => message !== undefined || !missing.includes(index)
    );
    if (this.role === 'show' && !this.answered && collector.verified) {
      this.answered = true;
      this.turn();
    }
    if (received !== this.read) {
      this.read = received;
      this.options.onRead(received, required, message !== undefined);
    }
    if (message) {
      this.collectors = undefined;
      this.taken = name;
    }
    this.display();
    if (message) this.take(message.payload, message.header.messageId, message.header.sessionId);
  }

  private hear(status: FaceStatus): void {
    const mine = status.to === this.id;
    if (this.phase === 'aligning') {
      // A device that names another one belongs to another pair.
      if (status.to && !mine) return;
      if (!this.peer) {
        this.peer = status.from;
        if (this.known !== this.peer || this.now() - this.seenAt > KEEP_MS)
          this.finest = this.theirFinest = 0;
        this.known = this.peer;
        this.collect();
      }
    }
    if (status.from === this.peer) {
      if (mine && this.phase === 'aligning') {
        this.finest = Math.max(this.finest, status.fineness ?? 0);
        this.theirFinest = Math.max(this.theirFinest, status.finest ?? 0);
      }
      this.look(mine ? status.sight : SIGHT.none, !status.read?.length);
      if (mine) this.hearMarks(status.read ?? []);
    } else if (this.phase === 'exchanging' && !status.to && this.now() - this.seenAt > LOST_MS)
      this.lose();
  }

  /** The other device tells which of the own codes it has read. */
  private hearMarks(marks: readonly boolean[]): void {
    if (this.phase !== 'exchanging' || !this.codes) return;
    if (String(marks) !== this.told) {
      this.told = String(marks);
      this.theirMarks = marks;
      this.theirMarksAt = this.now();
      if (!marks.length) {
        // It has dropped what it had read, so the rest of the message alone is no use to it.
        const {maxVersion, errorCorrectionLevel: level} = this.detail;
        this.present(resplit(this.codes, level, maxVersion));
        return;
      }
    }
    if (this.current !== undefined && !this.stalled && this.isRead(this.current)) this.turn();
  }

  /** The other device has not told of anything new for too long. */
  private get stalled(): boolean {
    return this.now() - this.theirMarksAt > STALL_MS;
  }

  private isRead(index: number): boolean {
    const count = this.codes?.symbols.length ?? 0;
    // It may be about an earlier message, of another length.
    return (
      this.theirMarks.length === Math.ceil(count / MARKS_EACH) * MARKS_EACH &&
      this.theirMarks[index] === true
    );
  }

  /** The other device is in sight, and tells how well it sees this one. */
  private look(theirs: FaceStatus['sight'], fresh = false): void {
    this.seenAt = this.now();
    if (this.phase !== 'aligning') {
      // One device alone cannot go on, so both ask their users to place them again.
      if (theirs < SIGHT.ready && !this.mayCall) this.lose();
      else if (theirs !== SIGHT.ready) this.call(theirs < SIGHT.ready);
      return;
    }
    // Without anything read yet, the other device has only just started, because this one wanted to.
    if (theirs === SIGHT.ready || (theirs === SIGHT.started && (this.ready || fresh))) {
      this.start();
      return;
    }
    // A device that has started may not have noticed yet that it is out of sight.
    const isSeen = theirs === SIGHT.sees;
    if (isSeen && !this.isSeen) this.since = this.now();
    if (!isSeen) this.ready = false;
    const changed = !this.sees || isSeen !== this.isSeen;
    this.sees = true;
    this.isSeen = isSeen;
    if (changed) this.options.onChange();
    // Only while looking: a glance is not made longer by the time it takes to notice that it is over.
    if (isSeen && this.now() - this.since >= START_MS) this.request();
    this.display();
  }

  /** Just started, and nothing has passed between the two that the other device could have dropped. */
  private get mayCall(): boolean {
    return (
      this.phase === 'exchanging' &&
      this.now() - this.startedAt < CALL_MS &&
      !this.marks.length &&
      !this.told &&
      !this.taken
    );
  }

  private call(calling: boolean): void {
    if (this.calling === calling) return;
    this.calling = calling;
    // Nobody could have told of a code in the meantime.
    this.theirMarksAt = this.now();
    this.display();
  }

  /** Out of sight while being placed. Another device may be meant now. */
  private forget(): void {
    this.sees = this.isSeen = this.ready = false;
    this.peer = '';
    this.collectors = undefined;
    this.options.onChange();
    this.display();
  }

  private lose(): void {
    this.lost = true;
    this.phase = 'aligning';
    this.round += 1;
    this.codes = undefined;
    this.taken = this.reading = this.told = '';
    this.read = 0;
    this.current = undefined;
    this.marks = this.theirMarks = [];
    this.answered = this.calling = false;
    this.forget();
  }

  private start(): void {
    this.sees = this.isSeen = this.ready = false;
    this.startedAt = this.now();
    this.setPhase('exchanging');
    if (this.role === 'show') {
      const {round} = this;
      void this.options
        .createOffer()
        .then((payload) => this.send(payload, round))
        .catch((error: unknown) => this.fail(error, round));
    }
    this.display();
  }

  private take(payload: string, messageId: string, sessionId: string): void {
    const {round} = this;
    const taken =
      this.role === 'show'
        ? this.options.acceptAnswer(payload)
        : this.options
            .acceptOffer(payload)
            .then((answer) => this.send(answer, round, {replyTo: messageId, sessionId}));
    if (this.role === 'show') this.setPhase('connecting');
    taken.catch((error: unknown) => this.fail(error, round));
  }

  private async send(
    payload: string,
    round: number,
    reply: {replyTo?: string; sessionId?: string} = {}
  ): Promise<void> {
    if (this.stopped || round !== this.round) return;
    const codes = await createPairingCodes(payload, {
      kind: this.role === 'show' ? 'offer' : 'answer',
      senderPeerId: this.role === 'show' ? PEERS.show : PEERS.read,
      targetPeerId: this.role === 'show' ? PEERS.read : PEERS.show,
      ...this.detail,
      ...reply
    });
    if (this.stopped || round !== this.round) return;
    if (this.role === 'show') this.collect(codes.messageId);
    this.present(codes);
  }

  private get detail(): {
    maxVersion: number;
    errorCorrectionLevel: 'L' | 'M';
  } {
    const {version, level} = FINENESS[this.theirFinest] ?? FINENESS[0];
    return this.options.maxVersion
      ? {maxVersion: this.options.maxVersion, errorCorrectionLevel: 'M'}
      : {maxVersion: version, errorCorrectionLevel: level};
  }

  private present(codes: PairingCodes): void {
    this.codes = codes;
    this.last = -1;
    this.theirMarks = [];
    this.theirMarksAt = this.now();
    this.options.onCodes(codes);
    this.turn();
  }

  /** What was not read of the message, in codes one step coarser, as this fineness is not read well enough. */
  private coarsen(codes: PairingCodes): void {
    const read = codes.symbols.map((_, index) => this.isRead(index));
    this.theirFinest -= 1;
    const {maxVersion, errorCorrectionLevel: level} = this.detail;
    this.present(resplit(codes, level, maxVersion, read));
  }

  private collect(replyTo = ''): void {
    this.replyTo = replyTo;
    this.collectors =
      this.role === 'show' && !replyTo ? undefined : new Map<string, MessageCollector>();
  }

  private newCollector(): MessageCollector {
    return new MessageCollector(this.role === 'show' ? 'answer' : 'offer', this.replyTo);
  }

  /** On to the next code that the other device has not read. */
  private turn(): void {
    const {codes} = this;
    if (!codes || this.calling || this.phase !== 'exchanging') return;
    if (
      this.now() - this.theirMarksAt > FINE_STALL_MS &&
      !this.answered &&
      !this.options.maxVersion &&
      this.theirFinest &&
      codes.symbols.some((_, index) => !this.isRead(index))
    )
      return this.coarsen(codes);
    // While both show codes, neither can tell which it has read. Without news for long, every other turn does.
    this.current =
      this.stalled && this.current !== undefined && this.marks.includes(true)
        ? undefined
        : this.next(codes.symbols.length);
    if (this.current !== undefined) this.last = this.current;
    this.turnedAt = this.now();
    this.display();
  }

  private next(count: number): number | undefined {
    if (this.answered) return undefined;
    for (let step = 1; step <= count; step += 1) {
      const index = (this.last + step) % count;
      if (this.stalled || !this.isRead(index)) return index;
    }
    return undefined;
  }

  private display(): void {
    const symbols = this.codes?.symbols ?? [];
    const {current} = this;
    const symbol =
      this.phase === 'exchanging' && !this.calling && current !== undefined
        ? symbols[current]
        : undefined;
    if (symbol && current !== undefined) {
      this.lastText = '';
      const many = symbols.length > 1;
      this.options.show({
        svg: this.codes?.svgs[current] ?? '',
        read: {
          bytes: symbol.bytes,
          sequenceIndex: many ? symbol.index : -1,
          sequenceSize: many ? symbol.count : -1,
          sequenceId: many ? String(symbol.parity) : ''
        }
      });
      return;
    }
    const sight =
      this.phase !== 'aligning'
        ? SIGHT.started
        : this.ready
          ? SIGHT.ready
          : this.sees
            ? SIGHT.sees
            : SIGHT.none;
    const finer = FINENESS.map((_, index) => index)
      .slice(1)
      .filter((index) => index > this.theirFinest)
      .reverse();
    const fineness =
      this.probes % 2 && !this.options.maxVersion
        ? finer[((this.probes - 1) / 2) % finer.length]
        : undefined;
    const text = formatStatus(
      {
        from: this.id,
        to: this.peer,
        sight,
        read: this.marks,
        finest: this.finest,
        ...(fineness ? {fineness} : {})
      },
      this.options.page
    );
    if (text === this.lastText) return;
    this.lastText = text;
    const shown = this.statuses.get(text) ?? drawStatus(text);
    if (this.statuses.size >= STATUSES_KEPT) this.statuses.clear();
    this.statuses.set(text, shown);
    this.options.show(shown);
  }

  private setPhase(phase: FacePhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.lost = false;
    this.options.onChange();
  }

  private fail(error: unknown, round: number): void {
    if (!this.stopped && round === this.round) this.options.onError(error);
  }
}

function drawStatus(text: string): Shown {
  const {length} = new TextEncoder().encode(text);
  const maxVersion = STATUS_LIMITS.find(({bytes}) => length <= bytes)?.maxVersion ?? 40;
  const [status, more] = createStructuredAppend(text, {level: 'M', maxVersion});
  if (!status || more) throw new Error('The status does not fit in one code.');
  const read = {bytes: status.bytes, sequenceIndex: -1, sequenceSize: -1, sequenceId: ''};
  return {svg: status.toSvg(), read};
}
