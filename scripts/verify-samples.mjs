import {Buffer} from 'node:buffer';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {URL} from 'node:url';

const root = new URL('../', import.meta.url);

// Not deepEqual: on a mismatch it describes every byte, which takes minutes for a real sample.
function assertSameBytes(actual, expected) {
  assert.ok(actual.equals(expected), 'The files differ.');
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'turbowarp-samples-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  for (const path of ['scripts', 'samples', 'src/block-definitions.json', 'docs', 'dist']) {
    await cp(new URL(path, root), join(dir, path), {recursive: true});
  }
  const manifest = JSON.parse(await readFile(join(dir, 'samples/manifest.json'), 'utf8'));
  return {dir, name: manifest.samples[0].name};
}

function run(dir, script, ...args) {
  return spawnSync(process.execPath, [`scripts/${script}.mjs`, ...args], {cwd: dir, encoding: 'utf8'});
}

test('the committed SB3s are current and builds are byte-for-byte reproducible', async t => {
  const {dir, name} = await fixture(t);
  const path = join(dir, `samples/${name}.sb3`);
  const before = await readFile(path);
  const checked = run(dir, 'build-samples', '--check');
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(run(dir, 'build-samples').status, 0);
  assertSameBytes(await readFile(path), before);
});

test('stale assets fail check without overwriting the distributed sample', async t => {
  const {dir, name} = await fixture(t);
  const path = join(dir, `samples/${name}.sb3`);
  const before = await readFile(path);
  const backdrop = join(dir, `samples/${name}/backdrop.svg`);
  await writeFile(backdrop, `${await readFile(backdrop, 'utf8')}\n`);
  const checked = run(dir, 'build-samples', '--check');
  assert.notEqual(checked.status, 0);
  assert.match(checked.stderr, /Stale sample/);
  assertSameBytes(await readFile(path), before);
});

test('a companion extension without a block in the sample is rejected, as TurboWarp would not load it', async t => {
  const {dir, name} = await fixture(t);
  const path = join(dir, `samples/${name}/project.json`);
  const project = await readFile(path, 'utf8');
  await writeFile(path, project.replaceAll('"kubohiroyazxing_', '"operator_'));
  const checked = run(dir, 'build-samples', '--check');
  assert.notEqual(checked.status, 0);
  assert.match(checked.stderr, /No block of kubohiroyazxing/);
});

test('an extension block removed from the definitions is rejected', async t => {
  const {dir} = await fixture(t);
  const path = join(dir, 'src/block-definitions.json');
  const definitions = JSON.parse(await readFile(path, 'utf8'));
  definitions.blocks = [];
  await writeFile(path, JSON.stringify(definitions));
  const checked = run(dir, 'build-samples', '--check');
  assert.notEqual(checked.status, 0);
  assert.match(checked.stderr, /Unknown extension opcode/);
});

test('broken block references are rejected before generating a project', async t => {
  const {dir, name} = await fixture(t);
  const path = join(dir, `samples/${name}/project.json`);
  const project = JSON.parse(await readFile(path, 'utf8'));
  Object.values(project.targets.find(target => Object.keys(target.blocks).length).blocks)[0].next = 'missing-block';
  await writeFile(path, JSON.stringify(project));
  const checked = run(dir, 'build-samples', '--check');
  assert.notEqual(checked.status, 0);
  assert.match(checked.stderr, /Broken block reference/);
});

