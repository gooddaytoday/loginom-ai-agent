export const LOGINOM_METADATA_MAX_BYTES = 16 * 1024;
export const LOGINOM_METADATA_FIELD_MAX_BYTES = Object.freeze({
  kind: 16,
  upload: 8 * 1024,
  busy: 256,
  step: 2 * 1024,
  stepNode: 8 * 1024,
  export: 2 * 1024,
  manualEdits: 4 * 1024,
  verificationStale: 5,
  savedPackageGraph: 8 * 1024,
  evidence: 4 * 1024,
  receiptWindow: 512,
  verificationRequest: 512,
  readSelection: 512,
  packageAccess: 4 * 1024,
  packageVariables: 8 * 1024,
  agentCopy: 8 * 1024,
  outputConfiguration: LOGINOM_METADATA_MAX_BYTES,
  package_schema: 1024,
  error: 4 * 1024,
});

const lists = {
  limitations: [],
  ports: [],
  files: [],
  manualEdits: ['edits'],
  evidence: [],
  savedPackageGraph: ['savedLabels', 'uncheckedSorting', 'changes'],
  packageVariables: ['usages', 'defaults', 'definitions'],
};

const utf8 = new TextEncoder();

export function loginomMetadataBytes(value) {
  try {
    const json = JSON.stringify(value);
    if (json !== undefined) return utf8.encode(json).byteLength;
  } catch { /* A field that cannot cross IPC does not have a byte budget. */ }
  return Infinity;
}

function noteOmitted(metadata, path, count) {
  if (!count || ownsCount('manualEdits', path)) return metadata;
  const omitted = metadata.omitted ?? {};
  return {...metadata, omitted: {...omitted, [path]: (omitted[path] ?? 0) + count}};
}

function clearOmitted(metadata, key) {
  if (!metadata.omitted) return false;
  const entries = Object.entries(metadata.omitted);
  const retained = entries.filter(([path]) => !ownsCount(key, path));
  if (retained.length === entries.length) return false;
  if (retained.length) metadata.omitted = Object.fromEntries(retained);
  else delete metadata.omitted;
  return true;
}

const isCount = value => Number.isSafeInteger(value) && value >= 0;

function manualEditSummary(value, diagnostics) {
  if (Array.isArray(value?.edits) && isCount(value.omitted)) return value;
  const legacyCount = [diagnostics?.manualEdits, diagnostics?.['manualEdits.edits']].find(isCount);
  const edits = Array.isArray(value) ? value : value?.edits;
  if (!Array.isArray(edits) && legacyCount === undefined) return value;
  return {edits: Array.isArray(edits) ? edits : [], omitted: legacyCount ?? 0};
}

function noteDropped(metadata, key) {
  return {...metadata, dropped: [...new Set([...(metadata.dropped ?? []), key])]};
}

function shorten(items, build, fits) {
  let lower = 0;
  let upper = items.length - 1;
  let result = build(0);
  while (lower <= upper) {
    const length = Math.floor((lower + upper) / 2);
    const candidate = build(length);
    if (fits(candidate)) {
      result = candidate;
      lower = length + 1;
    } else upper = length - 1;
  }
  return result;
}

function arrayNames(key) {
  return lists[key].length ? lists[key] : [undefined];
}

function fieldList(metadata, key, name) {
  return name ? metadata[key]?.[name] : metadata[key];
}

function shortenField(metadata, key, fits, names) {
  if (key === 'export' && typeof metadata.export?.destination === 'string' && !fits(metadata)) {
    const destination = Array.from(metadata.export.destination);
    return shorten(destination, length => {
      const prefix = destination.slice(0, Math.ceil(length / 2)).join('');
      const suffix = destination.slice(destination.length - Math.floor(length / 2)).join('');
      const value = {...metadata.export, destination: prefix + '…' + suffix};
      return noteOmitted({...metadata, export: value}, 'export.destination', destination.length - length);
    }, fits);
  }
  if (!Object.hasOwn(lists, key)) return metadata;
  names ??= [...arrayNames(key)].sort((a,b) => listBytes(fieldList(metadata, key, b)) - listBytes(fieldList(metadata, key, a)));
  for (const name of names) {
    if (fits(metadata)) break;
    const value = metadata[key];
    const items = fieldList(metadata, key, name);
    if (!Array.isArray(items) || !items.length) continue;
    const path = name ? key + '.' + name : key;
    metadata = shorten(items, length => {
      const prefix = items.slice(0, length);
      const shortened = name ? {...value, [name]: prefix} : prefix;
      if (key === 'packageVariables' && (name === 'definitions' || name === 'defaults')
        && shortened[name + 'Coverage'] === 'complete') shortened[name + 'Coverage'] = 'partial';
      if (key === 'manualEdits') {
        shortened.omitted = (isCount(value.omitted) ? value.omitted : 0) + items.length - length;
        return {...metadata, manualEdits: shortened};
      }
      return noteOmitted({...metadata, [key]: shortened}, path, items.length - length);
    }, fits);
  }
  return metadata;
}

