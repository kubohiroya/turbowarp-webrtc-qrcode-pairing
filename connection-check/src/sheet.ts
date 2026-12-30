import type {StructuredAppendSymbol} from '@kubohiroya/qrcode-structured-append';
import {messages} from './i18n.js';

const QUIET_MODULES = 4;
const MODULE_PIXELS = 6;

/** Draws every code of a message side by side, so that one photo or one image carries all of it. */
export function drawSheet(symbols: readonly StructuredAppendSymbol[]): HTMLCanvasElement {
  const columns = Math.ceil(Math.sqrt(symbols.length));
  const rows = Math.ceil(symbols.length / columns);
  const cell = (Math.max(...symbols.map(({size}) => size)) + QUIET_MODULES * 2) * MODULE_PIXELS;
  const canvas = document.createElement('canvas');
  canvas.width = columns * cell;
  canvas.height = rows * cell;
  const context = canvas.getContext('2d');
  if (!context) throw new Error(messages.errPicture);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  symbols.forEach((symbol, position) => {
    const left = (position % columns) * cell + QUIET_MODULES * MODULE_PIXELS;
    const top = Math.floor(position / columns) * cell + QUIET_MODULES * MODULE_PIXELS;
    for (let y = 0; y < symbol.size; y += 1) {
      for (let x = 0; x < symbol.size; x += 1) {
        if (!symbol.isDark(x, y)) continue;
        context.fillRect(left + x * MODULE_PIXELS, top + y * MODULE_PIXELS, MODULE_PIXELS, MODULE_PIXELS);
      }
    }
  });
  return canvas;
}

export async function copySheet(sheet: HTMLCanvasElement): Promise<void> {
  // Safari allows the write only if it starts in the click itself, so the image is passed as a promise.
  const image = new Promise<Blob>((resolve, reject) => {
    sheet.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(messages.errPicture))), 'image/png');
  });
  await navigator.clipboard.write([new ClipboardItem({'image/png': image})]);
}
