import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashFile, sha256 } from './assets.mjs';
import { installerFeed, installerVersion } from './fork-installer.mjs';
import { compareVersions, discoverRelease } from './fork-releases.mjs';

const digest = /^[a-f0-9]{64}$/;
const readJSON = async filename => JSON.parse(await readFile(filename, 'utf8'));
const writeJSON = (filename, data) => writeFile(filename, JSON.stringify(data, null, 2) + '\n');
const maxSize = 95 * 1024 * 1024;

async function directory(root, name) {
  const folder = path.join(root, name);
  const info = await lstat(folder).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (info && !info.isDirectory()) throw new Error('Invalid package directory: ' + name);
  return info ? readdir(folder, { withFileTypes: true }) : [];
}

// Only recipe digests can select files. Never publish the archive directory wholesale.
async function localPackages(site) {
  const result = new Map();
  for (const folder of ['installer', 'packages']) {
    for (const item of await directory(site, folder)) {
      if (!item.name.endsWith('.zip')) continue;
      if (!item.isFile()) throw new Error('Expected an ordinary ZIP file: ' + item.name);
      const file = path.join(site, folder, item.name);
      if (folder === 'installer') result.set(await hashFile(file), file);
      else if (digest.test(item.name.slice(0, -4))) result.set(item.name.slice(0, -4), file);
      else throw new Error('Expected a SHA-256 filename: ' + item.name);
    }
  }
  return result;
}

async function plan(site) {
  const config = await readJSON(path.join(site, 'updates.json'));
  if (config.extensions === undefined && typeof config.sync === 'boolean') config.extensions = [];
  if (config.schemaVersion !== 1 || !Array.isArray(config.extensions)) {
    throw new Error('Expected site/updates.json schema 1 with extension sources.');
  }
  const recipes = new Map();
  const seen = new Set();
  const pins = new Map();
  const local = await localPackages(site);
  await directory(site, 'deploys');
  for (const { deploy, index, source } of config.extensions) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(deploy) || !Number.isSafeInteger(index) || index < 0 ||
        seen.has(deploy + '/' + index)) throw new Error('Invalid or duplicate extension slot.');
    seen.add(deploy + '/' + index);
    if (!recipes.has(deploy)) {
      const filename = path.join(site, 'deploys', deploy + '.json');
      if (!(await lstat(filename)).isFile()) throw new Error('Expected an ordinary recipe file.');
      const recipe = await readJSON(filename);
      if (recipe.id !== deploy || !recipe.prebuild || !Array.isArray(recipe.configuration?.extensions)) {
        throw new Error('Expected a prebuilt deployment with extensions: ' + deploy);
      }
      recipes.set(deploy, recipe);
      for (const pin of recipe.configuration.extensions) {
        if (!digest.test(pin.sha256)) throw new Error('Missing package SHA-256 in ' + deploy);
        const file = local.get(pin.sha256);
        if (file && await hashFile(file) !== pin.sha256) throw new Error('Corrupt archived ZIP: ' + file);
        pins.set(pin.sha256, { pin, file });
      }
    }
    if (!recipes.get(deploy).configuration.extensions[index] || !source) throw new Error('Missing extension slot or source.');
    compareVersions(source.version, source.version);
  }
  return { config, recipes, pins };
}

export async function seedPackages(site, cache) {
  const { pins } = await plan(site);
  await mkdir(cache, { recursive: true });
  for (const [hash, { file }] of pins) {
    if (file) await copyFile(file, path.join(cache, hash + '.zip'));
  }
}

async function download(url, fetcher) {
  const location = new URL(url);
  if (location.protocol !== 'https:' || location.username || location.password || location.hash) {
    throw new Error('Expected a public HTTPS package URL.');
  }
  const response = await fetcher(location.href, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body || (response.url && new URL(response.url).protocol !== 'https:')) {
    throw Object.assign(new Error('Could not retrieve installer from ' + location.hostname + ' (HTTP ' + response.status + ').'),
      { status: response.status });
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxSize) throw new Error('Installer is too large to archive in Git.');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length < 4 || bytes.readUInt32LE() !== 0x04034b50) throw new Error('Expected a ZIP installer.');
  return bytes;
}

function verify(bytes, entry) {
  const hash = sha256(bytes);
  if ((entry.sha256 && entry.sha256 !== hash) ||
      (entry.sha512 && entry.sha512 !== createHash('sha512').update(bytes).digest('hex'))) {
    throw new Error('Installer checksum mismatch.');
  }
  return hash;
}