const withinBlock = metadata => loginomMetadataBytes(metadata) <= LOGINOM_METADATA_MAX_BYTES;

const listBytes = value => Array.isArray(value) && value.length ? loginomMetadataBytes(value) : 0;
const summaryLists = ['files', 'ports'];
const receiptKeys = new Set(['v','operationId','state','attempt','status','phase','node','executionId','executionStatus',
  'effectPossible','cleanupComplete','limitations','nextStep','ports','files','omitted','dropped']);

const unprojectedRows = {kind:'unavailable', reason:'projection_limit'};

function fit(metadata) {
  if (withinBlock(metadata)) return metadata;
  if (Array.isArray(metadata.ports)) {
    const ports = metadata.ports.slice();
    for (let index = ports.length - 1; index >= 0; index--) {
      const {preview, ...port} = ports[index] ?? {};
      if (!preview) continue;
      const sample = Array.isArray(preview.sample) ? preview.sample : [];
      metadata = shorten(sample, length => {
        const next = ports.slice();
        const details = port.details;
        const limited = details && {
          ...details,
          ...(details.delivered?.kind === 'preview' && {delivered:unprojectedRows}),
          ...(!length && !details.columns && {columnsLimitation:'projection_limit'}),
        };
        next[index] = {...port, ...(limited && {details:limited}),
          ...(length && {preview:{...preview, sample:sample.slice(0, length), sampleComplete:false}})};
        return noteOmitted({...metadata, ports: next}, 'previewRows', sample.length - length);
      }, withinBlock);
      ports[index] = metadata.ports[index];
      if (withinBlock(metadata)) return metadata;
    }
    for (let index = ports.length - 1; index >= 0; index--) {
      const port = ports[index];
      if (port?.details?.delivered?.kind !== 'rows') continue;
      ports[index] = {...port, details:{...port.details, delivered:unprojectedRows}};
      metadata = {...metadata, ports:ports.slice()};
      if (withinBlock(metadata)) return metadata;
    }
  }
  metadata = shortenField(metadata, 'limitations', withinBlock);
  if (withinBlock(metadata)) return metadata;
  const scenarioLists = Object.keys(LOGINOM_METADATA_FIELD_MAX_BYTES).filter(key => Object.hasOwn(lists, key))
    .flatMap(key => arrayNames(key).map(name => ({key, name, bytes: listBytes(fieldList(metadata, key, name))})))
    .filter(list => list.bytes > 0).sort((a,b) => b.bytes - a.bytes);
  for (const {key, name} of scenarioLists) {
    metadata = shortenField(metadata, key, withinBlock, [name]);
    if (withinBlock(metadata)) return metadata;
  }
  for (const key of summaryLists) {
    metadata = shortenField(metadata, key, withinBlock);
    if (withinBlock(metadata)) return metadata;
  }
}

