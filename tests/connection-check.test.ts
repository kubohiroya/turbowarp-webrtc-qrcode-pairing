import {describe, expect, it, vi} from 'vitest';
import {createStructuredAppend} from '@kubohiroya/qrcode-structured-append';
import {MessageCollector, type CodeRead} from '../connection-check/src/collect.js';
import {vibrate} from '../connection-check/src/feedback.js';
import {parseReaderLink, readerLink} from '../connection-check/src/link.js';
import {formatRecord as format, median, type CheckRecord} from '../connection-check/src/record.js';
import {Chime, connectedNotes, readingNotes} from '../connection-check/src/chime.js';
import {nextCamera, type OpenedCamera} from '../connection-check/src/scanner.js';
import {countCandidates, decodeSignal, encodeSignal} from '../connection-check/src/signal.js';
import {createPairingCodes, type PairingCodes} from '../src/qr/courier.js';
import {ja} from '../connection-check/src/messages-ja.js';

const formatRecord = (record: CheckRecord, network: string, note: string): string => format(record, network, note, ja);

const reads = (codes: PairingCodes): CodeRead[] =>
  codes.symbols.map((symbol) => ({
    bytes: symbol.bytes,
    sequenceIndex: codes.symbols.length > 1 ? symbol.index : -1,
    sequenceSize: codes.symbols.length > 1 ? symbol.count : -1,
    sequenceId: codes.symbols.length > 1 ? String(symbol.parity) : ''
  }));

const offer = (payload: string, maxVersion = 15): Promise<PairingCodes> =>
  createPairingCodes(payload, {kind: 'offer', senderPeerId: 'show', targetPeerId: 'read', maxVersion});

async function collect(collector: MessageCollector, codes: readonly CodeRead[]) {
  let message;
  for (const read of codes) message = (await collector.add(read)) ?? message;
  return message;
}

describe('connection check: collecting codes', () => {
  it('joins the codes in any order, with repeats', async () => {
    const all = reads(await offer('A'.repeat(1250)));
    expect(all.length).toBeGreaterThan(1);
    const shuffled = all.reverse().flatMap((read) => [read, read]);
    const message = await collect(new MessageCollector('offer'), shuffled);
    expect(message?.payload).toBe('A'.repeat(1250));
  });

  it('reads a message that fits a single code', async () => {
    const all = reads(await offer('B'.repeat(1250), 40));
    expect(all).toHaveLength(1);
    expect((await collect(new MessageCollector('offer'), all))?.payload).toBe('B'.repeat(1250));
  });

  it('leaves a stale sequence for the one now in view', async () => {
    const stale = reads(await offer('C'.repeat(1250)));
    const current = reads(await offer('D'.repeat(1251)));
    const message = await collect(new MessageCollector('offer'), [stale[0]!, ...current]);
    expect(message?.payload).toBe('D'.repeat(1251));
  });

  it('leaves a stale sequence that shares its parity', async () => {
    const current = reads(await offer('D'.repeat(1250)));
    // One parity in 256 is the same by chance, so give the stale code the current one.
    const stale = {
      ...reads(await offer('C'.repeat(1250)))[0]!,
      sequenceSize: current[0]!.sequenceSize,
      sequenceId: current[0]!.sequenceId
    };
    const message = await collect(new MessageCollector('offer'), [stale, ...current]);
    expect(message?.payload).toBe('D'.repeat(1250));
  });

  it('accepts only the answer to its own offer', async () => {
    const answer = async (replyTo: string): Promise<CodeRead[]> =>
      reads(
        await createPairingCodes('E'.repeat(900), {
          kind: 'answer',
          senderPeerId: 'read',
          targetPeerId: 'show',
          replyTo
        })
      );
    expect(await collect(new MessageCollector('answer', 'mine'), await answer('other'))).toBeUndefined();
    expect(await collect(new MessageCollector('answer', 'mine'), await answer('mine'))).toBeDefined();
    expect(await collect(new MessageCollector('answer', 'mine'), reads(await offer('F')))).toBeUndefined();
  });
});

