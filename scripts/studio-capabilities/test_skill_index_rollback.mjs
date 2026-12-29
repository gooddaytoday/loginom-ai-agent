import assert from 'node:assert/strict';
import {chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {rollbackStudioRouting} from './skill-index-rollback.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LINK_RE = /\[[^\]]*\]\(([^)\s]+)\)/g;

function cloneFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'srd-rollback-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  cpSync(
    join(REPO_ROOT, 'packages/loginom-runtime/client/lib/studio-ops'),
    join(dir, 'packages/loginom-runtime/client/lib/studio-ops'),
    {recursive: true},
  );
  cpSync(
    join(REPO_ROOT, 'packages/product/skills/loginom-automation'),
    join(dir, 'packages/product/skills/loginom-automation'),
    {recursive: true},
  );
  return dir;
}

function reachableStudioFiles(skillDir) {
  const visited = new Set();
  const queue = ['SKILL.md'];
  while (queue.length > 0) {
    const rel = queue.pop();
    if (visited.has(rel)) continue;
    visited.add(rel);
    const full = join(skillDir, rel);
    if (!existsSync(full)) continue;
    const text = readFileSync(full, 'utf8');
    const base = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    for (const m of text.matchAll(LINK_RE)) {
      const target = m[1].split('#')[0];
      if (!target.endsWith('.md') || /^https?:/i.test(target)) continue;
      const parts = (base ? `${base}/${target}` : target).split('/');
      const norm = [];
      for (const p of parts) {
        if (!p || p === '.') continue;
        if (p === '..') norm.pop();
        else norm.push(p);
      }
      const next = norm.join('/');
      if (!visited.has(next)) queue.push(next);
    }
  }
  return visited;
}

test('round-trip rollback restores monolithic registry (incl. multi-symbol) and 82 reachable docs', t => {
  const dir = cloneFixture(t);
  const report = rollbackStudioRouting(dir, {with2249: false});
  assert.equal(report.modules, 100);
  assert.equal(report.symbols, 106);
  assert.equal(report.routes, 82);
  assert.ok(report.skillBytes <= 45_000);
  assert.equal(report.requiredSkillCapDelta, 0);

  const opsDir = join(dir, 'packages/loginom-runtime/client/lib/studio-ops');
  const reg = readFileSync(join(opsDir, 'registry.mjs'), 'utf8');
  assert.match(reg, /import \{packageVariableOp, packageVariableUpdateOp, packageVariableDeleteOp\} from '\.\/package-variable\.mjs';/);
  assert.equal(readdirSync(opsDir).some(n => /^registry-.+\.(?:mjs|manifest\.json)$/.test(n)), false);
  assert.equal(existsSync(join(opsDir, 'core-reserved-identities.json')), false);

  const skillDir = join(dir, 'packages/product/skills/loginom-automation');
  const reachable = reachableStudioFiles(skillDir);
  for (const name of readdirSync(join(skillDir, 'references/studio')).filter(n => n.endsWith('.md'))) {
    assert.ok(reachable.has(`references/studio/${name}`), `lost route ${name}`);
  }
});

