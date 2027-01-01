import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {parseAddresses} from '../src/facing/pairing.js';
import {PairingController} from '../src/pairing/controller.js';
import type {DisplayPort} from '../src/ports/display.js';
import {
  CAMERA_SOURCE_KEY,
  QR_DECODER_KEY,
  type QrDecodePort,
  type QrRead
} from '../src/ports/qr-scan.js';
import {createClock, FakeWebRtc, type ClockHarness} from './pairing-harness.js';

const PAGE = 'https://example.org/game/';
const ROOM = 'room';

/** The decoder that projects use. What a device shows is read from the picture, as a camera would. */
let decoder: QrDecodePort;
let picture: {data: Uint8ClampedArray; width: number} = {data: new Uint8ClampedArray(), width: 0};
const readBefore = new Map<string, QrRead | null>();

beforeAll(async () => {
  vi.stubGlobal('Scratch', {
    extensions: {
      unsandboxed: true,
      register: (extension: QrDecodePort) => {
        decoder = extension;
      }
    },
    vm: {runtime: {}},
    BlockType: {COMMAND: 'command', REPORTER: 'reporter'},
    ArgumentType: {STRING: 'string'},
    Cast: {toString: String},
    translate: (value: string | {default: string}) =>
      typeof value === 'string' ? value : value.default
  });
  await import('@kubohiroya/turbowarp-zxing/zxing.js');
});

async function readPicture(svg: string): Promise<QrRead | null> {
  const before = readBefore.get(svg);
  if (before !== undefined) return before;
  picture = rasterize(svg);
  const read = await decoder.readFrame({
    element: {},
    width: picture.width,
    height: picture.width
  });
  readBefore.set(svg, read);
  return read;
}

function rasterize(svg: string): {data: Uint8ClampedArray; width: number} {
  const modules = Math.round(360 / Number(/scale\(([\d.]+)\)/u.exec(svg)?.[1]));
  const scale = 3;
  const width = modules * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y, length] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1/gu)) {
    for (let row = 0; row < scale; row += 1) {
      const start = ((Number(y) * scale + row) * width + Number(x) * scale) * 4;
      for (let at = 0; at < Number(length) * scale; at += 1) {
        data.fill(0, start + at * 4, start + at * 4 + 3);
      }
    }
  }
  return {data, width};
}

class Screen implements DisplayPort {
  public readonly shown = new Map<TurboWarpTarget, string>();
  public validateTarget(target: TurboWarpTarget | undefined): TurboWarpTarget {
    if (!target) throw new Error('No sprite.');
    return target;
  }
  public show(target: TurboWarpTarget | undefined, svg: string): TurboWarpTarget {
    this.shown.set(this.validateTarget(target), svg);
    return this.validateTarget(target);
  }
  public releaseTarget(target: TurboWarpTarget): void {
    this.shown.delete(target);
  }
  public releaseAll(): void {
    this.shown.clear();
  }
  public isDisplaying(target: TurboWarpTarget): boolean {
    return this.shown.has(target);
  }
}

let time: ClockHarness;
/** Whether the devices stand face to face. */
let inSight: boolean;

class Device {
  public readonly screen = new Screen();
  public readonly sprite: TurboWarpTarget = {drawableID: 1};
  public readonly rtc: FakeWebRtc;
  public readonly controller: PairingController;
  public other: Device | undefined;
  public leases = 0;
  public cameraRuns = true;

  public constructor(label: string, runtime?: TurboWarpRuntime) {
    this.rtc = new FakeWebRtc(label, 1250);
    this.controller = new PairingController({
      enabled: true,
      webrtc: this.rtc,
      display: this.screen,
      clock: time.clock,
      now: () => 1000,
      runtime: runtime ?? {
        [CAMERA_SOURCE_KEY]: {
          acquireCamera: async () => {
            if (!this.cameraRuns) throw new Error('Permission denied.');
            this.leases += 1;
            return {
              getFrameSource: () => ({element: {}, width: 1, height: 1}),
              release: async () => {
                this.leases -= 1;
              }
            };
          }
        },
        [QR_DECODER_KEY]: {
          capabilityVersion: 2,
          readFrame: async () => {
            if (!this.cameraRuns) throw new Error('Shared camera is not running.');
            const svg = this.other?.screen.shown.get(this.other.sprite);
            return inSight && svg ? readPicture(svg) : null;
          }
        }
      }
    });
  }

  public start(address = PAGE): void {
    this.controller.startFacingPairing({sessionKey: ROOM, address, cameraId: 'default'});
    this.controller.showFacing(ROOM, this.sprite);
  }

  public get state(): string {
    return this.controller.facingState(ROOM);
  }

  public get remote(): string {
    return this.controller.progress(ROOM).remotePeerId;
  }
}

function pair(): [Device, Device] {
  const devices: [Device, Device] = [new Device('a'), new Device('b')];
  [devices[0].other, devices[1].other] = [devices[1], devices[0]];
  return devices;
}

