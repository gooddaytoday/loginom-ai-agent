import { isDeepStrictEqual } from 'node:util';
import {
  STUDIO_ID_SCHEMA,
  studioObjectSchema,
  prepareStudioScenario,
  makeStudioBrowserCode,
  makeStudioVerifyCode,
  makeStudioReceipt,
} from './shared-browser.mjs';
import {
  packagePropertiesSession,
  packagePropertiesInStudio,
} from './package-properties-browser.mjs';

const actionKey = 'studio.package.properties';
const id = STUDIO_ID_SCHEMA;
const text = { type: 'string', minLength: 1, maxLength: 240 };
const value = { type: 'string', maxLength: 4096 };
const bool = { type: 'boolean' };
const nullableString = { oneOf: [value, { const: null }] };
const deactivationMode = { type: 'integer', enum: [0, 1, 2] };

const PACKAGE_NAME_RE = /^[\p{L}\p{N}_]+$/u;
const SEMVER_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function isValidPackageName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 240 && PACKAGE_NAME_RE.test(name);
}

export function isValidPackageVersion(version) {
  return typeof version === 'string' && SEMVER_RE.test(version);
}

const PROPERTY_FIELDS = [
  'name',
  'version',
  'locale',
  'deactivate_upstream_on_completion',
  'binary_cmp_uniq_values',
  'use_base_package_file_storage',
  'markdown_enabled',
];

const inputSchema = studioObjectSchema(
  {
    operation_id: id,
    document_id: id,
    workflow_id: id,
    action: { enum: ['read', 'set'], description: 'Only set accepts property fields, apply, and confirm_locale_change.' },
    name: { type: 'string', maxLength: 240 },
    version: { type: 'string', maxLength: 240 },
    locale: { type: 'string', maxLength: 240 },
    deactivate_upstream_on_completion: { type: 'integer', minimum: 0, maximum: 2 },
    binary_cmp_uniq_values: bool,
    use_base_package_file_storage: bool,
    markdown_enabled: bool,
    apply: bool,
    confirm_locale_change: bool,
  },
  ['operation_id', 'document_id', 'workflow_id', 'action'],
);

const workflowRefSchema = studioObjectSchema({
  workflow_id: id,
  prefix: text,
  tab_tid: text,
  navigation_path: { type: 'array', items: studioObjectSchema({ tid: value, label: value }) },
});

const propertiesSchema = studioObjectSchema({
  name: value,
  version: value,
  locale: nullableString,
  locale_display: nullableString,
  deactivate_upstream_on_completion: deactivationMode,
  binary_cmp_uniq_values: bool,
  use_base_package_file_storage: bool,
  markdown_enabled: bool,
});

const disabledSchema = studioObjectSchema({
  name: bool,
  version: bool,
  locale: bool,
  deactivate_upstream_on_completion: bool,
  binary_cmp_uniq_values: bool,
  use_base_package_file_storage: bool,
  markdown_enabled: bool,
});

