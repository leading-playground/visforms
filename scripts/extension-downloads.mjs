import { readFile } from 'node:fs/promises';
import path from 'node:path';

const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const readJSON = async filename => JSON.parse(await readFile(filename, 'utf8'));

async function optionalJSON(directory, file) {
  try { return await readJSON(path.join(directory, file)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function publisherUrl(value, slot) {
  const url = typeof value === 'string' && URL.parse(value);
  const privateKey = /password|passwd|secret|token|authorization|credential|api[_-]?key|signature|^(sig|dlid|key|auth)$|download[_-]?(key|id)/i;
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash ||
      [...url.searchParams.keys()].some(key => privateKey.test(key)) ||
      /\/(?:assets\/packages|site\/(?:packages|installer))\//i.test(url.pathname)) {
    throw new Error(`Expected a public HTTPS publisher URL for ${slot} in site/downloads.json.`);
  }
  return url.href;
}

/** Only explicitly listed recipe packages may be advertised by the Playground shell. */
export async function extensionDownloads(siteDirectory, directory) {
  const config = await optionalJSON(siteDirectory, 'downloads.json');
  if (config === undefined) return;
  if ((config?.schemaVersion !== undefined && config.schemaVersion !== 1) ||
      !['toolbar', 'footer', 'both'].includes(config?.placement) ||
      !Array.isArray(config.extensions) || !config.extensions.length) {
    throw new Error('Expected toolbar, footer or both and a list of extensions in site/downloads.json.');
  }
  const catalog = await readJSON(path.join(directory, 'deploys/catalog.json'));
  const updates = await optionalJSON(siteDirectory, 'updates.json');
  const recipes = new Map();
  const extensions = [];
  for (const entry of config.extensions) {
    const { deploy, index, name, url, sha256 } = entry ?? {};
    if (typeof deploy !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(deploy) ||
        !catalog.deploys.some(item => item.id === deploy) ||
        !Number.isSafeInteger(index) || index < 0 || typeof name !== 'string' || !name.trim() ||
        name.length > 160 || /[\x00-\x1f\x7f]/.test(name) ||
        ((url !== undefined || sha256 !== undefined) && (typeof url !== 'string' || !isDigest(sha256)))) {
      throw new Error('Invalid extension download in site/downloads.json. Check deploy, index, name and optional URL with SHA-256.');
    }
    if (!recipes.has(deploy)) {
      recipes.set(deploy, await readJSON(path.join(directory, 'deploys', deploy + '.json')));
    }
    const pin = recipes.get(deploy).configuration?.extensions?.[index];
    const slot = deploy + '/' + index;
    if (!pin || !isDigest(pin.sha256) || pin.authentication || pin.headers || pin.provider || pin.apiBase) {
      throw new Error(`Missing or private extension package for ${slot} in site/downloads.json.`);
    }
    // Staging stores the build copy in pin.url. The original URL of a mirrored release
    // applies to those bytes only. A promoted update carries its own publisher URL.
    const source = publisherUrl(sha256 === pin.sha256 ? url : pin.sourceUrl, slot);
    if (extensions.some(item => item.deploy === deploy && (item.index === index || item.url === source))) {
      throw new Error(`Duplicate extension download for ${slot} in site/downloads.json.`);
    }
    const version = updates?.extensions?.find(item => item.deploy === deploy && item.index === index)?.source?.version;
    extensions.push({ deploy, index, name: name.trim(), url: source, sha256: pin.sha256,
      ...(typeof version === 'string' && /^\d{1,9}(?:\.\d{1,9}){1,3}$/.test(version) ? { version } : {}) });
  }
  return { placement: config.placement, extensions };
}
