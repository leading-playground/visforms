import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extensionDownloads } from '../scripts/extension-downloads.mjs';
import { stageSiteShell } from '../scripts/site-build.mjs';
import { downloadsForDeployment } from '../src/extension-downloads.mjs';

const sha256 = 'a'.repeat(64);
const publisher = 'https://publisher.example/download?format=zip&Itemid=99';
const mirror = 'https://raw.githubusercontent.com/demo/shop/main/site/packages/' + sha256 + '.zip';
const entry = { deploy: 'shop', index: 0, name: 'Cart' };
const pin = { url: '../assets/packages/' + sha256 + '.zip', sourceUrl: mirror, sha256 };

test('public links survive a saved preset and exclude unrelated or replaced packages', () => {
  const cart = { ...entry, url: publisher, sha256 };
  const entries = [cart, { ...cart, deploy: 'other' }];
  const saved = { deployId: 'shop', sourceDeployId: 'shop', addonExtensions: [], extensions: [] };
  assert.deepEqual(downloadsForDeployment(entries, saved), [cart]);
  assert.deepEqual(downloadsForDeployment(entries, { ...saved, extensions: [pin] }), [cart]);
  for (const change of [{ restoredSite: true }, { deploymentRecipe: {} }, { sourceDeployId: 'edited' },
    { extensions: [{ sha256: 'b'.repeat(64) }] }, { extensions: [{ url: 'https://private.example/file.zip' }] }]) {
    assert.deepEqual(downloadsForDeployment(entries, { ...saved, ...change }), []);
  }
});

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'extension-downloads-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const siteDirectory = path.join(directory, 'site');
  await mkdir(siteDirectory);
  await mkdir(path.join(directory, 'deploys'));
  const write = (file, data) => writeFile(path.join(directory, file), JSON.stringify(data));
  await write('deploys/catalog.json', { deploys: [{ id: 'shop', file: './shop.json' }] });
  const recipe = (...extensions) => write('deploys/shop.json', { id: 'shop', configuration: { extensions } });
  const downloads = (extensions, placement = 'both') => write('site/downloads.json', { placement, extensions });
  return { directory, siteDirectory, recipe, downloads, write, read: () => extensionDownloads(siteDirectory, directory) };
}

test('the shell embeds only listed public installers and safely encodes their names', async t => {
  const { directory, siteDirectory, recipe, downloads, write, read } = await fixture(t);
  assert.equal(await read(), undefined);
  await recipe(pin, { ...pin, sourceUrl: 'https://fork.example/sample-data.zip' },
    { ...pin, sourceUrl: 'https://publisher.example/gallery.zip', sha256: 'b'.repeat(64) });
  const first = { ...entry, name: 'Cart $& </script><script>', url: publisher, sha256 };
  const second = { ...entry, name: 'Gallery', index: 2 };
  await downloads([first, second]);
  await write('site/updates.json', { extensions: [{ deploy: 'shop', index: 0, source: { version: '1.0.0' } }] });
  const index = path.join(directory, 'index.html');
  await writeFile(index, '<head><link rel="canonical" href="https://demo.example/"></head>');
  await stageSiteShell({ directory, siteDirectory, profile: { features: { download: false } },
    manifest: { deployment: { canonicalUrl: 'https://demo.example/' } } });
  const html = await readFile(index, 'utf8');
  assert.doesNotMatch(html, /sample-data|raw\.githubusercontent|assets\/packages|<\/script><script>/);
  const config = JSON.parse(html.match(/id="playground-site">([^<]+)</)[1]);
  assert.deepEqual(config.extensionDownloads, { placement: 'both', extensions: [
    { ...first, version: '1.0.0' },
    { ...second, url: 'https://publisher.example/gallery.zip', sha256: 'b'.repeat(64) },
  ] });
  assert.equal(config.features.download, false);
});

test('publisher pins work without an updater and a promoted release replaces a hash-bound URL', async t => {
  const { recipe, downloads, read } = await fixture(t);
  await recipe({ ...pin, sourceUrl: publisher });
  await downloads([entry], 'toolbar');
  assert.deepEqual(await read(), { placement: 'toolbar', extensions: [{ ...entry, url: publisher, sha256 }] });
  await downloads([{ ...entry, sha256, url: publisher }], 'footer');
  const next = { url: 'https://publisher.example/cart-v2.zip', sha256: 'b'.repeat(64) };
  await recipe({ url: '../assets/packages/' + next.sha256 + '.zip', sourceUrl: next.url, sha256: next.sha256 });
  assert.deepEqual(await read(), { placement: 'footer', extensions: [{ ...entry, ...next }] });
});

test('downloads reject incorrect slots, build mirrors, credential-bearing URLs and private packages', async t => {
  const { recipe, downloads, read } = await fixture(t);
  await recipe({ ...pin, sourceUrl: publisher });
  await downloads([entry], 'top');
  await assert.rejects(read(), /placement|toolbar/);
  for (const entries of [[entry, entry], [{ ...entry, index: 1 }], [{ ...entry, deploy: '../shop' }],
    [{ ...entry, url: publisher }], [{ ...entry, name: ' ' }]]) {
    await downloads(entries);
    await assert.rejects(read(), /site\/downloads\.json/);
  }
  await recipe(pin);
  for (const url of [mirror, 'https://fork.example/assets/packages/' + sha256 + '.zip',
    'javascript:alert(1)', 'https://user:password@publisher.example/file.zip', publisher + '&access_token=private']) {
    await downloads([{ ...entry, url, sha256 }]);
    await assert.rejects(read(), /public HTTPS publisher URL/);
  }
  await downloads([entry]);
  await assert.rejects(read(), /public HTTPS publisher URL/);
  await recipe({ ...pin, sourceUrl: publisher, headers: { Authorization: 'private' } });
  await assert.rejects(read(), /private extension/);
});
