import {describe, expect, it} from 'vitest';
import {createPairingCodes, PairingAssembler, resplit, splitMessage} from '../src/qr/courier.js';
import {PIECE_HEADER_BYTES} from '../src/qr/split.js';
import {MAX_MESSAGE_LENGTH, MAX_PART_COUNT} from '../src/qr/limits.js';
import {formatMessage, parseHeader, parseMessage, QR_PROTOCOL} from '../src/qr/message.js';

/** About the length of a real pairing offer. */
const OFFER_LENGTH = 1250;

const offerOptions = {
  senderPeerId: 'studio',
  targetPeerId: 'cam-A',
  kind: 'offer' as const,
  sessionId: 'session-1',
  createdAt: 1000
};

function reads(codes: ReturnType<typeof createPairingCodes>) {
  return codes.symbols.map(({index, count, parity, bytes}) => ({index, count, parity, bytes}));
}

describe('pairing codes', () => {
  it('carries a pairing code in one Structured Append sequence and back unchanged', () => {
    const payload = 'abc_DEF-123'.repeat(20);
    const codes = createPairingCodes(payload, offerOptions);
    expect(codes.text.startsWith(`${QR_PROTOCOL}\n`)).toBe(true);
    expect(codes.svgs).toHaveLength(codes.symbols.length);
    expect(codes.svgs[0]).toContain('<svg');
    expect(codes.messageId).toMatch(/^session-1\.[A-Za-z0-9_-]{4}$/u);

    const assembler = new PairingAssembler();
    for (const read of reads(codes)) assembler.add(read);
    const message = assembler.assemble();
    expect(message.payload).toBe(payload);
    expect(message.header).toMatchObject({
      sessionId: 'session-1',
      senderPeerId: 'studio',
      targetPeerId: 'cam-A',
      kind: 'offer',
      replyTo: '',
      createdAt: 1000,
      messageLength: payload.length
    });
  });

  it('splits an offer-sized code into a few coarse codes at the offer cap', () => {
    const codes = createPairingCodes('A'.repeat(OFFER_LENGTH), {...offerOptions, maxVersion: 15});
    expect(codes.symbols.length).toBeGreaterThanOrEqual(3);
    expect(codes.symbols.length).toBeLessThanOrEqual(5);
    for (const symbol of codes.symbols) expect(symbol.version).toBeLessThanOrEqual(15);

    const answer = createPairingCodes('A'.repeat(OFFER_LENGTH), {
      ...offerOptions,
      kind: 'answer',
      replyTo: codes.messageId,
      maxVersion: 20
    });
    expect(answer.symbols.length).toBeLessThan(codes.symbols.length);
    for (const symbol of answer.symbols) expect(symbol.version).toBeLessThanOrEqual(20);
  });

  it('makes about eight codes of an offer unless told otherwise, far from the limit', () => {
    const {symbols} = createPairingCodes('A'.repeat(OFFER_LENGTH), offerOptions);
    expect(symbols.length).toBeGreaterThanOrEqual(7);
    expect(symbols.length).toBeLessThanOrEqual(9);
    for (const symbol of symbols) expect(symbol.version).toBeLessThanOrEqual(10);
    const twice = createPairingCodes('A'.repeat(2 * OFFER_LENGTH), offerOptions);
    expect(twice.symbols.length).toBeLessThanOrEqual(MAX_PART_COUNT);
  });

  it('puts the whole header in the first code at version 15', () => {
    const codes = createPairingCodes('A'.repeat(OFFER_LENGTH), {
      ...offerOptions,
      maxVersion: 15
    });
    const first = codes.symbols[0];
    expect(first).toBeDefined();
    let prefix = '';
    for (const byte of first?.bytes.slice(PIECE_HEADER_BYTES) ?? []) prefix += String.fromCharCode(byte);
    expect(parseHeader(prefix)).toMatchObject({sessionId: 'session-1', kind: 'offer'});
  });

  it('collects the codes in any order and reports repeats and other sequences', () => {
    const codes = createPairingCodes('B'.repeat(OFFER_LENGTH), offerOptions);
    const other = createPairingCodes('C'.repeat(OFFER_LENGTH), {
      ...offerOptions,
      sessionId: 'session-2'
    });
    const all = reads(codes);
    const last = all.length - 1;
    const assembler = new PairingAssembler();

    expect(assembler.add(all[last] ?? all[0]!)).toMatchObject({result: 'accepted', received: 1});
    expect(assembler.requiredCount()).toBe(all.length);
    expect(assembler.missingParts()).toEqual(Array.from({length: last}, (_unused, index) => index));
    expect(assembler.add(all[last]!)).toMatchObject({result: 'duplicate', received: 1});
    expect(assembler.add(reads(other)[0]!)).toMatchObject({result: 'foreign', received: 1});

    for (const read of all.slice(0, last).reverse()) assembler.add(read);
    expect(assembler.isComplete()).toBe(true);
    expect(assembler.assemble().payload).toBe('B'.repeat(OFFER_LENGTH));

    assembler.clear();
    expect(assembler.receivedCount()).toBe(0);
    expect(assembler.requiredCount()).toBe(0);
  });

  it('refuses a position that arrives twice with different content', () => {
    const codes = createPairingCodes('D'.repeat(OFFER_LENGTH), offerOptions);
    const [first] = reads(codes);
    const assembler = new PairingAssembler();
    assembler.add(first!);
    const bytes = first!.bytes.slice();
    bytes[bytes.length - 1] = 0x21;
    expect(() => assembler.add({...first!, bytes})).toThrowError(
      expect.objectContaining({code: 'conflicting-part'})
    );
  });

  it('refuses a message of the wrong length', () => {
    const codes = createPairingCodes('E'.repeat(64), offerOptions);
    expect(() => parseMessage(`${codes.text}E`)).toThrowError(
      expect.objectContaining({code: 'length-mismatch'})
    );
    expect(parseMessage(codes.text).payload).toBe('E'.repeat(64));
  });

  it('carries the answer back with the offer session and reply-to message ID', () => {
    const offer = createPairingCodes('offer-code', offerOptions);
    const answer = createPairingCodes('answer-code', {
      senderPeerId: 'cam-A',
      targetPeerId: 'studio',
      kind: 'answer',
      sessionId: offer.sessionId,
      replyTo: offer.messageId,
      createdAt: 2000
    });
    expect(parseMessage(answer.text).header).toMatchObject({
      sessionId: 'session-1',
      replyTo: offer.messageId,
      kind: 'answer'
    });
  });

  it('rejects an answer without reply-to and an offer that sets it', () => {
    expect(() => createPairingCodes('x', {...offerOptions, kind: 'answer'})).toThrowError(
      expect.objectContaining({code: 'invalid-argument'})
    );
    expect(() => createPairingCodes('x', {...offerOptions, replyTo: 'session-0.abc'})).toThrowError(
      expect.objectContaining({code: 'invalid-argument'})
    );
  });

  it('refuses a version cap that is not a QR version', () => {
    for (const maxVersion of [0, 41, 12.5]) {
      expect(() => createPairingCodes('x', {...offerOptions, maxVersion})).toThrowError(
      expect.objectContaining({code: 'invalid-argument'})
    );
    }
  });

  it('refuses codes that would need more than the Structured Append limit', () => {
    expect(MAX_PART_COUNT).toBe(16);
    expect(() => createPairingCodes('G'.repeat(8000), {...offerOptions, maxVersion: 10})).toThrowError(
      expect.objectContaining({code: 'too-many-parts'})
    );
    expect(() => createPairingCodes('G'.repeat(MAX_MESSAGE_LENGTH + 1), {...offerOptions, maxVersion: 40})).toThrowError(
      expect.objectContaining({code: 'message-too-large'})
    );
    expect(() => createPairingCodes('', offerOptions)).toThrowError(
      expect.objectContaining({code: 'invalid-argument'})
    );
    expect(() => createPairingCodes('カメラ', offerOptions)).toThrowError(
      expect.objectContaining({code: 'invalid-argument'})
    );
  });
});

