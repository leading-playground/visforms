import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { downloadVerified, sha256 } from '../scripts/assets.mjs';
import { preparePackages, seedPackages } from '../scripts/fork-packages.mjs';

const vendor = 'https://vendor.example.org/shop.zip';
const feed = 'https://vendor.example.org/shop.xml';
const siteURL = 'https://playground.example.org/demo/';
const github = { type: 'github', repository: 'example/shop', asset: 'pkg_shop_v*.zip', version: '1.0.0' };
const rolling = { type: 'download', element: 'com_shop', url: vendor, version: '1.0.0' };
const sha512 = bytes => createHash('sha512').update(bytes).digest('hex');
const filename = bytes => sha256(bytes) + '.zip';
const readJSON = async file => JSON.parse(await readFile(file, 'utf8'));

async function fixture(t, source = github) {
  const root = await mkdtemp(path.join(tmpdir(), 'fork-packages-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const site = path.join(root, 'site');
  const cache = path.join(root, '.cache', 'packages');
  const recipe = path.join(site, 'deploys', 'shop.json');
  const config = path.join(site, 'updates.json');
  const archive = bytes => path.join(site, 'packages', filename(bytes));
  const zip = async (version, name = 'shop') => {
    const xml = '<extension type="component"><version>' + version + '</version>'
      + '<updateservers><server type="extension">' + feed + '</server></updateservers></extension>';
    await writeFile(path.join(root, name + '.xml'), xml);
    return execFileSync('zip', ['-qX', '-', name + '.xml'], { cwd: root });
  };
  const current = await zip('1.0.0');
  const demo = await zip('2.0.0', 'demo');
  const pin = { url: vendor, sha256: sha256(current), sha512: sha512(current) };
  const sample = { url: 'https://example.org/demo.zip', sha256: sha256(demo) };
  const original = { id: 'shop', prebuild: true, configuration: { extensions: [pin, sample] } };
  const settings = { schemaVersion: 1, sync: true, extensions: [{ deploy: 'shop', index: 0, source }] };
  for (const dir of ['deploys', 'installer', 'packages']) await mkdir(path.join(site, dir), { recursive: true });
  await writeFile(path.join(site, 'playground.json'), JSON.stringify({ publicUrl: siteURL }));
  await writeFile(path.join(site, 'installer', 'demo.zip'), demo);
  await writeFile(recipe, JSON.stringify(original));
  await writeFile(config, JSON.stringify(settings));
  const assertBaseline = async () => {
    assert.deepEqual(await readJSON(recipe), original);
    assert.deepEqual(await readJSON(config), settings);
    assert.deepEqual(await readFile(archive(current)), current);
  };
  return { site, zip, demo, cache, config, recipe, current, archive, sample, assertBaseline };
}

test('source sync is independent of extension updates and publicUrl is optional', async t => {
  const { site, config, current, cache } = await fixture(t);
  await rm(path.join(site, 'playground.json'));
  assert.equal(await preparePackages(site, { fetcher: async () => new Response(current) }), 'archive');
  await writeFile(config, '{"schemaVersion":1,"sync":true}');
  assert.equal(await preparePackages(site, { fetcher: assert.fail }), 'unchanged');
  await seedPackages(site, cache);
  assert.deepEqual(await readdir(cache), []);
});

test('bootstrap recovers the exact old pin, reuses the local demo, and seeds a cold build offline', async t => {
  const { site, zip, demo, cache, current, archive, assertBaseline } = await fixture(t);
  const replacement = await zip('1.1.0');
  const requests = [];
  const fetcher = async (url, options) => {
    assert.equal(new Headers(options.headers).has('Authorization'), false);
    requests.push(url);
    return new Response(url === vendor ? replacement : current);
  };
  assert.equal(await preparePackages(site, { fetcher }), 'archive');
  assert.deepEqual(requests, [vendor, siteURL + 'assets/packages/' + filename(current)]);
  await assertBaseline();
  await writeFile(archive(replacement), replacement);
  await seedPackages(site, cache);
  assert.deepEqual((await readdir(cache)).sort(), [filename(current), filename(demo)].sort());
  for (const bytes of [demo, current]) {
    const file = path.join(cache, filename(bytes));
    assert.equal(await downloadVerified('https://offline.invalid/unavailable.zip', sha256(bytes), file), file);
    assert.deepEqual(await readFile(file), bytes);
  }
});

test('never cache or replace corrupt approved archives, even when another copy is available', async t => {
  const { site, cache, current, archive } = await fixture(t);
  await assert.rejects(preparePackages(site, { fetcher: async () => new Response('<html>error</html>') }), /No verified copy/);
  assert.deepEqual(await readdir(path.join(site, 'packages')), []);
  await writeFile(archive(current), Buffer.from('bad archive'));
  await assert.rejects(seedPackages(site, cache), /Corrupt archived ZIP/);
  await assert.rejects(preparePackages(site, { fetcher: assert.fail }), /Corrupt archived ZIP/);
  assert.equal(await readFile(archive(current), 'utf8'), 'bad archive');
});

test('a checksummed GitHub candidate advances its own slot and retains the previous installer', async t => {
  const { site, zip, current, archive, recipe, config, sample, assertBaseline } = await fixture(t);
  await writeFile(archive(current), current);
  const next = await zip('1.1.0');
  const name = 'pkg_shop_v1.1.0.zip';
  const url = 'https://github.com/example/shop/releases/download/v1.1.0/' + name;
  let bytes = current;
  const fetcher = async (location, options) => {
    if (location === 'https://api.github.com/repos/example/shop/releases/latest') {
      return Response.json({ tag_name: 'v1.1.0', draft: false, prerelease: false,
        assets: [{ name, browser_download_url: url, digest: 'sha256:' + sha256(next) }] });
    }
    assert.equal(location, url);
    assert.equal(new Headers(options.headers).has('Authorization'), false);
    return new Response(bytes);
  };
  await assert.rejects(preparePackages(site, { fetcher }), /checksum mismatch/);
  await assertBaseline();
  assert.deepEqual(await readdir(path.join(site, 'packages')), [filename(current)]);
  bytes = next;
  assert.equal(await preparePackages(site, { fetcher }), 'update');
  assert.deepEqual((await readJSON(recipe)).configuration.extensions, [{ url, sha256: sha256(next), sha512: sha512(next) }, sample]);
  assert.equal((await readJSON(config)).extensions[0].source.version, '1.1.0');
  for (const item of [next, current]) assert.deepEqual(await readFile(archive(item)), item);
  assert.equal(await preparePackages(site, { fetcher }), 'unchanged');
});

test('rolling downloads require the right component and a strictly newer stable manifest', async t => {
  const { site, zip, current, archive, recipe, config, assertBaseline } = await fixture(t, rolling);
  await writeFile(archive(current), current);
  const prepare = bytes => preparePackages(site, { fetcher: async (url, options) => {
    assert.equal(url, vendor);
    assert.equal(new Headers(options.headers).has('Authorization'), false);
    return new Response(bytes);
  } });
  for (const bytes of [current, await zip('0.99.0')]) assert.equal(await prepare(bytes), 'unchanged');
  for (const bytes of [await zip('1.2.0-rc1'), await zip('1.2.0', 'other')]) await assert.rejects(prepare(bytes), /manifest/);
  await assert.rejects(preparePackages(site, { fetcher: async () => { throw new Error('offline'); } }), /offline/);
  await assertBaseline();
  const next = await zip('1.2.0');
  assert.equal(await prepare(next), 'update');
  assert.equal((await readJSON(recipe)).configuration.extensions[0].sha256, sha256(next));
  assert.equal((await readJSON(config)).extensions[0].source.version, '1.2.0');
});

test('an archived manifest supplies its own feed and a new ZIP must match the feed version and digest', async t => {
  const { site, zip, current, archive, config, assertBaseline } = await fixture(t, { type: 'manifest', version: '1.0.0' });
  await writeFile(archive(current), current);
  const next = await zip('1.2.0');
  let hash = '0'.repeat(128);
  let version = '1.3.0';
  const fetcher = async (url, options) => {
    assert.equal(new Headers(options.headers).has('Authorization'), false);
    if (url === vendor) return new Response(next);
    assert.equal(url, feed);
    return new Response('<updates><update><element>com_shop</element><targetplatform name="joomla" version="6.*"/>'
      + '<version>' + version + '</version><downloadurl>' + vendor + '</downloadurl><sha512>' + hash + '</sha512></update></updates>');
  };
  await assert.rejects(preparePackages(site, { fetcher }), /checksum mismatch/);
  hash = sha512(next);
  await assert.rejects(preparePackages(site, { fetcher }), /version differs/);
  await assertBaseline();
  version = '1.2.0';
  assert.equal(await preparePackages(site, { fetcher }), 'update');
  assert.deepEqual((await readJSON(config)).extensions[0].source, { type: 'manifest', version });
});

test('only transient source outages retain a verified archive with a warning', async t => {
  const { site, current, archive, assertBaseline } = await fixture(t, rolling);
  const warnings = [];
  const warn = message => warnings.push(message);
  const timeout = async () => { throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }); };
  await assert.rejects(preparePackages(site, { fetcher: timeout, warn }), /No verified copy/);
  await writeFile(archive(current), current);
  for (const fetcher of [timeout, async () => new Response('', { status: 503 })]) {
    assert.equal(await preparePackages(site, { fetcher, warn }), 'unchanged');
    await assertBaseline();
  }
  await assert.rejects(preparePackages(site, { fetcher: async () => new Response('', { status: 404 }), warn }), /HTTP 404/);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /UND_ERR_CONNECT_TIMEOUT.*Retaining verified 1.0.0/);
  assert.match(warnings[1], /503.*Retaining verified 1.0.0/);
});

test('reject credentials in a rolling download URL before making any request', async t => {
  const { site, current, archive, assertBaseline } = await fixture(t, { ...rolling, url: 'https://user:password@vendor.example.org/shop.zip' });
  await writeFile(archive(current), current);
  await assert.rejects(preparePackages(site, { fetcher: assert.fail }), /public HTTPS/);
  await assertBaseline();
});
