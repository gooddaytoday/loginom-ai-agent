import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const input = readFileSync(0, 'utf8');
process.exit((process.argv[2] === '--push' ? docsOnlyPush(input, process.argv[3]) : docsOnly(input, '\n')) ? 10 : 0);

function docsOnly(input, separator) {
  const paths = input.endsWith(separator) ? input.slice(0, -1) : input;
  return paths.split(separator).every((path) => path.startsWith('docs/') || path.endsWith('.md'));
}

function docsOnlyPush(input, destination) {
  if (!input || git(['rev-parse', '--is-shallow-repository']) !== 'false\n') return false;
  const options = ['--name-only', '--no-renames', '--ignore-submodules=none', '-z'];
  let hasChanges = false;
  let baseline;
  for (const line of input.replace(/\n$/, '').split('\n')) {
    const update = /^\S+ ([0-9a-f]{40}|[0-9a-f]{64}) \S+ ([0-9a-f]{40}|[0-9a-f]{64})$/.exec(line);
    if (!update) return false;
    if (/^0+$/.test(update[1])) continue;
    const head = `${update[1]}^{commit}`;
    const base = /^0+$/.test(update[2]) ? undefined : `${update[2]}^{commit}`;
    if (!base) {
      baseline ??= advertisedBaseline(destination);
      if (!baseline) return false;
    }
    const revisions = base ? [`${base}..${head}`] : [head, ...baseline];

    // History catches reverted changes. The tip diff also catches paths lost in a force push.
    const history = git(['log', '--format=', '--no-show-signature', '--full-history', '--diff-merges=first-parent', '--root',
      ...options, ...revisions, '--']);
    const tip = base ? git(['diff', ...options, base, head, '--']) : '';
    for (const paths of [history, tip]) {
      if (paths === undefined || (paths && (!paths.endsWith('\0') || !docsOnly(paths, '\0')))) return false;
      hasChanges ||= Boolean(paths);
    }
  }
  return hasChanges;
}

function advertisedBaseline(destination) {
  // Avoid consulting another remote if Git would reinterpret the actual push URL.
  if (!destination || git(['ls-remote', '--get-url', '--', destination]) !== `${destination}\n`) return;
  const advertised = git(['ls-remote', '--heads', '--', destination], {
    timeout: 5000,
    env: {...process.env, GIT_TERMINAL_PROMPT: '0'},
  });
  if (!advertised) return;
  const heads = advertised.trimEnd().split('\n').map((line) => line.split('\t')[0]);
  if (!heads.every((oid) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid))) return;

  const local = git(['rev-list', '--no-walk', '--ignore-missing', '--stdin'], {
    input: `${heads.join('\n')}\n`,
    env: {...process.env, GIT_NO_LAZY_FETCH: '1'},
    timeout: 5000,
  });
  if (!local) return;
  return local.trimEnd().split('\n').map((oid) => `^${oid}`);
}

function git(args, options) {
  const result = spawnSync('git', args, {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options});
  return !result.error && result.status === 0 ? result.stdout : undefined;
}