// A receipt supplies the base projection. Other producers add their own fields.
// Give operationId/state when starting a block outside a node or Save reply.
export function withLoginomMetadata(reply, {
  receipt, operationId = receipt?.operationId, state = receipt?.state, dropped = [], omitted = {}, ...fields
}) {
  const existing = reply._meta?.loginom;
  if (existing !== undefined && existing?.v !== 1) return reply;
  if (existing && operationId !== undefined && existing.operationId !== operationId) return reply;
  operationId = existing?.operationId ?? operationId;
  state = receipt?.state ?? existing?.state ?? state;
  if (typeof operationId !== 'string' || !operationId || !['running', 'settled'].includes(state)) return reply;

  const base = Object.fromEntries(Object.entries(receipt ?? {}).filter(([key]) => receiptKeys.has(key)));
  const initial = {...base, ...existing, v: 1, operationId, state};
  const previousEdits = existing?.manualEdits;
  const migratedEdits = manualEditSummary(previousEdits ?? receipt?.manualEdits, initial.omitted);
  const migrateEdits = migratedEdits !== previousEdits;
  // Apply the field and block budgets to migrated edits just like new edits.
  if (migrateEdits) delete initial.manualEdits;
  const removedManualEditCounts = clearOmitted(initial, 'manualEdits');
  let metadata = fit(initial);
  if (!metadata) return reply;
  let updated = receipt !== undefined || removedManualEditCounts;
  const annotateDrop = key => {
    const next = fit(noteDropped(metadata, key));
    if (!next) return;
    metadata = next;
    updated = true;
  };
  const unknown = [
    ...Object.keys(fields),
    ...Object.keys(receipt ?? {}).filter(key => !receiptKeys.has(key)),
  ].filter(key => !Object.hasOwn(LOGINOM_METADATA_FIELD_MAX_BYTES, key));
  for (const key of [...dropped, ...unknown]) if (key) annotateDrop(key);
  // Keep small status/evidence fields before adding material that can be shortened.
  const fieldsByPriority = Object.entries(LOGINOM_METADATA_FIELD_MAX_BYTES)
    .sort(([a], [b]) => Number(Object.hasOwn(lists, a)) - Number(Object.hasOwn(lists, b)));
  for (const [key, limit] of fieldsByPriority) {
    const receiptValue = receipt?.[key];
    let value = fields[key] !== undefined ? fields[key] : existing?.[key] === undefined ? receiptValue : undefined;
    if (key === 'evidence' || key === 'receiptWindow') {
      // Remove the sibling-field fallback for older runtimes after 0.5.x.
      value = receiptValue === undefined ? fields[key] : receiptValue;
    }
    if (key === 'manualEdits') {
      if (fields.manualEdits !== undefined) value = manualEditSummary(fields.manualEdits, omitted);
      else if (migrateEdits) value = migratedEdits;
    }
    if (value === undefined) continue;
    if (!Number.isFinite(loginomMetadataBytes(value))) {
      annotateDrop(key);
      continue;
    }
    const withinField = candidate => loginomMetadataBytes(candidate[key]) <= limit;
    const incoming = key === 'evidence' && Array.isArray(value) && Array.isArray(metadata.evidence)
      ? mergeEvidence(metadata.evidence, value) : value;
    let patch = {...metadata, [key]: incoming};
    if (fields[key] !== undefined) {
      if (key !== 'evidence') clearOmitted(patch, key);
      for (const [path, count] of Object.entries(omitted))
        if (ownsCount(key, path) && path.length <= 64 && isCount(count))
          patch = noteOmitted(patch, path, count);
    }
    const candidate = shortenField(patch, key, withinField);
    const next = withinField(candidate) && fit(candidate);
    if (next) {
      metadata = next;
      updated = true;
    } else annotateDrop(key);
  }
  return updated ? {...reply, _meta: {...reply._meta, loginom: metadata}} : reply;
}

const ownsCount = (key, path) => path === key || path.startsWith(key + '.');

function mergeEvidence(existing, updates) {
  const known = new Set(existing.map(value => JSON.stringify(value)));
  return [...existing, ...updates.filter(value => {
    const json = JSON.stringify(value);
    if (known.has(json)) return false;
    known.add(json);
    return true;
  })];
}

const deliveryTools = new Set([
  'dock_artifact_deliver',
  'dock_artifact_delivery_status',
  'dock_artifact_delivery_resume',
  'dock_artifact_delivery_cancel',
]);

export function withUploadFeedFields(tool, reply, runtimeId) {
  const result = reply.structuredContent;
  const isPackage = tool === 'dock_prepare';
  const isDelivered = deliveryTools.has(tool) && result?.state === 'settled' && result.status === 'SUCCEEDED';
  const proof = isPackage ? result?.local_package_upload : isDelivered ? result.output : undefined;
  if (proof?.status !== 'SUCCEEDED' || proof.upload_completion_verified !== true
    || proof.cleanup_complete !== true || proof.reused === true) return reply;

  const {upload_operation_id: operationId, destination} = proof;
  if (typeof operationId !== 'string' || !operationId || typeof destination !== 'string'
    || !destination.startsWith('/') || destination.endsWith('/')) return reply;

  const slash = destination.lastIndexOf('/');
  const serverName = destination.slice(slash + 1);
  // Byte admissions prefix the server filename with their opaque identity.
  const stagedName = isPackage || proof.bytes_source !== 'native_file_store';
  const name = typeof proof.source_name === 'string' ? proof.source_name
    : stagedName ? serverName.replace(/^[a-f0-9]{64}-\d+-/, '') : serverName;
  if (!name) return reply;
  const issue = isPackage && result.local_package_open === 'unconfirmed' ? 'open_unconfirmed'
    : result.result_delivery === 'refused' ? 'response_budget' : undefined;
  const upload = {operationId, name, folder: destination.slice(0, slash) || '/', destination,
    ...(runtimeId ? {runtimeId} : {}), ...(issue ? {issue} : {})};
  if (loginomMetadataBytes(upload) > LOGINOM_METADATA_FIELD_MAX_BYTES.upload) return reply;

  return {
    ...reply,
    _meta: {...reply._meta, loginomFields: {...reply._meta?.loginomFields, upload}},
  };
}