test('rollback preserves unrelated post-PR1 op and post-PR1 package-properties.md across direct and #2249 overflow modes', t => {
  const dir = cloneFixture(t);
  const opsDir = join(dir, 'packages/loginom-runtime/client/lib/studio-ops');
  const studioDir = join(dir, 'packages/product/skills/loginom-automation/references/studio');

  // Simulate post-PR1 unrelated accepted op in storage.
  const storageReg = readFileSync(join(opsDir, 'registry-storage.mjs'), 'utf8');
  writeFileSync(
    join(opsDir, 'registry-storage.mjs'),
    `import {storageKeepOp} from './storage-keep.mjs';\n${storageReg.replace(']);', '  storageKeepOp,\n]);')}`,
    'utf8',
  );
  // Simulate post-PR1 new reference package-properties.md (#2236) + >1000 B overflow batch.
  writeFileSync(join(studioDir, 'package-properties.md'), '# Package properties\n', 'utf8');
  const extraRows = [];
  for (let i = 0; i < 18; i += 1) {
    const f = `extra-op-${i}.md`;
    writeFileSync(join(studioDir, f), `# Extra ${i}\n`, 'utf8');
    extraRows.push(`| Extra Studio Operation Number ${i} | [Manage extra feature number ${i}](${f}) |`);
  }
  const idxPath = join(studioDir, 'index-packages-modules.md');
  writeFileSync(
    idxPath,
    `${readFileSync(idxPath, 'utf8')}| Package properties | [Edit full package properties](package-properties.md) |\n${extraRows.join('\n')}\n`,
    'utf8',
  );

  const report = rollbackStudioRouting(dir, {with2249: true});
  assert.ok(report.symbols === 107);
  assert.ok(report.splitFiles.length >= 2, `expected overflow split, got ${report.splitFiles}`);
  const reg = readFileSync(join(opsDir, 'registry.mjs'), 'utf8');
  assert.match(reg, /storageKeepOp/);

  const refsDir = join(dir, 'packages/product/skills/loginom-automation/references');
  for (const name of report.splitFiles) {
    assert.ok(Buffer.byteLength(readFileSync(join(refsDir, name))) <= 6_000, `${name} > 6000 B`);
  }
  const reachable = reachableStudioFiles(join(dir, 'packages/product/skills/loginom-automation'));
  assert.ok(reachable.has('references/studio/package-properties.md'));
  for (let i = 0; i < 18; i += 1) {
    assert.ok(reachable.has(`references/studio/extra-op-${i}.md`));
  }
});

test('rollback reports requiredSkillCapDelta instead of dropping routes when SKILL.md overflows 17 000 B', t => {
  const dir = cloneFixture(t);
  const skillPath = join(dir, 'packages/product/skills/loginom-automation/SKILL.md');
  writeFileSync(skillPath, `${readFileSync(skillPath, 'utf8')}\n${'x'.repeat(2000)}\n`, 'utf8');
  const report = rollbackStudioRouting(dir, {with2249: true});
  assert.ok(report.requiredSkillCapDelta > 0);
  assert.equal(report.routes, 82);
});

test('rollback preserves mandatory skill contracts and refuses repeated execution', t => {
  for (const with2249 of [false, true]) {
    const dir = cloneFixture(t);
    rollbackStudioRouting(dir, {with2249});
    const skillText = readFileSync(join(dir, 'packages/product/skills/loginom-automation/SKILL.md'), 'utf8');
    assert.ok(skillText.includes('Base directory for this skill'));
    assert.ok(skillText.includes('The resource list'));
    assert.ok(skillText.includes('literally'));
    assert.ok(skillText.includes('Always use dock_connection_sqlite_manage(list_cards) for SQLite-only inventory, including unfiltered lists. Inspect, link, replace or delete'));
    assert.ok(skillText.includes('Use `UTF8` or `WIN1251` for Cyrillic Deductor Warehouse [Firebird] data'));
    assert.ok(skillText.includes('references/studio/connections-sqlite-manage.md'));
    assert.ok(!skillText.includes('index-connections-db.md'));

    const regPath = join(dir, 'packages/loginom-runtime/client/lib/studio-ops/registry.mjs');
    const regBefore = readFileSync(regPath, 'utf8');
    assert.throws(() => rollbackStudioRouting(dir, {with2249}), /12-domain aggregator|Invalid root registry\.mjs/);
    assert.equal(readFileSync(regPath, 'utf8'), regBefore);
  }
});

