/** Vibration for one code, and for a whole message, in milliseconds. */
const ONE = 60;
const ALL = [120, 60, 120, 60, 120, 60, 240];
const FLASH_ONE_MS = 250;
const FLASH_ALL_MS = 1000;

export type Vibration = '使えた' | '断られた' | '使えない';

/** Browsers without the API, such as Safari, are told apart from ones that refuse it before a tap. */
export function vibrate(all: boolean, device: {vibrate?: (pattern: number | number[]) => boolean} = navigator): Vibration {
  if (typeof device.vibrate !== 'function') return '使えない';
  return device.vibrate(all ? ALL : ONE) ? '使えた' : '断られた';
}

/** Lights the edge of the screen, which works on every device. Codes arrive slowly enough not to flicker. */
export function flash(frame: HTMLElement, all: boolean): void {
  frame.animate([{opacity: 1}, {opacity: 1, offset: 0.4}, {opacity: 0}], {duration: all ? FLASH_ALL_MS : FLASH_ONE_MS});
}

/** One box per code, filled as codes arrive in any order. */
export function drawProgress(boxes: HTMLElement, received: number, required: number): void {
  boxes.replaceChildren(
    ...Array.from({length: required}, (_, index) => {
      const box = document.createElement('span');
      box.className = index < received ? 'read' : '';
      return box;
    })
  );
}