describe('a message split again', () => {
  const payload = Array.from({length: OFFER_LENGTH}, (_unused, index) =>
    String.fromCharCode(65 + ((index * 7) % 26))
  ).join('');
  const fine = () =>
    createPairingCodes(payload, {...offerOptions, maxVersion: 20, errorCorrectionLevel: 'L'});

  it('goes on with only what was not read, however often', () => {
    const codes = fine();
    expect(codes.symbols).toHaveLength(2);
    const assembler = new PairingAssembler();
    assembler.add(reads(codes)[1]!);
    expect(assembler.header()).toBeUndefined();

    const middle = resplit(codes, 'L', 16, [false, true]);
    expect(middle.symbols).toHaveLength(2);
    expect(assembler.add(reads(middle)[0]!)).toMatchObject({result: 'accepted', received: 1, count: 2});
    expect(assembler.missingParts()).toEqual([1]);

    const coarse = resplit(middle, 'M', 10, [true, false]);
    expect(coarse.symbols.length).toBeLessThan(resplit(codes, 'M', 10).symbols.length / 2);
    for (const read of reads(coarse).reverse()) {
      expect(assembler.isComplete()).toBe(false);
      assembler.add(read);
    }
    expect(assembler.missingParts()).toEqual([]);
    expect(assembler.assemble().payload).toBe(payload);
  });

  it('keeps all that is left when none of the codes was read, and starts over on demand', () => {
    const partly = resplit(fine(), 'L', 16, [true, false]);
    expect(resplit(partly, 'M', 10, [false, false]).unread).toEqual(partly.unread);
    const whole = resplit(partly, 'M', 10);
    const assembler = new PairingAssembler();
    for (const read of reads(whole)) assembler.add(read);
    expect(assembler.assemble().payload).toBe(payload);
    expect(resplit(partly, 'M', 10, [true, true])).toBe(partly);
  });

  it('holds every stretch that is left, in codes of one size, at any version', () => {
    const {text, messageId} = fine();
    for (const [level, version] of [['M', 10], ['L', 16], ['L', 20], ['H', 15], ['Q', 12]] as const) {
      for (const unread of [
        [{start: 0, end: text.length}],
        [{start: 700, end: text.length}],
        [{start: 0, end: 90}, {start: 400, end: 401}, {start: 800, end: 1300}],
        [{start: text.length - 1, end: text.length}]
      ]) {
        const {symbols, ranges} = splitMessage(text, messageId, level, version, unread);
        expect(new Set(symbols.map(({bytes}) => bytes.length)).size).toBe(1);
        for (const {version: used} of symbols) expect(used).toBeLessThanOrEqual(version);
        for (const {start, end} of unread) {
          for (let at = start; at < end; at += 1) {
            expect(ranges.some((range) => range.start <= at && at < range.end)).toBe(true);
          }
        }
      }
    }
  });

  it('tells codes of another message by their mark, also if count and parity agree', () => {
    const [mine, other] = [reads(fine()), reads(fine())];
    const assembler = new PairingAssembler();
    assembler.add(mine[0]!);
    expect(assembler.add({...other[1]!, parity: mine[1]!.parity})).toMatchObject({result: 'foreign'});
  });

  it('carries a message that fits one code as its text alone', () => {
    const codes = createPairingCodes('short', offerOptions);
    expect(codes.symbols).toHaveLength(1);
    const assembler = new PairingAssembler();
    assembler.add(reads(codes)[0]!);
    expect(assembler.assemble().payload).toBe('short');
    expect(new TextDecoder().decode(codes.symbols[0]!.bytes)).toBe(codes.text);
  });

  it('is not begun by codes that are something else', () => {
    const bytes = new TextEncoder().encode('TWAH1111112222223');
    const assembler = new PairingAssembler();
    for (const count of [1, 3]) {
      expect(() => assembler.add({index: 0, count, parity: 1, bytes})).toThrowError(
        expect.objectContaining({code: 'unsupported-protocol'})
      );
    }
    expect(assembler.isEmpty()).toBe(true);
    assembler.add(reads(fine())[0]!);
    expect(assembler.add({index: 0, count: 1, parity: 1, bytes})).toMatchObject({result: 'foreign'});
  });

  it('refuses the formats before', () => {
    const bytes = new TextEncoder().encode('twqr/2\n{"sessionId":"s"}\n');
    expect(() => new PairingAssembler().add({index: 0, count: 2, parity: 1, bytes})).toThrowError(
      expect.objectContaining({code: 'unsupported-protocol'})
    );
  });
});

