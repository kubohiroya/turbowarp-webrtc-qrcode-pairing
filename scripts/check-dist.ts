import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readdir, readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const execFileAsync = promisify(execFile);

async function snapshot(): Promise<string> {
  const names = (await readdir('dist')).sort();
  const hash = createHash('sha256');
  for (const name of names) {
    hash.update(name);
    hash.update(await readFile(`dist/${name}`));
  }
  return hash.digest('hex');
}

const before = await snapshot();
await execFileAsync('pnpm', ['run', 'build']);
if (before !== await snapshot()) {
  throw new Error('Generated dist files are not reproducible.');
}
const expectedFiles = ['extension-manifest.json', 'extension-package.json', 'webrtc-qrcode-pairing.js', 'webrtc-qrcode-pairing.startup-flags.js'];
const files = (await readdir('dist')).sort();
if (JSON.stringify(files) !== JSON.stringify(expectedFiles)) {
  throw new Error(`Unexpected dist files: ${files.join(', ')}`);
}
const bundle = await readFile('dist/webrtc-qrcode-pairing.js', 'utf8');
const variant = await readFile('dist/webrtc-qrcode-pairing.startup-flags.js', 'utf8');
if (!variant.startsWith('// Name: ') || !variant.includes('// ID: kubohiroyawebrtcqrcodepairing\n') || !variant.includes(bundle)) {
  throw new Error('dist/webrtc-qrcode-pairing.startup-flags.js must be the bundle wrapped with its startup flags.');
}
process.stdout.write('Generated dist files are reproducible.\n');
