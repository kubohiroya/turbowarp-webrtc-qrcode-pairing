import type {OpenedCamera} from './scanner.js';
import {messages} from './i18n.js';

/** The button shows only an icon. Says what it does, and which camera is in use. */
export function labelTurnButton(button: HTMLButtonElement, {facingMode, label}: OpenedCamera): void {
  const name = {user: messages.frontCamera, environment: messages.rearCamera}[facingMode ?? ''] ?? label;
  const text = name ? messages.cameraNow(name) : messages.turnCamera;
  button.title = text;
  button.setAttribute('aria-label', text);
}