describe('pairing message text', () => {
  const header = {
    sessionId: 's',
    senderPeerId: 'a',
    targetPeerId: 'b',
    kind: 'offer' as const,
    messageId: 's.abcd',
    replyTo: '',
    createdAt: 1,
    messageLength: 3
  };

  it('reads the header as soon as its line has ended', () => {
    const text = formatMessage({header, payload: 'xyz'});
    const headerEnd = text.indexOf('\n', QR_PROTOCOL.length + 1);
    expect(parseHeader(text.slice(0, 3))).toBeUndefined();
    expect(parseHeader(text.slice(0, headerEnd))).toBeUndefined();
    expect(parseHeader(text.slice(0, headerEnd + 1))).toEqual(header);
  });

  it('rejects text that is not a pairing message, including the formats before', () => {
    expect(() => parseHeader('https://example.com/')).toThrowError(
      expect.objectContaining({code: 'unsupported-protocol'})
    );
    expect(() => parseHeader('{"protocol":"twqr/1"}')).toThrowError(
      expect.objectContaining({code: 'unsupported-protocol'})
    );
    expect(() => parseHeader(`${QR_PROTOCOL}\nnot json\n`)).toThrowError(
      expect.objectContaining({code: 'invalid-json'})
    );
    expect(() => parseHeader(`${QR_PROTOCOL}\n{"kind":"offer"}\n`)).toThrowError(
      expect.objectContaining({code: 'invalid-envelope'})
    );
    expect(() => parseMessage(`${QR_PROTOCOL}\n${JSON.stringify(header)}`)).toThrowError(
      expect.objectContaining({code: 'invalid-envelope'})
    );
  });
});