test('rollback validates SKILL.md and every domain registry before mutating any file', t => {
  for (const with2249 of [false, true]) {
    // 1. Malformed / already-reverted SKILL.md must not touch registry.mjs or delete domain files.
    const d1 = cloneFixture(t);
    const ops1 = join(d1, 'packages/loginom-runtime/client/lib/studio-ops');
    const reg1Before = readFileSync(join(ops1, 'registry.mjs'), 'utf8');
    const skill1Path = join(d1, 'packages/product/skills/loginom-automation/SKILL.md');
    writeFileSync(skill1Path, readFileSync(skill1Path, 'utf8').replace('| Domain | Index |\n', '| Area | Reference |\n'), 'utf8');
    assert.throws(() => rollbackStudioRouting(d1, {with2249}), /domain table in SKILL\.md/);
    assert.equal(readFileSync(join(ops1, 'registry.mjs'), 'utf8'), reg1Before);
    assert.equal(readdirSync(ops1).filter(n => /^registry-.+\.mjs$/.test(n)).length, 12);

    // 2. Empty / corrupted single domain registry must not touch registry.mjs or delete domain files.
    const d2 = cloneFixture(t);
    const ops2 = join(d2, 'packages/loginom-runtime/client/lib/studio-ops');
    const reg2Before = readFileSync(join(ops2, 'registry.mjs'), 'utf8');
    writeFileSync(join(ops2, 'registry-storage.mjs'), 'export const STORAGE_STUDIO_OPS = Object.freeze([]);\n', 'utf8');
    assert.throws(() => rollbackStudioRouting(d2, {with2249}), /registry-storage\.mjs has no operations/);
    assert.equal(readFileSync(join(ops2, 'registry.mjs'), 'utf8'), reg2Before);
    assert.equal(readdirSync(ops2).filter(n => /^registry-.+\.mjs$/.test(n)).length, 12);

    // 3. Duplicate entry replacing another symbol, comment-only root spread, double comma import, missing index.
    const d3 = cloneFixture(t);
    const ops3 = join(d3, 'packages/loginom-runtime/client/lib/studio-ops');
    const reg3Before = readFileSync(join(ops3, 'registry.mjs'), 'utf8');
    const st3Path = join(ops3, 'registry-storage.mjs');
    const st3Before = readFileSync(st3Path, 'utf8');
    writeFileSync(st3Path, st3Before.replace('storageBrowseOp,', 'storageCopyOp,'), 'utf8');
    assert.throws(() => rollbackStudioRouting(d3, {with2249}), /duplicate entries/);
    assert.equal(readFileSync(join(ops3, 'registry.mjs'), 'utf8'), reg3Before);

    writeFileSync(st3Path, st3Before.replace('{storageBrowseOp}', '{storageBrowseOp, ,}'), 'utf8');
    assert.throws(() => rollbackStudioRouting(d3, {with2249}), /Invalid import line/);
    writeFileSync(st3Path, st3Before, 'utf8');

    writeFileSync(join(ops3, 'registry.mjs'), '// ...STORAGE_STUDIO_OPS\nexport const STUDIO_OPS = Object.freeze([]);\n', 'utf8');
    assert.throws(() => rollbackStudioRouting(d3, {with2249}), /12-domain aggregator|Invalid root registry\.mjs/);
    writeFileSync(join(ops3, 'registry.mjs'), reg3Before.replace('...STORAGE_STUDIO_OPS,', '...STORAGE_STUDIO_OPS,,'), 'utf8');
    assert.throws(() => rollbackStudioRouting(d3, {with2249}), /12-domain aggregator/);
    writeFileSync(join(ops3, 'registry.mjs'), `${reg3Before}\nimport './registry-storage.mjs';\n`, 'utf8');
    assert.throws(() => rollbackStudioRouting(d3, {with2249}), /suffix differs from the canonical helper block/);
    writeFileSync(join(ops3, 'registry.mjs'), reg3Before, 'utf8');

    rmSync(join(d3, 'packages/product/skills/loginom-automation/references/studio/index-storage.md'));
    assert.throws(() => rollbackStudioRouting(d3, {with2249}), /Missing domain index files/);
    assert.equal(readFileSync(join(ops3, 'registry.mjs'), 'utf8'), reg3Before);
  }
});

