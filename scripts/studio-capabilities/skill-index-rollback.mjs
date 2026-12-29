#!/usr/bin/env node
import {existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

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

  // --- Phase 1: Validate ALL inputs and construct outputs strictly in memory before touching disk. ---
  const rootPath = join(opsDir, 'registry.mjs');
  if (!existsSync(rootPath)) {
    throw new Error('Missing root registry.mjs');
  }
  const rootSrc = readFileSync(rootPath, 'utf8');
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
  if (suffixReferencesDeletedRegistryFile(suffix, rootPath, expectedOpsFiles)) {
    throw new Error('Root registry.mjs suffix references a domain registry file');
  }

  const missingDomainFiles = DOMAIN_FILES.map(([fileName]) => fileName).filter(fileName => !existsSync(join(opsDir, fileName)));
  if (missingDomainFiles.length > 0) {
    throw new Error(`Missing domain registry files before rollback: ${missingDomainFiles.join(', ')}`);
  }
  const unexpectedDomainFiles = readdirSync(opsDir)
    .filter(name => /^registry-.+\.(?:mjs|manifest\.json)$/.test(name) && !expectedOpsFiles.has(name))
    .toSorted();
  if (unexpectedDomainFiles.length > 0) {
    throw new Error(`Unexpected domain registry files before rollback: ${unexpectedDomainFiles.join(', ')}`);
  }

  const groupedImports = new Map();
  const orderedSymbols = [];
  for (const [fileName, expectedExport] of DOMAIN_FILES) {
    const filePath = join(opsDir, fileName);
    const text = readFileSync(filePath, 'utf8');
    const declMarker = `export const ${expectedExport} = Object.freeze([`;
    const declIdx = text.indexOf(declMarker);
    const endIdx = declIdx >= 0 ? text.indexOf(']);', declIdx + declMarker.length) : -1;
    if (declIdx < 0 || endIdx < 0) {
      throw new Error(`Invalid domain registry ${fileName}: missing ${declMarker} ... ]);`);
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

  const routes = [];
  const seenTargets = new Set();
  for (const indexName of indexFiles) {
    const content = readFileSync(join(studioDir, indexName), 'utf8');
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
  if (!existsSync(skillPath)) {
    throw new Error('Missing SKILL.md');
  }
  const skillTxt = readFileSync(skillPath, 'utf8');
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

  // --- Phase 2: All validations succeeded; apply writes and removals. ---
  writeFileSync(rootPath, monoRegistry, 'utf8');
  for (const name of expectedOpsFiles) {
    rmSync(join(opsDir, name), {force: true});
  }
  if (pendingWrites.length > 0) {
    mkdirSync(join(skillDir, 'references'), {recursive: true});
    for (const [dest, body] of pendingWrites) {
      writeFileSync(dest, body, 'utf8');
    }
  }
  writeFileSync(skillPath, nextSkill, 'utf8');
  for (const indexName of indexFiles) {
    rmSync(join(studioDir, indexName), {force: true});
  }

  return report;
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'throw', 'case', 'in', 'instanceof', 'typeof', 'void', 'delete',
  'new', 'of', 'await', 'yield', 'else', 'do', 'export', 'default',
]);
const PAREN_REGEX_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

function unescapeJsLiteral(raw) {
  return raw.replace(/\\(?:\r\n|[\r\n]|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(.))/g, (match, uBrace, u4, x2, ch) => {
    if (uBrace !== undefined) {
      const code = Number.parseInt(uBrace, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (u4 !== undefined) return String.fromCharCode(Number.parseInt(u4, 16));
    if (x2 !== undefined) return String.fromCharCode(Number.parseInt(x2, 16));
    if (ch === undefined) return '';
    if (ch === 'n') return '\n';
    if (ch === 'r') return '\r';
    if (ch === 't') return '\t';
    if (ch === 'b') return '\b';
    if (ch === 'f') return '\f';
    if (ch === 'v') return '\v';
    if (ch === '0') return '\0';
    return ch;
  });
}

function referencesDeletedRegistryFile(value, rootUrl, resolvedOpsDir, expectedOpsFiles) {
  if (!value || !value.trim()) return false;
  let resolvedPath;
  try {
    const url = new URL(value, rootUrl);
    if (url.protocol !== 'file:') return false;
    resolvedPath = fileURLToPath(url);
  } catch {
    return false;
  }
  if (resolve(dirname(resolvedPath)) !== resolvedOpsDir) return false;
  const base = basename(resolvedPath);
  return expectedOpsFiles.has(base) || /^registry-.+\.(?:mjs|manifest\.json)$/.test(base);
}

function suffixReferencesDeletedRegistryFile(suffix, rootPath, expectedOpsFiles) {
  const literals = [];
  collectStringLiterals(suffix, 0, suffix.length, literals, false);
  const rootUrl = pathToFileURL(rootPath);
  const resolvedOpsDir = resolve(dirname(rootPath));
  return literals.some(raw => referencesDeletedRegistryFile(unescapeJsLiteral(raw), rootUrl, resolvedOpsDir, expectedOpsFiles));
}

function collectStringLiterals(src, start, end, out, stopOnBrace) {
  let i = start;
  let braceDepth = 0;
  let canStartRegex = true;
  let lastKeyword = '';
  const parenRegexStack = [];
  while (i < end) {
    const ch = src[i];
    const next = src[i + 1];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < end && src[i] !== '\n' && src[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < end && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === '/') {
      if (canStartRegex) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < end && src[j] !== '\n' && src[j] !== '\r') {
          if (src[j] === '\\') {
            if (j + 1 < end && src[j + 1] !== '\n' && src[j + 1] !== '\r') {
              j += 2;
              continue;
            }
            break;
          }
          if (src[j] === '[') inClass = true;
          else if (src[j] === ']') inClass = false;
          else if (src[j] === '/' && !inClass) {
            closed = true;
            j += 1;
            break;
          }
          j += 1;
        }
        if (closed) {
          while (j < end && /[A-Za-z]/.test(src[j])) j += 1;
          i = j;
          canStartRegex = false;
          lastKeyword = '';
          continue;
        }
      }
      i += 1;
      canStartRegex = true;
      lastKeyword = '';
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      while (j < end && src[j] !== '\n' && src[j] !== '\r') {
        if (src[j] === '\\') {
          j += src[j + 1] === '\r' && src[j + 2] === '\n' ? 3 : 2;
          continue;
        }
        if (src[j] === quote) break;
        j += 1;
      }
      out.push(src.slice(i + 1, j));
      i = j + 1;
      canStartRegex = false;
      lastKeyword = '';
      continue;
    }
    if (ch === '`') {
      let j = i + 1;
      let stitched = '';
      let quasiStart = j;
      while (j < end) {
        if (src[j] === '\\') {
          j += src[j + 1] === '\r' && src[j + 2] === '\n' ? 3 : 2;
          continue;
        }
        if (src[j] === '$' && src[j + 1] === '{') {
          const quasi = src.slice(quasiStart, j);
          out.push(quasi);
          stitched += quasi + 'X';
          j = collectStringLiterals(src, j + 2, end, out, true);
          quasiStart = j;
          continue;
        }
        if (src[j] === '`') {
          const quasi = src.slice(quasiStart, j);
          out.push(quasi);
          stitched += quasi;
          out.push(stitched);
          j += 1;
          break;
        }
        j += 1;
      }
      i = j;
      canStartRegex = false;
      lastKeyword = '';
      continue;
    }
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      i += 2;
      lastKeyword = '';
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < end && /[A-Za-z0-9_$]/.test(src[j])) j += 1;
      const word = src.slice(i, j);
      lastKeyword = word;
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(word);
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < end && /[0-9A-Za-z_.]/.test(src[j])) j += 1;
      lastKeyword = '';
      canStartRegex = false;
      i = j;
      continue;
    }
    if (ch === '(') {
      parenRegexStack.push(PAREN_REGEX_KEYWORDS.has(lastKeyword));
      lastKeyword = '';
      canStartRegex = true;
      i += 1;
      continue;
    }
    if (ch === ')') {
      canStartRegex = Boolean(parenRegexStack.pop());
      lastKeyword = '';
      i += 1;
      continue;
    }
    if (ch === ']') {
      canStartRegex = false;
      lastKeyword = '';
      i += 1;
      continue;
    }
    if (ch === '{') {
      if (stopOnBrace) braceDepth += 1;
      canStartRegex = true;
      lastKeyword = '';
      i += 1;
      continue;
    }
    if (ch === '}') {
      if (stopOnBrace && braceDepth === 0) return i + 1;
      if (stopOnBrace) braceDepth -= 1;
      canStartRegex = true;
      lastKeyword = '';
      i += 1;
      continue;
    }
    if (',;:?=!&|^~+-*%<>['.includes(ch)) {
      canStartRegex = true;
      lastKeyword = '';
      i += 1;
      continue;
    }
    lastKeyword = '';
    i += 1;
  }
  return i;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const with2249 = args.includes('--with-2249');
  const rootArg = args.find(arg => !arg.startsWith('--')) ?? process.cwd();
  const report = rollbackStudioRouting(rootArg, {with2249});
  console.log(JSON.stringify(report, null, 2));
}
