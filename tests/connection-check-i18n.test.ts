import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {pickLanguage} from '../connection-check/src/i18n.js';
import {en} from '../connection-check/src/messages-en.js';
import {ja} from '../connection-check/src/messages-ja.js';

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

/** Every text of a catalogue, with the ones that take values filled in. */
const texts = (catalogue: object): string[] =>
  Object.values(catalogue).flatMap((value: unknown): string[] => {
    if (typeof value === 'function') return [String((value as (...values: number[]) => string)(1, 2, 3))];
    return typeof value === 'object' && value ? texts(value) : [String(value)];
  });

describe('languages of the connection check', () => {
  it('speaks the first language of the user that it knows, and English otherwise', () => {
    expect(pickLanguage(['ja-JP', 'en-US'])).toBe('ja');
    expect(pickLanguage(['en-GB', 'ja'])).toBe('en');
    expect(pickLanguage(['fr-FR', 'JA'])).toBe('ja');
    expect(pickLanguage(['fr-FR'])).toBe('en');
    expect(pickLanguage([])).toBe('en');
  });

  it('has no empty text, and no Japanese in the English ones', () => {
    expect(texts(ja).filter((text) => !text)).toEqual([]);
    expect(texts(en).filter((text) => !text || JAPANESE.test(text))).toEqual([]);
    expect(texts(en)).toHaveLength(texts(ja).length);
  });

  // The other device may speak another language, where the button has another name.
  it('points to the buttons of the other device without their names', () => {
    for (const {cannotReadHelp, askToStartCamera, askToSwitch, faceIntro} of [ja, en]) {
      for (const text of [cannotReadHelp, askToStartCamera, askToSwitch, faceIntro]) expect(text).not.toMatch(/[「"]/u);
    }
  });

  it.each(['index', 'rear/index', 'face/index'])('names only texts that exist in %s.html', (page) => {
    const html = readFileSync(new URL(`../connection-check/${page}.html`, import.meta.url), 'utf8');
    const keys = [...html.matchAll(/data-(?:text|label)="([^"]*)"/gu)].map(([, key]) => key ?? '');
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((key) => typeof ja[key as keyof typeof ja] !== 'string')).toEqual([]);
    expect(JAPANESE.test(html)).toBe(false);
  });
});
