import type {AddOutcome, StructuredAppendRead} from '@kubohiroya/qrcode-structured-append';
import {QrPairingError} from '../errors.js';
import {
  DEFAULT_OFFER_MAX_VERSION,
  MAX_HEADER_LENGTH,
  MAX_MESSAGE_LENGTH,
  MAX_PART_COUNT
} from './limits.js';
import {
  formatMessage,
  parseHeader,
  parseMessage,
  QR_PROTOCOL,
  requireIdentifier,
  type PairingMessage,
  type PairingMessageHeader,
  type QrErrorCorrectionLevel,
  type QrMessageKind
} from './message.js';
import {
  latin1,
  newMessageTag,
  readPiece,
  splitMessage,
  without,
  type MessageCodes
} from './split.js';

export interface CreateCodesOptions {
  readonly senderPeerId: string;
  readonly targetPeerId: string;
  readonly kind: QrMessageKind;
  /** Required for answers: the message ID of the offer being answered. */
  readonly replyTo?: string;
  /** Answers must reuse the offer's session ID. Offers default to a fresh UUID. */
  readonly sessionId?: string;
  readonly errorCorrectionLevel?: QrErrorCorrectionLevel;
  /**
   * Largest QR version a code may use, 1 to 40. Smaller versions are coarser
   * codes a camera reads more easily, in more codes. Defaults to
   * `DEFAULT_OFFER_MAX_VERSION`.
   */
  readonly maxVersion?: number;
  readonly createdAt?: number;
}

export interface PairingCodes extends MessageCodes {
  /** The whole message as text, for carrying it some other way. */
  readonly text: string;
  readonly sessionId: string;
  readonly messageId: string;
}

/** Wraps a pairing code in its header and splits it into QR codes. */
export function createPairingCodes(
  payload: string,
  options: CreateCodesOptions
): PairingCodes {
  const senderPeerId = requireArgument(options.senderPeerId, 'sender peer ID');
  const targetPeerId = requireArgument(options.targetPeerId, 'target peer ID');
  if (options.kind !== 'offer' && options.kind !== 'answer') {
    throw new QrPairingError('invalid-argument', 'QR message kind must be offer or answer.');
  }
  const replyTo =
    options.kind === 'answer' ? requireArgument(options.replyTo ?? '', 'reply-to message ID') : '';
  if (options.kind === 'offer' && (options.replyTo ?? '') !== '') {
    throw new QrPairingError('invalid-argument', 'An offer must not set reply-to.');
  }
  const sessionId = requireArgument(options.sessionId ?? crypto.randomUUID(), 'session ID');
  const createdAt = options.createdAt ?? Date.now();
  if (!Number.isSafeInteger(createdAt) || createdAt < 0) {
    throw new QrPairingError('invalid-argument', 'QR creation timestamp is invalid.');
  }
  const maxVersion = requireVersion(options.maxVersion ?? DEFAULT_OFFER_MAX_VERSION);
  if (typeof payload !== 'string' || payload.length < 1) {
    throw new QrPairingError('invalid-argument', 'Pairing code is empty.');
  }
  const messageId = `${sessionId}.${newMessageTag()}`;
  const text = formatMessage({
    header: {
      sessionId,
      senderPeerId,
      targetPeerId,
      kind: options.kind,
      messageId,
      replyTo,
      createdAt,
      messageLength: payload.length
    },
    payload
  });
  return {
    ...splitMessage(text, messageId, options.errorCorrectionLevel ?? 'M', maxVersion),
    text,
    sessionId,
    messageId
  };
}

/**
 * Splits a message again, finer or coarser. Of a message the other device has read in part, only the
 * rest: `read` tells for each code in order whether it was read. Without it the whole message is split.
 */
export function resplit(
  codes: PairingCodes,
  level: QrErrorCorrectionLevel,
  maxVersion: number,
  read?: readonly boolean[]
): PairingCodes {
  const {text, messageId} = codes;
  if (!read) return {...codes, ...splitMessage(text, messageId, level, maxVersion)};
  const rest = without(
    codes.unread,
    codes.ranges.filter((_range, index) => read[index])
  );
  // Nothing is left to be read, so there is nothing to make other codes of.
  if (rest.length === 0) return codes;
  return {...codes, ...splitMessage(text, messageId, level, maxVersion, rest)};
}

/**
 * Collects the codes of one pairing message, in any order.
 *
 * Each code names its message and its place in it, so the sender may go on with codes of another size
 * at any time. The positions told are those of the codes in use; what was read before counts for the
 * message all the same.
 *
 * The header comes first in the message, so the codes from the first onwards tell whose message it is
 * before all of them have arrived.
 */
export class PairingAssembler {
  private tag = '';
  /** The message as far as it was read, and which of its bytes were. */
  private readonly text = new Uint8Array(MAX_HEADER_LENGTH + MAX_MESSAGE_LENGTH);
  private readonly known = new Uint8Array(MAX_HEADER_LENGTH + MAX_MESSAGE_LENGTH);
  /** The codes in use, and which of them were read. */
  private sequence = {count: 0, parity: 0};
  private readonly positions = new Set<number>();
  /** The bytes read from the first onwards. */
  private leading = 0;
  /** Zero until the header has told it. */
  private length = 0;
  /** True once the header showed this message belongs to the exchange. */
  public headerVerified = false;

