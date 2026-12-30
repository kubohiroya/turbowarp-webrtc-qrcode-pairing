import {messages} from './i18n.js';

/**
 * A picture of one device showing its code to the camera of the other.
 * You are always on the left, so that only what each side does changes.
 */
export function scene(showing: 'you' | 'they'): string {
  const person = (x: number, color: string): string =>
    `<g fill="${color}"><circle cx="${x}" cy="42" r="14"/><path d="M${x - 24} 104v-22a24 24 0 0 1 48 0v22z"/></g>`;
  const code = (x: number, y: number, unit: number): string =>
    [[0, 0], [5, 0], [0, 5]]
      .map(
        ([a = 0, b = 0]) =>
          // A ring with a dot in it, as in the corners of a real code.
          `<path fill-rule="evenodd" d="M${x + a * unit} ${y + b * unit}h${3 * unit}v${3 * unit}h-${3 * unit}zm${unit * 0.6} ${unit * 0.6}v${unit * 1.8}h${unit * 1.8}v-${unit * 1.8}z"/>` +
          `<path d="M${x + (a + 1.1) * unit} ${y + (b + 1.1) * unit}h${unit * 0.8}v${unit * 0.8}h-${unit * 0.8}z"/>`
      )
      .concat([[4, 1], [4, 4], [6, 4], [5, 5], [7, 6], [4, 7], [6, 7], [1, 4]]
        .map(([a = 0, b = 0]) => `<path d="M${x + a * unit} ${y + b * unit}h${unit}v${unit}h-${unit}z"/>`))
      .join('');
  // What the camera sees starts as a point at its lens and widens towards the code.
  // Drawn with the showing side on the left, and turned over when that is the other person.
  const devices = `
    <path d="M222 72 152 40v62z" fill="#22c55e" opacity=".3"/>
    <rect x="84" y="40" width="66" height="62" rx="6" fill="#fff" stroke="#334155" stroke-width="4"/>
    <g fill="#111">${code(97, 51, 5)}</g>
    <rect x="236" y="36" width="44" height="72" rx="7" fill="#1e293b" stroke="#64748b" stroke-width="3"/>
    <rect x="243" y="54" width="30" height="36" fill="#fff"/><g fill="#111">${code(246, 60, 3)}</g>
    <path d="M235 62h-5v-3h-9v26h9v-3h5z" fill="#1e293b" stroke="#64748b" stroke-width="2" stroke-linejoin="round"/>
    <ellipse cx="221" cy="72" rx="5" ry="12" fill="#38bdf8" stroke="#0f172a" stroke-width="2"/>
    <ellipse cx="219.5" cy="67" rx="1.3" ry="3.5" fill="#fff"/>`;
  const label = (x: number, name: string, action: string): string =>
    `<text x="${x}" y="122" text-anchor="middle" font-size="13" font-weight="700" fill="currentColor">${messages.sceneCaption(name, action)}</text>`;
  const [you, they] = showing === 'you' ? [messages.sceneShow, messages.sceneScan] : [messages.sceneScan, messages.sceneShow];
  return `<svg viewBox="0 22 364 106" role="img" aria-label="${messages.sceneLabel(you, they)}">
    ${person(40, '#2563eb')}${person(324, '#ea580c')}
    <g${showing === 'you' ? '' : ' transform="matrix(-1 0 0 1 364 0)"'}>${devices}</g>
    ${label(90, messages.sceneYou, you)}${label(272, messages.sceneOther, they)}</svg>`;
}

/** Two laptops seen from the side, face to face, so that both keyboards lie between the screens. */
export function faceScene(): string {
  // The left one, looking to the right; the right one is the same turned over.
  const laptop = `
    <path d="M90 38 276 14v80z" fill="#22c55e" opacity=".18"/>
    <path d="M82 104h90l4 3v4H82z" fill="#64748b"/>
    <path d="M100 102.5h60" stroke="#1e293b" stroke-width="3" stroke-dasharray="7 3"/>
    <path d="M82 108 76 31l6-1 7 76z" fill="#1e293b"/>
    <ellipse cx="85" cy="38" rx="3" ry="6" fill="#38bdf8" stroke="#0f172a" stroke-width="1.5"/>
    <path d="m86.5 50 3.5 38" stroke="#22c55e" stroke-width="4"/>`;
  return `<svg viewBox="0 10 364 118" role="img" aria-label="${messages.sceneFace}">
    <g>${laptop}</g><g transform="matrix(-1 0 0 1 364 0)">${laptop}</g>
    <text x="182" y="125" text-anchor="middle" font-size="12" font-weight="700" fill="currentColor">${messages.sceneDistance}</text></svg>`;
}
