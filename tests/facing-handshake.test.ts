import {describe, expect, it} from 'vitest';
import {formatStatus, parseStatus, SIGHT} from '../src/facing/status.js';
import {FaceHandshake, type FaceOptions, type Shown} from '../src/facing/handshake.js';

const PAGE = 'https://example.org/check/face/index.html';
const OTHER_PAGES = ['https://example.org/one/', 'https://example.org/two/'];

/** One device: a handshake, what is on its screen, and what happened. */
class Device {
  public screen: Shown | undefined;
  public readonly events: string[] = [];
  public offers = 0;
  public readonly handshake: FaceHandshake;

  public constructor(
    id: string,
    clock: () => number,
    payload = id.repeat(60),
    overrides: Partial<FaceOptions> = {}
  ) {
    this.handshake = new FaceHandshake(
      {
        page: PAGE,
        maxVersion: 6,
        createOffer: async () => {
          this.offers += 1;
          return `offer ${payload}`;
        },
        acceptOffer: async (offer) => {
          this.events.push(`took ${offer.slice(0, 12)}`);
          return `answer ${payload}`;
        },
        acceptAnswer: async (answer) => void this.events.push(`took ${answer.slice(0, 13)}`),
        show: (shown) => (this.screen = shown),
        onChange: () => undefined,
        onCodes: () => undefined,
        onRead: (received, required, whole) =>
          this.events.push(`${received}/${required}${whole ? ' whole' : ''}`),
        onError: (error) => this.events.push(`error ${String(error)}`),
        now: clock,
        ...overrides
      },
      id
    );
  }
}

/** Lets the devices look at each other every 100 ms. `sight` tells who can see at that moment. */
async function run(
  a: Device,
  b: Device,
  time: {now: number},
  ms: number,
  sight: (step: number) => [boolean, boolean] = () => [true, true]
): Promise<void> {
  for (let step = 0; step < ms / 100; step += 1) {
    time.now += 100;
    const [onA, onB] = [a.screen, b.screen];
    const [aSees, bSees] = sight(step);
    if (aSees && onB) await a.handshake.see(onB.read);
    if (bSees && onA) await b.handshake.see(onA.read);
    await new Promise((resolve) => setTimeout(resolve, 0));
    a.handshake.tick();
    b.handshake.tick();
  }
}

const pair = (): {time: {now: number}; a: Device; b: Device} => {
  const time = {now: 0};
  return {
    time,
    a: new Device('111111', () => time.now),
    b: new Device('222222', () => time.now)
  };
};

describe('status between two devices', () => {
  it('is the address of the page until the other device is known, and short after that', () => {
    const alone = formatStatus({from: '111111', to: '', sight: SIGHT.none}, `${PAGE}?v=2#OLD`);
    expect(alone).toBe('https://example.org/check/face/#111111');
    for (const page of [PAGE, 'https://example.org/check/face/']) {
      expect(parseStatus(alone, [page])).toEqual({
        from: '111111',
        to: '',
        sight: SIGHT.none
      });
    }
    const known = {
      from: '111111',
      to: '222222',
      sight: SIGHT.ready
    };
    expect(parseStatus(formatStatus(known, PAGE), [PAGE])).toEqual({
      ...known,
      finest: 0,
      fineness: 0
    });
    for (const finest of [0, 1, 2])
      for (const fineness of [0, 1, 2]) {
        const probe = {...known, finest, fineness};
        expect(parseStatus(formatStatus(probe, PAGE), [PAGE])).toEqual(probe);
      }
    const reading = {
      ...known,
      sight: SIGHT.started,
      read: [false, true, true, false, true, false, true]
    };
    // 53 is the 5 of ASCII.
    expect(formatStatus(reading, PAGE)).toBe('TWAH11111122222235');
    expect(parseStatus('TWAH11111122222235', [PAGE])).toEqual(reading);
  });

  it('carries which codes were read in every character of ASCII, seven to each', () => {
    for (const count of [7, 14])
      for (let value = 0; value < 128; value += 1) {
        const bits = Array.from({length: 7}, (_, index) => (value & (64 >> index)) !== 0);
        const read = count === 7 ? bits : [...bits, ...[...bits].reverse()];
        const status = {
          from: '111111',
          to: '222222',
          sight: SIGHT.started,
          read
        };
        const text = formatStatus(status, PAGE);
        expect(text).toHaveLength(17 + count / 7);
        expect(parseStatus(text, [PAGE])).toEqual(status);
      }
  });

  it.each(OTHER_PAGES)(
    'is understood from %s, whichever of the two the other device has open',
    (address) =>
      expect(parseStatus(`${address}#123456`, [PAGE, ...OTHER_PAGES])).toEqual({
        from: '123456',
        to: '',
        sight: SIGHT.none
      })
  );

  it.each([
    '',
    'https://example.org/other#111111',
    `${PAGE}#role=read`,
    `${PAGE}#11111`,
    `${PAGE}#1111111`,
    'TWAH111111222222',
    'TWAH1111112222224',
    'TWAH1111112222222',
    'TWAH1111112222222A',
    'TWAH11111122222223',
    'TWAH1111112222223é',
    'TWAH1111112222223AAAAA'
  ])('ignores %s', (text) => expect(parseStatus(text, [PAGE])).toBeUndefined());
});