describe('connection check: pairing code', () => {
  it('round-trips, and rejects the other kind', () => {
    const encoded = encodeSignal({type: 'offer', sdp: 'v=0\r\n'});
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(decodeSignal(encoded, 'offer')).toEqual({type: 'offer', sdp: 'v=0\r\n'});
    expect(() => decodeSignal(encoded, 'answer')).toThrow();
  });

  it('counts candidate kinds without keeping addresses', () => {
    const sdp = [
      'a=candidate:1 1 udp 1 abc.local 5000 typ host generation 0',
      'a=candidate:2 1 udp 1 192.0.2.1 5000 typ host',
      'a=candidate:3 1 udp 1 2001:db8::1 5000 typ host',
      'a=candidate:4 1 udp 1 198.51.100.1 5000 typ srflx raddr 0.0.0.0 rport 0'
    ].join('\r\n');
    expect(countCandidates(sdp)).toEqual({mdns: 1, ipv4: 1, ipv6: 1, srflx: 1});
  });
});

describe('connection check: record', () => {
  const record: CheckRecord = {
    startedAt: new Date(0),
    attempt: 2,
    secondsSinceOpened: 150.04,
    openedByLink: false,
    role: 'show',
    ice: 'lan',
    maxVersion: 15,
    cameraBeforeCode: true,
    userAgent: 'UA',
    camera: '許可',
    times: {connected: 12.34},
    result: 'failed',
    error: 'ICE failed'
  };

  it('reports what was not checked as not checked', () => {
    const text = formatRecord(record, '', '');
    expect(text).toContain('| 結果 | 失敗: ICE failed |');
    expect(text).toContain('| 接続するまで | 12.3 秒 |');
    expect(text).toContain('| 相手からの送信 | 未確認 |');
  });

  it('separates the time before the first code from the time to collect the rest', () => {
    const text = formatRecord({...record, times: {firstCodeRead: 10, codeRead: 48.8}}, '', '');
    expect(text).toContain('| 開始 | ページを開いてから 150.0 秒後・2 回目 |');
    expect(text).toContain('| 相手の QR の1枚目を読むまで | 10.0 秒 |');
    expect(text).toContain('| 1枚目から読み終えるまでの時間 | 38.8 秒 |');
    expect(formatRecord(record, '', '')).toContain('| 1枚目から読み終えるまでの時間 | — |');
  });

  it('tells when the page was opened from the other device', () => {
    expect(formatRecord({...record, openedByLink: true}, '', '')).toContain('・2 回目（相手の QR から開いた） |');
  });

  it('keeps free text inside its table cell', () => {
    expect(formatRecord(record, 'a|b', '1行目\n2行目')).toContain('| 備考 | 1行目<br>2行目 |');
    expect(formatRecord(record, 'a|b', '')).toContain('| ネットワーク | a\\|b |');
  });

  it('tells how large the codes were shown, where that can be changed', () => {
    expect(formatRecord({...record, codeSize: 60}, '', '')).toContain('| QR の大きさ | 60% |');
    expect(formatRecord(record, '', '')).toContain('| QR の大きさ | — |');
  });

  it('takes the median', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});

describe('link for the second device', () => {
  const page = 'https://example.test/pairing/connection-check/';

  it('opens the same page as the reading side, with the same way of connecting', () => {
    for (const ice of ['lan', 'stun'] as const) {
      const address = readerLink(`${page}?old=1#role=show`, ice);
      expect(address).toBe(`${page}#role=read&ice=${ice}`);
      expect(parseReaderLink(address)).toEqual({ice});
    }
  });

  it('does not start anything for an ordinary address', () => {
    expect(parseReaderLink(page)).toBeUndefined();
    expect(parseReaderLink(`${page}#result`)).toBeUndefined();
  });

  it('is one plain code that is not taken for a pairing message', async () => {
    const symbols = createStructuredAppend(readerLink(page, 'stun'), {level: 'M', maxVersion: 40});
    expect(symbols).toHaveLength(1);
    const collector = new MessageCollector('offer');
    const bytes = symbols[0]!.bytes;
    expect(await collector.add({bytes, sequenceIndex: -1, sequenceSize: -1, sequenceId: ''})).toBeUndefined();
    expect(collector.progress).toMatchObject({received: 0, required: 0});
  });
});

describe('telling the user that codes were read', () => {
  it('vibrates longer for a whole message than for one code', () => {
    const patterns: number[] = [];
    const device = {
      vibrate: (pattern: number | number[]) => {
        patterns.push([pattern].flat().reduce((sum, part) => sum + part, 0));
        return true;
      }
    };
    expect(vibrate(false, device)).toBe('accepted');
    expect(vibrate(true, device)).toBe('accepted');
    expect(patterns[1]).toBeGreaterThan(patterns[0]! * 5);
  });

  it('tells a browser without vibration from one that refuses it', () => {
    expect(vibrate(true, {})).toBe('unsupported');
    expect(vibrate(true, {vibrate: () => false})).toBe('refused');
  });
});

describe('changing the camera', () => {
  const opened: OpenedCamera = {facingMode: undefined, deviceId: 'a', label: '', size: ''};

  it('turns round on a phone, whatever number of cameras it has', () => {
    const devices = ['front', 'back', 'wide'];
    expect(nextCamera({...opened, facingMode: 'environment'}, devices)).toEqual({facingMode: 'user'});
    expect(nextCamera({...opened, facingMode: 'user'}, devices)).toEqual({facingMode: 'environment'});
  });

  it('goes through all cameras of a computer and back to the first', () => {
    expect(nextCamera(opened, ['a', 'b'])).toEqual({deviceId: {exact: 'b'}});
    expect(nextCamera({...opened, deviceId: 'b'}, ['a', 'b'])).toEqual({deviceId: {exact: 'a'}});
  });

  it('offers nothing where there is only one', () => {
    expect(nextCamera(opened, ['a'])).toBeUndefined();
  });
});

describe('progress of reading', () => {
  it('tells which codes are still missing, not only how many', async () => {
    const codes = await createPairingCodes('x'.repeat(900), {kind: 'offer', senderPeerId: 'a', targetPeerId: 'b', maxVersion: 10});
    const collector = new MessageCollector('offer');
    await collector.add(reads(codes)[1]!);
    expect(collector.progress.received).toBe(1);
    expect(collector.progress.missing).not.toContain(1);
    expect(collector.progress.missing).toContain(0);
  });
});

describe('chime', () => {
  const chord = [523.25, 659.26, 783.99, 1046.5];
  const heard = (codes: number): number[][] =>
    Array.from({length: codes}, (_, index) => readingNotes(index + 1, index + 1 === codes).map(({pitch}) => pitch));

  it('goes up with every code and gathers the steps into a chord with the last', () => {
    const [first, second, third, fourth] = chord;
    const three = [first, second, third];
    expect(heard(4)).toEqual([[first], [second], [third], three]);
    expect(heard(5)).toEqual([[first], [second], [third], [fourth], chord]);
    expect(heard(3)).toEqual([[first], [second], three]);
    expect(heard(1)).toEqual([three]);
  });

  it('keeps going up for more codes than the chord has voices, and never runs out', () => {
    const steps = heard(20).slice(0, -1).map(([pitch]) => pitch ?? 0);
    expect(steps.slice(0, 7)).toEqual([...new Set(steps)].sort((a, b) => a - b));
    expect(heard(20).at(-1)).toEqual(chord);
  });

  it('shares the chord between the two devices when connected, all of it at once', () => {
    const [first, second] = [connectedNotes('show'), connectedNotes('read')];
    expect(first.map(({pitch}) => pitch)).toEqual([chord[1], chord[3]]);
    expect(second.map(({pitch}) => pitch)).toEqual([chord[0], chord[2]]);
    expect([...first, ...second].every(({at}) => at === 0)).toBe(true);
  });

  it('gives up without an error when the browser keeps the page silent', async () => {
    class SilentContext {
      public state = 'suspended';
      public resume = (): Promise<void> => new Promise(() => undefined);
    }
    vi.stubGlobal('AudioContext', SilentContext);
    expect(await new Chime().play(connectedNotes('show'), 20)).toBe('silenced');
    vi.unstubAllGlobals();
    expect(await new Chime().play(connectedNotes('show'), 20)).toBe('unsupported');
  });
});
