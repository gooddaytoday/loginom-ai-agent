import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const classifier = fileURLToPath(new URL('../../git-hooks/pre-push-needs-typecheck.mjs', import.meta.url));
const hook = fileURLToPath(new URL('../../../.husky/pre-push', import.meta.url));

function classify(input) {
  return spawnSync(process.execPath, [classifier], {input, encoding: 'utf8'}).status;
}

test('skips typecheck only for a nonempty list of documentation paths', () => {
  assert.equal(classify('docs/studio-capabilities/index.tsv\nREADME.md\n'), 10);
  assert.equal(classify('docs/map.md\nsrc/example.mjs\n'), 0);
  assert.equal(classify(''), 0);
  assert.equal(classify('\n'), 0);
  assert.equal(classify(' docs/example.mjs\n'), 0);
  assert.equal(classify('README.md \n'), 0);
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'pre-push-'));
  t.after(() => rmSync(cwd, {force: true, recursive: true}));
  const git = (...args) => {
    const result = spawnSync('git', args, {cwd, encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (path, contents, options) => {
    const target = join(cwd, path);
    mkdirSync(dirname(target), {recursive: true});
    writeFileSync(target, contents, options);
  };
  const commit = (...paths) => {
    git('add', '--', ...paths);
    git('commit', '-qm', 'fixture change');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  mkdirSync(join(cwd, 'scripts/git-hooks'), {recursive: true});
  copyFileSync(classifier, join(cwd, 'scripts/git-hooks/pre-push-needs-typecheck.mjs'));
  write('bin/bun', `#!/bin/sh
case "$1" in
  run) cat >scanner-input; echo "$*"; exit "$SCANNER_STATUS" ;;
  -e) echo 'bun version check' ;;
  typecheck) echo "typecheck \${PWD##*/}" ;;
  *) echo "$*" ;;
esac
`, {mode: 0o755});

  const push = (input, {workflow = '', scannerStatus = 0, destination = 'missing.git'} = {}) => {
    const result = spawnSync('sh', [hook, 'origin', destination], {
      cwd, input, encoding: 'utf8', env: {
        ...process.env, PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
        LOGINOM_NODE_WORKFLOW: workflow, SCANNER_STATUS: String(scannerStatus),
      },
    });
    assert.equal(readFileSync(join(cwd, 'scanner-input'), 'utf8'), input);
    return result;
  };
  return {cwd, git, write, commit, push};
}

const update = (head, base, branch = 'test') => `refs/heads/${branch} ${head} refs/heads/${branch} ${base}\n`;

test('pre-push checks all pushed commits and passes original input to the scanner first', (t) => {
  const {git, write, commit, push} = fixture(t);
  write('src.mjs', 'original');
  const base = commit('src.mjs');
  write('docs/index.tsv', 'documentation');
  const docs = commit('docs/index.tsv');
  const input = update(docs, base);
  const skipped = push(input);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /^run secrets push origin\nbun version check\nDocs-only push detected:/);
  assert.doesNotMatch(skipped.stdout, /turbo typecheck/);

  const blocked = push(input, {scannerStatus: 2});
  assert.equal(blocked.status, 2);
  assert.equal(blocked.stdout, 'run secrets push origin\n');

  write('src.mjs', 'intermediate code change');
  commit('src.mjs');
  git('revert', '--no-edit', 'HEAD');
  const restored = git('rev-parse', 'HEAD');
  const checked = push(update(restored, base));
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.stdout, 'run secrets push origin\nbun version check\nturbo typecheck --concurrency=2\n');
});

test('pre-push classifies a real path list larger than the default Git output buffer', (t) => {
  const {cwd, git, write, commit, push} = fixture(t);
  write('README.md', 'base');
  const base = commit('README.md');
  const paths = Array.from({length: 6400}, (_, index) => `docs/${'a'.repeat(165)}-${index}.md`);
  assert.ok(Buffer.byteLength(paths.join('\0')) > 1024 * 1024);
  const imported = spawnSync('git', ['fast-import', '--quiet'], {
    cwd, encoding: 'utf8', input: [
      'blob\nmark :1\ndata 1\nx',
      'commit refs/heads/large-docs\nmark :2\ncommitter Test <test@example.invalid> 1 +0000\ndata 0',
      `from ${base}`,
      ...paths.map((path) => `M 100644 :1 ${path}`),
      '',
      'commit refs/heads/large-mixed\ncommitter Test <test@example.invalid> 1 +0000\ndata 0',
      'from :2\nM 100644 :1 src.mjs',
      '',
    ].join('\n'),
  });
  assert.equal(imported.status, 0, imported.stderr);

  const docs = push(update(git('rev-parse', 'large-docs'), base));
  assert.equal(docs.status, 0, docs.stderr);
  assert.match(docs.stdout, /Docs-only push detected:/);
  const mixed = push(update(git('rev-parse', 'large-mixed'), base));
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.match(mixed.stdout, /turbo typecheck --concurrency=2/);
});

test('new refs use the advertised baseline and every update contributes to the decision', (t) => {
  const {git, write, commit, push} = fixture(t);
  write('src.mjs', 'existing remote code');
  const base = commit('src.mjs');
  const zero = '0'.repeat(base.length);
  write('docs/index.tsv', 'documentation');
  commit('docs/index.tsv');
  write('README.md', 'documentation');
  const docs = commit('README.md');
  const docsRef = update(docs, zero, 'docs');
  assert.match(push(docsRef).stdout, /turbo typecheck --concurrency=2/);

  const destination = './remote.git';
  git('init', '--bare', '-q', destination);
  git(`--git-dir=${destination}`, 'fetch', '-q', '.', `${base}:refs/heads/main`);
  assert.match(push(docsRef, {destination}).stdout, /Docs-only push detected:/);

  // Splitting this path on newlines would produce two apparent documentation paths.
  const codePath = 'draft.md\ndocs/extensionless';
  write(codePath, 'code');
  const code = commit(codePath);
  const checked = push(docsRef + update(code, docs, 'code').trimEnd(), {destination});
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /turbo typecheck --concurrency=2/);

  git('config', 'log.showRoot', 'false');
  git('checkout', '--orphan', 'unrelated');
  git('rm', '-rf', '.');
  write('root.mjs', 'code in the first commit');
  commit('root.mjs');
  write('README.md', 'documentation');
  const unrelated = commit('README.md');
  assert.match(push(update(unrelated, zero, 'unrelated'), {destination}).stdout, /turbo typecheck --concurrency=2/);
});

