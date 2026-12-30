import {LEAD_MS} from './chime.js';
import {CheckPeer} from './peer.js';
import type {CheckRecord} from './record.js';
import {messages} from './i18n.js';

export interface CheckedPeerOptions {
  readonly record: CheckRecord;
  elapsed(): number;
  /** False once the attempt is over, after which nothing more is reported. */
  current(): boolean;
  onOpen(): void;
  /** Both directions were measured. The connection has to stay open a little longer for the last message. */
  onMeasured(): void;
  onChime(inMs: number): void;
  onUpdate(): void;
  onFail(error: unknown): void;
}

/** A connection that measures itself in both directions as soon as it is up, and fills in the record. */
export function createCheckedPeer(options: CheckedPeerOptions): CheckPeer {
  const {record} = options;
  let measured = false;
  const complete = (): void => {
    if (!options.current() || !record.sent || !record.peerSent) return;
    record.times.finished = options.elapsed();
    // One device gives the word, so that both ring at the same moment.
    if (record.role === 'show') {
      peer.announceChime(LEAD_MS);
      options.onChime(LEAD_MS);
    }
    options.onMeasured();
  };
  const measure = async (): Promise<void> => {
    if (measured) return;
    measured = true;
    record.sent = await peer.measure();
    complete();
  };
  const peer: CheckPeer = new CheckPeer(record.ice, {
    onOpen: () => {
      if (!options.current()) return;
      record.result = 'connected';
      record.times.connected = options.elapsed();
      options.onOpen();
      void peer.selectedPair().then((pair) => {
        if (pair) record.selectedPair = pair;
        options.onUpdate();
      });
      // One side at a time, so that the two measurements do not slow each other.
      if (record.role === 'show') void measure().catch(options.onFail);
    },
    onHello: (userAgent) => {
      record.peerUserAgent = userAgent;
      options.onUpdate();
    },
    onPeerResult: (speed) => {
      if (!options.current()) return;
      record.peerSent = speed;
      if (record.role === 'read') void measure().catch(options.onFail);
      complete();
    },
    onChime: (inMs) => {
      if (options.current()) options.onChime(inMs);
    },
    onState: (state) => {
      if (!options.current()) return;
      if (state === 'failed') options.onFail(new Error(messages.errNoIce));
      else if ((state === 'disconnected' || state === 'closed') && record.times.connected !== undefined && !record.times.finished) {
        options.onFail(new Error(messages.errClosed));
      }
    }
  });
  return peer;
}
