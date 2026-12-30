import {decodeSignal, encodeSignal} from './signal.js';
import {median, type SpeedResult} from './record.js';
import {messages} from './i18n.js';

const PINGS = 30;
const BULK_BYTES = 4 * 1024 * 1024;
const CHUNK_BYTES = 16 * 1024;
const BUFFER_LIMIT = 256 * 1024;
const GATHER_TIMEOUT_MS = 5000;
/** On one network the candidates come at once, though some browsers never report the end. */
const GATHER_QUIET_MS = 500;

type ControlMessage =
  | {t: 'hello'; userAgent: string}
  | {t: 'ping'; n: number}
  | {t: 'pong'; n: number; now: number}
  | {t: 'bulk'; bytes: number}
  | {t: 'bulk-received'}
  | {t: 'result'; speed: SpeedResult}
  | {t: 'chime'; at: number};

export interface PeerEvents {
  onOpen(): void;
  onHello(userAgent: string): void;
  onPeerResult(speed: SpeedResult): void;
  /** The other device rings in this many milliseconds. */
  onChime(inMs: number): void;
  onState(state: RTCPeerConnectionState): void;
}

/** One WebRTC connection, and the send/receive check that runs over it. */
export class CheckPeer {
  private readonly connection: RTCPeerConnection;
  private channel: RTCDataChannel | undefined;
  /** Whether the browser reported the end of gathering before the code was made. */
  public gatheringCompleted = false;
  private bulkLeft = 0;
  /** When the last answer left the other device, on its clock, and how far that clock is ahead of this one. */
  private peerNow = 0;
  private clockAhead = 0;
  private readonly waiting = new Map<string, () => void>();

  public constructor(
    private readonly ice: 'lan' | 'stun',
    private readonly events: PeerEvents
  ) {
    this.connection = new RTCPeerConnection({
      iceServers: ice === 'stun' ? [{urls: 'stun:stun.l.google.com:19302'}] : []
    });
    this.connection.onconnectionstatechange = () => events.onState(this.connection.connectionState);
    this.connection.ondatachannel = (event) => this.attach(event.channel);
  }

  public get localSdp(): string {
    return this.connection.localDescription?.sdp ?? '';
  }

  public async createOffer(): Promise<string> {
    this.attach(this.connection.createDataChannel('connection-check', {ordered: true}));
    await this.connection.setLocalDescription(await this.connection.createOffer());
    return this.finishLocal();
  }

  public async acceptOffer(code: string): Promise<string> {
    await this.connection.setRemoteDescription(decodeSignal(code, 'offer'));
    await this.connection.setLocalDescription(await this.connection.createAnswer());
    return this.finishLocal();
  }

  public async acceptAnswer(code: string): Promise<void> {
    await this.connection.setRemoteDescription(decodeSignal(code, 'answer'));
  }

  /** Measures round trips and then the time to deliver a block about the size of a project's assets. */
  public async measure(): Promise<SpeedResult> {
    const trips: number[] = [];
    for (let n = 0; n < PINGS; n += 1) {
      const start = performance.now();
      const answered = this.waitFor(`pong${n}`);
      this.send({t: 'ping', n});
      await answered;
      const trip = performance.now() - start;
      // The quickest answer tells the clock of the other device best.
      if (trip < Math.min(...trips)) this.clockAhead = this.peerNow - (start + trip / 2);
      trips.push(trip);
    }
    const channel = this.requireChannel();
    const start = performance.now();
    const received = this.waitFor('bulk-received');
    this.send({t: 'bulk', bytes: BULK_BYTES});
    const chunk = new Uint8Array(CHUNK_BYTES);
    for (let sent = 0; sent < BULK_BYTES; sent += CHUNK_BYTES) {
      while (channel.bufferedAmount > BUFFER_LIMIT) {
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      channel.send(chunk);
    }
    await received;
    const seconds = (performance.now() - start) / 1000;
    const speed = {
      rttMedian: median(trips),
      rttMax: Math.max(...trips),
      megabytesPerSecond: BULK_BYTES / 1024 / 1024 / seconds
    };
    this.send({t: 'result', speed});
    return speed;
  }

  /** Asks the other device to join the chime that starts here in `leadMs`. Needs `measure` first. */
  public announceChime(leadMs: number): void {
    this.send({t: 'chime', at: performance.now() + leadMs + this.clockAhead});
  }

  /** The route in use, by candidate type only. */
  public async selectedPair(): Promise<string | undefined> {
    const stats = await this.connection.getStats();
    let pair: {localCandidateId: string; remoteCandidateId: string} | undefined;
    stats.forEach((entry) => {
      if (entry.type === 'candidate-pair' && entry.nominated && entry.state === 'succeeded') {
        pair = entry;
      }
    });
    if (!pair) return undefined;
    const local = stats.get(pair.localCandidateId);
    const remote = stats.get(pair.remoteCandidateId);
    return `${local?.candidateType ?? '?'} → ${remote?.candidateType ?? '?'} (${local?.protocol ?? '?'})`;
  }

  public close(): void {
    this.connection.onconnectionstatechange = null;
    this.connection.close();
  }

  private async finishLocal(): Promise<string> {
    await new Promise<void>((resolve) => {
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const check = (): void => {
        if (this.connection.iceGatheringState === 'complete') resolve();
        else if (this.ice === 'lan' && this.localSdp.includes('a=candidate:')) {
          clearTimeout(quiet);
          quiet = setTimeout(resolve, GATHER_QUIET_MS);
        }
      };
      this.connection.addEventListener('icegatheringstatechange', check);
      this.connection.addEventListener('icecandidate', check);
      setTimeout(resolve, GATHER_TIMEOUT_MS);
      check();
    });
    this.gatheringCompleted = this.connection.iceGatheringState === 'complete';
    const description = this.connection.localDescription;
    if (!description) throw new Error(messages.errNoDescription);
    return encodeSignal({type: description.type, sdp: description.sdp});
  }

  private attach(channel: RTCDataChannel): void {
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.onmessage = ({data}: MessageEvent<string | ArrayBuffer>) => this.receive(data);
    channel.onopen = () => {
      this.send({t: 'hello', userAgent: navigator.userAgent});
      this.events.onOpen();
    };
  }

  private receive(data: string | ArrayBuffer): void {
    if (typeof data !== 'string') {
      this.bulkLeft -= data.byteLength;
      if (this.bulkLeft === 0) this.send({t: 'bulk-received'});
      return;
    }
    const message = JSON.parse(data) as ControlMessage;
    switch (message.t) {
      case 'hello':
        return this.events.onHello(String(message.userAgent));
      case 'ping':
        return this.send({t: 'pong', n: message.n, now: performance.now()});
      case 'pong':
        this.peerNow = message.now;
        return this.settle(`pong${message.n}`);
      case 'bulk':
        this.bulkLeft = message.bytes;
        return;
      case 'bulk-received':
        return this.settle('bulk-received');
      case 'result':
        return this.events.onPeerResult(message.speed);
      case 'chime':
        return this.events.onChime(Number(message.at) - performance.now());
    }
  }

  private send(message: ControlMessage): void {
    this.requireChannel().send(JSON.stringify(message));
  }

  private requireChannel(): RTCDataChannel {
    if (!this.channel) throw new Error(messages.errNoChannel);
    return this.channel;
  }

  private waitFor(key: string): Promise<void> {
    return new Promise((resolve) => this.waiting.set(key, resolve));
  }

  private settle(key: string): void {
    this.waiting.get(key)?.();
    this.waiting.delete(key);
  }
}
