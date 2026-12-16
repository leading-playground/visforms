import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVersions, discoverRelease } from '../scripts/fork-releases.mjs';

const hash = 'a'.repeat(64);
const github = { type: 'github', repository: 'example/shop', version: '5.9.2', asset: 'pkg_shop_v*.zip' };
const url = 'https://github.com/example/shop/releases/download/v5.10.0-stable/pkg_shop_v5.10.0.zip';
const asset = { name: 'pkg_shop_v5.10.0.zip', browser_download_url: url, digest: 'sha256:' + hash };
const release = { tag_name: 'v5.10.0-stable', draft: false, prerelease: false, assets: [asset, { name: 'pkg_shop_languages.zip' }] };
const githubResponse = (overrides = {}) => ({ fetcher: async () => Response.json({ ...release, ...overrides }) });
const feed = { type: 'joomla', url: 'https://example.org/updates.xml', element: 'pkg_shop', version: '5.9.2' };
const download = 'https://example.org/pkg_shop.zip?a=2&amp;b=3';
function update(version, { target = '6.*', tag = 'stable', element = 'pkg_shop', link = download, extra = '' } = {}) {
  return '<update><element>' + element + '</element><version>' + version + '</version><tags><tag>' + tag + '</tag></tags>'
    + '<targetplatform name="joomla" version="' + target + '"/><downloads><downloadurl type="full" format="zip">'
    + link + '</downloadurl></downloads>' + extra + '</update>';
}
const xmlResponse = (...items) => ({ token: 'test-token', fetcher: async (address, options) => {
  assert.equal(address, feed.url);
  assert.equal(new Headers(options.headers).has('Authorization'), false);
  assert.equal(options.redirect, 'error');
  return new Response('<updates>' + items.join('') + '</updates>');
} });

test('compare stable versions numerically and reject malformed current pins before any network lookup', async () => {
  assert.equal(compareVersions('5.5', '5.5.0'), 0);
  assert.equal(compareVersions('5.9.2.1', '5.9.2'), 1);
  assert.equal(compareVersions('5.9.2', '5.10'), -1);
  for (const version of [undefined, 'dev', '5.9.2-beta', 'latest']) {
    await assert.rejects(discoverRelease({ ...github, version }, { fetcher: assert.fail }), /current version/);
  }
});

test('resolve one checksummed GitHub release ZIP and restrict authentication to GitHub', async () => {
  const result = await discoverRelease(github, { token: 'test-token', fetcher: async (address, options) => {
    assert.equal(address, 'https://api.github.com/repos/example/shop/releases/latest');
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer test-token');
    assert.equal(options.redirect, 'error');
    return Response.json(release);
  } });
  assert.deepEqual(result, { version: '5.10.0', url, sha256: hash });
});

test('source archives require explicit configuration and use the stable release tag', async () => {
  const source = { type: 'github', repository: 'example/shop', version: '5.4', archive: true };
  assert.deepEqual(await discoverRelease(source, githubResponse({ tag_name: 'v5.5', assets: [] })),
    { version: '5.5', url: 'https://github.com/example/shop/archive/refs/tags/v5.5.zip' });
  await assert.rejects(discoverRelease({ ...github, archive: true }, { fetcher: assert.fail }), /asset/);
});

test('never promote a GitHub preview, draft, same version or downgrade', async () => {
  for (const overrides of [{ draft: true }, { prerelease: true }, { tag_name: 'v5.11.0-rc1' }, { name: 'Beta 5.10.0' },
    { tag_name: 'v5.9.2.0' }, { tag_name: '5.8.0' }, { tag_name: 'latest' }]) {
    assert.equal(await discoverRelease(github, githubResponse(overrides)), null);
  }
});

test('GitHub candidates require an unambiguous installer from the specified repository', async () => {
  for (const assets of [[], [asset, asset], [{ ...asset, digest: null }], [{ ...asset, browser_download_url: 'https://other.org/file.zip' }]]) {
    await assert.rejects(discoverRelease(github, githubResponse({ assets })), /installer|SHA-256/);
  }
  await assert.rejects(discoverRelease({ ...github, repository: 'owner/../shop' }, { fetcher: assert.fail }), /repository/);
});

test('Joomla feeds select the newest compatible stable record and retain published hashes', async () => {
  const extra = '<sha256>' + hash.toUpperCase() + '</sha256><sha512>' + hash.repeat(2) + '</sha512>';
  const candidate = await discoverRelease(feed, xmlResponse(update('5.13.0', { target: '5.*' }), update('5.12.0', { tag: 'rc' }),
    update('5.14.0-rc1'), update('5.20.0', { element: 'pkg_different' }), '<!--' + update('8.0.0') + '-->',
    update('5.11.0', { target: '(5|6).*', extra }), update('5.10.0')));
  assert.deepEqual(candidate, { version: '5.11.0', url: 'https://example.org/pkg_shop.zip?a=2&b=3', sha256: hash, sha512: hash.repeat(2) });
});

test('Joomla feeds ignore older, incompatible and update-only packages', async () => {
  assert.equal(await discoverRelease(feed, xmlResponse(update('5.9.2'), update('5.9.1'),
    update('5.12.0', { target: '16.*' }), update('5.11.0').replace('type="full"', 'type="patch"'),
    update('5.10.0', { tag: '<![CDATA[beta]]>' }), '<![CDATA[' + update('5.99.0') + ']]>')), null);
  for (const target of ['6', '^6\\.', '[56].*', '(5|6)\\..*']) {
    assert.equal((await discoverRelease(feed, xmlResponse(update('5.10.1', { target })))).version, '5.10.1');
  }
});

test('Joomla feed pins reject conflicting, redirected, or malformed candidates', async () => {
  for (const link of ['http://example.org/shop.zip', 'https://user@example.org/shop.zip', 'https://cdn.example.org/shop.zip']) {
    await assert.rejects(discoverRelease(feed, xmlResponse(update('5.11.0', { link }))), /origin|HTTPS/);
  }
  const link = 'https://cdn.example.org/shop.zip';
  assert.deepEqual(await discoverRelease({ ...feed, downloadOrigin: 'https://cdn.example.org' },
    xmlResponse(update('5.11.0', { link: '<![CDATA[' + link + ']]>' }))), { version: '5.11.0', url: link });
  await assert.rejects(discoverRelease(feed, xmlResponse(update('5.10.0'), update('5.10.0', { link: 'https://example.org/other.zip' }))), /Conflicting/);
  await assert.rejects(discoverRelease(feed, xmlResponse(update('5.10.0', { extra: '<sha256>invalid</sha256>' }))), /sha256/);
  await assert.rejects(discoverRelease(feed, { fetcher: async () => new Response('<html>Unavailable</html>') }), /updates feed/);
});
