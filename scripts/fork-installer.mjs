import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const invalid = () => { throw new Error('Invalid or ambiguous Joomla installer manifest.'); };
const metadata = new Set(['name', 'version', 'packagename', 'element']);

function attributeType(input) {
  const attribute = /\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  const seen = new Map();
  let offset = 0;
  while (offset < input.length) {
    const match = attribute.exec(input);
    if (!match || seen.has(match[1])) invalid();
    seen.set(match[1], match[2] ?? match[3]);
    offset = attribute.lastIndex;
  }
  return seen.get('type');
}

// Read only plain, direct metadata. Nested extension versions and commented
// examples must not qualify a new installer for an automatic update.
function manifest(xml) {
  // Visforms declares the extension root. Accept only the bare declaration,
  // never an external identifier, an internal subset or an entity definition.
  xml = xml.replace(/^<\?xml\s[^?<>]*\?>/, '').replace(/^\s*<!DOCTYPE\s+extension\s*>/, '');
  const tags = /<!--[^]*?-->|<!\[CDATA\[([^]*?)\]\]>|<(\/)?([\w:.-]+)((?:[^<>"']|"[^"]*"|'[^']*')*)>|[^<]+/y;
  const stack = [];
  const values = {};
  const feeds = [];
  let offset = 0;
  while (offset < xml.length) {
    const match = tags.exec(xml);
    if (!match) invalid();
    offset = tags.lastIndex;
    const [token, cdata, close, name, attributes] = match;
    if (token.startsWith('<!--')) continue;
    if (!name) {
      if (stack.length) stack.at(-1).text += cdata ?? token.replaceAll('&amp;', '&');
      else if (token.trim()) invalid();
      continue;
    }
    if (close) {
      const field = stack.pop();
      if (!field || field.name !== name || attributes.trim()) invalid();
      const value = field.text.trim();
      if (stack.length === 1 && metadata.has(name)) {
        if (Object.hasOwn(values, name) || field.nested || !value) invalid();
        values[name] = value;
      }
      if (stack.length === 2 && stack[1].name === 'updateservers' && name === 'server'
          && field.type === 'extension' && !field.nested) feeds.push(value);
      continue;
    }
    const empty = attributes.endsWith('/');
    const type = attributeType((empty ? attributes.slice(0, -1) : attributes).trimEnd());
    if (!stack.length) {
      if (values.type || name !== 'extension' || !['component', 'package'].includes(type)) invalid();
      values.type = type;
    } else stack.at(-1).nested = true;
    if (!empty) stack.push({ name, type, text: '' });
    else if (stack.length === 1 && metadata.has(name)) invalid();
  }
  if (stack.length || !values.type || !/^\d{1,9}(?:\.\d{1,9}){1,3}$/.test(values.version)) invalid();
  return { ...values, feeds };
}

function readInstaller(bytes, expected) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 100 * 1024 * 1024
      || Buffer.from(bytes.subarray(0, 4)).toString('hex') !== '504b0304') invalid();
  const dir = mkdtempSync(path.join(tmpdir(), 'joomla-installer-'));
  try {
    // Only list the ZIP and stream the root XML to stdout. Never unpack
    // vendor-controlled paths or execute any part of the candidate.
    const archive = path.join(dir, 'candidate.zip');
    writeFileSync(archive, bytes);
    const unzip = (...args) => utf8.decode(execFileSync('unzip', args, {
      timeout: 10_000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    }));
    const files = unzip('-Z1', archive).trimEnd().split('\n');
    const roots = files.filter(name => !name.includes('/') && /\.xml$/i.test(name));
    if (roots.length !== 1 || !/^\w[\w.-]*\.xml$/i.test(roots[0])) invalid();
    const data = manifest(unzip('-p', archive, roots[0]));
    const base = roots[0].slice(0, -4).toLowerCase();
    const element = data.type === 'package' ? 'pkg_' + data.packagename : 'com_' + base.replace(/^com_/, '');
    if ((data.type === 'package' && (!data.packagename || base !== element.toLowerCase()))
        || !/^(pkg|com)_[a-z0-9_-]+$/i.test(element)
        || (data.element && data.element !== element)
        || (data.type === 'component' && /^com_\w+$/i.test(data.name) && data.name.toLowerCase() !== element)
        || (expected && expected !== 'auto' && element !== expected)) invalid();
    return { ...data, element };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function installerVersion(bytes, element) {
  return readInstaller(bytes, element).version;
}

/** Read the update location from an already verified package. */
export function installerFeed(bytes, element) {
  const { feeds, element: identity } = readInstaller(bytes, element);
  if (feeds.length !== 1) throw new Error('Expected one Joomla extension update server.');
  const url = new URL(feeds[0]);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) invalid();
  return { url: url.href, element: identity };
}
