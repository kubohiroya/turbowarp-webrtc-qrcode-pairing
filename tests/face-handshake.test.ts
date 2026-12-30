import {describe, expect, it} from 'vitest';
import {formatStatus, parseStatus, SIGHT} from '../connection-check/src/face-status.js';
import {FaceHandshake, type FaceOptions, type Shown} from '../connection-check/src/handshake.js';

const PAGE = 'https://example.org/check/face/index.html';

/** One device: a handshake, what is on its screen, and what happened. */
class Device {
  public screen: Shown | undefined;
  public readonly events: string[] = [];
  public readonly handshake: FaceHandshake;

  public constructor(id: string, clock: () => number, payload = id.repeat(60), overrides: Partial<FaceOptions> = {}) {
    this.handshake = new FaceHandshake(
      {
        page: PAGE,
        maxVersion: 6,
        createOffer: async () => `offer ${payload}`,
        acceptOffer: async (offer) => {
          this.events.push(`took ${offer.slice(0, 14)}`);
          return `answer ${payload}`;
        },
        acceptAnswer: async (answer) => void this.events.push(`took ${answer.slice(0, 15)}`),
        show: (shown) => (this.screen = shown),
        onChange: () => undefined,
        onCodes: () => undefined,
        onRead: (received, required, whole) => this.events.push(`${received}/${required}${whole ? ' whole' : ''}`),
        onRestart: () => this.events.push('restart'),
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
  return {time, a: new Device('AAAAAAAA', () => time.now), b: new Device('BBBBBBBB', () => time.now)};
};

describe('status between two devices', () => {
  it('is the address of the page until the other device is known, and short after that', () => {
    const alone = formatStatus({from: 'AAAAAAAA', to: '', got: 0, sight: SIGHT.none}, `${PAGE}?v=2#OLD`);
    expect(alone).toBe('https://example.org/check/face/#AAAAAAAA');
    for (const page of [PAGE, 'https://example.org/check/face/']) {
      expect(parseStatus(alone, page)).toEqual({from: 'AAAAAAAA', to: '', got: 0, sight: SIGHT.none});
    }
    const known = {from: 'AAAAAAAA', to: 'BBBBBBBB', got: 0b1011, sight: SIGHT.ready};
    expect(parseStatus(formatStatus(known, PAGE), PAGE)).toEqual(known);
  });

  it.each(['', 'https://example.org/other#AAAAAAAA', `${PAGE}#role=read`, 'TWFACE:AAAAAAAA', 'TWFACE:AAAAAAAA:BBBBBBBB:x:1', 'TWFACE:AAAAAAAA:BBBBBBBB:0:4'])(
    'ignores %s',
    (text) => expect(parseStatus(text, PAGE)).toBeUndefined()
  );
});

describe('two devices facing each other', () => {
  it('share the roles and exchange everything by themselves', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 10_000);
    expect([a.handshake.role, b.handshake.role]).toEqual(['read', 'show']);
    expect(a.events.at(-1)).toBe('took offer BBBBBBBB');
    expect(b.events.at(-1)).toBe('took answer AAAAAAAA');
    expect([a.handshake.phase, b.handshake.phase]).toEqual(['connecting', 'connecting']);
  });

  it('do not start until both have recognised each other', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 5000, () => [false, true]);
    expect([a.handshake.phase, b.handshake.phase]).toEqual(['aligning', 'aligning']);
    expect(b.handshake.peer).toBe('AAAAAAAA');
    await run(a, b, time, 10_000);
    expect(b.handshake.phase).toBe('connecting');
  });