/** In steps, so that neither device runs ahead of the other. Returns whether it came true. */
async function until(test: () => boolean, seconds: number): Promise<boolean> {
  for (let step = 0; step < seconds * 20 && !test(); step += 1) await time.advance(50);
  return test();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: () => undefined,
        getImageData: () => ({data: picture.data, width: picture.width, height: picture.width})
      })
    })
  });
  time = createClock();
  inSight = true;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('two devices facing each other', () => {
  it('connect without being told anything but to start', async () => {
    const [a, b] = pair();
    a.start();
    b.start();
    expect([a.state, b.state]).toEqual(['searching', 'searching']);
    const waiting = Promise.all([a, b].map(({controller}) => controller.waitUntilConnected(ROOM)));
    const states = new Set<string>();
    const received: number[] = [];
    const isRead = await until(() => {
      states.add(a.state);
      received.push(a.controller.progress(ROOM).receivedParts);
      return a.state === 'connecting' || b.state === 'connecting';
    }, 20);
    expect(isRead).toBe(true);
    expect([...states]).toEqual(
      expect.arrayContaining(['searching', 'facing', 'ready', 'exchanging'])
    );
    expect(Math.max(...received)).toBeGreaterThan(0);

    // They are never given names, and agree on them.
    expect([a.remote, b.remote].sort()).toEqual(['one', 'two']);
    const [first, second] = a.remote === 'two' ? [a, b] : [b, a];
    expect(first.rtc.acceptedAnswers).toEqual([{peer: 'two', code: second.rtc.getAnswer('one')}]);
    expect(second.rtc.acceptedOffers).toEqual([{peer: 'one', code: first.rtc.getOffer('two')}]);
    expect(first.controller.progress(ROOM).phase).toBe('connecting');

    for (const {rtc, remote} of [a, b]) rtc.connect(remote);
    await time.advance(100);
    await waiting;
    for (const {controller, state, leases} of [a, b]) {
      expect([state, controller.isConnected(ROOM), leases]).toEqual(['connected', true, 0]);
      expect(controller.facingSeenCount(ROOM)).toBeGreaterThan(0);
    }
  });

  it('keep the last code on the sprite until the pairing is ended, so that no costume flashes up', async () => {
    const [a, b] = pair();
    a.start();
    b.start();
    await until(() => a.state === 'connecting' || b.state === 'connecting', 20);
    a.rtc.connect(a.remote);
    await time.advance(100);
    expect(a.state).toBe('connected');
    expect(a.screen.isDisplaying(a.sprite)).toBe(true);
    a.controller.endFacing(ROOM);
    expect(a.screen.isDisplaying(a.sprite)).toBe(false);
    expect(a.controller.isConnected(ROOM)).toBe(true);
    expect(a.rtc.closed).toEqual([]);
  });

  it('show every code in the same size', async () => {
    const [a, b] = pair();
    a.start();
    b.start();
    const sizes = new Set<string>();
    const modules = new Set<string>();
    await until(() => {
      const svg = a.screen.shown.get(a.sprite) ?? '';
      sizes.add(/viewBox="([^"]*)"/u.exec(svg)?.[1] ?? '');
      modules.add(/scale\(([^)]*)\)/u.exec(svg)?.[1] ?? '');
      expect(svg).toMatch(/^<svg [^>]*><g [^>]*><rect.*<\/g><\/svg>$/u);
      expect(svg).not.toContain('<svg width');
      return a.state === 'connecting' || b.state === 'connecting';
    }, 20);
    expect([...sizes]).toEqual(['0 0 360 360']);
    expect(modules.size).toBeGreaterThan(1);
  });

  it('look for each other again after they were out of sight for long, and connect anew', async () => {
    const [a, b] = pair();
    a.start();
    b.start();
    await until(() => a.state === 'exchanging' && b.state === 'exchanging', 20);
    inSight = false;
    expect(await until(() => a.state === 'lost' && b.state === 'lost', 40)).toBe(true);
    expect([a.remote, b.remote]).toEqual(['', '']);
    inSight = true;
    expect(await until(() => a.state === 'connecting' || b.state === 'connecting', 20)).toBe(true);
    const first = a.remote === 'two' ? a : b;
    // The peer of the first attempt is not left behind.
    expect(first.rtc.createOfferCalls).toBe(2);
    expect(first.rtc.closed).toEqual(['two']);
  });

  it('start at once when asked, and not before they see each other', async () => {
    const [a, b] = pair();
    a.start();
    b.start();
    a.controller.startFacingExchange(ROOM);
    expect(a.state).toBe('searching');
    await until(() => a.state === 'facing', 5);
    a.controller.startFacingExchange(ROOM);
    expect(a.state).toBe('ready');
  });

  it('find each other at different addresses only if they know both', async () => {
    const [a, b] = pair();
    const other = 'https://example.org/other/';
    a.start();
    b.start(other);
    await time.advance(3000);
    expect([a.state, b.state]).toEqual(['searching', 'searching']);
    a.start(`${PAGE} ${other}`);
    expect(await until(() => a.state === 'exchanging' && b.state === 'exchanging', 10)).toBe(true);
  });
});

