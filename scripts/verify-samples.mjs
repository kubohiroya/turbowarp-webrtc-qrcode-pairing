import {Buffer} from 'node:buffer';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {URL} from 'node:url';

const root = new URL('../', import.meta.url);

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