  it('do not start after a glance in passing, and take back what they said they saw', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 1000);
    expect([a, b].map(({handshake}) => [handshake.sees, handshake.isSeen])).toEqual([[true, true], [true, true]]);
    await run(a, b, time, 2000, () => [false, false]);
    expect([a, b].map(({handshake}) => [handshake.sees, handshake.isSeen])).toEqual([[false, false], [false, false]]);
    expect([a.handshake.phase, b.handshake.phase]).toEqual(['aligning', 'aligning']);
  });

  it.each([0, 1])('start together at once when device %i is told to, but not before both see each other', async (index) => {
    const {time, a, b} = pair();
    const told = [a, b][index]!;
    told.handshake.request();
    await run(a, b, time, 1000, () => [index === 0, index === 1]);
    told.handshake.request();
    expect([told.handshake.sees, told.handshake.isSeen, told.handshake.ready]).toEqual([true, false, false]);
    await run(a, b, time, 1000);
    expect([a.handshake.phase, b.handshake.phase]).toEqual(['aligning', 'aligning']);
    told.handshake.request();
    await run(a, b, time, 500);
    expect([a.handshake.phase, b.handshake.phase]).toEqual(['exchanging', 'exchanging']);
  });

  it('start together, and not while only one sees the other', async () => {
    const {time, a, b} = pair();
    let apart = 0;
    for (let step = 0; step < 160; step += 1) {
      // B sees A only now and then until step 80.
      await run(a, b, time, 100, () => [true, step >= 80 || step % 20 < 3]);
      if (a.handshake.phase !== b.handshake.phase) apart += 1;
      if (step < 80) expect([a.handshake.phase, b.handshake.phase]).toEqual(['aligning', 'aligning']);
    }
    expect(a.handshake.phase).not.toBe('aligning');
    expect(apart).toBeLessThanOrEqual(5);
  });

  it('go back to placing both devices when only one of them has lost the other', async () => {
    const {time, a, b} = pair();
    while (a.handshake.phase === 'aligning' || b.handshake.phase === 'aligning') await run(a, b, time, 100);
    await run(a, b, time, 3500, () => [false, true]);
    expect([a.handshake.lost, b.handshake.lost]).toEqual([true, true]);
    // One look is not enough to go on.
    await run(a, b, time, 100);
    expect([a.handshake.lost, b.handshake.lost]).toEqual([true, true]);
    await run(a, b, time, 12_000);
    expect([a.handshake.phase, b.handshake.phase]).toEqual(['connecting', 'connecting']);
  });

  it('finish although most looks fail', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 60_000, (step) => [step % 3 === 0, step % 5 === 0]);
    expect([a.handshake.phase, b.handshake.phase]).toEqual(['connecting', 'connecting']);
  });

  it('go on from where they were after losing sight of each other', async () => {
    const {time, a, b} = pair();
    for (let turn = 0; turn < 120 && !a.events.includes('2/8') && a.events.length < 2; turn += 1) await run(a, b, time, 100);
    const before = [...a.events];
    expect(before.length).toBeGreaterThan(0);
    await run(a, b, time, 4000, () => [false, false]);
    expect([a.handshake.lost, b.handshake.lost]).toEqual([true, true]);
    await run(a, b, time, 15_000);
    expect(a.handshake.lost).toBe(false);
    expect(a.events.slice(0, before.length)).toEqual(before);
    expect(a.events.filter((event) => event.startsWith('1/'))).toHaveLength(1);
    expect(b.handshake.phase).toBe('connecting');
  });

  it('are not misled by a mirror or by the pair beside them', async () => {
    const {time, a, b} = pair();
    const c = new Device('CCCCCCCC', () => time.now);
    const d = new Device('DDDDDDDD', () => time.now);
    if (a.screen) await a.handshake.see(a.screen.read);
    expect(a.handshake.peer).toBe('');
    await run(a, b, time, 300);
    for (let turn = 0; turn < 150; turn += 1) {
      await run(c, d, time, 100);
      if (turn % 4 === 0 && d.screen) await a.handshake.see(d.screen.read);
      await run(a, b, time, 100);
    }
    expect(a.events.filter((event) => event.startsWith('took'))).toEqual(['took offer BBBBBBBB']);
    expect(b.events.filter((event) => event.startsWith('took'))).toEqual(['took answer AAAAAAAA']);
  });

  it('start again together when one of them did', async () => {
    const {time, a, b} = pair();
    await run(a, b, time, 6000);
    expect(b.handshake.phase).toBe('exchanging');
    const again = new Device('EEEEEEEE', () => time.now);
    await run(again, b, time, 2000);
    expect(b.events).not.toContain('restart');
    await run(again, b, time, 3000);
    expect(b.events).toContain('restart');
  });

  it('report a connection that could not be prepared', async () => {
    const time = {now: 0};
    const a = new Device('AAAAAAAA', () => time.now);
    const b = new Device('BBBBBBBB', () => time.now, 'x', {createOffer: () => Promise.reject(new Error('no'))});
    await run(a, b, time, 7000);
    expect(b.events).toContain('error Error: no');
  });
});
