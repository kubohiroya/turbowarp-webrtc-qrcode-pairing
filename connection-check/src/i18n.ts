import {en} from './messages-en.js';
import {ja} from './messages-ja.js';

export type Messages = typeof ja;
export type Language = 'ja' | 'en';

/** The first language of the user that this page speaks; English for everyone else. */
export function pickLanguage(preferred: readonly string[]): Language {
  for (const tag of preferred) {
    const language = tag.toLowerCase().split('-')[0];
    if (language === 'ja' || language === 'en') return language;
  }
  return 'en';
}

export const language = pickLanguage(typeof navigator === 'undefined' ? [] : (navigator.languages ?? [navigator.language]));
export const messages: Messages = {ja, en}[language];

/** Fills in the texts that the page itself names: `data-text` for its content, `data-label` for what only assistive technology reads. */
export function translatePage(): void {
  document.documentElement.lang = language;
  const text = (key: string | undefined): string => {
    const found = messages[key as keyof Messages];
    if (typeof found !== 'string') throw new Error(`No text for ${key}`);
    return found;
  };
  for (const element of document.querySelectorAll<HTMLElement>('[data-text]')) element.textContent = text(element.dataset['text']);
  for (const element of document.querySelectorAll<HTMLElement>('[data-label]')) {
    element.setAttribute('aria-label', text(element.dataset['label']));
  }
}