  /** Throws `conflicting-part` for text that differs from what was read at the same place. */
  public add(read: StructuredAppendRead): AddOutcome {
    const {index, count, parity} = read;
    if (!Number.isInteger(count) || count < 1 || count > MAX_PART_COUNT) {
      throw new QrPairingError('invalid-envelope', 'QR code names an impossible count of codes.');
    }
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new QrPairingError('invalid-envelope', 'QR code names an impossible position.');
    }
    const {tag, start, bytes} = readPiece(read.bytes);
    if (start + bytes.length > this.text.length) {
      throw new QrPairingError('invalid-envelope', 'QR code is beyond the longest pairing message.');
    }
    if (this.tag !== '' && tag !== this.tag) return this.outcome('foreign', index);
    if (index === 0 && start > 0 && this.leading === 0) {
      // The first code goes on from what was read, or is the beginning. So this is something else.
      throw new QrPairingError('unsupported-protocol', 'QR code is not of a pairing message.');
    }
    let isKnown = true;
    for (let offset = 0; offset < bytes.length; offset += 1) {
      if (!this.known[start + offset]) isKnown = false;
      else if (this.text[start + offset] !== bytes[offset]) {
        throw new QrPairingError('conflicting-part', 'Two QR codes hold different text for one place.');
      }
    }
    this.tag = tag;
    const isOfThese = this.sequence.count === count && this.sequence.parity === parity;
    if (isOfThese && this.positions.has(index) && isKnown) return this.outcome('duplicate', index);
    if (!isOfThese || this.positions.has(index)) {
      this.sequence = {count, parity};
      this.positions.clear();
    }
    this.positions.add(index);
    this.text.set(bytes, start);
    this.known.fill(1, start, start + bytes.length);
    while (this.known[this.leading]) this.leading += 1;
    return this.outcome('accepted', index);
  }

  /** Whether a code that is not part of a sequence is one of this message, or the start of one. */
  public takes(bytes: Uint8Array): boolean {
    try {
      const piece = readPiece(bytes);
      return (
        (this.tag !== '' && piece.tag === this.tag) ||
        (piece.start === 0 && latin1(piece.bytes).startsWith(`${QR_PROTOCOL}\n`))
      );
    } catch {
      return false;
    }
  }

  /**
   * The header, once the codes from the first onwards hold all of it.
   * Undefined while they do not; throws as soon as they cannot be a pairing
   * message, or the header is malformed.
   */
  public header(): PairingMessageHeader | undefined {
    if (this.leading === 0) return undefined;
    const leading = latin1(this.text.subarray(0, this.leading));
    const header = parseHeader(leading);
    if (header) {
      this.length = leading.indexOf('\n', QR_PROTOCOL.length + 1) + 1 + header.messageLength;
    }
    return header;
  }

  public isEmpty(): boolean {
    return this.tag === '';
  }

  public receivedCount(): number {
    return this.isWhole ? this.sequence.count : this.positions.size;
  }

  /** Zero until the first code arrives, because the count is carried by the codes. */
  public requiredCount(): number {
    return this.sequence.count;
  }

  /** Zero-based positions that have not arrived yet, in ascending order. */
  public missingParts(): readonly number[] {
    if (this.isWhole) return [];
    return Array.from({length: this.sequence.count}, (_unused, index) => index).filter(
      (index) => !this.positions.has(index)
    );
  }

  public isComplete(): boolean {
    this.header();
    return this.isWhole;
  }

  /** The message. Damage is up to the error correction of the codes, and to WebRTC. */
  public assemble(): PairingMessage {
    if (!this.isComplete()) {
      throw new QrPairingError('missing-parts', 'Not all of the pairing message has been read.');
    }
    return parseMessage(latin1(this.text.subarray(0, this.leading)));
  }

  public clear(): void {
    this.tag = '';
    this.known.fill(0);
    this.sequence = {count: 0, parity: 0};
    this.positions.clear();
    this.leading = 0;
    this.length = 0;
    this.headerVerified = false;
  }

  private get isWhole(): boolean {
    return this.length > 0 && this.leading >= this.length;
  }

  private outcome(result: AddOutcome['result'], index: number): AddOutcome {
    return {result, index, received: this.receivedCount(), count: this.sequence.count};
  }
}

/** A QR version is a whole number from 1 to 40. */
export function requireVersion(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 40) {
    throw new QrPairingError(
      'invalid-argument',
      `QR version cap must be a whole number from 1 to 40, not ${String(value)}.`
    );
  }
  return value;
}

function requireArgument(value: string, label: string): string {
  try {
    return requireIdentifier(value, label);
  } catch (error) {
    throw new QrPairingError('invalid-argument', `Invalid ${label}.`, {cause: error});
  }
}

export {splitMessage, readPiece, type MessageCodes, type TextRange} from './split.js';
