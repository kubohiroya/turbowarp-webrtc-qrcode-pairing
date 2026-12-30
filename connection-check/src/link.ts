import type {CheckRecord} from './record.js';

/** Where the second device opens this page, already set to read first and to connect the same way. */
export function readerLink(page: string, ice: CheckRecord['ice']): string {
  const url = new URL(page);
  url.search = '';
  url.hash = new URLSearchParams({role: 'read', ice}).toString();
  return url.href;
}

/** What a link made by `readerLink` asks for; undefined for any other address. */
export function parseReaderLink(address: string): {ice: CheckRecord['ice']} | undefined {
  const values = new URLSearchParams(new URL(address).hash.slice(1));
  if (values.get('role') !== 'read') return undefined;
  return {ice: values.get('ice') === 'stun' ? 'stun' : 'lan'};
}
