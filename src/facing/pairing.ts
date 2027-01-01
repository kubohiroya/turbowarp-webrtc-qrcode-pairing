import type {QrRead} from '../ports/qr-scan.js';
import type {WebRtcPairingPort} from '../ports/webrtc.js';
import type {PairingCodes} from '../qr/courier.js';
import {FaceHandshake, type Role} from './handshake.js';
import {FACING_CODE_SIDE, PEERS} from './protocol.js';

/** How often the handshake looks at the time, and the camera is read. */
export const FACING_INTERVAL_MS = 50;

/**
 * Between two devices that were started and are not over yet.
 *
 * `searching`: nobody in sight. `seen`: this device sees the other. `facing`: both see each other.
 * `ready`: they are about to start. `exchanging`: the codes are going back and forth. `connecting`: this device
 * has read everything. `lost`: they had started, and have to find each other again.
 */
export type FacingState =
  'searching' | 'seen' | 'facing' | 'ready' | 'exchanging' | 'connecting' | 'lost';

export interface FacingPairingOptions {
  /** The first is shown while nobody is in sight. The other device may be at any of them. */
  readonly addresses: readonly string[];
  webrtc(): WebRtcPairingPort;
  now(): number;
  /** The code to be shown has changed. */
  onShow(svg: string): void;
  /** Any of what can be read from this object has changed. */
  onChange(): void;
  onCodes(codes: PairingCodes): void;
  onError(error: unknown): void;
}

/** Joins the handshake of two devices facing each other to WebRTC. It knows neither the camera nor the screen. */
export class FacingPairing {
  /** The codes of the other device that the camera read, however often. */
  public seenCount = 0;
  /** The code to be shown now. */
  public svg = '';
  /** The peer that WebRTC was last asked for. Empty before the first. */
  public peer = '';
  /** That peer is ready to be asked about its connection. */
  public isLinked = false;
  private readonly handshake: FaceHandshake;
  private readonly options: FacingPairingOptions;

  public constructor(options: FacingPairingOptions) {
    this.options = options;
    const [page = '', ...otherPages] = options.addresses;
    this.handshake = new FaceHandshake({
      page,
      otherPages,
      maxVersion: 0,
      createOffer: () => this.link((webrtc, peer) => webrtc.createOffer(peer)),
      acceptOffer: (code) => this.link((webrtc, peer) => webrtc.acceptOffer(peer, code)),
      acceptAnswer: async (code) => this.options.webrtc().acceptAnswer(this.peer, code),
      show: ({svg}) => {
        this.svg = inOneSize(svg);
        options.onShow(this.svg);
      },
      onSight: () => {
        this.seenCount += 1;
      },
      onChange: () => options.onChange(),
      onCodes: (codes) => options.onCodes(codes),
      onRead: () => options.onChange(),
      onError: (error) => options.onError(error),
      now: () => options.now()
    });
  }

  public get state(): FacingState {
    const {phase, lost, sees, isSeen, ready} = this.handshake;
    if (phase !== 'aligning') return phase;
    if (ready) return 'ready';
    if (isSeen) return 'facing';
    if (sees) return 'seen';
    return lost ? 'lost' : 'searching';
  }

  /** Who shows its codes first. Settled only once the devices have started. */
  public get role(): Role {
    return this.handshake.role;
  }

  /** What the two devices call themselves, once they have started. */
  public get names(): {readonly local: string; readonly remote: string} {
    if (this.handshake.phase === 'aligning') return {local: '', remote: ''};
    return this.role === 'show'
      ? {local: PEERS.show, remote: PEERS.read}
      : {local: PEERS.read, remote: PEERS.show};
  }

  /** Which codes of the other device were read. Empty before the first. */
  public get readMarks(): readonly boolean[] {
    return this.handshake.readMarks;
  }

  public request(): void {
    this.handshake.request();
  }

  public tick(): void {
    this.handshake.tick();
  }

  public async see(read: QrRead): Promise<void> {
    const position = read.structuredAppend;
    await this.handshake.see({
      bytes: read.bytes,
      sequenceIndex: position?.index ?? -1,
      sequenceSize: position?.count ?? -1,
      sequenceId: position ? String(position.parity) : ''
    });
  }

  public stop(): void {
    this.handshake.stop();
  }

  /** Makes the peer anew. One may be left over from before the devices lost sight of each other. */
  private async link(
    ask: (webrtc: WebRtcPairingPort, peer: string) => Promise<string>
  ): Promise<string> {
    const webrtc = this.options.webrtc();
    if (this.peer) webrtc.closePeer(this.peer);
    const peer = this.names.remote;
    this.peer = peer;
    this.isLinked = false;
    const code = await ask(webrtc, peer);
    this.isLinked = true;
    return code;
  }
}

/**
 * The renderer of Scratch draws a picture with `width` and `height` wrongly, so the drawing itself is scaled.
 * Without that, every code would have as many units as it has modules.
 */
function inOneSize(svg: string): string {
  const modules = Number(/ viewBox="0 0 (\d+) /u.exec(svg)?.[1]);
  if (!modules) return svg;
  return svg
    .replace(/viewBox="[^"]*"/u, `viewBox="0 0 ${FACING_CODE_SIDE} ${FACING_CODE_SIDE}"`)
    .replace('>', `><g transform="scale(${FACING_CODE_SIDE / modules})">`)
    .replace('</svg>', '</g></svg>');
}

/** The addresses in one text, separated by spaces. Undefined if one of them is none, or too long for a QR code. */
export function parseAddresses(text: string): string[] | undefined {
  const addresses = text.split(/\s+/u).filter(Boolean);
  const isUsable = (address: string): boolean => {
    try {
      const {protocol, href} = new URL(address);
      return /^https?:$/u.test(protocol) && href.length <= 300;
    } catch {
      return false;
    }
  };
  return addresses.length && addresses.every(isUsable) ? addresses : undefined;
}
