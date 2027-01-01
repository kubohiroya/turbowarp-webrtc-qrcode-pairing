import {
  createStructuredAppend,
  StructuredAppendError,
  type StructuredAppendSymbol
} from '@kubohiroya/qrcode-structured-append';
import {QrPairingError} from '../errors.js';
import {MAX_PART_COUNT} from './limits.js';
import {parseHeader, QR_PROTOCOL, type QrErrorCorrectionLevel} from './message.js';

/**
 * What stands before the text in each code: which message it is of, three bytes, and where in the
 * message the text begins, two bytes. So every code has its place by itself, whatever the other codes
 * are, and the message can go on in codes of another size without what was read being lost.
 */
const TAG_BYTES = 3;
export const PIECE_HEADER_BYTES = TAG_BYTES + 2;

/** A stretch of the message, from `start` up to but not including `end`. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** What one code carries. */
export interface MessagePiece {
  readonly tag: string;
  readonly start: number;
  readonly bytes: Uint8Array;
}

export interface MessageCodes {
  readonly symbols: readonly StructuredAppendSymbol[];
  /** One SVG per symbol, in the same order. */
  readonly svgs: readonly string[];
  /** The stretch each symbol carries, in the same order. They may overlap. */
  readonly ranges: readonly TextRange[];
  /** What the codes are for: the whole message, or what the other device has not read of it. */
  readonly unread: readonly TextRange[];
}

/** Bytes in one code of a sequence, by version from 1 to 40 (ISO/IEC 18004, byte mode). */
const CODE_BYTES: Readonly<Record<QrErrorCorrectionLevel, readonly number[]>> = {
  L: [
    15, 30, 51, 76, 104, 132, 152, 190, 228, 269, 319, 365, 423, 456, 518, 584, 642, 716, 790, 856, 927,
    1001, 1089, 1169, 1271, 1365, 1463, 1526, 1626, 1730, 1838, 1950, 2066, 2186, 2301, 2429, 2561, 2697,
    2807, 2951
  ],
  M: [
    12, 24, 40, 60, 82, 104, 120, 150, 178, 211, 249, 285, 329, 360, 410, 448, 502, 558, 622, 664, 709, 777,
    855, 909, 995, 1057, 1123, 1188, 1262, 1368, 1450, 1536, 1626, 1720, 1807, 1909, 1987, 2097, 2211, 2329
  ],
  Q: [
    9, 18, 30, 44, 58, 72, 84, 106, 128, 149, 175, 201, 239, 256, 290, 320, 362, 392, 440, 480, 507, 563,
    609, 659, 713, 749, 803, 866, 906, 980, 1028, 1110, 1166, 1226, 1281, 1349, 1421, 1497, 1577, 1661
  ],
  H: [
    5, 12, 22, 32, 42, 56, 62, 82, 96, 117, 135, 153, 175, 192, 218, 248, 278, 308, 336, 380, 401, 437, 459,
    509, 533, 591, 623, 656, 696, 740, 788, 840, 896, 956, 981, 1049, 1091, 1137, 1217, 1271
  ]
};

/** Four characters of base64url, which are the three bytes in front of each code. */
export function newMessageTag(): string {
  return toTag(crypto.getRandomValues(new Uint8Array(TAG_BYTES)));
}

/** A message ID ends with the tag of its codes. */
export function tagOf(messageId: string): string {
  return messageId.slice(-4);
}

/**
 * Splits the stretches of a message that are still to be read into codes. All are of the same size, so
 * that none is much denser than the rest; where a stretch is shorter, a code carries some of its
 * surroundings as well.
 */
