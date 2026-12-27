// Turns the output of `expo export` into signed static files for the update server.
// Usage: UPDATES_PRIVATE_KEY=<pem> node scripts/build-update.mjs <export dir> <output dir>
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, sign, X509Certificate } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const [dist, out] = process.argv.slice(2);
const key = process.env.UPDATES_PRIVATE_KEY;
if (!dist || !out || !key) throw new Error('Usage: UPDATES_PRIVATE_KEY=<pem> build-update.mjs <export dir> <output dir>');

const certificate = new X509Certificate(readFileSync('certs/updates-certificate.pem'));
const pem = (k) => k.export({ type: 'spki', format: 'pem' });
if (pem(createPublicKey(key)) !== pem(certificate.publicKey)) {
  throw new Error('UPDATES_PRIVATE_KEY does not match certs/updates-certificate.pem: apps would reject this update.');
}

const config = JSON.parse(execFileSync('npx', ['expo', 'config', '--type', 'public', '--json'], { encoding: 'utf8' }));
const { fileMetadata } = JSON.parse(readFileSync(join(dist, 'metadata.json'), 'utf8'));
const base = new URL('assets/', config.updates.url).href;
const TYPES = { ttf: 'font/ttf', png: 'image/png', jpg: 'image/jpeg', wav: 'audio/wav' };

cpSync('server', out, { recursive: true });
mkdirSync(join(out, 'assets'), { recursive: true });

function asset(path, extension, contentType) {
  const bytes = readFileSync(join(dist, path));
  const digest = createHash('sha256').update(bytes).digest();
  const name = `${digest.toString('hex')}.${extension}`;
  writeFileSync(join(out, 'assets', name), bytes);
  return {
    // The app looks its files up by this key: the name that the export gave them.
    hash: digest.toString('base64url'), key: basename(path),
    contentType, fileExtension: `.${extension}`, url: base + name,
  };
}

const createdAt = new Date().toISOString();
for (const [platform, { bundle, assets }] of Object.entries(fileMetadata)) {
  const launchAsset = asset(bundle, 'hbc', 'application/javascript');
  const others = assets.map(({ path, ext }) => asset(path, ext, TYPES[ext] ?? 'application/octet-stream'));
  // The app needs a UUID that is new for every update.
  const id = createHash('sha256').update(platform + createdAt + launchAsset.hash).digest('hex')
    .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5');
  const manifest = JSON.stringify({
    id, createdAt, runtimeVersion: config.runtimeVersion, launchAsset, assets: others,
    metadata: {}, extra: { expoClient: config },
  });
  const signature = sign('RSA-SHA256', Buffer.from(manifest), key).toString('base64');
  mkdirSync(join(out, 'manifests', platform), { recursive: true });
  writeFileSync(join(out, 'manifests', platform, `${config.runtimeVersion}.multipart`), [
    '--bieznia',
    'content-disposition: form-data; name="manifest"',
    'content-type: application/json; charset=utf-8',
    `expo-signature: sig="${signature}", keyid="main", alg="rsa-v1_5-sha256"`,
    '', manifest, '--bieznia--', '',
  ].join('\r\n'));
  console.log(platform, config.runtimeVersion, id, `${others.length} assets`);
}
