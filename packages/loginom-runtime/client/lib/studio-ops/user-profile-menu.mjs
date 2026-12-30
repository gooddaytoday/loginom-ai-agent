import {mainMenuSurface, runMainMenu} from './main-menu-browser.mjs';
import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode,
  makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {userProfileDriver, runUserProfile} from './user-profile-browser.mjs';

const key = 'user_profile';
const id = description => ({...STUDIO_ID_SCHEMA, description});
const bool = {type: 'boolean'};
const command = {enum: ['menu_state', 'probe_escape', 'about_state'],
  description: 'Read profile and sidebar state, probe Escape in the open, focused profile menu, or read the active About form.'};
const tabTid = {
  type: 'string',
  pattern: '^MF;cntMain;cntWorkspace;Workspace;t\\.br;tb(-[0-9]+)?$',
  description: 'Exact data-tid of the currently active Studio workspace tab.',
};
const menuCommands = {
  btnHomePage: 'enabled', btnHelp: 'enabled', btnQA: 'enabled', btnAbout: 'enabled',
  btnChangePassword: 'enabled', btnLock: 'enabled', btnLogOut: 'enabled',
  btnAppearance: 'hidden', btnQuit: 'hidden', sepAppearance: 'hidden',
  txtVersion: 'missing', btnCheckNewVersion: 'missing', btnGoToNewVersion: 'missing',
};
const menu = studioObjectSchema({
  title_status: {enum: ['matches', 'differs', 'missing']},
  commands: studioObjectSchema(Object.fromEntries(Object.keys(menuCommands)
    .map(name => [name, {enum: ['enabled', 'disabled', 'hidden', 'missing']}]))),
  commands_match: bool,
});
const about = studioObjectSchema({
  form_tid: {type: 'string', pattern: '^MF;TF(-[0-9]+)?;About$'},
  edition: {type: 'string', minLength: 1, maxLength: 256},
  version: {type: 'string', pattern: '^[0-9]+(\\.[0-9]+){1,3}$'},
  copyright: {type: 'string', minLength: 1, maxLength: 256},
  update_status: {enum: ['new_version', 'up_to_date', 'unavailable', 'checking', 'unobserved']},
  latest_version: {type: ['string', 'null']},
});
const home = studioObjectSchema({
  title_matches: bool,
  retained_about_form_tids: {type: 'array', items: about.properties.form_tid},
});
const browserArgs = [makeStudioReceipt, mainMenuSurface, userProfileDriver, runMainMenu];

export const userProfileOp = {
  mutates_package: false,
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  tool: {
    name: 'dock_user_profile',
    description: 'Inspect the current Studio profile menu and sidebar privately. See references/studio/user-profile-menu.md.',
    inputSchema: studioObjectSchema({
      operation_id: id('Unique operation identifier.'),
      document_id: id('Document identifier from workspace preparation.'),
      workflow_id: id('Workflow identifier from workspace preparation.'),
      tab_tid: tabTid,
      command,
    }),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 10_000,
    output_schema: studioObjectSchema({
      command, document_id: STUDIO_ID_SCHEMA, tab_tid: tabTid, package_saved: {const: false},
      toolbar: studioObjectSchema({
        width: {type: 'integer', minimum: 1}, expanded: bool, avatar_visible: bool,
        caption_visible: {type: ['boolean', 'null']},
      }),
      menu_open: bool, floating_processes_visible: bool, menu, escape_kept_menu_open: {const: true}, about, home,
    }, ['command', 'document_id', 'tab_tid', 'package_saved', 'toolbar', 'menu_open', 'floating_processes_visible']),
  },
  prepare(request, context) {
    const {metadata} = context.studioWorkspace;
    const state = metadata.workspacePreparation?.state;
    const workflowId = state?.workflow_ref?.workflow_id;
    if (metadata.workspaceReady === true && state?.status === 'READY'
      && workflowId && workflowId === metadata.workflowRef?.workflow_id) {
      const current = {document_id: state.document_id, workflow_id: workflowId};
      const field = Object.keys(current).find(name => request[name] !== current[name]);
      if (field) {
        throw Error(`${field} does not match the prepared Studio scenario. `
          + 'Use the current identifiers from the latest successful dock_prepare for the intended scenario.');
      }
    }
    return prepareStudioScenario(request, context, {writable: false, extraTask: {actionKey: key, menuCommands}});
  },
  browserCode: task => makeStudioBrowserCode(runUserProfile, task, ...browserArgs),
  verifyCode: task => makeStudioVerifyCode(runUserProfile, task, ...browserArgs),
  validateReceipt({parameters, checkpoint}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const output = result.output;
    if (output.command !== parameters.command || output.document_id !== checkpoint.documentId
      || output.tab_tid !== parameters.tab_tid || output.package_saved !== false || !result.cleanup_complete
      || output.menu_open !== Boolean(output.menu)
      || (parameters.command === 'probe_escape') !== (output.escape_kept_menu_open === true)
      || parameters.command === 'probe_escape' && !output.menu_open
      || (parameters.command === 'about_state') !== Boolean(output.about)
      || output.about && (output.menu_open
        || output.about.form_tid !== 'MF;TF' + parameters.tab_tid.split(';tb')[1] + ';About')) {
      throw Error('Profile receipt differs from the admitted request');
    }
  },
  redactForLog(record) {
    if (record.parameters) return {...record, parameters: {command: record.parameters.command}, checkpoint: null};
    if (record.output) return {...record, output: {command: record.output.command, package_saved: false}};
    return record;
  },
  uncertainCode: 'USER_PROFILE_UNCONFIRMED',
  inspectInstruction: 'Inspect the active Studio tab and profile menu before requesting another action.',
};