describe('a facing pairing', () => {
  it('gives up if the connection does not come about', async () => {
    const [a, b] = pair();
    a.start();
    b.start();
    await until(() => a.state === 'connecting' || b.state === 'connecting', 20);
    const first = a.state === 'connecting' ? a : b;
    expect(await until(() => first.state === 'expired', 35)).toBe(true);
    expect(first.rtc.closed).toEqual(['two']);
    expect(first.controller.progress(ROOM).errorCode).toBe('timeout');
  });

  it('searches without an end', async () => {
    const [a] = pair();
    a.start();
    await time.advance(700_000);
    expect(a.state).toBe('searching');
  });

  // TurboWarp does not load an extension that a project uses no block of.
  it('tells at once which extension is not loaded, and what to do', async () => {
    const withoutDecoder = new Device('a', {});
    withoutDecoder.start();
    await time.advance(10);
    const {errorCode, errorMessage} = withoutDecoder.controller.progress(ROOM);
    expect([withoutDecoder.state, errorCode]).toEqual(['failed', 'qr-decoder-missing']);
    expect(errorMessage).toContain('leave one of its blocks in a script, for example `last QR text`');

    const controller = new PairingController({enabled: true, runtime: {}, clock: time.clock});
    controller.startFacingPairing({sessionKey: ROOM, address: PAGE, cameraId: ''});
    expect(controller.progress(ROOM)).toMatchObject({
      phase: 'failed',
      errorCode: 'webrtc-capability-missing',
      errorMessage: expect.stringContaining('TurboWarp-WebRTC is not loaded') as string
    });
  });

  it('goes on with the next camera after the project has changed it', async () => {
    const [a, b] = pair();
    a.start();
    b.start();
    await time.advance(1000);
    a.cameraRuns = false;
    await time.advance(100);
    a.cameraRuns = true;
    expect(await until(() => a.state === 'connecting' || b.state === 'connecting', 20)).toBe(true);
    expect(a.leases).toBeLessThan(2);
  });

  it('tells when the camera cannot be used', async () => {
    const [a] = pair();
    a.cameraRuns = false;
    a.start();
    await time.advance(100);
    const {errorCode, errorMessage} = a.controller.progress(ROOM);
    expect([a.state, errorCode, errorMessage]).toEqual([
      'failed',
      'camera-unavailable',
      'Permission denied.'
    ]);
  });

  it.each(['cancelPairing', 'endFacing'] as const)('is ended by %s', async (end) => {
    const [a] = pair();
    a.start();
    await time.advance(200);
    expect(a.leases).toBe(1);
    a.controller[end](ROOM);
    await time.advance(200);
    expect([a.state, a.leases, a.screen.shown.size]).toEqual(['cancelled', 0, 0]);
  });

  it.each(['stopTransient', 'dispose'] as const)('releases everything on %s', async (end) => {
    const [a, b] = pair();
    a.start();
    b.start();
    await until(() => a.state === 'exchanging' && b.state === 'exchanging', 20);
    await time.advance(500);
    for (const {controller} of [a, b]) controller[end]();
    await time.advance(200);
    for (const {leases, screen} of [a, b]) expect([leases, screen.shown.size]).toEqual([0, 0]);
    expect([...a.rtc.closed, ...b.rtc.closed]).toContain('two');
  });

  it('replaces one of the same name, and starts again on retry with the same sprite', async () => {
    const [a] = pair();
    a.start();
    await time.advance(100);
    a.start();
    await a.controller.retryPairing(ROOM);
    await time.advance(200);
    expect([a.state, a.leases, a.screen.shown.size]).toEqual(['searching', 1, 1]);
    expect(a.controller.sessionKeys()).toEqual([ROOM]);
  });

  it('no longer shows anything on a sprite that is gone', async () => {
    const [a, b] = pair();
    a.start();
    await time.advance(100);
    a.controller.handleTargetRemoved(a.sprite);
    a.controller.showFacing(ROOM, {drawableID: 2});
    b.start();
    await time.advance(1000);
    expect(a.screen.isDisplaying(a.sprite)).toBe(false);
  });

  it('does not mix with the blocks for a pairing by hand', async () => {
    const [a] = pair();
    a.start();
    expect(() => a.controller.setFineness(ROOM, 10, 'M')).toThrow('by itself');
    await expect(a.controller.ingestQrText(ROOM, 'x')).rejects.toThrow('by itself');
    a.controller.startAnswerPairing({sessionKey: 'hand', expectedLocalPeerId: ''});
    expect(() => a.controller.showFacing('hand', a.sprite)).toThrow('not started as a facing');
    expect(a.controller.facingState('hand')).toBe('');
    expect(a.controller.facingState('none')).toBe('');
    expect(a.controller.facingSeenCount('none')).toBe(0);
  });

  it('needs usable addresses', () => {
    const [a] = pair();
    for (const address of ['', 'game', 'file:///game', `${PAGE} x`, PAGE + 'x'.repeat(300)]) {
      expect(() => a.start(address)).toThrow('The address must be');
    }
    expect(parseAddresses(` ${PAGE}  http://localhost:1/ `)).toEqual([PAGE, 'http://localhost:1/']);
  });
});
