import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {compareVersions, indexChecksum, latestPackage, records, updatePackage, verifyFile} from './update.mjs';

const hash = 'ab'.repeat(32);
const entry = (arch, version = '20.3155.1') => ({
  Package: 'claude-desktop', Version: version, Architecture: arch,
  Filename: `pool/main/c/claude-desktop/claude-desktop_${version}_${arch}.deb`,
  SHA256: hash, Size: '123',
});
const paragraph = fields => Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n');
const release = `Origin: Anthropic
Suite: stable
Date: Thu, 24 Dec 2026 23:15:59 +0000
Valid-Until: Sat, 23 Jan 2027 23:15:59 UTC
SHA256:
 ${hash} 123 main/binary-amd64/Packages
SHA512:
 ignored
`;

test('signed Release metadata requires freshness and exactly one architecture checksum', () => {
  const now = Date.parse('2026-12-26');
  assert.deepEqual(indexChecksum(release, 'amd64', now), {hash, size: '123'});
  assert.throws(() => indexChecksum(release, 'arm64', now), /Missing or duplicate/);
  assert.throws(() => indexChecksum(release, 'amd64', Date.parse('2027-02-01')), /dates/);
  assert.throws(() => indexChecksum(release, 'amd64', Date.parse('2026-12-01')), /dates/);
  assert.throws(() => indexChecksum(release.replace('SHA512:', ` ${hash} 123 main/binary-amd64/Packages\nSHA512:`), 'amd64', now), /duplicate/);
  assert.throws(() => indexChecksum(release.replace('Anthropic', 'Other'), 'amd64', now));
});

test('selects numeric latest from unordered Debian paragraphs, ignoring descriptions', () => {
  const old = entry('amd64', '19.99999.9'), current = entry('amd64');
  const index = `${paragraph(current)}\nDescription: app\n continued: text\n\n${paragraph(old)}\n`;
  assert.equal(latestPackage(index, 'amd64').Version, current.Version);
  assert(compareVersions('20.10.0', '20.9.9') > 0);
  assert.throws(() => compareVersions('20.1.0-rc1', '20.1.0'), /Unsupported/);
  assert.throws(() => records('Package: x\nPackage: y'), /Duplicate/);
  assert.throws(() => latestPackage(`${paragraph(old)}\n\n${paragraph(old)}`, 'amd64'), /Duplicate version/);
});

test('rejects missing packages, wrong architecture, unsafe filenames and malformed hashes/sizes', () => {
  assert.throws(() => latestPackage('Package: unrelated', 'amd64'), /No claude/);
  for (const change of [
    {Architecture: 'arm64'}, {Filename: '../evil.deb'}, {SHA256: 'not a hash'},
    {Size: '0'}, {Version: '20.1;bad'},
  ]) assert.throws(() => latestPackage(paragraph({...entry('amd64'), ...change}), 'amd64'));
});

test('updates exactly the pins; no-op, downgrade, changed hashes and architecture skew fail safely', async () => {
  // Use the real package layout, with known fixture pins independent of the current version.
  const source = (await readFile(new URL('../package.nix', import.meta.url), 'utf8'))
    .replace(/version = "[^"]+";/, 'version = "19.1.0";')
    .replace(/claude-desktop_[^"/]+_\$\{arch\}\.deb/, 'claude-desktop_19.1.0_${arch}.deb');
  const packages = {amd64: entry('amd64'), arm64: entry('arm64')};
  const updated = updatePackage(source, packages);
  assert(updated.includes('version = "20.3155.1";'));
  assert(updated.includes('claude-desktop_20.3155.1_${arch}.deb'));
  assert.equal((updated.match(new RegExp(Buffer.from(hash, 'hex').toString('base64'), 'g')) ?? []).length, 2);
  assert.equal(updatePackage(updated, packages), updated);
  assert.throws(() => updatePackage(updated, {amd64: entry('amd64', '19.1.0'), arm64: entry('arm64', '19.1.0')}), /downgrade/);
  assert.throws(() => updatePackage(source, {...packages, arm64: entry('arm64', '19.1.0')}), /disagree/);
  assert.throws(() => updatePackage(updated, {...packages, amd64: {...packages.amd64, SHA256: 'cd'.repeat(32)}}), /changed hashes/);
  assert.throws(() => updatePackage(source + '\nversion = "19.1.0";', packages), /layout changed/);
});

test('artifact validation rejects truncated and tampered files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claude-update-test-'));
  try {
    const path = join(directory, 'artifact');
    await writeFile(path, 'abc');
    const sha256 = createHash('sha256').update('abc').digest('hex');
    await verifyFile(path, sha256, '3');
    await assert.rejects(verifyFile(path, sha256, '4'), /Size mismatch/);
    await assert.rejects(verifyFile(path, hash, '3'), /SHA256 mismatch/);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});