export function splitMessage(
  text: string,
  messageId: string,
  level: QrErrorCorrectionLevel,
  maxVersion: number,
  unread: readonly TextRange[] = [{start: 0, end: text.length}]
): MessageCodes {
  const message = new TextEncoder().encode(text);
  const room = CODE_BYTES[level][maxVersion - 1] ?? 0;
  const [first] = unread;
  if (first?.start === 0 && first.end === message.length && message.length <= room) {
    // The text alone is a message as well, for any reader.
    return encode(message, 1, level, maxVersion, [first], unread);
  }
  let size = Math.min(room - PIECE_HEADER_BYTES, message.length);
  if (size < 1) {
    throw new QrPairingError('invalid-argument', `Version ${maxVersion} has no room for a pairing code.`);
  }
  let starts = cover(unread, size, message.length);
  const count = starts.length;
  if (count > MAX_PART_COUNT) {
    throw new QrPairingError(
      'too-many-parts',
      `The pairing code needs more than ${MAX_PART_COUNT} QR codes at version ${maxVersion}.`
    );
  }
  // As coarse as the number of codes allows. Below this the library would put them into fewer codes.
  const isEnough = (smaller: number) => count * (smaller + PIECE_HEADER_BYTES) > (count - 1) * room;
  while (size > 1 && isEnough(size - 1)) {
    const next = cover(unread, size - 1, message.length);
    if (next.length > count) break;
    size -= 1;
    starts = next;
  }
  const step = size + PIECE_HEADER_BYTES;
  const pieces = new Uint8Array(count * step);
  const tag = fromTag(tagOf(messageId));
  starts.forEach((start, index) => {
    pieces.set(tag, index * step);
    pieces.set([start >> 8, start & 0xff], index * step + TAG_BYTES);
    pieces.set(message.subarray(start, start + size), index * step + PIECE_HEADER_BYTES);
  });
  const ranges = starts.map((start) => ({start, end: start + size}));
  return encode(pieces, count, level, maxVersion, ranges, unread);
}

/** What is left of the stretches without those that were read. */
export function without(
  unread: readonly TextRange[],
  read: readonly TextRange[]
): readonly TextRange[] {
  return read.reduce<readonly TextRange[]>(
    (left, {start, end}) =>
      left.flatMap((range) =>
        [
          {start: range.start, end: Math.min(range.end, start)},
          {start: Math.max(range.start, end), end: range.end}
        ].filter((part) => part.start < part.end)
      ),
    unread
  );
}

/** Reads what stands before the text in a code. Throws if it is of no message in this format. */
export function readPiece(bytes: Uint8Array): MessagePiece {
  const start = latin1(bytes.subarray(0, QR_PROTOCOL.length + 1));
  if (start.startsWith('twqr/')) {
    const header = parseHeader(latin1(bytes));
    if (!header) {
      throw new QrPairingError('invalid-envelope', 'Pairing message has no pairing code.');
    }
    return {tag: tagOf(header.messageId), start: 0, bytes};
  }
  if (bytes.length <= PIECE_HEADER_BYTES) {
    throw new QrPairingError('invalid-envelope', 'QR code is too short for a pairing message.');
  }
  return {
    tag: toTag(bytes.subarray(0, TAG_BYTES)),
    start: (bytes[TAG_BYTES] ?? 0) * 256 + (bytes[TAG_BYTES + 1] ?? 0),
    bytes: bytes.subarray(PIECE_HEADER_BYTES)
  };
}

/** Each byte is one character: pairing messages are ASCII. */
export function latin1(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}

/** Where codes of this size begin, so that together they hold every stretch. */
function cover(unread: readonly TextRange[], size: number, length: number): number[] {
  const starts: number[] = [];
  let covered = 0;
  for (const {start, end} of unread) {
    covered = Math.max(covered, start);
    while (covered < end) {
      const from = Math.min(covered, length - size);
      starts.push(from);
      covered = from + size;
    }
  }
  return starts;
}

function encode(
  bytes: Uint8Array,
  count: number,
  level: QrErrorCorrectionLevel,
  maxVersion: number,
  ranges: readonly TextRange[],
  unread: readonly TextRange[]
): MessageCodes {
  let symbols: StructuredAppendSymbol[];
  try {
    symbols = createStructuredAppend(bytes, {level, maxVersion});
  } catch (error) {
    if (!(error instanceof StructuredAppendError)) throw error;
    throw new QrPairingError('invalid-argument', 'The pairing code cannot be made into QR codes.', {
      cause: error
    });
  }
  if (symbols.length !== count) {
    throw new QrPairingError('invalid-argument', 'The pairing code was split in another way than asked.');
  }
  return {symbols, svgs: symbols.map((symbol) => symbol.toSvg()), ranges, unread};
}

function toTag(bytes: Uint8Array): string {
  return btoa(latin1(bytes)).replaceAll('+', '-').replaceAll('/', '_');
}

function fromTag(tag: string): Uint8Array {
  const binary = atob(tag.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