test('rollback rejects any non-canonical registry.mjs suffix and unexpected domain files without mutating disk', t => {
  const suffixes = [
    "export const extra = () => import('./registry-extra.v2.mjs');\n",
    "import './registry-stor\\u0061ge.mjs';\n",
    "import './registry-stor%61ge.mjs';\n",
    "import './registry-storage.mjs ';\n",
    "import './sub/../registry-storage.mjs?v=1';\n",
    "export const load = name => import(`./registry-${name}.mjs`);\n",
    "import './core-reserved-identities.json';\n",
    "const re = /'/g;\nimport './registry-storage.mjs';\n",
    "if (typeof globalThis === 'object') /'/g;\nimport './registry-storage.mjs';\n",
    "export const ratio = cfg => cfg.default / 2; import './registry-storage.mjs';\n",
    "const dir = '.';\nexport const load = () => import(`${dir}/registry-storage.mjs`);\n",
    "const base = new URL('./fixtures/', import.meta.url);\nexport const load = () => import(new URL('../registry-storage.mjs', base));\n",
    "export const customHelper = 1;\n",
  ];
  for (const suffix of suffixes) {
    const dir = cloneFixture(t);
    const opsDir = join(dir, 'packages/loginom-runtime/client/lib/studio-ops');
    const regPath = join(opsDir, 'registry.mjs');
    const regBefore = readFileSync(regPath, 'utf8');
    writeFileSync(regPath, `${regBefore}\n${suffix}`, 'utf8');
    assert.throws(() => rollbackStudioRouting(dir, {with2249: false}), /suffix differs from the canonical helper block/);
    assert.equal(readFileSync(regPath, 'utf8'), `${regBefore}\n${suffix}`);
    assert.equal(readdirSync(opsDir).filter(n => /^registry-.+\.mjs$/.test(n)).length, 12);
  }

  // Unexpected on-disk variants (extra, case-changed, empty stem) must abort in Phase 1 and survive untouched.
  for (const extraName of ['registry-extra.v2.mjs', 'registry-storage.manifest.JSON', 'registry-.mjs', 'Core-Reserved-Identities.json']) {
    const dirUnexpected = cloneFixture(t);
    const opsUnexpected = join(dirUnexpected, 'packages/loginom-runtime/client/lib/studio-ops');
    const regUnexpectedPath = join(opsUnexpected, 'registry.mjs');
    const regUnexpectedBefore = readFileSync(regUnexpectedPath, 'utf8');
    const extraPath = join(opsUnexpected, extraName);
    writeFileSync(extraPath, 'export const EXTRA = [];\n', 'utf8');
    assert.throws(() => rollbackStudioRouting(dirUnexpected, {with2249: false}), /Unexpected domain registry files/);
    assert.equal(existsSync(extraPath), true);
    assert.equal(readFileSync(regUnexpectedPath, 'utf8'), regUnexpectedBefore);
  }

  // Positive case: canonical helper block + domain modules + index-*.md + SKILL.md with CRLF succeeds
  // and reports the dependent split-layout checks that require matching reverts.
  const dirOk = cloneFixture(t);
  const opsOk = join(dirOk, 'packages/loginom-runtime/client/lib/studio-ops');
  const skillOk = join(dirOk, 'packages/product/skills/loginom-automation');
  const studioOk = join(skillOk, 'references/studio');
  const regOkPath = join(opsOk, 'registry.mjs');
  writeFileSync(regOkPath, `${readFileSync(regOkPath, 'utf8').replaceAll('\n', '\r\n')}\r\n\r\n`, 'utf8');
  for (const name of readdirSync(opsOk).filter(n => /^registry-.+\.mjs$/.test(n))) {
    const p = join(opsOk, name);
    writeFileSync(p, readFileSync(p, 'utf8').replaceAll('\n', '\r\n'), 'utf8');
  }
  for (const name of readdirSync(studioOk).filter(n => /^index-.+\.md$/.test(n))) {
    const p = join(studioOk, name);
    writeFileSync(p, readFileSync(p, 'utf8').replaceAll('\n', '\r\n'), 'utf8');
  }
  const skillOkPath = join(skillOk, 'SKILL.md');
  writeFileSync(skillOkPath, readFileSync(skillOkPath, 'utf8').replaceAll('\n', '\r\n'), 'utf8');
  const report = rollbackStudioRouting(dirOk, {with2249: false});
  assert.equal(report.symbols, 106);
  assert.deepEqual(report.followUpRevert, [
    'packages/loginom-runtime/client/test/studio-ops-contracts.test.mjs',
    'packages/product/test/skill-budget.test.ts',
    '.github/workflows/test.yml',
    'scripts/studio-capabilities/merge-gate.py',
  ]);
  assert.equal(readdirSync(opsOk).some(n => /^registry-.+\.(?:mjs|manifest\.json)$/.test(n)), false);
  assert.equal(existsSync(join(opsOk, 'core-reserved-identities.json')), false);
});