// Bootstrap only from bytes that already match a committed pin. The live site
// is an optional recovery source for a vendor that replaced the original ZIP.
async function recover(pin, publicUrl, fetcher) {
  const urls = new Set([pin.url]);
  if (publicUrl) urls.add(new URL('assets/packages/' + pin.sha256 + '.zip', publicUrl).href);
  const errors = [];
  for (const url of urls) {
    try {
      const bytes = await download(url, fetcher);
      verify(bytes, pin);
      return bytes;
    } catch (error) { errors.push(error); }
  }
  throw new AggregateError(errors, 'No verified copy of ' + pin.sha256 + ' was available.');
}

async function candidate(source, current, fetcher) {
  let release, bytes;
  if (source.type === 'download') {
    if (!source.element || source.element === 'auto') throw new Error('A rolling download requires an extension element.');
    bytes = await download(source.url, fetcher);
    if (sha256(bytes) === current.pin.sha256) return;
    const version = installerVersion(bytes, source.element);
    if (compareVersions(version, source.version) <= 0) return;
    release = { version, url: source.url };
  } else {
    const feed = source.type === 'manifest'
      ? { ...source, ...installerFeed(await readFile(current.file), source.element), type: 'joomla' } : source;
    release = await discoverRelease(feed, { fetcher });
    if (!release) return;
    bytes = await download(release.url, fetcher);
    verify(bytes, release);
    if (feed.type === 'joomla' && compareVersions(installerVersion(bytes, feed.element), release.version) !== 0) {
      throw new Error('Installer version differs from the Joomla feed.');
    }
  }
  const hash = sha256(bytes);
  if (hash === current.pin.sha256) throw new Error('New version has the old installer digest.');
  return { release, bytes, hash };
}

/** Write only in a disposable checkout. Promotion is a separate job after a complete demo test. */
export async function preparePackages(site, { fetcher = fetch, warn = console.warn } = {}) {
  const { config, recipes, pins } = await plan(site);
  const directory = path.join(site, 'packages');
  const save = async (hash, bytes) => {
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, hash + '.zip');
    try { await writeFile(file, bytes, { flag: 'wx' }); }
    catch (error) {
      if (error.code !== 'EEXIST' || await hashFile(file) !== hash) throw error;
    }
  };
  // A new fork always tests and retains its known-good baseline before any upgrade.
  const missing = [...pins.values()].filter(item => !item.file);
  if (missing.length) {
    const { publicUrl } = await readJSON(path.join(site, 'playground.json')).catch(error => {
      if (error.code === 'ENOENT') return {};
      throw error;
    });
    for (const { pin } of missing) await save(pin.sha256, await recover(pin, publicUrl, fetcher));
    console.log('Archived ' + missing.length + ' verified installer(s).');
    return 'archive';
  }
  const changed = new Set();
  for (const { deploy, index, source } of config.extensions) {
    const pin = recipes.get(deploy).configuration.extensions[index];
    let next;
    try {
      next = await candidate(source, pins.get(pin.sha256), fetcher);
    } catch (error) {
      // A verified local baseline is required to reach this point. Skip only
      // temporary transport failures. Invalid feeds and packages still fail.
      const transient = ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
        'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(error.cause?.code);
      if (!transient && error.name !== 'TimeoutError' && ![408, 429, 500, 502, 503, 504].includes(error.status)) throw error;
      const reason = transient ? error.cause.code : error.status || error.name;
      warn('::warning::' + deploy + ' extension ' + index + ' update unavailable (' + reason +
        '). Retaining verified ' + source.version + ' until the next check.');
      continue;
    }
    if (!next) {
      console.log(deploy + ' extension ' + index + ': no newer stable installer than ' + source.version + '.');
      continue;
    }
    await save(next.hash, next.bytes);
    console.log(deploy + ' extension ' + index + ': ' + source.version + ' -> ' + next.release.version);
    pin.url = next.release.url;
    pin.sha256 = next.hash;
    if (pin.sha512 || next.release.sha512) pin.sha512 = createHash('sha512').update(next.bytes).digest('hex');
    source.version = next.release.version;
    changed.add(deploy);
  }
  if (!changed.size) return 'unchanged';
  for (const id of changed) await writeJSON(path.join(site, 'deploys', id + '.json'), recipes.get(id));
  await writeJSON(path.join(site, 'updates.json'), config);
  return 'update';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const site = path.resolve(process.env.PLAYGROUND_SITE_DIR || 'site');
  if (process.argv[2] === 'prepare') await preparePackages(site);
  else if (process.argv[2] === 'seed') await seedPackages(site, path.resolve('.cache/packages'));
  else throw new Error('Choose prepare or seed.');
}
