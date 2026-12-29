#!/usr/bin/env node
// Roll back the 12-domain SKILL.md and studio-ops registry split.
// Post-rollback follow-up: revert the dependent split-layout checks listed in report.followUpRevert.
import {existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const FOLLOW_UP_REVERT = [
  'packages/loginom-runtime/client/test/studio-ops-contracts.test.mjs',
  'packages/product/test/skill-budget.test.ts',
  '.github/workflows/test.yml',
  'scripts/studio-capabilities/merge-gate.py',
];

function ensureRealDirectory(dirPath) {
  const stat = lstatSync(dirPath);
  if (!stat.isDirectory()) {
    throw new Error(`Cannot use non-directory or symlink at ${dirPath}`);
  }
}

function ensureRegularOrMissing(filePath) {
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
  if (!stat.isFile()) {
    throw new Error(`Cannot overwrite non-regular file at ${filePath}`);
  }
  return true;
}

const DOMAIN_FILES = [
  ['registry-storage.mjs', 'STORAGE_STUDIO_OPS'],
  ['registry-packages-modules.mjs', 'PACKAGES_MODULES_STUDIO_OPS'],
  ['registry-scenario.mjs', 'SCENARIO_STUDIO_OPS'],
  ['registry-preview.mjs', 'PREVIEW_STUDIO_OPS'],
  ['registry-visualizers-table-cube.mjs', 'VISUALIZERS_TABLE_CUBE_STUDIO_OPS'],
  ['registry-visualizers-charts-ml.mjs', 'VISUALIZERS_CHARTS_ML_STUDIO_OPS'],
  ['registry-variables.mjs', 'VARIABLES_STUDIO_OPS'],
  ['registry-connections-db.mjs', 'CONNECTIONS_DB_STUDIO_OPS'],
  ['registry-connections-services.mjs', 'CONNECTIONS_SERVICES_STUDIO_OPS'],
  ['registry-scheduler.mjs', 'SCHEDULER_STUDIO_OPS'],
  ['registry-collaboration.mjs', 'COLLABORATION_STUDIO_OPS'],
  ['registry-admin-workspace.mjs', 'ADMIN_WORKSPACE_STUDIO_OPS'],
];

const LINK_RE = /\[[^\]]*\]\(([^)\s]+)\)/g;