test('a manifest with the wrong bundle ID is rejected', async t => {
  const {dir} = await fixture(t);
  const path = join(dir, 'samples/manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  manifest.extension.id = 'wrongid';
  await writeFile(path, JSON.stringify(manifest));
  const checked = run(dir, 'build-samples', '--check');
  assert.notEqual(checked.status, 0);
  assert.match(checked.stderr, /Bundle ID/);
});

test('the Pages artifact contains directly downloadable SB3 and JS files', async t => {
  const {dir, name} = await fixture(t);
  const built = run(dir, 'prepare-pages');
  assert.equal(built.status, 0, built.stderr);
  assertSameBytes(await readFile(join(dir, `_site/samples/${name}.sb3`)), await readFile(join(dir, `samples/${name}.sb3`)));
  const manifest = JSON.parse(await readFile(join(dir, 'samples/manifest.json'), 'utf8'));
  assertSameBytes(await readFile(join(dir, '_site', manifest.extension.bundle)), await readFile(join(dir, manifest.extension.bundle)));
  await assert.rejects(readFile(join(dir, `_site/samples/${name}/project.json`)), {code: 'ENOENT'});
});


test('sample startup flags restore host descriptors even when initialization throws', async () => {
  const {withStartupFlags} = await import('./build-samples.mjs');
  const {runInNewContext} = await import('node:vm');
  const sandbox = {};
  const key = '__TWQP_FEATURE_FLAGS__';
  const original = {qrCodePairing: false};
  Object.defineProperty(sandbox, key, {value: original, configurable: true, enumerable: false});
  const before = Object.getOwnPropertyDescriptor(sandbox, key);
  runInNewContext(withStartupFlags('globalThis.observed = globalThis.__TWQP_FEATURE_FLAGS__.qrCodePairing;', {[key]: {qrCodePairing: true}}), sandbox);
  assert.equal(sandbox.observed, true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(sandbox, key), before);
  const absent = {};
  assert.throws(() => runInNewContext(withStartupFlags('throw Error("failure");', {[key]: {qrCodePairing: true}}), absent), /failure/);
  assert.equal(Object.hasOwn(absent, key), false);
});


test('security metadata precedes executable wrappers and preserves the bundle metadata', async () => {
  const {withSecurityMetadata} = await import('./build-samples.mjs');
  const source = '// Name: Sample\n// ID: sample\n// Description: Example\n// By: Example author\n// License: MPL-2.0\n\nthrow new Error("not executed");';
  const wrapped = `(() => {\n${source}\n})();`;
  const declaration = {id: 'sample', unsandboxed: true};
  const generated = withSecurityMetadata(source, declaration, wrapped);
  const header = generated.slice(0, 16384).match(/^\s*(?:(?:\/\/[^\n]*(?:\n|$))|(?:\/\*[\s\S]*?\*\/)\s*)*/)[0];
  for (const line of ['// Name: Sample', '// ID: sample', '// Description: Example', '// By: Example author', '// License: MPL-2.0', '// Unsandboxed: required']) {
    assert.ok(header.includes(line), line);
  }
  assert.ok(generated.endsWith(wrapped), 'Original executable code must be unchanged');
  assert.throws(() => withSecurityMetadata(source, {id: 'other', unsandboxed: true}), /Leading bundle ID/);
  assert.throws(() => withSecurityMetadata(source, {id: 'sample'}), /Declare the sandbox/);
  assert.throws(() => withSecurityMetadata('// Unsandboxed: not-needed\n' + source, declaration), /Conflicting sandbox/);
  assert.match(withSecurityMetadata(source, {id: 'sample', unsandboxed: false}), /\/\/ Unsandboxed: not-needed\n/);
});

test('every embedded extension in the committed SB3s has visible security metadata', async () => {
  const manifest = JSON.parse(await readFile(new URL('samples/manifest.json', root), 'utf8'));
  for (const sample of manifest.samples) {
    const bytes = await readFile(new URL(`samples/${sample.name}.sb3`, root));
    let project;
    for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50;) {
      assert.equal(bytes.readUInt16LE(offset + 8), 0, 'Expected ZIP STORE');
      const length = bytes.readUInt32LE(offset + 18);
      const nameEnd = offset + 30 + bytes.readUInt16LE(offset + 26);
      const dataStart = nameEnd + bytes.readUInt16LE(offset + 28);
      if (bytes.subarray(offset + 30, nameEnd).toString() === 'project.json') {
        project = JSON.parse(bytes.subarray(dataStart, dataStart + length).toString());
        break;
      }
      offset = dataStart + length;
    }
    assert.ok(project, 'SB3 must contain project.json');
    for (const [id, url] of Object.entries(project.extensionURLs)) {
      if (!url.startsWith('data:application/javascript;base64,')) continue;
      const source = Buffer.from(url.split(',')[1], 'base64').toString();
      const header = source.slice(0, 16384).match(/^\s*(?:(?:\/\/[^\n]*(?:\n|$))|(?:\/\*[\s\S]*?\*\/)\s*)*/)[0];
      assert.ok(header.includes(`// ID: ${id}\n`), `${id}: visible ID`);
      assert.match(header, /^\/\/ Name: .+/m);
      const dependency = (manifest.extension.dependencies ?? []).find(entry => entry.id === id);
      if (dependency) {
        // Companions are the official builds, byte for byte, so the catalog digest matches.
        const digest = createHash('sha256').update(Buffer.from(url.split(',')[1], 'base64')).digest('hex');
        assert.equal(digest, dependency.sha256, `${id}: embedded bytes must be the pinned official build`);
        continue;
      }
      assert.equal(id, manifest.extension.id, `${id}: undeclared embedded extension`);
      assert.equal(typeof manifest.extension.unsandboxed, 'boolean');
      assert.ok(header.includes(`// Unsandboxed: ${manifest.extension.unsandboxed ? 'required' : 'not-needed'}\n`), `${id}: visible sandbox requirement`);
    }
  }
});
