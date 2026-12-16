import { readReleaseMetadata } from './release-metadata.mjs';

const stable = /^\d{1,9}(?:\.\d{1,9}){1,3}$/;
const preview = /(?:^|[^a-z])(?:dev|nightly|snapshot|preview|alpha|beta|rc|release[ -]candidate)(?![a-z])/i;

/** Compare numeric extension versions, treating 5.5 and 5.5.0 as the same release. */
export function compareVersions(left, right) {
  const parts = version => {
    if (typeof version !== 'string' || !stable.test(version)) throw new Error('Expected a stable numeric extension version.');
    return version.split('.').map(Number);
  };
  const a = parts(left);
  const b = parts(right);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] || 0) - (b[i] || 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

async function githubRelease(source, fetcher, token) {
  const { repository, asset, archive } = source;
  const selector = archive === true ? asset === undefined : typeof asset === 'string' && /^[\w.-]*(?:\*[\w.-]*)?\.zip$/.test(asset);
  if (!/^[\w-]+\/[\w-][\w.-]*$/.test(repository) || !selector) {
    throw new Error('Specify an owner/repository and exactly one ZIP asset pattern or archive: true.');
  }
  const release = JSON.parse(await readReleaseMetadata('https://api.github.com/repos/' + repository + '/releases/latest', fetcher, token));
  const tag = release.tag_name;
  const version = typeof tag === 'string' && tag.replace(/^v/i, '').replace(/-stable$/i, '');
  if (release.draft !== false || release.prerelease !== false || preview.test(release.name) ||
      !stable.test(version) || compareVersions(version, source.version) <= 0) return null;

  const base = 'https://github.com/' + repository;
  // A source archive is only appropriate for projects that ship an installable source tree.
  if (archive === true) return { version, url: base + '/archive/refs/tags/' + tag + '.zip' };
  const [prefix, suffix] = asset.split('*');
  const matches = release.assets.filter(({ name }) => /^[\w.-]+\.zip$/.test(name) && !preview.test(name)
    && (suffix === undefined ? name === asset : name.startsWith(prefix) && name.endsWith(suffix)));
  if (matches.length !== 1) throw new Error('Expected one matching stable installer ZIP for ' + repository);
  const [{ name, browser_download_url: url, digest }] = matches;
  if (url !== base + '/releases/download/' + tag + '/' + name || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
    throw new Error('Missing verified GitHub release URL or SHA-256 for ' + repository);
  }
  return { version, url, sha256: digest.slice(7) };
}

function https(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Expected a public HTTPS URL.');
  return url;
}

function field(xml, name) {
  const matches = [...xml.matchAll(new RegExp('<' + name + '(?:\\s[^>]*)?>([^<]*)</' + name + '\\s*>', 'gi'))];
  if (matches.length > 1) throw new Error('Ambiguous Joomla update field ' + name);
  return matches[0]?.[1].trim();
}

function attribute(attributes, name) {
  return attributes.match(new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(["\\x27])(.*?)\\1', 'i'))?.[2];
}

// Accept only known major selectors. Never evaluate an arbitrary regular expression from a feed.
function targetsJoomla(item, major) {
  return [...item.matchAll(/<targetplatform\b([^>]*)>/gi)].some(([, attributes]) => {
    if (attribute(attributes, 'name')?.toLowerCase() !== 'joomla') return false;
    const target = attribute(attributes, 'version') || '';
    const selector = target.replace(/^\^/, '').replace(/\$$/, '').replace(/(?:\\?\.(?:\.\*|\*|x|\[0-9\]\+?|\\d\+?)?)$/, '');
    if (/^\[\d+\]$/.test(selector)) return selector.slice(1, -1).includes(major);
    return selector.replace(/^\((\d+(?:\|\d+)+)\)$/, '$1').split('|').includes(major);
  });
}

async function joomlaRelease(source, fetcher) {
  const feed = https(source.url);
  const origin = source.downloadOrigin ? https(source.downloadOrigin).origin : feed.origin;
  const major = String(source.joomla ?? '6');
  if (!/^\d+$/.test(major) || !source.element) throw new Error('A Joomla major and extension element are required.');
  // Treat CDATA as text so tag-shaped examples in changelogs cannot become candidates.
  const xml = (await readReleaseMetadata(feed.href, fetcher))
    .replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, body) =>
      body === undefined ? '' : body.replaceAll('&', '&amp;').replaceAll('<', '&lt;'));
  if (!/^\s*(?:<\?xml\s[^?]*\?>\s*)?<updates(?:\s[^>]*)?>[\s\S]*<\/updates\s*>\s*$/i.test(xml) || /<!DOCTYPE/i.test(xml)) {
    throw new Error('Expected a Joomla updates feed.');
  }
  let best = null;
  for (const [, item] of xml.matchAll(/<update(?:\s[^>]*)?>([\s\S]*?)<\/update\s*>/gi)) {
    const version = field(item, 'version');
    if (!stable.test(version) || compareVersions(version, source.version) <= 0 ||
        field(item, 'element') !== source.element || !targetsJoomla(item, major)) continue;
    if ([...item.matchAll(/<tag\b[^>]*>([^<]*)<\/tag\s*>/gi)].some(([, tag]) => tag.trim().toLowerCase() !== 'stable')) continue;
    const downloads = [...item.matchAll(/<downloadurl\b([^>]*)>([^<]*)<\/downloadurl\s*>/gi)]
      .filter(([, attrs]) => (attribute(attrs, 'type') || 'full') === 'full' && (attribute(attrs, 'format') || 'zip') === 'zip');
    if (!downloads.length) continue;
    if (downloads.length !== 1) throw new Error('Ambiguous Joomla installer URLs.');
    const url = https(downloads[0][2].replaceAll('&amp;', '&').trim());
    if (url.origin !== origin) throw new Error('Unexpected Joomla download origin.');
    if (preview.test(url.pathname)) continue;
    const candidate = { version, url: url.href };
    for (const algorithm of ['sha256', 'sha512']) {
      const hash = field(item, algorithm);
      if (hash === undefined) continue;
      if (!/^[a-f0-9]+$/i.test(hash) || hash.length !== (algorithm === 'sha256' ? 64 : 128)) {
        throw new Error('Invalid Joomla installer ' + algorithm);
      }
      candidate[algorithm] = hash.toLowerCase();
    }
    if (!best || compareVersions(version, best.version) > 0) best = candidate;
    else if (!compareVersions(version, best.version) && (candidate.url !== best.url ||
        candidate.sha256 !== best.sha256 || candidate.sha512 !== best.sha512)) {
      throw new Error('Conflicting Joomla updates for ' + version);
    }
  }
  return best;
}

/** Only nominate a newer stable installer. The fork must verify and test it before promotion. */
export async function discoverRelease(source, { fetcher = fetch, token = process.env.GITHUB_TOKEN } = {}) {
  if (typeof source.version !== 'string' || !stable.test(source.version)) throw new Error('Missing stable current version.');
  if (source.type === 'github') return githubRelease(source, fetcher, token);
  if (source.type === 'joomla') return joomlaRelease(source, fetcher);
  throw new Error('Unknown extension update source.');
}
