/**
 * How well a device sees the one it names: not at the moment, now, long enough while being seen as well,
 * or well enough that it has started to exchange codes.
 */
export const SIGHT = {none: 0, sees: 1, ready: 2, started: 3} as const;
export type Sight = (typeof SIGHT)[keyof typeof SIGHT];

/** What a device facing another says about itself between the pairing codes. */
export interface FaceStatus {
  /** This device, for as long as the attempt lasts. */
  readonly from: string;
  /** The device it has recognised, if any. */
  readonly to: string;
  /** The codes of the other device's message it has read, one bit each. */
  readonly got: number;
  readonly sight: Sight;
}

const PREFIX = 'TWFACE';
const ID = /^[0-9A-F]{8}$/u;

export function newFaceId(): string {
  return crypto.randomUUID().slice(0, 8).toUpperCase();
}

/**
 * Until the other device is known this is the address of the page, so that any camera app can open it.
 * After that it is a short word, which makes a coarser code.
 */
export function formatStatus(status: FaceStatus, page: string): string {
  if (status.to) return [PREFIX, status.from, status.to, status.got.toString(16).toUpperCase(), status.sight].join(':');
  return `${address(page)}#${status.from}`;
}

/** The same for every way of writing the address of the page. */
function address(page: string): string {
  const {origin, pathname} = new URL(page);
  return origin + pathname.replace(/index\.html$/u, '');
}

export function parseStatus(text: string, page: string): FaceStatus | undefined {
  const [prefix, from = '', to = '', got = '', sight = ''] = text.split(':');
  if (prefix === PREFIX) {
    if (!ID.test(from) || !ID.test(to) || !/^[0-9A-F]{1,8}$/u.test(got) || !/^[0-3]$/u.test(sight)) return undefined;
    return {from, to, got: parseInt(got, 16), sight: Number(sight) as Sight};
  }
  const cut = text.lastIndexOf('#');
  if (cut < 0 || text.slice(0, cut) !== address(page)) return undefined;
  const id = text.slice(cut + 1);
  return ID.test(id) ? {from: id, to: '', got: 0, sight: SIGHT.none} : undefined;
}
