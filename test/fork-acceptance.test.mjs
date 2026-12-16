import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { forkViewReady, readForkAcceptance } from './fork-acceptance.mjs';

test('fork acceptance is optional and rejects malformed or empty expectations', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'fork-acceptance-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'acceptance.json');
  assert.equal(await readForkAcceptance(directory), undefined);
  for (const value of ['{', '{}', 'null', '{"admin":42,"site":"Title"}', '{"admin":"Events","site":" "}']) {
    await writeFile(file, value);
    await assert.rejects(readForkAcceptance(directory));
  }
  const expected = { admin: 'Events', site: 'Photo walk' };
  await writeFile(file, JSON.stringify(expected));
  assert.deepEqual(await readForkAcceptance(directory), expected);
});

test('navigation waits for the actual Joomla document, not the toolbar state or an old reset frame', () => {
  const base = 'http://localhost/fork-smoke/__site/session/runtime/';
  const initialPath = '/administrator/index.php?option=com_events&view=events';
  const preview = { URL: new URL(initialPath.slice(1), base).href, readyState: 'complete', body: { innerText: 'Annual  EVENTS (2)' } };
  const frame = { contentDocument: preview };
  const shell = { getElementById: id => ({
    'site-frame': frame, 'error-view': { hidden: true }, 'initial-path': { value: initialPath },
    'nav-admin': { getAttribute: () => 'true' }, 'nav-site': { getAttribute: () => 'true' },
  })[id] };
  const admin = { view: 'admin', marker: 'events (2)' };
  assert.equal(forkViewReady(admin, shell), true);
  assert.equal(forkViewReady({ ...admin, marker: 'Events.*' }, shell), false);
  assert.equal(forkViewReady({ ...admin, previousFrame: frame }, shell), false);
  assert.equal(forkViewReady({ ...admin, previousFrame: {} }, shell), true);
  assert.equal(forkViewReady({ ...admin, initialPath: initialPath.replace('com_events', 'com_other') }, shell), false);
  const site = { view: 'site', marker: 'events (2)' };
  assert.equal(forkViewReady(site, shell), false);
  preview.URL = base + 'calendar';
  assert.equal(forkViewReady(site, shell), true);
  assert.equal(forkViewReady(admin, shell), false);
  preview.URL = 'about:blank';
  assert.equal(forkViewReady(site, shell), false);
});
