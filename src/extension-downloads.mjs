import { createIcon } from './icons.mjs';
import { t, getLocale } from './i18n.mjs';

// Only the build supplies public URLs. A saved site can still have the previous
// package, and a visitor's deployment may include unrelated, private installers.
export function downloadsForDeployment(entries, configuration) {
  const installed = new Set(configuration.extensions?.map(item => item.sha256).filter(Boolean));
  // Resuming a stock recipe restores just its add-ons. The deployment ID still
  // identifies the public recipe, even though its managed packages are omitted.
  const savedPreset = configuration.sourceDeployId === configuration.deployId
    && !configuration.deploymentRecipe && !configuration.restoredSite && !installed.size
    && Array.isArray(configuration.addonExtensions) && configuration.extensions?.length === configuration.addonExtensions.length;
  return entries.filter(item => item.deploy === configuration.deployId && (savedPreset || installed.has(item.sha256)));
}

function downloadSource(item) {
  const version = item.version && t('label.demoVersion', { version: item.version });
  return [version, new URL(item.url).hostname].filter(Boolean).join(' · ');
}

function publisherLink(doc, item) {
  const link = doc.createElement('a');
  link.href = item.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-label', t('action.downloadExtension', { name: item.name }));
  return link;
}

function downloadRow(doc, item) {
  const row = doc.createElement('li');
  const details = doc.createElement('div');
  const name = doc.createElement('strong');
  name.textContent = item.name;
  const source = doc.createElement('small');
  source.textContent = downloadSource(item);
  details.append(name, source);
  const link = publisherLink(doc, item);
  link.append(createIcon('download-site', doc), 'ZIP');
  row.append(details, link);
  return row;
}

function downloadAction(doc, items, location, dialog) {
  const single = items.length === 1;
  const action = single ? publisherLink(doc, items[0]) : doc.createElement('button');
  action.className = 'extension-download-' + location;
  const label = doc.createElement('span');
  label.textContent = single ? action.getAttribute('aria-label')
    : t(location === 'toolbar' ? 'action.extensionDownloads' : 'title.extensionDownloads');
  action.append(createIcon('download-site', doc), label);
  if (single) {
    action.title = label.textContent + ' · ' + downloadSource(items[0]);
  } else {
    const count = doc.createElement('b');
    count.className = 'extension-download-count';
    count.textContent = String(items.length);
    action.append(count);
    action.type = 'button';
    action.title = t('title.extensionDownloads');
    action.setAttribute('aria-label', action.title + ' (' + items.length + ')');
    action.setAttribute('aria-haspopup', 'dialog');
    action.setAttribute('aria-controls', dialog.id);
    action.addEventListener('click', () => dialog.showModal());
  }
  return action;
}

/** Keep controls available during launch. Neither link starts a site export. */
export function createExtensionDownloads(settings, features, doc = document) {
  if (!settings) return;
  const { placement, extensions } = settings;
  const toolbar = placement !== 'footer' && features.header !== false;
  const footer = placement !== 'toolbar' && features.footer !== false;
  if (!toolbar && !footer) return;
  const dialog = doc.getElementById('extension-downloads-dialog');
  const list = dialog.querySelector('.extension-download-list');
  let previous = [];
  let locale;
  return configuration => {
    const items = downloadsForDeployment(extensions, configuration);
    // Reapplying the same recipe after startup must preserve focus and an open dialog.
    if (locale === getLocale() && items.length === previous.length && items.every((item, i) => item === previous[i])) return;
    previous = items;
    locale = getLocale();
    if (dialog.open) dialog.close();
    doc.querySelectorAll('.extension-download-toolbar, .extension-download-footer').forEach(action => action.remove());
    list.replaceChildren();
    if (!items.length) return;
    if (items.length > 1) list.append(...items.map(item => downloadRow(doc, item)));
    if (toolbar) doc.querySelector('.site-navigation').after(downloadAction(doc, items, 'toolbar', dialog));
    if (footer) doc.getElementById('information-button').before(downloadAction(doc, items, 'footer', dialog));
  };
}
