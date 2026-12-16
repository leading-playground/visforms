import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { createStaticServer } from './server.mjs';
import { forkViewReady, readForkAcceptance } from './fork-acceptance.mjs';

const directory = path.resolve(process.env.PLAYGROUND_DIST || 'dist');

async function openFork(t) {
  const server = await createStaticServer({ directory, prefix: '/fork-smoke/' });
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.PLAYGROUND_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en' });
  return { page, url: server.url };
}

test('the composed site opens its default deployment selector and protected credits', { timeout: 90_000 }, async t => {
  const [manifest, catalog] = await Promise.all(['assets/manifest.json', 'deploys/catalog.json'].map(
    file => readFile(path.join(directory, file), 'utf8').then(JSON.parse)));
  const { page, url } = await openFork(t);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url + '?start=0');
  await page.waitForFunction(() => document.querySelector('#activity-log')?.textContent.includes('Ready to launch')
    || document.querySelector('#error-view')?.hidden === false, undefined, { timeout: 60_000 });
  assert.equal(await page.locator('#error-view').isVisible(), false, await page.locator('#error-message').textContent());
  // Choose the starting recipe first. It may select a different compatible Joomla major.
  const hostMajor = manifest.defaults.joomlaVersion.split('.')[0];
  const expected = catalog.defaultsByJoomla?.[hostMajor] ?? catalog.default;
  assert.equal(await page.locator('#deploy').inputValue(), expected);
  const selected = catalog.deploys.find(item => item.id === expected);
  assert.ok(selected);
  assert.equal(await page.locator('#deploy option:checked').textContent(), selected.title);
  const publicProfile = await page.locator('#playground-site').allTextContents();
  const { features = {}, defaults = {} } = publicProfile.length ? JSON.parse(publicProfile[0]) : {};
  const toolbarReset = defaults.toolbarReset && features.header !== false && features.navigation !== false && features.lifecycle !== false;
  assert.equal(await page.locator('#nav-admin + #reset-button').count(), toolbarReset ? 1 : 0);
  assert.equal(await page.locator('#reset-button').count(), 1);
  if (features.phpVersion === false) assert.equal(await page.locator('#php-version').inputValue(), manifest.defaults.phpVersion);
  assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), manifest.deployment.canonicalUrl);
  const about = page.locator(features.footer === false ? '#site-credits' : '#information-button');
  if (features.footer !== false && await page.locator('body.embedded').count()) {
    const restore = page.locator('#focus-restore-bottom');
    assert.ok(await restore.isVisible(), 'A visitor must be able to restore the footer from focus mode.');
    await restore.press('Enter');
  }
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(resolved => document.documentElement.dataset.theme === resolved, colorScheme);
    if (features.footer !== false) assert.ok(await page.locator('#site-footer [data-i18n="footer.affiliation"]').isVisible());
    await about.click();
    if (features.footer === false) assert.ok(await page.locator('#information-dialog [data-i18n="footer.affiliation"]').isVisible());
    for (const project of ['joomengine/playground', 'joomla/joomla-cms']) {
      const credit = page.locator(`#information-dialog .credits-list a[href="https://github.com/${project}"]`);
      assert.ok(await credit.isVisible(), `${project} credit must be visible in ${colorScheme} mode.`);
    }
    await page.locator('#information-dialog [data-close-dialog]').click();
  }
  assert.deepEqual(errors, []);
});

const acceptance = await readForkAcceptance(process.env.PLAYGROUND_SITE_DIR || 'site');

test('the demo opens its component, renders the public site and resets to a fresh administrator',
  { skip: !acceptance, timeout: 600_000 }, async t => {
    const { page, url } = await openFork(t);
    await page.goto(url);
    async function checkView(view, previousFrame, initialPath) {
      t.diagnostic(`Checking ${view}${previousFrame ? ' after Reset' : ''} for ${JSON.stringify(acceptance[view])}`);
      await page.waitForFunction(forkViewReady, { view, previousFrame, initialPath, marker: acceptance[view] },
        { polling: 250, timeout: view === 'admin' ? 240_000 : 60_000 });
      assert.equal(await page.locator('#error-view').isVisible(), false, await page.locator('#error-message').textContent());
      await page.frameLocator('#site-frame').locator('body').waitFor({ state: 'visible' });
    }
    await checkView('admin');
    const initialPath = await page.locator('#initial-path').inputValue();
    const key = await page.locator('#storage-key').inputValue();
    await page.locator('#nav-site').click();
    await checkView('site');
    const previousFrame = await page.locator('#site-frame').elementHandle();
    await page.locator('#nav-admin + #reset-button').click();
    const dialog = page.locator('dialog[data-live-replacement][open]');
    await dialog.locator('[data-replace-choice="continue"]').click();
    await dialog.waitFor({ state: 'detached' });
    await checkView('admin', previousFrame, initialPath);
    await previousFrame.dispose();
    assert.notEqual(await page.locator('#storage-key').inputValue(), key, 'Reset must create a fresh site.');
  });
