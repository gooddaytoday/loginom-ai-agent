import { CROSSTABLE_FUNCTIONS } from '../client/lib/crosstable-parameters.mjs';
import { GROUPING_FUNCTIONS } from '../client/lib/grouping-parameters.mjs';
import { isStandardCaption } from '../client/lib/node-captions.mjs';
import { packageStoragePath } from './package-folder-path.mjs';

export const MAX_INSPECT_BYTES = 512 * 1024;
// A script is returned whole up to this many characters, so the review reads its logic instead of a preview.
export const MAX_INSPECT_SCRIPT_CHARS = 20_000;
export const MAX_INSPECT_EXPRESSION_CHARS = 4_000;
export const MAX_INSPECT_NODES = 400;
export const MAX_INSPECT_LINKS = 1200;
export const MAX_INSPECT_DEPTH = 16;

export function normalizeInspectPath(value) {
  const path = '/' + string(value).replaceAll('\\', '/').replace(/^\/+/, '');
  if (path.length > 1024 || !path.isWellFormed() || !packageStoragePath.test(path) || !/\.lgp$/i.test(path))
    throw Error('Invalid package inspection path');
  return path;
}

// This function also runs in the Loginom page. Keep its dependencies local.
export function redactInspectUrl(value) {
  if (typeof value !== 'string') return value;
  // Settings can contain quoted URLs with whitespace or pipes inside the URL.
  const sources = (/^https?:/i.test(value.trimStart()) ? value : value.replace(
    /(["'`])(https?:(?:\\[\s\S]|(?!\1)[^\\])*)\1/gi,
    (_, quote, url) => quote + redactInspectUrl(url) + quote,
  )).split('|');
  const safeSources = [];
  const redact = (candidate, followedByPipe) => {
    // A pipe in the authority can split credentials before the URL parser sees them.
    const url = URL.parse(candidate);
    const ambiguousAuthority = followedByPipe && !/^https?:[\\/]*[^\\/?#]+[\\/?#]/i.test(candidate);
    if (!url || ambiguousAuthority) return {safe: '[URL omitted]', cut: followedByPipe};
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    // Following pieces can belong to the query or fragment of this URL.
    return {safe: url.href, cut: followedByPipe && /[?#]/.test(candidate)};
  };
  for (const [index, source] of sources.entries()) {
    const candidate = source.replace(/[\t\n\r]/g, '').trim();
    const followedByPipe = index < sources.length - 1;
    if (/^https?:/i.test(candidate)) {
      const url = redact(candidate, followedByPipe);
      safeSources.push(url.safe);
      if (url.cut) break;
      continue;
    }
    let cut = false;
    safeSources.push(source.replace(/https?:[^\s"'`<>]+/gi, (token, offset) => {
      const url = redact(token, followedByPipe && offset + token.length === source.length);
      cut ||= url.cut;
      return url.safe;
    }));
    if (cut) break;
  }
  return safeSources.join('|');
}

const filterRelationLabels = {
  0: '<', 1: '<=', 2: '>', 3: '>=', 4: '=', 5: '!=', 6: 'is_null', 7: 'is_not_null',
  8: 'between', 9: 'not_between', 10: 'in', 11: 'not_in', 12: 'like', 13: 'not_like',
  14: 'starting_with', 15: 'not_starting_with', 16: 'ending_with', 17: 'not_ending_with',
  18: 'first_period', 19: 'not_first_period', 20: 'last_period', 21: 'not_last_period',
  22: 'is_true', 23: 'is_false',
};
const concatenationLabels = {0: 'AND', 1: 'OR'};
const usageTypeLabels = {
  0: 'unused', 1: 'excluded', 2: 'useless', 3: 'active', 4: 'predicted',
  5: 'key', 6: 'group', 7: 'measure', 8: 'transaction', 9: 'item',
};
const dataTypeLabels = {
  0: 'undefined', 1: 'boolean', 2: 'datetime', 3: 'float', 4: 'integer', 5: 'string', 6: 'variant',
};
const sortDirectionLabels = {0: 'ASC', 1: 'DESC'};
// The function mask of a measure: a grouping and a cross table number their functions differently.
const aggregationFunctions = {groupFunctions: GROUPING_FUNCTIONS, aggregationTypes: CROSSTABLE_FUNCTIONS};

function enrichSettingRow(sectionKey, row) {
  const enriched = {...row};
  if (sectionKey === 'conditions') {
    // A row-number condition has no input field: say so instead of an empty name.
    if (row.rowNumberer === 1 || row.rowNumberer === true) {
      enriched.rowNumber = true;
      delete enriched.name;
      delete enriched.displayName;
      delete enriched.rowNumberer;
    } else if (row.rowNumberer === 0 || row.rowNumberer === false) delete enriched.rowNumberer;
    if (typeof row.relationType === 'number' && row.relationType in filterRelationLabels)
      enriched.relationLabel = filterRelationLabels[row.relationType];
    if (typeof row.concatenationType === 'number' && row.concatenationType in concatenationLabels)
      enriched.concatenationLabel = concatenationLabels[row.concatenationType];
  }
  if (sectionKey === 'columns') {
    for (const [key, functions] of Object.entries(aggregationFunctions).filter(([key]) => key in row)) {
      const mask = row[key], names = Object.keys(functions);
      const known = Number.isInteger(mask) && mask >= 0 && mask < 1 << names.length;
      enriched.aggregation = known ? names.filter(name => mask & functions[name].bit).join(', ') || 'none' : 'unread';
      if (known || mask === null) delete enriched[key];
    }
    if (typeof row.usageType === 'number' && row.usageType in usageTypeLabels)
      enriched.usageLabel = usageTypeLabels[row.usageType];
    if (typeof row.dataType === 'number' && row.dataType in dataTypeLabels)
      enriched.dataTypeLabel = dataTypeLabels[row.dataType];
  }
  if (sectionKey === 'sortingColumns') {
    if (typeof row.sortDirection === 'number' && row.sortDirection in sortDirectionLabels)
      enriched.sortDirectionLabel = sortDirectionLabels[row.sortDirection];
  }
  return enriched;
}

export function normalizePackageInspection(raw) {
  const inspection = record(raw);
  if (typeof inspection.isModified !== 'boolean' || typeof inspection.truncated !== 'boolean') throw invalidInspection();

  let truncated = inspection.truncated;
  let nodesLeft = MAX_INSPECT_NODES;
  let linksLeft = MAX_INSPECT_LINKS;
  const limit = (value, count) => {
    if (!Array.isArray(value)) throw invalidInspection();
    if (value.length <= count) return value;
    truncated = true;
    return value.slice(0, count);
  };
  const text = (value, count = 1024) => {
    const safe = redactInspectUrl(string(value));
    if (safe.length <= count) return safe;
    truncated = true;
    return safe.slice(0, count);
  };
  const settingsValue = (value, key) => {
    if (typeof value === 'string')
      return text(value, key === 'script' ? MAX_INSPECT_SCRIPT_CHARS : key === 'expression' ? MAX_INSPECT_EXPRESSION_CHARS : 1024);
    if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return value;
    throw invalidInspection();
  };
  const settingsRecord = (value, decode) => Object.fromEntries(
    limit(Object.entries(record(value)), 64).map(([key, item]) => [text(key, 128), decode(item, key)]),
  );
  const port = entry => {
    const value = record(entry);
    return {guid: text(value.guid, 128), name: text(value.name), displayName: text(value.displayName)};
  };
  const link = entry => {
    const value = record(entry);
    return {
      sourceNodeGuid: text(value.sourceNodeGuid, 128),
      sourcePortGuid: text(value.sourcePortGuid, 128),
      targetNodeGuid: text(value.targetNodeGuid, 128),
      targetPortGuid: text(value.targetPortGuid, 128),
    };
  };
  const ports = value => limit(value, MAX_INSPECT_LINKS).map(port);
  const node = entry => {
    const value = record(entry);
    return {
      guid: text(value.guid, 128),
      name: text(value.name),
      label: text(value.label),
      description: text(value.description),
      engineKind: text(value.engineKind, 128),
      inputPorts: ports(value.inputPorts),
      outputPorts: ports(value.outputPorts),
      settings: settingsRecord(value.settings, (item, key) => Array.isArray(item)
        ? limit(item, 64).map(row => row && typeof row === 'object'
            ? enrichSettingRow(key, settingsRecord(row, settingsValue))
            : settingsValue(row, key))
        : settingsValue(item, key)),
    };
  };
  const workflow = (entry, depth) => {
    const value = record(entry);
    const nodes = limit(value.nodes, nodesLeft);
    nodesLeft -= nodes.length;
    const serviceNodes = limit(value.serviceNodes, nodesLeft);
    nodesLeft -= serviceNodes.length;
    const links = limit(value.links, linksLeft).map(link);
    linksLeft -= links.length;
    const serviceLinks = limit(value.serviceLinks, linksLeft).map(link);
    linksLeft -= serviceLinks.length;
    return {
      nodes: nodes.map(entry => {
        if (typeof entry?.isExport !== 'boolean') throw invalidInspection();
        if (entry.submodel !== undefined && depth >= MAX_INSPECT_DEPTH) truncated = true;
        return {
          ...node(entry),
          engineInterfaces: limit(entry.engineInterfaces, 64).map(item => text(item, 128)),
          isExport: entry.isExport,
          serviceInputPorts: ports(entry.serviceInputPorts),
          serviceOutputPorts: ports(entry.serviceOutputPorts),
          ...(entry.submodel !== undefined && depth < MAX_INSPECT_DEPTH && {submodel: workflow(entry.submodel, depth + 1)}),
        };
      }),
      serviceNodes: serviceNodes.map(node),
      links,
      serviceLinks,
    };
  };
  const result = {
    version: inspection.version === null ? null : text(inspection.version, 128),
    path: normalizeInspectPath(inspection.path),
    name: text(inspection.name),
    isModified: inspection.isModified,
    exportsPresent: limit(inspection.exportsPresent, MAX_INSPECT_LINKS * MAX_INSPECT_DEPTH).map(entry => {
      const value = record(entry);
      return {label: text(value.label), guid: text(value.guid, 128), module: text(value.module), engineKind: text(value.engineKind, 128)};
    }),
    modules: limit(inspection.modules, MAX_INSPECT_NODES).map(entry => {
      const value = record(entry);
      return {id: text(value.id, 128), name: text(value.name), label: text(value.label), workflow: workflow(value.workflow, 0)};
    }),
    truncated,
  };
  return fitInspection(result);
}

function invalidInspection() {
  return Error('Invalid package inspection');
}

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidInspection();
  return value;
}

function string(value) {
  if (typeof value !== 'string') throw invalidInspection();
  return value;
}

function summarize(modules) {
  const stats = {moduleCount: modules.length, nodeCount: 0, submodelCount: 0, linkCount: 0,
    disconnectedNodeGuids: [], genericNamedNodeGuids: []};
  const nodes = [];
  const visit = workflow => {
    const connected = new Set();
    for (const link of [...workflow.links, ...workflow.serviceLinks]) {
      connected.add(link.sourceNodeGuid);
      connected.add(link.targetNodeGuid);
      stats.linkCount++;
    }
    nodes.push(...workflow.nodes, ...workflow.serviceNodes);
    stats.nodeCount += workflow.nodes.length;
    for (const node of workflow.nodes) {
      if (node.guid && !connected.has(node.guid)) stats.disconnectedNodeGuids.push(node.guid);
      if (node.guid && isStandardCaption(node.label || node.name)) stats.genericNamedNodeGuids.push(node.guid);
      if (node.submodel) {
        stats.submodelCount++;
        visit(node.submodel);
      }
    }
  };
  for (const module of modules) visit(module.workflow);
  return {stats, nodes};
}

function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value));
}

function fitInspection(result) {
  const cut = new Set();
  const inspection = trimInspection(result, cut);
  // A name is proved by the settings of its node, so a node that lost them here is not offered for one.
  inspection.stats.genericNamedNodeGuids = inspection.stats.genericNamedNodeGuids.filter(guid => !cut.has(guid));
  return inspection;
}

function trimInspection(result, cut) {
  const summary = summarize(result.modules);
  const inspection = {...result, stats: summary.stats};
  let excess = jsonBytes(inspection) - MAX_INSPECT_BYTES;
  if (excess <= 0) return inspection;

  const compact = [...summary.nodes].reverse();
  inspection.truncated = true;
  // Keep identifiers and links while trimming the lower-priority detail.
  for (const node of compact) {
    if (excess <= 0) return inspection;
    excess -= jsonBytes(node.description) - 2;
    node.description = '';
  }
  for (const node of compact) {
    if (excess <= 0) return inspection;
    if (Object.keys(node.settings).length) cut.add(node.guid);
    excess -= jsonBytes(node.settings) - 2;
    node.settings = {};
  }
  for (const node of compact) {
    if (excess <= 0) return inspection;
    for (const key of ['inputPorts', 'outputPorts', 'serviceInputPorts', 'serviceOutputPorts', 'engineInterfaces']) {
      if (!(key in node)) continue;
      excess -= jsonBytes(node[key]) - 2;
      node[key] = [];
    }
  }
  for (const key of ['modules', 'exportsPresent']) {
    if (jsonBytes(inspection) <= MAX_INSPECT_BYTES) break;
    const entries = inspection[key];
    let low = 0;
    let high = entries.length;
    while (low < high) {
      const count = Math.ceil((low + high) / 2);
      inspection[key] = entries.slice(0, count);
      if (key === 'modules') inspection.stats = summarize(inspection.modules).stats;
      if (jsonBytes(inspection) <= MAX_INSPECT_BYTES) low = count;
      else high = count - 1;
    }
    inspection[key] = entries.slice(0, low);
    if (key === 'modules') inspection.stats = summarize(inspection.modules).stats;
  }
  return inspection;
}