describe('two devices facing each other', () => {
  it('share the roles and exchange everything by themselves', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 10_000);
    expect([a.handshake.role, b.handshake.role]).toEqual(['read', 'show']);
    expect(a.events.at(-1)).toBe('took offer 222222');
    expect(b.events.at(-1)).toBe('took answer 111111');
    // The last codes stay until the connection is there.
    expect([a.handshake.phase, b.handshake.phase]).toEqual(['exchanging', 'connecting']);
  });

  it('do not start until both have recognised each other', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 5000, () => [false, true]);
    expect([a.handshake.phase, b.handshake.phase]).toEqual(['aligning', 'aligning']);
    expect(b.handshake.peer).toBe('111111');
    await run(a, b, time, 10_000);
    expect(b.handshake.phase).toBe('connecting');
  });

  it('do not start after a glance in passing, and take back what they said they saw', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 1000);
    expect([a, b].map(({handshake}) => [handshake.sees, handshake.isSeen])).toEqual([
      [true, true],
      [true, true]
    ]);
    await run(a, b, time, 2000, () => [false, false]);
    expect([a, b].map(({handshake}) => [handshake.sees, handshake.isSeen])).toEqual([
      [false, false],
      [false, false]
    ]);
    expect([a.handshake.phase, b.handshake.phase]).toEqual(['aligning', 'aligning']);
  });

  it.each([0, 1])(
    'start together at once when device %i is told to, but not before both see each other',
    async (index) => {
      const {time, a, b} = pair();
      const told = [a, b][index]!;
      told.handshake.request();
      await run(a, b, time, 1000, () => [index === 0, index === 1]);
      told.handshake.request();
      expect([told.handshake.sees, told.handshake.isSeen, told.handshake.ready]).toEqual([
        true,
        false,
        false
      ]);
      await run(a, b, time, 1000);
      expect([a.handshake.phase, b.handshake.phase]).toEqual(['aligning', 'aligning']);
      told.handshake.request();
      await run(a, b, time, 500);
      expect([a.handshake.phase, b.handshake.phase]).toEqual(['exchanging', 'exchanging']);
    }
  );

  it('start together, and not while only one sees the other', async () => {
    const {time, a, b} = pair();
    let apart = 0;
    for (let step = 0; step < 160; step += 1) {
      // B sees A only now and then until step 80.
      await run(a, b, time, 100, () => [true, step >= 80 || step % 20 < 3]);
      const waiting = [a, b].filter(({handshake}) => handshake.phase === 'aligning');
      if (waiting.length === 1) apart += 1;
      if (step < 80)
        expect([a.handshake.phase, b.handshake.phase]).toEqual(['aligning', 'aligning']);
    }
    expect(a.handshake.phase).not.toBe('aligning');
    expect(apart).toBeLessThanOrEqual(5);
  });

  it('go back to placing both devices when only one of them has lost the other', async () => {
    const {time, a, b} = pair();
    while (a.handshake.phase === 'aligning' || b.handshake.phase === 'aligning')
      await run(a, b, time, 100);
    await run(a, b, time, 31_000, () => [false, true]);
    expect([a.handshake.lost, b.handshake.lost]).toEqual([true, true]);
    // One look is not enough to go on.
    await run(a, b, time, 100);
    expect([a.handshake.lost, b.handshake.lost]).toEqual([true, true]);
    await run(a, b, time, 12_000);
    expect(b.handshake.phase).toBe('connecting');
  });

  it('finish although most looks fail', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 60_000, (step) => [step % 3 === 0, step % 5 === 0]);
    expect(b.handshake.phase).toBe('connecting');
  });

  it.each([0, 1])('start together although device %i blinks at that moment', async (index) => {
    const {time, a, b} = pair();
    const [late, first] = index ? [b, a] : [a, b];
    const blink = (): [boolean, boolean] => [index === 1, index === 0];
    await run(a, b, time, 800);
    late.handshake.request();
    expect(late.handshake.ready).toBe(true);
    // The late one forgets that it was ready, and says so while the first one looks on.
    await run(a, b, time, 2000, blink);
    expect(first.handshake.phase).toBe('exchanging');
    expect([late.handshake.phase, late.handshake.ready]).toEqual(['aligning', false]);
    await run(a, b, time, 300);
    expect(late.handshake.phase).toBe('exchanging');
    await run(a, b, time, 8000);
    expect(b.handshake.phase).toBe('connecting');
    expect([a.handshake.lost, b.handshake.lost, b.offers]).toEqual([false, false, 1]);
  });

  it('do not call a device for ever that does not start', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 800);
    b.handshake.request();
    await run(a, b, time, 9000, () => [true, false]);
    expect([a.handshake.phase, a.handshake.lost]).toEqual(['aligning', true]);
  });

  it.each([1, 4])(
    'do not take each other for gone while their pictures are blurred most of the time, %i',
    async (seed) => {
      const {time, a, b} = pair();
      const sharp = (step: number, eye: number): boolean => {
        const value =
          Math.sin((Math.floor(step / 2.5) * 2 + eye) * 12.9898 + seed * 78.233) * 43758.5453;
        return value - Math.floor(value) > 0.6;
      };
      let losses = 0;
      for (let step = 0; step < 600 && b.handshake.phase !== 'connecting'; step += 1) {
        await run(a, b, time, 100, () => [sharp(step, 0), sharp(step, 1)]);
        losses += Number(a.handshake.lost || b.handshake.lost);
      }
      expect(losses).toBe(0);
      expect(b.handshake.phase).toBe('connecting');
    }
  );

  it('go on with what was read after being out of sight for a while', async () => {
    const {time, a, b} = pair();
    while (!a.events.some((event) => event.startsWith('took'))) await run(a, b, time, 100);
    await run(a, b, time, 20_000, () => [false, false]);
    expect([a.handshake.lost, b.handshake.lost]).toEqual([false, false]);
    await run(a, b, time, 5000);
    expect(b.handshake.phase).toBe('connecting');
    expect(b.offers).toBe(1);
  });

  it('wait for the connection, out of sight, once everything was read', async () => {
    const {time, a, b} = pair();
    while (b.handshake.phase !== 'connecting') await run(a, b, time, 100);
    await run(a, b, time, 29_000, () => [false, false]);
    expect([a.handshake.lost, b.handshake.lost]).toEqual([false, false]);
  });

  it('prepare a new connection after losing sight of each other', async () => {
    const {time, a, b} = pair();
    for (let turn = 0; turn < 120 && a.events.length < 2; turn += 1) await run(a, b, time, 100);
    expect(a.events).toHaveLength(2);
    await run(a, b, time, 31_000, () => [false, false]);
    expect([a.handshake.lost, b.handshake.lost]).toEqual([true, true]);
    await run(a, b, time, 15_000);
    expect([a.handshake.lost, b.handshake.lost]).toEqual([false, false]);
    expect(b.handshake.phase).toBe('connecting');
    expect(b.offers).toBe(2);
  });

  it('keep each other in sight while codes that were read go round', async () => {
    const {time, a, b} = pair();
    // B, whose offer was read, does not read the answer for a long time, but A still sees it.
    while (!a.events.some((event) => event.startsWith('took'))) await run(a, b, time, 100);
    await run(a, b, time, 5500, () => [true, false]);
    expect(a.handshake.lost).toBe(false);
    await run(a, b, time, 8000);
    expect(b.handshake.phase).toBe('connecting');
  });

  it('show the next code as soon as this one was read, and none that was read again', async () => {
    const {time, a, b} = pair();
    const shown: number[] = [];
    const {show} = b.handshake['options'];
    Object.assign(b.handshake['options'], {
      show: (code: Shown) => {
        const {sequenceIndex, sequenceSize} = code.read;
        if (sequenceSize > 1 && sequenceIndex !== shown.at(-1)) shown.push(sequenceIndex);
        show(code);
      }
    });
    while (!shown.length) await run(a, b, time, 100);
    const count = b.screen!.read.sequenceSize;
    const start = time.now;
    while (!a.events.some((event) => event.startsWith('took'))) await run(a, b, time, 100);
    expect(count).toBeGreaterThan(3);
    expect(shown).toEqual(Array.from({length: count}, (_, index) => index));
    expect(time.now - start).toBeLessThan(count * 350);
    // The answer has begun, so nothing of the offer comes again.
    await run(a, b, time, 5000);
    expect(shown).toHaveLength(count);
  });

  it('tell which codes were read although both still show theirs', async () => {
    const {time, a, b} = pair();
    const index = ({screen}: Device) => screen!.read.sequenceIndex;
    while (time.now < 20_000 && !a.events.some((e) => e.startsWith('took')))
      await run(a, b, time, 100);
    // Of the answer only the third code is read, so B cannot know yet that it is the answer.
    while (time.now < 30_000 && index(a) !== 2) await run(a, b, time, 100, () => [true, false]);
    await run(a, b, time, 100);
    expect(b.events.at(-1)).toMatch(/^1\//u);
    await run(a, b, time, 5000, () => [true, index(a) < 0]);
    const shown = new Set<number>();
    for (let step = 0; step < 30; step += 1) {
      await run(a, b, time, 100, () => [true, index(a) < 0]);
      shown.add(index(a));
    }
    expect(shown.size).toBeGreaterThan(2);
    expect(shown).not.toContain(2);
  });

  it('go through what is missing when the news of it does not get back', async () => {
    const {time, a, b} = pair();
    while ((b.screen?.read.sequenceSize ?? 0) < 2) await run(a, b, time, 100);
    await run(a, b, time, 6000, () => [true, false]);
    expect(a.events.at(-1)).toBe('took offer 222222');
  });

  it('show everything again when what the other device told leads nowhere', async () => {
    const {time, a, b} = pair();
    while ((b.screen?.read.sequenceSize ?? 0) < 2) await run(a, b, time, 100);
    const count = b.screen!.read.sequenceSize;
    // The other device tells of an earlier message with as many codes.
    const stale = new TextEncoder().encode(
      `TWAH1111112222223${'\x7f'.repeat(Math.ceil(count / 7))}`
    );
    const seen = new Set<number>();
    const late = new Set<number>();
    for (let step = 0; step < 80; step += 1) {
      time.now += 100;
      await b.handshake.see({
        bytes: stale,
        sequenceIndex: -1,
        sequenceSize: -1,
        sequenceId: ''
      });
      b.handshake.tick();
      const {sequenceIndex} = b.screen!.read;
      if (sequenceIndex >= 0) (step < 30 ? seen : late).add(sequenceIndex);
    }
    expect(seen.size).toBeLessThan(2);
    expect(late.size).toBe(count);
  });

  /** What the cameras can read: nothing with more modules than the limit of that moment. */
  const through = async (
    a: Device,
    b: Device,
    time: {now: number},
    ms: number,
    most: () => number
  ): Promise<void> => {
    const modules = ({svg}: Shown): number => Number(/viewBox="0 0 (\d+)/u.exec(svg)?.[1]);
    for (let step = 0; step < ms / 100; step += 1)
      await run(a, b, time, 100, () => [
        b.screen !== undefined && modules(b.screen) <= most(),
        a.screen !== undefined && modules(a.screen) <= most()
      ]);
  };
  const modulesOf = (version: number): number => 17 + 4 * version + 8;
  const automatic = () => {
    const time = {now: 0};
    const sets: number[][] = [];
    const onCodes: FaceOptions['onCodes'] = ({symbols}) =>
      void sets.push(symbols.map(({version}) => version));
    const text = 'aZ'.repeat(550);
    const make = (id: string) => new Device(id, () => time.now, text, {onCodes, maxVersion: 0});
    return {time, sets, a: make('111111'), b: make('222222')};
  };

  it.each([
    [40, 20, 2],
    [20, 20, 2],
    [19, 16, 3],
    [15, 10, 8]
  ])(
    'use the finest codes that cameras which read up to version %i can read',
    async (limit, version, count) => {
      const {time, sets, a, b} = automatic();
      await through(a, b, time, 12_000, () => modulesOf(limit));
      expect(b.handshake.phase).toBe('connecting');
      expect(sets).toHaveLength(2);
      for (const set of sets) {
        expect(Math.max(...set)).toBeLessThanOrEqual(version);
        expect(set.length).toBeLessThanOrEqual(count);
      }
    }
  );

  it.each([
    [2000, true],
    [7000, false]
  ])('remember how fine the codes may be while out of sight for %i ms: %s', async (gap, isKept) => {
    const {time, sets, a, b} = automatic();
    await through(a, b, time, 1000, () => modulesOf(40));
    await through(a, b, time, gap, () => 0);
    expect([a.handshake.peer, b.handshake.peer]).toEqual(['', '']);
    // From now on nothing finer can show what is possible.
    while (!sets.length && time.now < 20_000) await through(a, b, time, 100, () => modulesOf(10));
    expect(Math.max(...sets[0]!) > 16).toBe(isKept);
    await through(a, b, time, 15_000, () => modulesOf(10));
    expect(b.handshake.phase).toBe('connecting');
  });

  it('begin anew with another device', async () => {
    const {time, sets, a, b} = automatic();
    await through(a, b, time, 1000, () => modulesOf(40));
    await through(a, b, time, 2000, () => 0);
    const c = new Device('333333', () => time.now, 'aZ'.repeat(550), {
      onCodes: ({symbols}) => void sets.push(symbols.map(({version}) => version)),
      maxVersion: 0
    });
    while (!sets.length && time.now < 20_000) await through(c, b, time, 100, () => modulesOf(10));
    expect(Math.max(...sets[0]!)).toBeLessThanOrEqual(10);
  });

  it('go back to coarse codes when the fine ones can no longer be read', async () => {
    const {time, sets, a, b} = automatic();
    await through(a, b, time, 20_000, () => modulesOf(sets.length ? 10 : 40));
    expect(b.handshake.phase).toBe('connecting');
    expect(Math.max(...sets[0]!)).toBeGreaterThan(10);
    expect(Math.max(...sets.at(-1)!)).toBeLessThanOrEqual(10);
  });

  it('go on with only what was not read when the codes become coarser', async () => {
    const {time, sets, a, b} = automatic();
    // The first fine code is read, and from then on only coarse ones are.
    await through(a, b, time, 20_000, () =>
      modulesOf([a, b].some(({events}) => events.length) ? 10 : 40)
    );
    expect(b.handshake.phase).toBe('connecting');
    expect(sets[0]).toHaveLength(2);
    const coarse = sets.find((set) => Math.max(...set) <= 10)!;
    expect(coarse.length).toBeLessThanOrEqual(4);
  });

  it('start the message over when the other device has dropped what it had read', async () => {
    const {time, sets, a, b} = automatic();
    while (!sets.length) await through(a, b, time, 100, () => modulesOf(40));
    expect(Math.max(...sets[0]!)).toBeGreaterThan(10);
    const tell = (read: boolean[]) => {
      const status = {from: '111111', to: '222222', sight: SIGHT.started};
      return b.handshake.see({
        bytes: new TextEncoder().encode(formatStatus({...status, read}, PAGE)),
        sequenceIndex: -1,
        sequenceSize: -1,
        sequenceId: ''
      });
    };
    const first = [true, ...Array<boolean>(6).fill(false)];
    await tell(first);
    for (let step = 0; step < 30; step += 1) {
      time.now += 100;
      await tell(first);
      b.handshake.tick();
    }
    const rest = sets.at(-1)!.length;
    expect(Math.max(...sets.at(-1)!)).toBeLessThanOrEqual(10);
    await tell([]);
    expect(sets.at(-1)!.length).toBeGreaterThan(rest);
  });

  it('are not misled by a mirror or by the pair beside them', async () => {
    const {time, a, b} = pair();
    const c = new Device('333333', () => time.now);
    const d = new Device('444444', () => time.now);
    if (a.screen) await a.handshake.see(a.screen.read);
    expect(a.handshake.peer).toBe('');
    await run(a, b, time, 300);
    for (let turn = 0; turn < 150; turn += 1) {
      await run(c, d, time, 100);
      if (turn % 4 === 0 && d.screen) await a.handshake.see(d.screen.read);
      await run(a, b, time, 100);
    }
    expect(a.events.filter((event) => event.startsWith('took'))).toEqual(['took offer 222222']);
    expect(b.events.filter((event) => event.startsWith('took'))).toEqual(['took answer 111111']);
  });

  it('find each other again when one of them began anew', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 2000);
    expect(b.handshake.phase).toBe('exchanging');
    const again = new Device('555555', () => time.now);
    await run(again, b, time, 20_000);
    expect(b.handshake.peer).toBe('555555');
    expect([again.handshake.role, b.handshake.role]).toEqual(['show', 'read']);
    expect(again.handshake.phase).toBe('connecting');
  });

  it('report a connection that could not be prepared', async () => {
    const time = {now: 0};
    const a = new Device('111111', () => time.now);
    const b = new Device('222222', () => time.now, 'x', {
      createOffer: () => Promise.reject(new Error('no'))
    });
    await run(a, b, time, 7000);
    expect(b.events).toContain('error Error: no');
  });
});