export const packagePropertiesOp = {
  mutates_package: true,
  tool: {
    name: 'dock_package_properties',
    description:
      'Read or update all PackageForm properties (name, SemVer version, locale, upstream deactivation mode, binary unique comparison, base file storage, Markdown) in Studio 7.4.2. Supports apply:false preview/cancel and confirm_locale_change. Changes stay in memory (package_saved:false). See references/studio/package-properties.md.',
    inputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  action: {
    action_key: actionKey,
    capability: actionKey,
    revision: '1',
    timeout_ms: 30_000,
    output_schema: studioObjectSchema(
      {
        document_id: id,
        workflow_id: id,
        action: { enum: ['read', 'set'] },
        applied: bool,
        cancelled: bool,
        confirmation_prompted: bool,
        confirmation_text: nullableString,
        read_only: bool,
        apply_disabled: bool,
        package_saved: { const: false },
        properties: propertiesSchema,
        disabled: disabledSchema,
        draft_validated: bool,
        workflow_ref: workflowRefSchema,
      },
      [
        'document_id',
        'workflow_id',
        'action',
        'applied',
        'cancelled',
        'confirmation_prompted',
        'confirmation_text',
        'read_only',
        'apply_disabled',
        'package_saved',
        'properties',
        'disabled',
      ],
    ),
  },
  enabled: ({ userProfile }) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const writable = request.action === 'set';
    const hasField = PROPERTY_FIELDS.some((field) => request[field] !== undefined);
    if (writable) {
      if (!hasField) throw Error('PACKAGE_PROPERTIES_REQUIRED');
      if (request.confirm_locale_change !== undefined && request.locale === undefined) {
        throw Error('PACKAGE_PROPERTIES_LOCALE_REQUIRED');
      }
    } else if (hasField || request.apply !== undefined || request.confirm_locale_change !== undefined) {
      throw Error('PACKAGE_PROPERTIES_READ_FIELDS');
    }
    const readOnly = writable &&
      context.studioWorkspace?.metadata?.workspacePreparation?.state?.package_ref?.read_only === true;
    let refusal = null;
    if (writable) {
      if (readOnly) {
        refusal = 'PACKAGE_PROPERTIES_READ_ONLY';
      } else if (request.name !== undefined && !isValidPackageName(request.name)) {
        refusal = 'PACKAGE_PROPERTIES_INVALID_NAME';
      } else if (request.version !== undefined && !isValidPackageVersion(request.version)) {
        refusal = 'PACKAGE_PROPERTIES_INVALID_VERSION';
      }
    }
    return prepareStudioScenario(request, context, {
      writable: writable && !readOnly,
      extraTask: { actionKey, writable, refusal },
    });
  },
  browserCode(task) {
    if (task.refusal) {
      const spec = {
        actionKey: task.actionKey,
        status: 'NOT_APPLIED',
        code: task.refusal,
        effectPossible: false,
        cleanupComplete: true,
      };
      return `(${makeStudioReceipt})(${JSON.stringify(task)},${JSON.stringify(spec)})`;
    }
    return makeStudioBrowserCode(
      runPackageProperties,
      task,
      makeStudioReceipt,
      packagePropertiesSession,
      packagePropertiesInStudio,
    );
  },
  verifyCode(task) {
    if (task.refusal) {
      const spec = {
        actionKey: task.actionKey,
        status: 'NOT_APPLIED',
        code: task.refusal,
        effectPossible: false,
        cleanupComplete: true,
      };
      return `async page=>(${makeStudioReceipt})(${JSON.stringify(task)},${JSON.stringify(spec)})`;
    }
    return makeStudioVerifyCode(
      runPackageProperties,
      task,
      makeStudioReceipt,
      packagePropertiesSession,
      packagePropertiesInStudio,
    );
  },
  matchesPublished(previous, prepared) {
    const outcome = previous.outcome;
    const ref = outcome?.output?.workflow_ref;
    return (
      outcome?.status === 'SUCCEEDED' &&
      Boolean(ref) &&
      isDeepStrictEqual(prepared.parameters, previous.parameters) &&
      isDeepStrictEqual(
        { ...prepared.checkpoint, workflowRef: null },
        { ...previous.checkpoint, workflowRef: null },
      ) &&
      isDeepStrictEqual(prepared.checkpoint.workflowRef, ref)
    );
  },
  validateReceipt({ parameters, checkpoint }, result) {
    if (result.status !== 'SUCCEEDED') return;
    const out = result.output;
    if (
      result.phase !== 'verified' ||
      !result.cleanup_complete ||
      out.package_saved !== false ||
      out.document_id !== parameters.document_id ||
      out.workflow_id !== parameters.workflow_id ||
      out.action !== parameters.action ||
      out.applied !== result.effect_possible
    ) {
      throw Error('Package properties receipt differs from the admitted request');
    }
    if (
      out.action === 'read' &&
      (out.applied ||
        out.cancelled ||
        out.confirmation_prompted ||
        out.confirmation_text !== null ||
        out.workflow_ref !== undefined)
    ) {
      throw Error('Package properties read receipt cannot report mutation');
    }
    if (out.action === 'set') {
      if (out.applied === out.cancelled) {
        throw Error('Package properties set receipt must be either applied or cancelled');
      }
      if (parameters.apply === false && (!out.cancelled || out.applied || out.confirmation_prompted)) {
        throw Error('Cancel-only package properties request must report cancelled without prompt');
      }
      if (
        parameters.apply !== false &&
        (!out.confirmation_prompted || parameters.confirm_locale_change !== false) &&
        (!out.applied || out.cancelled)
      ) {
        throw Error('Package properties apply request cannot report cancelled changes');
      }
      if (
        parameters.confirm_locale_change === false &&
        out.confirmation_prompted &&
        (out.applied || !out.cancelled)
      ) {
        throw Error('Declined locale confirmation cannot report applied changes');
      }
    }
    if (out.cancelled && (out.applied || result.effect_possible)) {
      throw Error('Cancelled package properties receipt cannot report applied changes');
    }
    if (out.applied) {
      if (out.cancelled || parameters.apply === false || out.read_only || out.apply_disabled) {
        throw Error('Cancelled or read-only package properties request cannot report applied changes');
      }
      if (parameters.name !== undefined && out.properties.name !== parameters.name) {
        throw Error('Applied package name does not match request');
      }
      if (parameters.version !== undefined && out.properties.version !== parameters.version) {
        throw Error('Applied package version does not match request');
      }
      if (
        parameters.locale !== undefined &&
        out.properties.locale !== parameters.locale &&
        out.properties.locale_display !== parameters.locale
      ) {
        throw Error('Applied package locale does not match request');
      }
      if (
        parameters.deactivate_upstream_on_completion !== undefined &&
        out.properties.deactivate_upstream_on_completion !==
          parameters.deactivate_upstream_on_completion
      ) {
        throw Error('Applied deactivation mode does not match request');
      }
      if (
        parameters.binary_cmp_uniq_values !== undefined &&
        out.properties.binary_cmp_uniq_values !== parameters.binary_cmp_uniq_values
      ) {
        throw Error('Applied binary comparison flag does not match request');
      }
      if (
        parameters.use_base_package_file_storage !== undefined &&
        out.properties.use_base_package_file_storage !== parameters.use_base_package_file_storage
      ) {
        throw Error('Applied base storage flag does not match request');
      }
      if (
        parameters.markdown_enabled !== undefined &&
        out.properties.markdown_enabled !== parameters.markdown_enabled
      ) {
        throw Error('Applied Markdown flag does not match request');
      }
    }
    if (out.confirmation_prompted) {
      if (
        parameters.locale === undefined ||
        typeof out.confirmation_text !== 'string' ||
        out.confirmation_text.trim().length === 0
      ) {
        throw Error('Locale confirmation receipt is missing confirmation text or locale parameter');
      }
    } else if (out.confirmation_text !== null) {
      throw Error('Unexpected confirmation text without a confirmation prompt');
    }
    if (out.workflow_ref) {
      const source = checkpoint.workflowRef;
      const actualPath = out.workflow_ref.navigation_path;
      const expectedPath = source.navigation_path;
      if (
        out.workflow_ref.workflow_id !== source.workflow_id ||
        out.workflow_ref.prefix !== source.prefix ||
        out.workflow_ref.tab_tid !== source.tab_tid ||
        !Array.isArray(actualPath) ||
        !Array.isArray(expectedPath) ||
        actualPath.length !== expectedPath.length ||
        actualPath.length < 3 ||
        actualPath[0]?.tid !== expectedPath[0]?.tid ||
        actualPath[0]?.label !== expectedPath[0]?.label ||
        actualPath[1]?.tid !== expectedPath[1]?.tid ||
        actualPath[1]?.label !== expectedPath[1]?.label ||
        actualPath[2]?.label !== out.properties.name ||
        !actualPath.slice(3).every((crumb, idx) => crumb?.label === expectedPath[idx + 3]?.label)
      ) {
        throw Error('Updated workflow_ref differs from the prepared scenario');
      }
    }
  },
  async publish(operation, { output }, { metadata, remember, save }) {
    const next = output.workflow_ref ?? null;
    const previous = metadata.workspacePreparation;
    const nextName = output.applied && output.properties?.name ? output.properties.name : null;
    const nameChanged =
      nextName !== null &&
      previous?.state?.package_ref != null &&
      previous.state.package_ref.name !== nextName;
    if (!next && !nameChanged) return;
    if (
      previous?.operation_id !== operation.checkpoint.sourceOperation ||
      previous.state.document_id !== output.document_id ||
      metadata.workflowRef?.workflow_id !== output.workflow_id
    ) {
      throw Error('The prepared package properties source changed');
    }
    const state = {
      ...previous.state,
      ...(next ? { workflow_ref: next } : {}),
      ...(nameChanged ? { package_ref: { ...previous.state.package_ref, name: nextName } } : {}),
    };
    const identity = previous.identity ? JSON.parse(previous.identity) : null;
    if (next && identity?.intent === 'existing_workflow') {
      identity.workflow_ref = { document_id: state.document_id, ...next };
    }
    metadata.workspacePreparation = {
      ...previous,
      state,
      ...(identity ? { identity: JSON.stringify(identity) } : {}),
    };
    if (next) metadata.workflowRef = next;
    try {
      if (typeof save === 'function') await save();
    } catch (error) {
      metadata.workspacePreparation = previous;
      metadata.workflowRef = previous.state.workflow_ref;
      throw error;
    }
    remember?.({ ...state, previous_workflow_ref: previous.state.workflow_ref });
  },
  uncertainCode: 'PACKAGE_PROPERTIES_UNCONFIRMED',
  inspectInstruction:
    'Inspect the original package properties operation and reopen PackageForm before retrying.',
};

async function runPackageProperties(page, task, runtime, _poll, _evaluate, makeReceipt, session, operate) {
  const actionKey = task.actionKey;
  try {
    const response = await page.evaluate(
      `(${session})((${runtime})(${JSON.stringify(task)}),${JSON.stringify(task)},${operate})`,
    );
    return makeReceipt(task, { actionKey, ...response });
  } catch {
    return makeReceipt(task, {
      actionKey,
      status: 'AMBIGUOUS',
      effectPossible: task.writable,
      cleanupComplete: false,
      code: 'PACKAGE_PROPERTIES_UNCONFIRMED',
    });
  }
}