test('a stale tracking ref cannot hide code missing from the actual push destination', (t) => {
  const {git, write, commit, push} = fixture(t);
  write('README.md', 'existing documentation');
  const base = commit('README.md');
  write('src.mjs', 'code on a branch removed from the push destination');
  const code = commit('src.mjs');
  write('docs/index.tsv', 'new documentation');
  const docs = commit('docs/index.tsv');
  for (const remote of ['fetch.git', 'push.git']) {
    git('init', '--bare', '-q', remote);
    git(`--git-dir=${remote}`, 'fetch', '-q', '.', `${base}:refs/heads/base`, `${code}:refs/heads/main`);
  }
  git('remote', 'add', 'origin', './fetch.git');
  git('remote', 'set-url', '--push', 'origin', './push.git');
  git('fetch', '-q', 'origin');
  const destination = git('remote', 'get-url', '--push', 'origin');
  const input = update(docs, '0'.repeat(base.length));
  assert.match(push(input, {destination}).stdout, /Docs-only push detected:/);

  git('--git-dir=push.git', 'update-ref', '-d', 'refs/heads/main');
  assert.equal(git('rev-parse', 'refs/remotes/origin/main'), code);
  const checked = push(input, {destination});
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /turbo typecheck --concurrency=2/);
});

test('force pushes and unknown ranges typecheck the configured packages', (t) => {
  const {git, write, commit, push} = fixture(t);
  write('README.md', 'documentation');
  const base = commit('README.md');
  write('src.mjs', 'code on the remote branch');
  const old = commit('src.mjs');
  git('checkout', '--detach', base);
  write('docs/index.tsv', 'documentation');
  const head = commit('docs/index.tsv');
  for (const name of ['core', 'opencode', 'loginom-host']) write(`packages/${name}/.fixture`, '');

  const forced = push(update(head, old), {workflow: 'cli'});
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stdout, /\ntypecheck core\ntypecheck opencode\ntypecheck loginom-host\n$/);

  const missing = push(update(head, 'a'.repeat(base.length)));
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stdout, /turbo typecheck --concurrency=2/);

  const empty = push(update(head, head));
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /turbo typecheck --concurrency=2/);
});
