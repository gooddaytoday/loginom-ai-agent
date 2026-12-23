import { createHash } from 'node:crypto';
import { readFile, readdir, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path';

// Shared by Host verification and the bundled runtime. Revision depends only
// on this skill's sorted relative paths and actual file hashes.
export function bundledSkillInventory(files) {
  const groups = new Map();
  const seen = new Set();
  for (const file of files.filter(file => file.path.startsWith('skills/'))) {
    const match = /^skills\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(.+)$/.exec(file.path);
    if (!match || seen.has(file.path) || !/^[a-f0-9]{64}$/.test(file.sha256))
      throw Error('LOGINOM_SKILL_MANIFEST_INVALID');
    seen.add(file.path);
    const entries = groups.get(match[1]) ?? [];
    if (!groups.has(match[1])) groups.set(match[1], entries);
    entries.push(file);
  }
  return [...groups].flatMap(([name, entries]) => {
    const prefix = 'skills/' + name + '/';
    if (!entries.some(file => file.path === prefix + 'SKILL.md')) return [];
    const sorted = entries.toSorted((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
    return [{ name, files: sorted, digest: createHash('sha256')
      .update(JSON.stringify(sorted.map(file => [file.path.slice(prefix.length), file.sha256])))
      .digest('hex') }];
  });
}

async function readBundledSkillResources(resources) {
  if (typeof resources !== 'string' || !isAbsolute(resources) || !(await stat(resources)).isDirectory())
    throw Error('LOGINOM_SKILL_RESOURCES_INVALID');
  const root = await realpath(resources);
  let manifest;
  try { manifest = JSON.parse(await readFile(join(root, 'resource-manifest.json'), 'utf8')); }
  catch (error) { if (error instanceof SyntaxError) throw Error('LOGINOM_SKILL_MANIFEST_INVALID'); throw error; }
  if (!manifest || manifest.protocol !== 1 || !Array.isArray(manifest.files)
    || manifest.files.some(file => !file || typeof file.path !== 'string' || typeof file.sha256 !== 'string'))
    throw Error('LOGINOM_SKILL_MANIFEST_INVALID');
  const entries = manifest.files.filter(file => file.path.startsWith('skills/'));
  const skills = bundledSkillInventory(entries);
  const listed = new Set(entries.map(file => file.path));
  const actual = await readdir(join(root, 'skills'), { recursive: true, withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT' && entries.length === 0) return [];
    throw error;
  });
  for (const file of actual.filter(file => !file.isDirectory())) {
    if (!listed.has(relative(root, join(file.parentPath, file.name)).split(sep).join('/')))
      throw Error('LOGINOM_SKILL_UNMANIFESTED_FILE');
  }
  const contents = new Map();
  for (const file of entries) {
    if (file.path.includes('\\') || file.path.split('/').some(part => !part || part === '.' || part === '..'))
      throw Error('LOGINOM_SKILL_MANIFEST_INVALID');
    const absolute = await realpath(join(root, file.path));
    const inside = relative(join(root, 'skills', file.path.split('/')[1]), absolute);
    if (isAbsolute(inside) || inside === '..' || inside.startsWith('..' + sep))
      throw Error('LOGINOM_SKILL_RESOURCE_ESCAPE');
    const bytes = await readFile(absolute);
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256)
      throw Error('LOGINOM_SKILL_HASH_MISMATCH');
    contents.set(file.path, bytes.toString('utf8'));
  }
  return { root, entries, skills, contents };
}

// Evals preflight verifies resource bytes without loading the runtime's parsers.
export async function verifyBundledSkillDigests(resources) {
  const { skills } = await readBundledSkillResources(resources);
  return skills;
}

// Host discovery and every bridge mode share the same installed-bundle contract.
// The manifest detects corrupt resources and cannot authenticate the installation writer.
export async function verifyBundledSkills(resources, { mode = 'installed' } = {}) {
  if (!['installed', 'source'].includes(mode)) throw Error('LOGINOM_SKILL_RESOURCES_INVALID');
  const { root, entries, skills, contents } = await readBundledSkillResources(resources);
  for (const entry of entries.filter(file => /^skills\/[^/]+\/SKILL\.md$/.test(file.path))) {
    const prefix = dirname(entry.path) + '/';
    const files = new Map(entries.filter(file => file.path.startsWith(prefix))
      .map(file => [file.path.slice(prefix.length), contents.get(file.path)]));
    const result = await validateSkillFiles(entry.path.split('/')[1], files, { source: mode === 'source' });
    if (result.errors.length) throw Error(result.errors[0].code);
  }
  return skills.map(skill => ({ ...skill, directory: join(root, 'skills', skill.name),
    location: join(root, 'skills', skill.name, 'SKILL.md'), content: contents.get('skills/' + skill.name + '/SKILL.md') }));
}

function outside(path) {
  return isAbsolute(path) || path === '..' || path.startsWith('..' + sep);
}

function excludedGitPath(path) {
  return path.split(sep).some(part => part.toLowerCase() === '.git');
}

function leavesPortableFolder(path) {
  return outside(path) || excludedGitPath(path);
}

export function isAdditionalSkillFile(path) {
  return path !== 'SKILL.md' && posix.basename(path).toLowerCase() === 'skill.md';
}

export function portableSkillPathError(paths) {
  const names = new Map();
  for (const path of paths) {
    let prefix = '';
    for (const part of path.split('/')) {
      if (/[<>:"|?*\\\p{Cc}]/u.test(part) || /[. ]$/.test(part)
        || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))
        return { code: 'LOGINOM_SKILL_NONPORTABLE_PATH', path, message: 'Non-portable resource path in the selected skill: ' + path };
      prefix += (prefix ? '/' : '') + part;
      const key = prefix.normalize().toLowerCase();
      const previous = names.get(key);
      if (previous && previous !== prefix)
        return { code: 'LOGINOM_SKILL_AMBIGUOUS_PATH', path: prefix,
          message: 'Ambiguous paths in the selected skill: ' + previous + ' and ' + prefix };
      names.set(key, prefix);
    }
  }
}

export async function inspectSkillFolder(directory, { external = false, authorizeRead } = {}) {
  const files = new Map();
  const markdown = new Map();
  const links = new Map();
  const paths = [];
  const errors = [];
  const root = await realpath(directory).catch(() => undefined);
  try {
    if (!root) throw Error();
    await visit(root);

    async function visit(parent) {
      for (const entry of await readdir(parent, { withFileTypes: true })) {
        if (entry.name.toLowerCase() === '.git') continue;
        const file = join(parent, entry.name);
        const path = relative(root, file).split(sep).join('/');
        paths.push(path);
        if (entry.isDirectory()) {
          await visit(file);
          continue;
        }
        if (isAdditionalSkillFile(path)) {
          errors.push({ code: 'LOGINOM_SKILL_NESTED', path, message: 'Choose one standalone skill directory. Found: SKILL.md, ' + path });
          continue;
        }
        const symbolic = entry.isSymbolicLink();
        const absolute = symbolic ? await realpath(file) : file;
        if (leavesPortableFolder(relative(root, absolute)) || (symbolic && win32.isAbsolute(await readlink(file)))) {
          errors.push({ code: 'LOGINOM_SKILL_RESOURCE_ESCAPE', path, message: 'Link leaves the portable skill folder.' });
          continue;
        }
        if (symbolic) links.set(path, [file, absolute]);
        if (!entry.isFile() && !(symbolic && (await stat(absolute)).isFile())) continue;
        files.set(path, undefined);
        if (path.endsWith('.md')) markdown.set(path, [file, absolute]);
      }
    }
  } catch {
    errors.push({ code: 'LOGINOM_SKILL_FOLDER_UNREADABLE', message: 'Could not read the skill folder or one of its resources.' });
  }
  if (!root || errors.length) return { errors, warnings: [] };
  const pathError = portableSkillPathError(paths);
  if (pathError) return { errors: [pathError], warnings: [] };
  if (markdown.size) await authorizeRead?.([...new Set([...markdown.values()].flat())]);
  for (const [path, [file, absolute]] of links) {
    const target = await realpath(file).catch(() => undefined);
    const link = await readlink(file).catch(() => undefined);
    if ((target && leavesPortableFolder(relative(root, target))) || (link && win32.isAbsolute(link))) {
      errors.push({ code: 'LOGINOM_SKILL_RESOURCE_ESCAPE', path, message: 'Link leaves the portable skill folder.' });
      continue;
    }
    if (!link || target !== absolute)
      errors.push({ code: 'LOGINOM_SKILL_FOLDER_UNREADABLE', path, message: 'Could not read the skill resource.' });
  }
  if (errors.length) return { errors, warnings: [] };
  for (const [path, [file, absolute]] of markdown) {
    try {
      if (await realpath(file) !== absolute) throw Error();
      files.set(path, await readFile(absolute, 'utf8'));
    } catch {
      errors.push({ code: 'LOGINOM_SKILL_FOLDER_UNREADABLE', path, message: 'Could not read the skill resource.' });
    }
  }
  if (errors.length) return { errors, warnings: [] };
  return validateSkillFiles(basename(resolve(directory)), files, {
    external,
    resolveResource: async (key) => {
      const candidate = join(root, key);
      const link = await readlink(candidate).catch(() => undefined);
      if (link && win32.isAbsolute(link)) return '..';
      const target = await realpath(candidate).catch(() => undefined);
      if (!target) return;
      const rel = relative(root, target);
      if (leavesPortableFolder(rel)) return '..';
      const info = await stat(target).catch(() => undefined);
      if (!info?.isFile()) return;
      return rel.split(sep).join('/');
    },
  });
}

async function validateSkillFiles(directoryName, files, { external = false, source = false, resolveResource } = {}) {
  const errors = [];
  const warnings = [];
  const invalid = message => ({ code: 'LOGINOM_SKILL_FRONTMATTER_INVALID', path: 'SKILL.md', message });
  const format = message => (external ? warnings : errors).push(invalid(message));
  const content = files.get('SKILL.md');
  const header = await skillHeader(content);
  if (!header) {
    errors.push(invalid('SKILL.md needs a valid YAML header with a safe name and a non-empty text description.'));
    return { errors, warnings };
  }
  const { data, bodyStart } = header;
  if (directoryName !== data.name) format('The skill name must match the folder name.');
  if (data.name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.name))
    format('Use 1–64 lowercase ASCII letters, digits and single internal hyphens in the name.');
  if (data.description.length > 1024) format('Keep the description within 1024 characters.');
  const fields = ['name', 'description', 'license', 'allowed-tools', 'metadata', 'compatibility'];
  for (const key of Object.keys(data).filter(key => !fields.includes(key))) format('Unrecognized YAML field: ' + key);
  if (data.compatibility !== undefined && (typeof data.compatibility !== 'string'
    || !data.compatibility.trim() || data.compatibility.length > 500))
    format('Compatibility must be text of 1–500 characters when provided.');
  for (const key of ['license', 'allowed-tools']) {
    if (data[key] !== undefined && typeof data[key] !== 'string') format(key + ' must be text.');
  }
  if (data.metadata !== undefined && (!data.metadata || typeof data.metadata !== 'object'
    || Array.isArray(data.metadata) || Object.values(data.metadata).some(value => typeof value !== 'string')))
    format('Metadata must be a map with text values.');
  if (content.slice(bodyStart).trimEnd().split(/\r?\n/).length > 500)
    warnings.push({ code: 'LOGINOM_SKILL_LENGTH', path: 'SKILL.md', message: 'Consider moving details into a linked reference to keep SKILL.md under 500 lines.' });

  const generated = typeof data.metadata?.['loginom-generated'] === 'string' ? data.metadata['loginom-generated'] : undefined;
  const deferred = source && generated ? resourcePath('SKILL.md', generated) : undefined;
  if (generated && !external) await requireResource('SKILL.md', generated);
  const { marked } = await import('marked');
  for (const [path, markdown] of files) {
    if (!path.endsWith('.md') || markdown === undefined) continue;
    const targets = new Set();
    const tokens = marked.lexer(path === 'SKILL.md' ? markdown.slice(bodyStart) : markdown);
    marked.walkTokens(tokens, token => {
      if ((token.type === 'link' || token.type === 'image') && token.href && !/^(?:https?:|viking:|mailto:|#)/i.test(token.href))
        targets.add(token.href);
    });
    for (const target of targets) await requireResource(path, target);
  }
  return { data, errors, warnings };

  async function requireResource(path, target) {
    const key = resourcePath(path, target);
    if (!key) {
      errors.push({ code: 'LOGINOM_SKILL_RESOURCE_ESCAPE', path, message: 'Unsafe local resource path: ' + target });
      return;
    }
    if (key === deferred) return;
    if (!resolveResource) {
      if (files.has(key)) return;
      (external ? warnings : errors).push({
        code: 'LOGINOM_SKILL_REQUIRED_RESOURCE_MISSING', path, message: 'Missing local resource: ' + target,
      });
      return;
    }
    const resolved = await resolveResource(key);
    if (resolved === '..' || resolved?.startsWith('../') || (resolved && win32.isAbsolute(resolved))) {
      errors.push({ code: 'LOGINOM_SKILL_RESOURCE_ESCAPE', path, message: 'Unsafe local resource path: ' + target });
      return;
    }
    if (resolved && files.has(resolved)) return;
    (external ? warnings : errors).push({
      code: 'LOGINOM_SKILL_REQUIRED_RESOURCE_MISSING', path, message: 'Missing local resource: ' + target,
    });
  }
}

async function skillHeader(content) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  const data = frontmatter && await parseMetadata(frontmatter[1]);
  if (data && typeof data.name === 'string' && safeName(data.name)
    && typeof data.description === 'string' && data.description.trim())
    return { data, bodyStart: frontmatter[0].length };
}

export async function readSkillHeader(content) {
  return (await skillHeader(content))?.data;
}

export async function readSkillDocument(content) {
  const header = await skillHeader(content);
  if (header) return { data: header.data, content: content.slice(header.bodyStart) };
}

async function parseMetadata(header) {
  const { parseDocument } = await import('yaml');
  const document = parseDocument(header, { stringKeys: true });
  if (document.errors.length || document.warnings.length) return;
  try {
    const data = document.toJS({ maxAliasCount: 0 });
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {
    return;
  }
}

function safeName(name) {
  return /^[\p{L}\p{M}\p{N}_.-]+$/u.test(name) && !name.startsWith('.') && !name.endsWith('.')
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)
    && !Object.hasOwn(Object.prototype, name) && Buffer.byteLength(name) <= 255;
}

function resourcePath(file, target) {
  try {
    const local = decodeURIComponent(target.split(/[?#]/)[0]);
    if (!local || /[:\\\u0000]/.test(local) || win32.isAbsolute(local)) return;
    const inside = posix.join(posix.dirname(file), local);
    if (inside !== '.' && inside !== '..' && !inside.startsWith('../')) return inside;
  } catch {
    return;
  }
}
