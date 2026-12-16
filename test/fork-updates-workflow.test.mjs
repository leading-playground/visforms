import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const workflow = await readFile(new URL('../.github/workflows/fork-updates.yml', import.meta.url), 'utf8');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('branch previews validate the published engine without write access and only the default branch promotes', () => {
  const [validate, promote] = workflow.split('\n  promote:\n');
  assert.match(validate, /branches: \['\*\*'\]/);
  assert.match(validate, /hashFiles\('fork\/site\/updates.json'\)/);
  assert.match(validate, /PLAYGROUND_FORK_PAGES == 'manual' && github.event_name == 'workflow_dispatch'/);
  assert.match(validate, /PREVIEW: .*github.ref != .*default_branch.*workflow_dispatch/);
  assert.doesNotMatch(validate, /: write|git push|secrets\./);
  assert.match(validate, /fork-engine\.mjs select[^]*steps.select.outputs.sha[^]*fork-packages\.mjs seed[^]*artifact\.mjs compose[^]*snapshots --reuse-prepared[^]*artifact\.mjs verify[^]*node --test test\/fork-site.browser.mjs[^]*upload-artifact/);
  assert.match(promote, /needs.validate.outputs.changed == 'true' &&\s+github.ref == .*default_branch/);
  assert.doesNotMatch(promote, /node |npm |--force|uses: \.\//);
});

async function fixture(t) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'fork-updates-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const cwd = path.join(tmp, 'fork');
  const file = name => path.join(cwd, name);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  await mkdir(file('site/packages'), { recursive: true });
  await mkdir(file('site/deploys'));
  await mkdir(path.join(tmp, 'candidate'));
  git('init', '-q', '-b', 'demo');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  for (const name of ['site/updates.json', 'site/deploys/demo.json']) await writeFile(file(name), '{}\n');
  git('add', 'site');
  git('commit', '-qm', 'base');
  const env = { ...process.env, RUNNER_TEMP: tmp, GITHUB_OUTPUT: path.join(tmp, 'output'),
    GITHUB_STEP_SUMMARY: path.join(tmp, 'summary'), GITHUB_SHA: git('rev-parse', 'HEAD'),
    GITHUB_REF: 'refs/heads/demo', GITHUB_REF_NAME: 'demo', PATH: tmp + path.delimiter + process.env.PATH };
  const run = (name, extra) => {
    const block = workflow.split('      - name: ' + name)[1].split('        run: |\n')[1];
    const script = block.match(/^(?:          [^\n]+\n)+/)[0].replace(/^          /gm, '');
    execFileSync('bash', ['-eo', 'pipefail', '-c', script], { cwd, env: { ...env, ...extra }, stdio: 'pipe' });
  };
  const stage = async () => {
    run('Collect the candidate patch', { PREVIEW: 'false' });
    const patch = await readFile(path.join(tmp, 'updates.patch'));
    await writeFile(path.join(tmp, 'candidate/updates.patch'), patch);
    git('reset', '--hard', env.GITHUB_SHA);
    await mkdir(file('site/packages'), { recursive: true });
    return (digest = hash(patch)) => run('Check the tested patch', { DIGEST: digest });
  };
  return { tmp, file, git, env, run, stage };
}

test('only manual or branch previews validate when no files changed', async t => {
  const { run, env } = await fixture(t);
  for (const PREVIEW of ['false', 'true']) run('Collect the candidate patch', { PREVIEW });
  assert.equal(await readFile(env.GITHUB_OUTPUT, 'utf8'), 'validate=false\nvalidate=true\n');
});

test('verified binary updates promote once and never overwrite newer work', async t => {
  const { tmp, file, git, stage, env, run } = await fixture(t);
  const remote = path.join(tmp, 'origin');
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'HEAD:demo');
  await writeFile(path.join(tmp, 'gh'), '#!/bin/sh\necho "$@" >> "$GITHUB_STEP_SUMMARY"\n', { mode: 0o755 });
  const bytes = Buffer.from([80, 75, 0, 255]);
  const zip = 'site/packages/' + hash(bytes) + '.zip';
  await writeFile(file(zip), bytes);
  await writeFile(file('site/deploys/demo.json'), '{"demo":true}\n');
  await writeFile(file('site/updates.json'), '{"version":"1.1"}\n');
  const apply = await stage();
  assert.throws(() => apply('wrong'));
  apply();
  assert.equal(git('rev-parse', 'HEAD^'), env.GITHUB_SHA);
  assert.deepEqual(execFileSync('git', ['show', 'HEAD:' + zip], { cwd: file('.') }), bytes);
  run('Advance the tested base');
  const promoted = git('rev-parse', 'HEAD');
  assert.equal(git('--git-dir', remote, 'rev-parse', 'demo'), promoted);
  git('commit', '-q', '--allow-empty', '-m', 'stale candidate');
  run('Advance the tested base');
  assert.equal(git('--git-dir', remote, 'rev-parse', 'demo'), promoted);
  const summary = await readFile(env.GITHUB_STEP_SUMMARY, 'utf8');
  assert.equal(summary.match(/workflow run fork-pages.yml --ref demo/g)?.length, 1);
  assert.match(summary, /default branch changed/);
});

test('promotion rejects unrelated files, symlinks, executables, removals and incorrect package hashes', async t => {
  const { file, stage } = await fixture(t);
  const reject = async () => assert.throws(await stage());
  await writeFile(file('site/extra.txt'), 'unexpected');
  await reject();
  await symlink('../updates.json', file('site/packages/' + 'a'.repeat(64) + '.zip'));
  await reject();
  const bytes = Buffer.from('zip');
  await writeFile(file('site/packages/' + hash(bytes) + '.zip'), bytes, { mode: 0o755 });
  await reject();
  await rm(file('site/updates.json'));
  await reject();
  await writeFile(file('site/packages/' + 'b'.repeat(64) + '.zip'), bytes);
  await reject();
});
