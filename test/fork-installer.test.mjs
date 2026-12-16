import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installerFeed, installerVersion } from '../scripts/fork-installer.mjs';

function zip(files) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'installer-test-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(cwd, name), text);
    return execFileSync('zip', ['-q', '-', ...Object.keys(files)], { cwd });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const component = `<?xml version="1.0"?>
  <extension type="component" method="upgrade">
    <name>HikaShop</name>
    <!-- <version>9.9.9</version> -->
    <version>6.8.5</version>
    <files><filename>install.php</filename></files>
  </extension>`;
const pkg = `<extension type='package'>
    <packagename>jevents</packagename>
    <version>3.7.3</version>
    <updateservers>
      <server type="collection">https://example.org/list.xml</server>
      <server type="extension" priority="1">https://example.org/latest?a=1&amp;b=2</server>
    </updateservers>
  </extension>`;

test('reads stable versions and a verified installer’s single extension update server', () => {
  const bytes = zip({ 'pkg_jevents.xml': pkg, 'install.php': 'ignored' });
  assert.equal(installerVersion(bytes, 'pkg_jevents'), '3.7.3');
  assert.deepEqual(installerFeed(bytes), { url: 'https://example.org/latest?a=1&b=2', element: 'pkg_jevents' });
  assert.equal(installerVersion(zip({ 'hikashop.xml': component }), 'com_hikashop'), '6.8.5');
  assert.equal(installerVersion(zip({ 'com_hikashop.xml': component }), 'com_hikashop'), '6.8.5');
  assert.throws(() => installerVersion(bytes, 'pkg_other'));
  assert.throws(() => installerVersion(zip({ 'pkg_other.xml': pkg }), 'pkg_other'));
  assert.throws(() => installerFeed(zip({ 'hikashop.xml': component })), /one Joomla/);
});

test('rejects HTML, corrupt or ambiguous ZIPs, invalid XML and nonstable versions', () => {
  const read = xml => installerVersion(zip({ 'hikashop.xml': xml }), 'com_hikashop');
  for (const bytes of [Buffer.from('<html>'), Buffer.from('PK\x03\x04bad'),
    zip({ 'readme.txt': component }), zip({ 'a.xml': component, 'b.xml': component })]) {
    assert.throws(() => installerVersion(bytes, 'com_hikashop'));
  }
  for (const xml of ['<html>not a package</html>', '<!DOCTYPE extension>' + component,
    component.replace('HikaShop', 'com_other'), component.replace('method=', 'type='),
    component.replace('type="component"', 'title=" type=\'component\'"'),
    component.replace('6.8.5', '6.8.6-rc1'), component.replace('6.8.5', '6.8.5</version><version>8.1'),
    component.replace('6.8.5</version>', '6.8.5</broken>'), component.replace('<version>6.8.5</version>', ''),
    component.replace('6.8.5', '0'.repeat(1024 * 1024))]) assert.throws(() => read(xml));
});

test('requires a single uncredentialed HTTPS extension feed', () => {
  for (const xml of [pkg.replace('https://example.org/latest', 'http://example.org/latest'),
    pkg.replace('https://example.org/latest', 'https://user@example.org/latest'),
    pkg.replace('collection', 'extension')]) {
    assert.throws(() => installerFeed(zip({ 'pkg_jevents.xml': xml })));
  }
});

test('Visforms accepts a bare extension declaration only once in the XML prolog', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE extension>
<extension version="6.0.0" type="package" method="upgrade">
  <name>pkg_vfbase</name>
  <packagename>vfbase</packagename>
  <version>6.2.4</version>
  <updateservers>
    <server type="extension" priority="1" name="vfbase">https://vi-solutions.de/updates/visforms/extension_vfbase.xml</server>
  </updateservers>
</extension>`;
  const archive = text => zip({ 'pkg_vfbase.xml': text });
  assert.equal(installerVersion(archive(xml), 'pkg_vfbase'), '6.2.4');
  assert.deepEqual(installerFeed(archive(xml)), {
    element: 'pkg_vfbase', url: 'https://vi-solutions.de/updates/visforms/extension_vfbase.xml',
  });
  for (const other of ['<!DOCTYPE html>', '<!DOCTYPE extension><!DOCTYPE extension>',
    '<!DOCTYPE extension SYSTEM "https://example.org/other.dtd">', '<!DOCTYPE extension [<!ENTITY data "text">]>']) {
    assert.throws(() => installerFeed(archive(xml.replace('<!DOCTYPE extension>', other))), /Invalid or ambiguous/);
  }
});