test('rollback rejects trailing code in domain registry and preserves tree when destination is a directory', t => {
  for (const with2249 of [false, true]) {
    const dir = cloneFixture(t);
    const opsDir = join(dir, 'packages/loginom-runtime/client/lib/studio-ops');
    const stPath = join(opsDir, 'registry-storage.mjs');
    const regPath = join(opsDir, 'registry.mjs');
    const regBefore = readFileSync(regPath, 'utf8');
    writeFileSync(stPath, `${readFileSync(stPath, 'utf8')}\nexport const customHelper = 42;\n`, 'utf8');
    assert.throws(() => rollbackStudioRouting(dir, {with2249}), /unexpected trailing code/);
    assert.equal(readFileSync(regPath, 'utf8'), regBefore);
    assert.equal(readdirSync(opsDir).filter(n => /^registry-.+\.mjs$/.test(n)).length, 12);
  }

  // Directory obstructing references/studio-operations.md must fail before any write/delete and allow retry.
  const dirEisdir = cloneFixture(t);
  const opsE = join(dirEisdir, 'packages/loginom-runtime/client/lib/studio-ops');
  const skillE = join(dirEisdir, 'packages/product/skills/loginom-automation');
  const regEBefore = readFileSync(join(opsE, 'registry.mjs'), 'utf8');
  const skillEBefore = readFileSync(join(skillE, 'SKILL.md'), 'utf8');
  const blocker = join(skillE, 'references/studio-operations.md');
  mkdirSync(blocker, {recursive: true});
  assert.throws(() => rollbackStudioRouting(dirEisdir, {with2249: true}), /Cannot overwrite non-regular file/);
  assert.equal(readFileSync(join(opsE, 'registry.mjs'), 'utf8'), regEBefore);
  assert.equal(readFileSync(join(skillE, 'SKILL.md'), 'utf8'), skillEBefore);
  assert.equal(readdirSync(opsE).filter(n => /^registry-.+\.mjs$/.test(n)).length, 12);
  rmSync(blocker, {recursive: true, force: true});
  const retryReport = rollbackStudioRouting(dirEisdir, {with2249: true});
  assert.equal(retryReport.symbols, 106);

  // Symlink replacing a domain file slated for deletion must be rejected in Phase 1 before any mutation.
  const dirSym = cloneFixture(t);
  const opsS = join(dirSym, 'packages/loginom-runtime/client/lib/studio-ops');
  const targetCopy = join(dirSym, 'storage-target.mjs');
  const stSymPath = join(opsS, 'registry-storage.mjs');
  writeFileSync(targetCopy, readFileSync(stSymPath));
  rmSync(stSymPath);
  symlinkSync(targetCopy, stSymPath);
  const regSBefore = readFileSync(join(opsS, 'registry.mjs'), 'utf8');
  assert.throws(() => rollbackStudioRouting(dirSym, {with2249: false}), /Cannot overwrite non-regular file/);
  assert.equal(readFileSync(join(opsS, 'registry.mjs'), 'utf8'), regSBefore);

  // Read-only registry.mjs failing in Phase 2 must still restore SKILL.md and delete newly written studio-operations.md.
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    const dirRo = cloneFixture(t);
    const opsR = join(dirRo, 'packages/loginom-runtime/client/lib/studio-ops');
    const skillR = join(dirRo, 'packages/product/skills/loginom-automation');
    const regRPath = join(opsR, 'registry.mjs');
    const skillRBefore = readFileSync(join(skillR, 'SKILL.md'), 'utf8');
    chmodSync(regRPath, 0o444);
    try {
      assert.throws(() => rollbackStudioRouting(dirRo, {with2249: true}), /EACCES|EPERM/);
      assert.equal(readFileSync(join(skillR, 'SKILL.md'), 'utf8'), skillRBefore);
      assert.equal(existsSync(join(skillR, 'references/studio-operations.md')), false);
      assert.equal(readdirSync(opsR).filter(n => /^registry-.+\.mjs$/.test(n)).length, 12);
    } finally {
      chmodSync(regRPath, 0o644);
    }
  }

  // Symlinked references/studio directory must be rejected in Phase 1 in both modes without deleting target indexes.
  for (const with2249 of [false, true]) {
    const dirDirSym = cloneFixture(t);
    const studioPath = join(dirDirSym, 'packages/product/skills/loginom-automation/references/studio');
    const realTarget = join(dirDirSym, 'external-studio');
    cpSync(studioPath, realTarget, {recursive: true});
    rmSync(studioPath, {recursive: true, force: true});
    symlinkSync(realTarget, studioPath);
    assert.throws(() => rollbackStudioRouting(dirDirSym, {with2249}), /non-directory or symlink/);
    assert.equal(readdirSync(realTarget).filter(n => /^index-.+\.md$/.test(n)).length, 12);
  }
});