export function rollbackStudioRouting(repoRoot, options = {}) {
  const with2249 = Boolean(options.with2249);
  const maxSkillBytes = with2249 ? 17_000 : 45_000;
  const maxRefBytes = 6_000;
  const opsDir = join(repoRoot, 'packages/loginom-runtime/client/lib/studio-ops');
  const skillDir = join(repoRoot, 'packages/product/skills/loginom-automation');
  const studioDir = join(skillDir, 'references/studio');

  // --- Phase 1: Validate ALL directories, source types, and inputs strictly in memory before touching disk. ---
  const refsDirPath = join(skillDir, 'references');
  ensureRealDirectory(opsDir);
  ensureRealDirectory(skillDir);
  ensureRealDirectory(refsDirPath);
  ensureRealDirectory(studioDir);

  const rootPath = join(opsDir, 'registry.mjs');
  if (!ensureRegularOrMissing(rootPath)) {
    throw new Error('Missing root registry.mjs');
  }
  const rootSrc = readFileSync(rootPath, 'utf8').replaceAll('\r\n', '\n');
  const freezeMarker = 'export const STUDIO_OPS = Object.freeze([';
  const freezeIdx = rootSrc.indexOf(freezeMarker);
  const suffixIdx = freezeIdx >= 0 ? rootSrc.indexOf(']);', freezeIdx + freezeMarker.length) : -1;
  if (freezeIdx < 0 || suffixIdx < 0) {
    throw new Error('Cannot parse root registry.mjs aggregator');
  }
  const expectedExports = new Map(DOMAIN_FILES.map(([fileName, exp]) => [exp, `./${fileName}`]));
  const rootImports = new Map();
  for (const line of rootSrc.slice(0, freezeIdx).split('\n')) {
    if (!line.trim()) continue;
    const m = line.match(/^import\s+\{\s*([A-Za-z_$][\w$]*)\s*\}\s+from\s+(['"])(\.\/[A-Za-z0-9_-]+\.mjs)\2;$/);
    if (!m || rootImports.has(m[1])) {
      throw new Error(`Invalid root registry.mjs aggregator import: ${line}`);
    }
    rootImports.set(m[1], m[3]);
  }
  const trimmedRootSpreads = rootSrc
    .slice(freezeIdx + freezeMarker.length, suffixIdx)
    .trimEnd()
    .replace(/,$/, '')
    .trim();
  const rawRootSpreads = trimmedRootSpreads ? trimmedRootSpreads.split(',').map(s => s.trim()) : [];
  if (
    rootImports.size !== expectedExports.size ||
    [...expectedExports.entries()].some(([exp, mod]) => rootImports.get(exp) !== mod) ||
    rawRootSpreads.some(item => !item) ||
    rawRootSpreads.length !== expectedExports.size ||
    new Set(rawRootSpreads).size !== expectedExports.size ||
    rawRootSpreads.some(item => !item.startsWith('...') || !expectedExports.has(item.slice(3)))
  ) {
    throw new Error('Root registry.mjs is not a complete 12-domain aggregator; rollback already applied?');
  }
  const expectedOpsFiles = new Set([
    ...DOMAIN_FILES.map(([fileName]) => fileName),
    ...DOMAIN_FILES.map(([fileName]) => fileName.replace(/\.mjs$/, '.manifest.json')),
    'core-reserved-identities.json',
  ]);
  const suffix = rootSrc.slice(suffixIdx + 3);
  if (suffix.trim() !== CANONICAL_REGISTRY_SUFFIX) {
    throw new Error('Root registry.mjs suffix differs from the canonical helper block; review manually before rollback');
  }

  const missingDomainFiles = DOMAIN_FILES.map(([fileName]) => fileName).filter(fileName => !existsSync(join(opsDir, fileName)));
  if (missingDomainFiles.length > 0) {
    throw new Error(`Missing domain registry files before rollback: ${missingDomainFiles.join(', ')}`);
  }
  for (const name of expectedOpsFiles) {
    ensureRegularOrMissing(join(opsDir, name));
  }
  const unexpectedDomainFiles = readdirSync(opsDir)
    .filter(name => /^(?:registry-[\s\S]*\.(?:mjs|manifest\.json)|core-reserved-identities\.json)$/i.test(name) && !expectedOpsFiles.has(name))
    .toSorted();
  if (unexpectedDomainFiles.length > 0) {
    throw new Error(`Unexpected domain registry files before rollback: ${unexpectedDomainFiles.join(', ')}`);
  }

  const groupedImports = new Map();
  const orderedSymbols = [];
  for (const [fileName, expectedExport] of DOMAIN_FILES) {
    const filePath = join(opsDir, fileName);
    const text = readFileSync(filePath, 'utf8').replaceAll('\r\n', '\n');
    const declMarker = `export const ${expectedExport} = Object.freeze([`;
    const declIdx = text.indexOf(declMarker);
    const endIdx = declIdx >= 0 ? text.indexOf(']);', declIdx + declMarker.length) : -1;
    if (declIdx < 0 || endIdx < 0) {
      throw new Error(`Invalid domain registry ${fileName}: missing ${declMarker} ... ]);`);
    }
    if (text.slice(endIdx + 3).trim() !== '') {
      throw new Error(`Invalid domain registry ${fileName}: unexpected trailing code after ]);`);
    }
    const importsPart = text.slice(0, declIdx);
    const domainSymbols = new Set();
    for (const line of importsPart.split('\n')) {
      if (!line.trim()) continue;
      const m = line.match(/^import\s+\{\s*([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*(?:\s*,)?)\s*\}\s+from\s+(['"])(\.\/[A-Za-z0-9_-]+\.mjs)\2;$/);
      if (!m) {
        throw new Error(`Invalid import line in ${fileName}: ${line}`);
      }
      const modPath = m[3];
      const existing = groupedImports.get(modPath) ?? [];
      for (const sym of m[1].split(',').map(s => s.trim()).filter(Boolean)) {
        if (domainSymbols.has(sym)) {
          throw new Error(`Duplicate symbol ${sym} in ${fileName}`);
        }
        domainSymbols.add(sym);
        if (!existing.includes(sym)) existing.push(sym);
      }
      groupedImports.set(modPath, existing);
    }
    const trimmedBody = text
      .slice(declIdx + declMarker.length, endIdx)
      .trimEnd()
      .replace(/,$/, '')
      .trim();
    const bodySymbols = trimmedBody ? trimmedBody.split(',').map(s => s.trim()) : [];
    if (bodySymbols.some(s => !s)) {
      throw new Error(`Domain registry ${fileName} contains empty array entry`);
    }
    const bodySet = new Set(bodySymbols);
    if (bodySymbols.length === 0) {
      throw new Error(`Domain registry ${fileName} has no operations`);
    }
    if (bodySet.size !== bodySymbols.length) {
      throw new Error(`Domain registry ${fileName} contains duplicate entries`);
    }
    if (bodySet.size !== domainSymbols.size || bodySymbols.some(s => !domainSymbols.has(s))) {
      throw new Error(`Domain registry ${fileName} entries do not match imports`);
    }
    for (const sym of bodySymbols) {
      if (orderedSymbols.includes(sym)) {
        throw new Error(`Duplicate symbol ${sym} across domain registries`);
      }
      orderedSymbols.push(sym);
    }
  }
  if (orderedSymbols.length === 0) {
    throw new Error('No Studio operations collected from domain registries; refusing to overwrite registry.mjs');
  }
  const importLines = [...groupedImports.entries()].map(([mod, syms]) => `import {${syms.join(', ')}} from '${mod}';`);
  const monoRegistry = `${importLines.join('\n')}\nexport const STUDIO_OPS = Object.freeze([\n${orderedSymbols.map(s => `  ${s},`).join('\n')}\n]);${suffix}`;

  if (!existsSync(studioDir)) {
    throw new Error('Missing references/studio directory');
  }
  const expectedIndexes = DOMAIN_FILES.map(([fileName]) => fileName.replace(/^registry-/, 'index-').replace(/\.mjs$/, '.md'));
  const missingIndexes = expectedIndexes.filter(name => !existsSync(join(studioDir, name)));
  if (missingIndexes.length > 0) {
    throw new Error(`Missing domain index files before rollback: ${missingIndexes.join(', ')}`);
  }
  const indexFiles = readdirSync(studioDir).filter(name => /^index-.+\.md$/.test(name)).toSorted();
  for (const indexName of indexFiles) {
    ensureRegularOrMissing(join(studioDir, indexName));
  }

  const routes = [];
  const seenTargets = new Set();
  for (const indexName of indexFiles) {
    const content = readFileSync(join(studioDir, indexName), 'utf8').replaceAll('\r\n', '\n');
    for (const line of content.split('\n')) {
      if (!line.startsWith('|') || line.startsWith('| ---') || line.startsWith('| Area')) continue;
      const matches = [...line.matchAll(LINK_RE)];
      if (!matches.length) continue;
      for (const match of matches) {
        const target = match[1];
        if (!target.endsWith('.md') || target.includes('SKILL.md')) continue;
        if (seenTargets.has(target)) continue;
        seenTargets.add(target);
        const cells = line.split('|').slice(1, -1).map(c => c.trim());
        const area = cells[0] || target;
        const refCell = cells[1] || `[${target}](${target})`;
        routes.push({area, refCell, target});
      }
    }
  }
  // Ensure any non-index leaf file in references/studio/ is never silently dropped.
  for (const name of readdirSync(studioDir).filter(n => n.endsWith('.md') && !n.startsWith('index-')).toSorted()) {
    if (!seenTargets.has(name)) {
      seenTargets.add(name);
      routes.push({area: name.replace(/\.md$/, ''), refCell: `[${name}](${name})`, target: name});
    }
  }

  const skillPath = join(skillDir, 'SKILL.md');
  if (!ensureRegularOrMissing(skillPath)) {
    throw new Error('Missing SKILL.md');
  }
  const skillTxt = readFileSync(skillPath, 'utf8').replaceAll('\r\n', '\n');
  const startMarker = '## Studio Operations\n';
  const tableMarker = '| Domain | Index |\n';
  const endMarker = '\nUse exact Studio labels in the references and in observed identities.';
  const sIdx = skillTxt.indexOf(startMarker);
  const tIdx = sIdx >= 0 ? skillTxt.indexOf(tableMarker, sIdx) : -1;
  const eIdx = tIdx >= 0 ? skillTxt.indexOf(endMarker, tIdx) : -1;
  if (sIdx < 0 || tIdx < 0 || eIdx < 0) {
    throw new Error('Cannot locate ## Studio Operations domain table in SKILL.md');
  }
  const preservedPreamble = skillTxt
    .slice(sIdx + startMarker.length, tIdx)
    .replace('Always read the matching domain index below before calling Studio `dock_*` operations.\n', '')
    .replace('(references/studio/index-connections-db.md)', '(references/studio/connections-sqlite-manage.md)');

  const report = {
    with2249,
    modules: groupedImports.size,
    symbols: orderedSymbols.length,
    routes: routes.length,
    splitFiles: [],
    skillBytes: 0,
    maxSkillBytes,
    requiredSkillCapDelta: 0,
    followUpRevert: [...FOLLOW_UP_REVERT],
  };

  const pendingWrites = [];
  let nextSkill;
  if (!with2249) {
    const rows = routes.map(r => `| ${r.area} | ${r.refCell.replace(LINK_RE, (_, t) => _.replace(`(${t})`, `(references/studio/${t})`))} |`);
    const section = `## Studio Operations\n${preservedPreamble}| Area | Reference |\n| --- | --- |\n${rows.join('\n')}\n`;
    nextSkill = skillTxt.slice(0, sIdx) + section + skillTxt.slice(eIdx);
  } else {
    // Split overflow cleanly across references/studio-operations.md, -part2.md, etc. (each <= 6 000 B).
    const header = '# Studio Operations\n\n| Area | Reference |\n| --- | --- |\n';
    const chunks = [];
    let current = header;
    for (const route of routes) {
      const refText = route.refCell.replace(LINK_RE, (_, t) => _.replace(`(${t})`, `(studio/${t})`));
      const row = `| ${route.area} | ${refText} |\n`;
      // Reserve space for continuation link footer (~80 B).
      if (Buffer.byteLength(current + row, 'utf8') + 96 > maxRefBytes && current !== header) {
        chunks.push(current);
        current = header;
      }
      current += row;
    }
    chunks.push(current);
    const refsDir = join(skillDir, 'references');
    for (let i = 0; i < chunks.length; i += 1) {
      const fileName = i === 0 ? 'studio-operations.md' : `studio-operations-part${i + 1}.md`;
      const footer = i + 1 < chunks.length ? `\nContinued in [part ${i + 2}](studio-operations-part${i + 2}.md).\n` : '';
      const body = chunks[i] + footer;
      if (Buffer.byteLength(body, 'utf8') > maxRefBytes) {
        throw new Error(`Rollback chunk ${fileName} exceeds ${maxRefBytes} B`);
      }
      pendingWrites.push([join(refsDir, fileName), body]);
      report.splitFiles.push(fileName);
    }
    const section = `## Studio Operations\n${preservedPreamble}See [Studio operations](references/studio-operations.md).\n`;
    nextSkill = skillTxt.slice(0, sIdx) + section + skillTxt.slice(eIdx);
  }
  report.skillBytes = Buffer.byteLength(nextSkill, 'utf8');
  if (report.skillBytes > maxSkillBytes) {
    report.requiredSkillCapDelta = report.skillBytes - maxSkillBytes;
  }

  // Validate all remaining destination types before mutating anything on disk.
  const opsPathsToRemove = [...expectedOpsFiles].map(name => join(opsDir, name));
  const indexPathsToRemove = indexFiles.map(name => join(studioDir, name));
  const existingPending = new Set();
  for (const [dest] of pendingWrites) {
    if (ensureRegularOrMissing(dest)) existingPending.add(dest);
  }

  // Snapshot original file contents so any Phase 2 failure restores the original tree intact.
  const snapshots = new Map();
  const snapshotFile = (filePath) => {
    if (existsSync(filePath)) snapshots.set(filePath, readFileSync(filePath));
  };
  snapshotFile(rootPath);
  snapshotFile(skillPath);
  for (const [dest] of pendingWrites) {
    if (existingPending.has(dest)) snapshotFile(dest);
  }
  for (const p of [...opsPathsToRemove, ...indexPathsToRemove]) {
    snapshotFile(p);
  }
  const createdPaths = [];
  const mutatedPaths = [];

  // --- Phase 2: Write new/updated files first, then remove old files; roll back on any failure. ---
  try {
    if (pendingWrites.length > 0) {
      mkdirSync(refsDirPath, {recursive: true});
      for (const [dest, body] of pendingWrites) {
        if (!existingPending.has(dest)) createdPaths.push(dest);
        else mutatedPaths.push(dest);
        writeFileSync(dest, body, 'utf8');
      }
    }
    mutatedPaths.push(skillPath);
    writeFileSync(skillPath, nextSkill, 'utf8');
    mutatedPaths.push(rootPath);
    writeFileSync(rootPath, monoRegistry, 'utf8');
    for (const p of opsPathsToRemove) {
      mutatedPaths.push(p);
      rmSync(p, {force: true});
    }
    for (const p of indexPathsToRemove) {
      mutatedPaths.push(p);
      rmSync(p, {force: true});
    }
  } catch (err) {
    const restoreErrors = [];
    for (const p of createdPaths.toReversed()) {
      try {
        rmSync(p, {force: true});
      } catch (restoreErr) {
        restoreErrors.push(restoreErr);
      }
    }
    for (const p of [...new Set(mutatedPaths)].toReversed()) {
      if (!snapshots.has(p)) continue;
      if (p === err?.path) continue;
      try {
        writeFileSync(p, snapshots.get(p));
      } catch (restoreErr) {
        restoreErrors.push(restoreErr);
      }
    }
    if (restoreErrors.length > 0) {
      err.restoreErrors = restoreErrors;
    }
    throw err;
  }

  return report;
}

const CANONICAL_REGISTRY_SUFFIX = [
  'const byTool = new Map(STUDIO_OPS.map(op => [op.tool.name, op]));',
  'export const findStudioOp = name => byTool.get(name) ?? null;',
  '',
  '// Module scenario receipt reads and navigation cannot approve a reconnect gesture.',
  'export function withConnectedStudio(code,binding) {',
  "  if (!binding) throw Error('Prepare the Loginom storage binding first');",
  '  return `async page=>{',
  '    const connected=await page.evaluate(b=>{',
  '      const prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;',
  '      const main=app?.Application?.FInstance?.FMainForm,conn=main?.FMapTree?.FServerConnection;',
  '      return prep?.document===document && prep.id===b.document_id && location.origin===b.origin',
  '        && app?.Version===b.loginom_build && conn?.Connected===true && conn.UserName===b.loginom_account',
  '        && main.FReconnecting!==true && !prep.connectionGuard?.get(b.session_id)?.pending;',
  '    },${JSON.stringify(binding)});',
  "    if (!connected) throw Error('Original Studio connection unavailable');",
  '    return (${code})(page);',
  '  }`;',
  '}',
].join('\n');

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const with2249 = args.includes('--with-2249');
  const rootArg = args.find(arg => !arg.startsWith('--')) ?? process.cwd();
  const report = rollbackStudioRouting(rootArg, {with2249});
  console.log(JSON.stringify(report, null, 2));
}
