import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {appendFile, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const upstream = 'https://downloads.claude.ai/claude-desktop/apt/stable/';
const architectures = ['amd64', 'arm64'];
const run = (command, args) => execFileSync(command, args, {encoding: 'utf8'}).trim();
const download = (path, destination) => run('curl', [
  '--fail', '--silent', '--show-error', '--location', '--proto', '=https',
  '--proto-redir', '=https', '--retry', '3', '--connect-timeout', '30',
  '--max-time', '600', '--output', destination, upstream + path,
]);

export function records(text) {
  return text.trim().split(/\n\s*\n/).map(paragraph => {
    const fields = {};
    for (const line of paragraph.split('\n')) {
      if (/^\s/.test(line)) continue;
      const match = /^([\w-]+):(?: (.*))?$/.exec(line);
      assert(match, `Invalid index line: ${line}`);
      assert(!Object.hasOwn(fields, match[1]), `Duplicate field: ${match[1]}`);
      fields[match[1]] = match[2] ?? '';
    }
    return fields;
  });
}

// Upstream currently uses numeric triples; stop for review if its version scheme changes.
export function versionParts(version) {
  assert(/^\d+\.\d+\.\d+$/.test(version), `Unsupported version: ${version}`);
  return version.split('.').map(BigInt);
}

export function compareVersions(a, b) {
  const left = versionParts(a), right = versionParts(b);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

export function latestPackage(text, arch) {
  const packages = records(text).filter(entry => entry.Package === 'claude-desktop');
  assert(packages.length, `No claude-desktop packages for ${arch}`);
  const versions = new Set();
  for (const entry of packages) {
    versionParts(entry.Version);
    assert.equal(entry.Architecture, arch);
    assert(!versions.has(entry.Version), `Duplicate version: ${entry.Version}`);
    versions.add(entry.Version);
    assert.equal(entry.Filename, `pool/main/c/claude-desktop/claude-desktop_${entry.Version}_${arch}.deb`);
    assert(/^[a-f0-9]{64}$/.test(entry.SHA256), 'Invalid SHA256');
    assert(/^[1-9]\d*$/.test(entry.Size), 'Invalid package size');
  }
  return packages.sort((a, b) => compareVersions(b.Version, a.Version))[0];
}

export function indexChecksum(release, arch, now = Date.now()) {
  const fields = records(release)[0];
  assert.equal(fields.Origin, 'Anthropic');
  assert.equal(fields.Suite, 'stable');
  const date = Date.parse(fields.Date), expiry = Date.parse(fields['Valid-Until']);
  assert(date <= now + 300_000 && expiry > now && expiry > date, 'Expired or invalid Release dates');
  const section = /^SHA256:\n((?: .+\n)+)/m.exec(release)?.[1];
  assert(section, 'Missing Release SHA256 section');
  const path = `main/binary-${arch}/Packages`;
  const entries = section.trim().split('\n').map(line => line.trim().split(/\s+/)).filter(entry => entry[2] === path);
  assert.equal(entries.length, 1, `Missing or duplicate checksum for ${path}`);
  const [hash, size] = entries[0];
  assert(/^[a-f0-9]{64}$/.test(hash) && /^[1-9]\d*$/.test(size), 'Invalid index checksum');
  return {hash, size};
}

export async function verifyFile(path, expectedHash, expectedSize) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    size += chunk.length;
  }
  assert.equal(String(size), expectedSize, `Size mismatch: ${path}`);
  assert.equal(hash.digest('hex'), expectedHash, `SHA256 mismatch: ${path}`);
}

function replaceOnce(text, pattern, replacement) {
  assert.equal([...text.matchAll(new RegExp(pattern.source, 'g'))].length, 1, `Package layout changed: ${pattern}`);
  return text.replace(pattern, replacement);
}

export function updatePackage(text, packages) {
  const version = packages.amd64.Version;
  assert.equal(version, packages.arm64.Version, 'Latest upstream architectures disagree; retry after publication completes');
  const current = /version = "([^"]+)";/.exec(text)?.[1];
  assert(compareVersions(version, current) >= 0, 'Refusing version downgrade');
  let updated = replaceOnce(text, /version = "[^"]+";/, `version = "${version}";`);
  updated = replaceOnce(updated, /claude-desktop_[^"/]+_\$\{arch\}\.deb/, 'claude-desktop_' + version + '_${arch}.deb');
  for (const arch of architectures) {
    const sri = `sha256-${Buffer.from(packages[arch].SHA256, 'hex').toString('base64')}`;
    updated = replaceOnce(updated, new RegExp(`${arch} = "sha256-[^"]+";`), `${arch} = "${sri}";`);
  }
  assert(version !== current || updated === text, 'Refusing changed hashes for an already pinned version');
  return updated;
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'claude-update-'));
  try {
    const keyring = join(directory, 'keyring.gpg');
    run('gpg', ['--batch', '--homedir', directory, '--dearmor', '--output', keyring, join(root, 'scripts/claude-desktop-key.asc')]);
    const signature = join(directory, 'Release.gpg'), releasePath = join(directory, 'Release');
    download('dists/stable/Release', releasePath);
    download('dists/stable/Release.gpg', signature);
    run('gpgv', ['--homedir', directory, '--keyring', keyring, signature, releasePath]);
    const release = await readFile(releasePath, 'utf8');
    const packages = {};
    for (const arch of architectures) {
      const {hash, size} = indexChecksum(release, arch);
      const path = join(directory, `${arch}-Packages`);
      download(`dists/stable/main/binary-${arch}/by-hash/SHA256/${hash}`, path);
      await verifyFile(path, hash, size);
      packages[arch] = latestPackage(await readFile(path, 'utf8'), arch);
    }
    const packagePath = join(root, 'package.nix');
    const original = await readFile(packagePath, 'utf8');
    const updated = updatePackage(original, packages);
    for (const arch of architectures) {
      const entry = packages[arch], path = join(directory, `${arch}.deb`);
      download(entry.Filename, path);
      await verifyFile(path, entry.SHA256, entry.Size);
      for (const field of ['Package', 'Version', 'Architecture']) {
        assert.equal(run('dpkg-deb', ['--field', path, field]), entry[field], `Debian ${field} mismatch`);
      }
      console.log(`${arch}: ${entry.Version} sha256-${Buffer.from(entry.SHA256, 'hex').toString('base64')}`);
    }
    if (updated !== original) {
      assert.equal(await readFile(packagePath, 'utf8'), original, 'package.nix changed during verification; retry');
      await writeFile(`${packagePath}.tmp`, updated);
      await rename(`${packagePath}.tmp`, packagePath);
    }
    console.log(updated === original ? 'Already current.' : 'Updated package.nix. Build before publishing.');
    if (process.env.GITHUB_OUTPUT) {
      await appendFile(process.env.GITHUB_OUTPUT, `version=${packages.amd64.Version}\nchanged=${updated !== original}\n`);
    }
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
