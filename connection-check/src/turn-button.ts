import type {OpenedCamera} from './scanner.js';

/** The button shows only an icon. Says what it does, and which camera is in use. */
export function labelTurnButton(button: HTMLButtonElement, {facingMode, label}: OpenedCamera): void {
  const name = {user: '前面', environment: '背面'}[facingMode ?? ''] ?? label;
  const text = name ? `カメラを切り替え（今：${name}）` : 'カメラを切り替え';
  button.title = text;
  button.setAttribute('aria-label', text);
}
