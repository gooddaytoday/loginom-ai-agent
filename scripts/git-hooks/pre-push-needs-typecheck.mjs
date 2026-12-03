import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const input = readFileSync(0, 'utf8');
process.exit((process.argv[2] === '--push' ? docsOnlyPush(input, process.argv[3]) : docsOnly(input, '\n')) ? 10 : 0);

function docsOnly(input, separator) {
  const paths = input.endsWith(separator) ? input.slice(0, -1) : input;
  return paths.split(separator).every((path) => path.startsWith('docs/') || path.endsWith('.md'));
}

function docsOnlyPush(input, remote) {
  if (!input || git(['rev-parse', '--is-shallow-repository']) !== 'false\n') return false;
  const options = ['--name-only', '--no-renames', '--ignore-submodules=none', '-z'];
  let hasChanges = false;
  for (const line of input.replace(/\n$/, '').split('\n')) {
    const update = /^\S+ ([0-9a-f]{40}|[0-9a-f]{64}) \S+ ([0-9a-f]{40}|[0-9a-f]{64})$/.exec(line);
    if (!update) return false;
    if (/^0+$/.test(update[1])) continue;
    const head = `${update[1]}^{commit}`;
    const base = /^0+$/.test(update[2]) ? undefined : `${update[2]}^{commit}`;
    const revisions = base ? [`${base}..${head}`] : newRefRevisions(head, remote);
    if (!revisions) return false;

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

function newRefRevisions(head, remote) {
  if (!remote || !/^[\w.-]+$/.test(remote)) return;
  const known = git(['for-each-ref', '--format=%(objectname)', `refs/remotes/${remote}/`]);
  if (!known) return;
  return [head, ...known.trimEnd().split('\n').map((oid) => `^${oid}^{commit}`)];
}

function git(args) {
  const result = spawnSync('git', args, {encoding: 'utf8'});
  return result.status === 0 ? result.stdout : undefined;
}
