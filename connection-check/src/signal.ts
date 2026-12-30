import {messages} from './i18n.js';

/**
 * The pairing code this page carries: the same shape as turbowarp-webrtc's, so
 * that the QR codes are as large as the ones the extensions really use.
 */
export type SignalKind = 'offer' | 'answer';

export function encodeSignal(description: RTCSessionDescriptionInit): string {
  const json = JSON.stringify({version: 1, kind: description.type, description});
  return btoa(json).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=/gu, '');
}

export function decodeSignal(code: string, kind: SignalKind): RTCSessionDescriptionInit {
  const parsed = JSON.parse(atob(code.replace(/-/gu, '+').replace(/_/gu, '/'))) as {
    version?: unknown;
    description?: {type?: unknown; sdp?: unknown};
  };
  const {type, sdp} = parsed.description ?? {};
  if (parsed.version !== 1 || type !== kind || typeof sdp !== 'string') {
    throw new Error(messages.errSignal);
  }
  return {type: kind, sdp};
}

export type CandidateKind = 'mdns' | 'ipv4' | 'ipv6' | 'srflx' | 'other';

/** Counts the kinds of candidate in an SDP. The addresses themselves are never kept. */
export function countCandidates(sdp: string): Partial<Record<CandidateKind, number>> {
  const counts: Partial<Record<CandidateKind, number>> = {};
  for (const line of sdp.split(/\r?\n/u)) {
    if (!line.startsWith('a=candidate:')) continue;
    const fields = line.split(' ');
    const address = fields[4] ?? '';
    const type = fields[fields.indexOf('typ') + 1];
    let kind: CandidateKind = 'other';
    if (type === 'srflx') kind = 'srflx';
    else if (type === 'host') {
      kind = address.endsWith('.local') ? 'mdns' : address.includes(':') ? 'ipv6' : 'ipv4';
    }
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}
