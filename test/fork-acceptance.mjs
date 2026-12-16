import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export async function readForkAcceptance(siteDirectory) {
  let source;
  try { source = await readFile(path.join(siteDirectory, 'acceptance.json'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const config = JSON.parse(source);
  assert.deepEqual(Object.keys(config ?? {}).sort(), ['admin', 'site'], 'Expected admin and site in acceptance.json.');
  for (const view of ['admin', 'site']) {
    assert.ok(typeof config[view] === 'string' && config[view].trim(), `Expected visible ${view} text in acceptance.json.`);
  }
  return config;
}

// Self-contained so Playwright can evaluate the predicate in the shell. The iframe
// src attribute stays on its initial URL during native Joomla navigation.
export function forkViewReady({ view, marker, previousFrame, initialPath }, shell = document) {
  if (!shell.getElementById('error-view').hidden) return true; // report the actual launch failure
  const frame = shell.getElementById('site-frame');
  const preview = frame?.contentDocument;
  if (!frame || frame === previousFrame || preview?.readyState !== 'complete' || !preview.body ||
    shell.getElementById(`nav-${view}`).getAttribute('aria-pressed') !== 'true') return false;
  const actual = new URL(preview.URL);
  const route = actual.pathname.match(/\/__site\/[^/]+\/[^/]+\/(.*)$/);
  if (!route || /^administrator(?:\/|$)/.test(route[1]) !== (view === 'admin')) return false;
  if (view === 'admin') {
    const expected = new URL(initialPath ?? shell.getElementById('initial-path').value, actual);
    const component = expected.searchParams.get('option');
    if (!component || actual.searchParams.get('option') !== component) return false;
  }
  const normalize = text => text.trim().replace(/\s+/g, ' ').toLowerCase();
  return normalize(preview.body.innerText).includes(normalize(marker));
}
