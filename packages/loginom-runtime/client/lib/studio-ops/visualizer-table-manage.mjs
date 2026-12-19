import {
  makeStudioBrowserCode, makeStudioReceipt, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {visualizerCardOp} from './visualizer-card.mjs';
import {chartManageSurface} from './visualizer-chart-manage-browser.mjs';
import {reportSurface, runChartReport} from './visualizer-chart-reports.mjs';
import {cubeReportSteps, runCubeReport} from './visualizer-cube-reports.mjs';
import {runTableManage, tableManageSteps} from './visualizer-table-manage-browser.mjs';
import {runTableReport, tableReportSteps} from './visualizer-table-reports.mjs';

const actionKey = 'visualizer.table.manage';
const uncertain = 'TABLE_MANAGE_UNCONFIRMED';
const actions = [
  'cards_list', 'card_create', 'card_rename', 'card_clone', 'card_copy', 'card_cut',
  'card_paste', 'card_delete', 'card_delete_all', 'report_add', 'report_show',
  'report_rename', 'report_reload', 'report_delete',
];
const {operation_id, document_id, workflow_id, node_id, output_port, view_guid} =
  visualizerCardOp.tool.inputSchema.properties;
const identity = {document_id, workflow_id, node_id, output_port};
const str = {type:'string'}, bool = {type:'boolean'}, count = {type:'integer', minimum:0};
const list = (items, maxItems) => ({type:'array', items, maxItems});
const guids = list(view_guid, 40);
const groupPath = list({type:'string', minLength:1, maxLength:120}, 12);
const card = studioObjectSchema({view_guid, name:str, kind:str, output_port});
const report = studioObjectSchema({report_id:{oneOf:[str, {type:'integer'}]}, name:str, kind:{const:'Table'}});
const placement = {view_guid, group_path:groupPath, in_reports:bool};
const payloads = {
  cards_list: {cards:list(card, 40), cards_total:count, cards_truncated:bool},
  card_create: {view_guid, name:str, kind:{const:'Table'}},
  card_rename: {view_guid, name:str},
  card_clone: {view_guid, cloned_view_guid:view_guid},
  card_copy: {view_guids:guids},
  card_cut: {view_guids:guids},
  card_paste: {target_node_id:node_id, target_output_port:output_port, pasted_view_guids:guids},
  card_delete: {deleted_view_guids:guids},
  card_delete_all: {deleted_total:count},
  report_add: {...placement, already_in_group:bool},
  report_show: {...placement, reports:list(report, 40), reports_total:count, reports_truncated:bool},
  report_rename: {...placement, name:str},
  report_reload: {...placement, reloaded:{const:true}},
  report_delete: {...placement, source_card_retained:{const:true}},
};
const codes = [
  'VISUALIZER_CARD_NOT_FOUND', 'VISUALIZER_CARD_REQUIRED', 'VISUALIZER_INCOMPATIBLE_OUTPUT',
  'VISUALIZER_PREFLIGHT', 'TABLE_CLIPBOARD_EMPTY', 'TABLE_CARD_NAME_INVALID',
  'TABLE_REPORT_GROUP_INVALID', 'TABLE_REPORT_GROUP_NOT_FOUND', 'TABLE_REPORT_GROUP_CONFLICT',
  'TABLE_REPORT_NOT_FOUND', uncertain,
];

const inputSchema = studioObjectSchema({
  operation_id, ...identity, action:{enum:actions}, view_guid,
  view_guids:{...guids, minItems:1, uniqueItems:true},
  name:{type:'string', minLength:1, maxLength:200},
  target_node_id:node_id, target_output_port:output_port,
  group_path:groupPath, create_groups:{...bool, default:true}, return_to_scenario:{...bool, default:true},
}, ['operation_id', ...Object.keys(identity), 'action']);

export const visualizerTableManageOp = {
  tool: {
    name:'dock_visualizer_table_manage',
    description:[
      'Manage Table cards and their Reports placements in Studio 7.4.2.',
      'Supply operation_id, document_id, workflow_id, node_id, output_port.',
      'cards_list, card_create(optional name), card_rename(name), card_clone, card_copy, card_cut, card_delete, card_delete_all.',
      'Select by view_guid or the only Table. Copy/cut/delete also accept view_guids (1–40).',
      'card_paste optionally takes target_node_id and target_output_port.',
      'report_add, report_show, report_rename(name), report_reload, report_delete accept group_path (up to 12 names).',
      'create_groups and return_to_scenario default true. No Save.',
    ].join(' '),
    inputSchema:{...inputSchema, description:'Refusals: '+codes.join(', ')},
    annotations:{readOnlyHint:false, destructiveHint:true, idempotentHint:false, openWorldHint:false},
  },
  action: {
    action_key:actionKey, revision:'1', capability:actionKey, timeout_ms:75_000,
    output_schema:{oneOf:actions.map(action => studioObjectSchema({
      ...identity, action:{const:action}, package_saved:{const:false}, returned_to_scenario:bool, ...payloads[action],
    }))},
  },
  enabled:({userProfile}) => Boolean(userProfile),
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original Table Manage operation before retrying.',
  prepare(request, context) {
    const {action, name, group_path, view_guids} = request;
    const rename = action.endsWith('_rename');
    const paste = action === 'card_paste';
    const allowed = {
      name:rename || action === 'card_create',
      target_node_id:paste, target_output_port:paste,
      group_path:action.startsWith('report_'), create_groups:action === 'report_add',
      view_guids:['card_copy', 'card_cut', 'card_delete'].includes(action),
      view_guid:!['cards_list', 'card_create', 'card_paste', 'card_delete_all'].includes(action),
    };
    for (const [field, applies] of Object.entries(allowed))
      if (!applies && Object.hasOwn(request, field)) throw Error('Invalid parameter for '+action+': '+field);
    if (view_guids && (request.view_guid || new Set(view_guids).size !== view_guids.length))
      throw Error('Supply unique view_guids or one view_guid.');
    if ((rename || name !== undefined) && (!name?.trim() || name.trim().length > 200))
      throw Error('TABLE_CARD_NAME_INVALID');
    if (group_path?.some(part => !part.trim() || part.trim().length > 120))
      throw Error('TABLE_REPORT_GROUP_INVALID');
    const normalized = {return_to_scenario:true, ...request};
    if (name !== undefined) normalized.name = name.trim();
    if (group_path) normalized.group_path = group_path.map(part => part.trim());
    if (action === 'report_add') {
      normalized.create_groups ??= true;
      normalized.group_path ??= [];
    }
    if (paste) {
      normalized.target_node_id ??= request.node_id;
      normalized.target_output_port ??= request.output_port;
    }
    try {
      return prepareStudioScenario(normalized, context, {extraTask:{actionKey, uncertain}});
    } catch {
      throw Error('VISUALIZER_PREFLIGHT');
    }
  },
  browserCode:task => makeStudioBrowserCode(runTableManage, task, chartManageSurface, tableManageSteps,
    tableReportSteps, cubeReportSteps, reportSurface, runTableReport, runCubeReport, runChartReport, makeStudioReceipt),
  validateReceipt({parameters:q}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const r = outcome.output;
    const selected = q.view_guids ?? (q.view_guid ? [q.view_guid] : null);
    const received = r.view_guids ?? r.deleted_view_guids;
    if (outcome.phase !== 'verified' || !outcome.cleanup_complete ||
        Object.keys(identity).some(key => r[key] !== q[key]) ||
        r.action !== q.action || r.package_saved !== false || r.returned_to_scenario !== q.return_to_scenario ||
        (q.view_guid && r.view_guid !== undefined && r.view_guid !== q.view_guid) ||
        (selected && received && (selected.length !== received.length || selected.some(id => !received.includes(id)))) ||
        (q.name !== undefined && r.name !== q.name) ||
        (q.action === 'card_paste' &&
          (r.target_node_id !== q.target_node_id || r.target_output_port !== q.target_output_port)) ||
        (q.group_path && JSON.stringify(r.group_path) !== JSON.stringify(q.group_path)))
      throw Error(uncertain);
  },
};
