import {parseShareUrl, shareTargetKinds, shareTargetPatterns} from './package-open-url.mjs';
import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {runCollaborationShare, shareSurface} from './collaboration-share-browser.mjs';

const key = 'collaboration.share';
const uncertain = 'SHARE_UNCONFIRMED';
const str = {type:'string'};
const bool = {type:'boolean'};
const nullable = schema => ({oneOf:[schema,{const:null}]});
const shape = studioObjectSchema;
const packageRef = shape({path:nullable(str),persisted:bool,read_only:bool});
const base = {package_ref:packageRef,package_saved:{const:false}};
const links = {
  ...base, share_available:{const:true},saved:{const:true},absolute_url:str,relative_url:nullable(str),
  has_relative_url:bool,inputs_readonly:{const:true},target_kind:{enum:shareTargetKinds},target_path:str,
  returned_to_scenario:bool,
};
const targets = {
  package_root:['package',''], variables:['variables','variables'], references:['references','references'],
  reports:['reports','reports'], module:['module',''], workflow:['workflow','workflow'],
  connections:['connections','connections'], vendors:['vendors','vendors'],
};
const moduleTargets = ['module','workflow','connections','vendors'];
const linkKinds = ['absolute','relative'];
const browserSurface = `(rt,args)=>(${shareSurface})(rt,args,${parseShareUrl},${JSON.stringify(shareTargetPatterns)})`;
const browserArgs = [browserSurface,makeStudioReceipt];

export const collaborationShareOp = {
  tool:{
    name:'dock_collaboration_share',
    description:'Read or copy Studio 7.4.2 Share links for the active package object or a selected target. inspect_context checks the active tab’s Share button. Works with read-only packages. Copy requires an isolated headless CLI and a link_kind. By default returns to the original tab and node. Never saves the package.',
    inputSchema:{
      ...shape({
        operation_id:STUDIO_ID_SCHEMA, document_id:STUDIO_ID_SCHEMA, workflow_id:STUDIO_ID_SCHEMA,
        command:{enum:['read','copy','inspect_context']},target:{enum:['current',...Object.keys(targets)],default:'current'},
        module_id:{type:'string',pattern:'^Unit[0-9]+$'},link_kind:{enum:linkKinds},return_to_scenario:{...bool,default:true},
      },['operation_id','document_id','command']),
      allOf:[{if:{properties:{command:{const:'copy'}}},then:{required:['link_kind']}}],
    },
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  },
  action:{
    action_key:key, revision:'1',capability:key,timeout_ms:30_000,mutates_package:false,
    output_schema:{oneOf:[
      shape(links),
      shape({...links,copied_url:str,clipboard_verified:bool,panel_remained_open:{const:true}}),
      shape({...base,share_available:{const:false},saved:{const:false},notice_heading:str,notice_text:str,
        absolute_url:{const:null},relative_url:{const:null},has_relative_url:{const:false}}),
      shape({...base,package_ref:nullable(packageRef),share_button_visible:bool,share_button_disabled:nullable(bool),
        active_tab_tid:str}),
    ]},
  },
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original Share operation before retrying.',
  prepare(request,context) {
    const {command,target='current',module_id,return_to_scenario=true}=request;
    if (command==='copy' && !request.link_kind) throw Error('Copy requires link_kind');
    const [targetKind,targetSuffix]=targets[target]??[];
    return prepareStudioScenario({...request,target,return_to_scenario},context,{
      writable:false,headlessOnly:command==='copy',
      extraTask:{actionKey:key,targetKind,targetSuffix,moduleTarget:moduleTargets.includes(target),moduleId:module_id},
    });
  },
  browserCode:task=>makeStudioBrowserCode(runCollaborationShare,task,...browserArgs),
  verifyCode:task=>makeStudioVerifyCode(runCollaborationShare,task,...browserArgs),
  validateReceipt({parameters:q,checkpoint,browserTask},receipt) {
    if (receipt.status!=='SUCCEEDED') return;
    const r=receipt.output;
    const ref=r.package_ref;
    if (receipt.phase!=='verified' || r.package_saved!==false || !receipt.cleanup_complete
      || ref && (ref.path!==checkpoint.packagePath || ref.persisted!==(ref.path!==null))) throw Error(uncertain);
    if (q.command==='inspect_context') {
      if (!r.active_tab_tid || r.share_button_visible!==(typeof r.share_button_disabled==='boolean')) throw Error(uncertain);
      return;
    }
    if (!ref) throw Error(uncertain);
    if (!ref.persisted) {
      if (q.command!=='read' || r.share_available!==false || !r.notice_heading || !r.notice_text) throw Error(uncertain);
      return;
    }
    const absolute=parseShareUrl(r.absolute_url,checkpoint.origin,checkpoint.account);
    const personal=r.relative_url && parseShareUrl(r.relative_url,checkpoint.origin,checkpoint.account);
    if (!absolute || absolute.package_path!==ref.path || absolute.target_kind!==r.target_kind
      || absolute.target_path!==r.target_path || r.has_relative_url!==(r.relative_url!==null)
      || r.has_relative_url && (!personal || personal.package_path!==ref.path || personal.target_path!==r.target_path)
      || browserTask.targetKind && r.target_kind!==browserTask.targetKind
      || browserTask.moduleTarget && q.module_id && r.target_path.split('/')[0]!==q.module_id
      || q.return_to_scenario && !r.returned_to_scenario) throw Error(uncertain);
    if (q.command==='copy' && (!r.panel_remained_open || !r.copied_url
      || r.copied_url!==(q.link_kind==='relative'?r.relative_url:r.absolute_url))) throw Error(uncertain);
  },
};
