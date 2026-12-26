import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {xsdScenarioSurface} from './connection-xsd-scenario-browser.mjs';

const key = 'connection.xsd.scenario';
const uncertain = 'XSD_SCENARIO_UNCONFIRMED';
const id = STUDIO_ID_SCHEMA;
const bool = {type:'boolean'};
const text = {type:'string',maxLength:4096};
const nonempty = {...text,minLength:1};
const index = {type:'integer',minimum:0,maximum:199};
const pathMode = {enum:['relative','absolute']};
const file = studioObjectSchema({path:nonempty,path_mode:pathMode});
const settings = {label_mode:{enum:['auto','custom']},title:text,comment:text,files:{type:'array',items:file,maxItems:200}};
const selector = {connection_id:id,label:nonempty,package_name:nonempty,module_name:nonempty};
const node = {node_id:id};
const endpoints = {source_node_id:id,target_node_id:id};
const ops = {
  list_palette:{},
  add_reference:selector,
  add_derived:selector,
  inspect_nodes:{},
  read_node:node,
  update_node:{...node, settings:studioObjectSchema(settings,[]), refresh_title:bool, finish:{enum:['done','execute']},
    file_ops:{type:'array',maxItems:200,items:{oneOf:[
      studioObjectSchema({op:{const:'add'},...file.properties}),
      studioObjectSchema({op:{const:'edit'},index,...file.properties}),
      studioObjectSchema({op:{const:'remove'},index}),
      studioObjectSchema({op:{const:'move'},index,to_index:index}),
    ]}}},
  restore_node:node,
  refresh_node:node,
  view_node:node,
  link_xsd:{...endpoints,target_port_tid:nonempty,retarget:bool},
  unlink_xsd:{...endpoints,confirm:bool,cancel:bool},
  link_control_variables:endpoints,
  delete_node:{...node,confirm_delete:bool,cancel:bool},
};
const inputIdentity = {operation_id:id,document_id:id,workflow_id:id};
const identity = {document_id:id,workflow_id:id,action:{enum:Object.keys(ops)}};
const writable = action => !['list_palette','inspect_nodes','read_node'].includes(action);
const fileList = settings.files;
const nodeKind = {enum:['reference','derived']};
const status = studioObjectSchema({value:{type:'integer'},name:{enum:['unconfigured','configured','partially_configured','error','active']}});
const link = studioObjectSchema({...endpoints,source_port:nonempty,target_port:nonempty,link_id:id});
const nodeSummary = studioObjectSchema({...node,label:text,node_kind:nodeKind,status,
  ports:{type:'array',items:nonempty},outgoing_xsd:{type:'array',items:link},
  incoming_control_variables:{type:'array',items:link}});
const result = studioObjectSchema({...identity,package_saved:{const:false},
  ...node,...endpoints,port:{const:'Output_Connection-0'},node_kind:nodeKind,has_control_variables_port:bool,
  connections:{type:'array',items:studioObjectSchema({...selector,scope:{enum:['current_module','external_package']}},['label','scope'])},
  nodes:{type:'array',items:nodeSummary}, settings:studioObjectSchema(settings),
  files:fileList, enabled:studioObjectSchema({done:bool,execute:bool,view:bool}),
  use_base_file_storage_icon:bool,status,output_status:status,
  link,target_port_tid:nonempty,retargeted:bool,linked:bool,deleted:bool,cancelled:bool,viewed:bool,
},[...Object.keys(identity),'package_saved']);

export const connectionXsdScenarioOp = {
  tool:{name:'dock_connection_xsd_scenario',
    description:'Use XSD connections in the current Studio scenario or submodel. List palette and nodes first. Add references or derived nodes, configure derived file lists, and connect exact XML or control-variable ports. See references/studio/connections-xsd-scenario.md.',
    inputSchema:studioObjectSchema({...inputIdentity,action:identity.action,...Object.assign({},...Object.values(ops))},
      [...Object.keys(inputIdentity),'action']),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false}},
  action:{action_key:key,capability:key,revision:'1',timeout_ms:60_000,output_schema:result},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original receipt and the XSD nodes and links on the original Studio scenario before making another change.',
  prepare(request,context) {
    const {action} = request;
    const fields = ops[action];
    if (!fields || Object.keys(request).some(field=>!Object.hasOwn(inputIdentity,field)
      && field!=='action' && !Object.hasOwn(fields,field))) throw Error('Invalid XSD scenario action fields');
    if (fields.node_id && !request.node_id || fields.source_node_id && (!request.source_node_id
      || !request.target_node_id || request.source_node_id===request.target_node_id))
      throw Error('Use exact, distinct scenario node IDs');
    if (fields===selector && !request.connection_id && !request.label) throw Error('Select an XSD connection by ID or label');
    if (action==='delete_node' || action==='unlink_xsd') {
      const confirmed = action==='delete_node'?request.confirm_delete:request.confirm;
      if ((confirmed===true)===(request.cancel===true)) throw Error('Choose exactly one explicit confirmation or cancellation');
    }
    if (request.settings?.files && request.file_ops) throw Error('Choose settings.files or file_ops');
    return prepareStudioScenario(request,context,{writable:writable(action),extraTask:{writable:writable(action),actionKey:key}});
  },
  browserCode:task=>makeStudioBrowserCode(runXsdScenario,task,xsdScenarioSurface,makeStudioReceipt,filePlan),
  validateReceipt({parameters},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    for (const field of ['document_id','workflow_id','action','node_id','source_node_id','target_node_id']) {
      if (parameters[field]!==undefined && outcome.output[field]!==parameters[field])
        throw Error('The XSD scenario receipt differs from the admitted request');
    }
  },
  redactForLog(record) {
    const redact = value => {
      if (Array.isArray(value)) return value.map(redact);
      if (!value || typeof value!=='object') return value;
      return Object.fromEntries(Object.entries(value).map(([field,item])=>[
        field, typeof item==='string' && /(?:path|title|label|comment|package_name|module_name|expression|_tid)$/i.test(field)
          ? '[redacted]' : redact(item),
      ]));
    };
    return redact(record);
  },
};

async function runXsdScenario(page,task,runtime,poll,evaluate,surface,receipt,planFiles) {
  const request = task.parameters;
  const {action,document_id,workflow_id} = request;
  const usesPalette = ['list_palette','add_reference','add_derived'].includes(action);
  const call = (step,args={})=>evaluate(page,task,runtime,surface,{task,step,...args});
  const settleReserve = 2200;
  const wait = (step,args, reserve=settleReserve)=>poll(page,task.deadline-reserve,()=>call(step,args),{label:step});
  let paletteStep;
  const waitForPalette = async (step,label=step)=>{
    paletteStep = label;
    const data = await poll(page,task.deadline-settleReserve,async ()=>{
      const result = await call(step);
      paletteStep = result?.blocked ?? label;
      return result?.blocked ? null : result;
    },{label});
    paletteStep = undefined;
    return data;
  };
  const output = {action,document_id,workflow_id,package_saved:false};
  const finish = (status,state,data={},code,message)=>receipt(task,{actionKey:task.actionKey,status,
    effectPossible:state.effect,cleanupComplete:state.clean,output:{...output,...data},code,message});
  const maxFileSteps = 400;
  const explicitFileSteps = request.file_ops?.reduce((count,{op,index,to_index})=>
    count+(op==='move'?Math.abs(to_index-index):1),0) ?? 0;
  if (explicitFileSteps>maxFileSteps)
    return finish('NOT_APPLIED',{effect:false,clean:true},{},'XSD_SCENARIO_UNAVAILABLE');
  const settle = async ()=>{
    const transient = await call('dismiss');
    if (transient?.menu) await page.keyboard.press('Escape');
    return wait('settle',{},usesPalette?200:0);
  };
  const wizardOpenTimeout = Error('XSD_SCENARIO_UNAVAILABLE');
  const open = async ()=>{
    try {
      await wait('wizard_open');
    } catch (error) {
      if (error?.message==='Timed out waiting for wizard_open') throw wizardOpenTimeout;
      throw error;
    }
    return wait('wizard_read');
  };
  const close = async ()=>{
    await wait('wizard_button',{name:'btnClose'});
    await wait('scenario_return');
  };
  try {
    await call('begin');
    let data;
    if (action==='inspect_nodes') data = await wait('inspect');
    if (usesPalette) {
      await call('palette_open');
      data = await waitForPalette('palette_list');
      if (action!=='list_palette') {
        const point = await waitForPalette('palette_point');
        await page.mouse.click(point.x,point.y);
        const selected = await waitForPalette('palette_point');
        await page.mouse.click(selected.x,selected.y,{button:'right'});
        await waitForPalette('palette_add','palette_menu');
        data = await wait('palette_proof');
      }
    }
    if (action==='link_xsd' || action==='link_control_variables') {
      let prepared = await wait('link_target');
      if (prepared.hidden_control) {
        const point = await wait('node_menu_point');
        await page.mouse.click(point.x,point.y,{button:'right'});
        await wait('node_command',{command:'mniShowControlVariablesPort'});
        prepared = await wait('link_target');
      }
      if (!prepared.existing) {
        const {from,to} = await wait('drag_points');
        await page.mouse.move(from.x,from.y);
        await call('drag_begin');
        try {
          try {
            await page.mouse.down();
            let destination = to;
            await page.mouse.move(destination.x,destination.y,{steps:10});
            let rehovers = 0;
            let lastRehoverAt = Date.now();
            for (;;) {
              const guard = await poll(page,task.deadline-settleReserve,async ()=>{
                const result = await call('drag_guard',{point:destination});
                return result?.rehover && Date.now()-lastRehoverAt<250 ? null : result;
              },{label:'drag_guard'});
              if (guard.ready===true) break;
              if (guard.rehover===true) {
                if (rehovers>=3) throw Error('XSD_SCENARIO_UNCONFIRMED');
                rehovers += 1;
                lastRehoverAt = Date.now();
                await page.mouse.move(destination.x+1,destination.y,{steps:1});
                destination = guard.point;
                await page.mouse.move(destination.x,destination.y,{steps:2});
                continue;
              }
              destination = guard.point;
              await page.mouse.move(destination.x,destination.y);
            }
          } catch (error) {
            await page.keyboard.press('Escape');
            throw error;
          } finally {
            await page.mouse.up();
          }
        } catch (error) {
          await wait('drag_cancelled',{},400);
          throw error;
        }
      }
      data = await wait('link_proof');
    }
    if (action==='unlink_xsd' || action==='delete_node') {
      await call('remove_select');
      await wait('remove_command');
      await wait('remove_answer',{cancel:request.cancel===true});
      data = await wait('remove_proof');
    }
    if (['read_node','update_node','restore_node','refresh_node','view_node'].includes(action)) {
      await call('node_find');
      if (action==='restore_node' || action==='refresh_node') {
        const point = await wait('node_menu_point');
        await page.mouse.click(point.x,point.y,{button:'right'});
        await wait('node_command',{command:action==='restore_node'?'mniResetConfiguration':'mniUpdateConfiguration'});
        const status = await wait('node_status');
        const observed = await open();
        await close();
        data = {...status,node_id:request.node_id,files:observed.settings.files};
      } else {
        const initial = await open();
        const node_id = request.node_id;
        if (action==='read_node') {
          await close();
          data = {node_id,...initial};
        }
        if (action==='view_node') {
          await wait('wizard_button',{name:'btnView'});
          await wait('views_return');
          await wait('scenario_return');
          data = {node_id,viewed:true};
        }
        if (action==='update_node') {
          const plan = planFiles(initial.settings.files,request,maxFileSteps);
          await wait('wizard_fields',{settings:request.settings??{}});
          for (const edit of plan.steps) {
            const point = await wait('file_edit',{edit});
            if (edit.op==='remove') {
              await page.mouse.move(point.x,point.y);
              const icon = await wait('file_remove_point',{edit});
              await page.mouse.click(icon.x,icon.y);
            } else if (edit.path!==undefined) await wait('file_accept',{edit});
            await wait('wizard_read',{files:edit.expected});
          }
          if (request.refresh_title) await wait('wizard_button',{name:'trg_trgReturnDefaultConnectionTitle'});
          const pending = await wait('wizard_read',{files:plan.files});
          const {files, ...patch} = request.settings??{};
          if (Object.entries(patch).some(([field,value])=>field==='title' && request.refresh_title
            ? false : pending.settings[field]!==value)) throw Error('XSD_SCENARIO_UNCONFIRMED');
          const execute = request.finish==='execute';
          await wait('wizard_button',{name:execute?'btnExecute':'btnDone'});
          const status = await wait('node_status');
          let observed = pending;
          if (!execute) {
            await wait('scenario_return');
            observed = await open();
            try {
              if (JSON.stringify(observed.settings)!==JSON.stringify(pending.settings))
                throw Error('XSD_SCENARIO_UNCONFIRMED');
            } finally {
              await close();
            }
          }
          data = {node_id,...observed,...status};
        }
      }
    }
    if (!data) throw Error('XSD_SCENARIO_UNAVAILABLE');
    return finish('SUCCEEDED',await settle(),data);
  } catch (error) {
    // At this timeout read_node has only looked up the binding and has no wizard to clean up.
    if (action==='read_node' && error===wizardOpenTimeout)
      return finish('NOT_APPLIED',{effect:false,clean:true},{},wizardOpenTimeout.message);
    let state = {effect:false,clean:false};
    try {
      state = await settle();
    } catch {
      state.effect = task.writable;
      if (usesPalette) {
        try { await call('palette_release'); } catch { /* The browser may have disconnected. */ }
      }
    }
    const fallback = 'XSD_SCENARIO_UNCONFIRMED';
    const errorCodes = new Set([fallback,'XSD_SCENARIO_UNAVAILABLE','XSD_PALETTE_NOT_FOUND','XSD_PALETTE_AMBIGUOUS',
      'XSD_NODE_NOT_FOUND','XSD_LINK_NOT_FOUND','XSD_INCOMPATIBLE_PORT','XSD_DUPLICATE_PATH','XSD_EXTERNAL_PATH_BLOCKED']);
    const reported = error?.message?.match(/\bXSD_[A-Z_]+\b/)?.[0];
    const code = errorCodes.has(reported) ? reported : fallback;
    const message = paletteStep ? `${code} (${paletteStep})` : code;
    return finish(state.effect || !state.clean ? 'AMBIGUOUS' : 'NOT_APPLIED',state,{},code,message);
  }
}

function filePlan(original,request,maxSteps) {
  const files = [...original], steps = [];
  const clean = ({path,path_mode})=>({path,path_mode});
  const pathKey = path=>path.replaceAll('\\','/').replace(/^(?:\.\/)+/,'').replace(/\/\.\//g,'/');
  const checkPath = path=>{
    const normalized = typeof path==='string'?path.trim().replaceAll('\\','/'):'';
    if (!normalized || /:\/\/|^\/\/|[\u0000-\u001f]/u.test(normalized))
      throw Error('XSD_EXTERNAL_PATH_BLOCKED');
  };
  const checkDuplicates = list=>{
    if (new Set(list.map(file=>pathKey(file.path))).size!==list.length) throw Error('XSD_DUPLICATE_PATH');
  };
  const addStep = edit=>{
    if (files.length>200 || steps.length>=maxSteps) throw Error('XSD_SCENARIO_UNAVAILABLE');
    steps.push({...edit,expected:[...files]});
  };
  const apply = edit=>{
    const {op,index,to_index} = edit;
    if (op!=='add' && (!Number.isInteger(index) || index<0 || index>=files.length)
      || op==='move' && (!Number.isInteger(to_index) || to_index<0 || to_index>=files.length))
      throw Error('XSD_SCENARIO_UNAVAILABLE');
    if (op==='add' || op==='edit') checkPath(edit.path);
    if (op==='move') {
      const direction = Math.sign(to_index-index);
      for (let i=index;i!==to_index;i+=direction) {
        [files[i],files[i+direction]] = [files[i+direction],files[i]];
        addStep({op:direction<0?'up':'down',index:i});
      }
      return;
    }
    if (op==='remove') files.splice(index,1);
    if (op==='add') files.push(clean(edit));
    if (op==='edit') files[index] = clean(edit);
    if (op!=='remove') checkDuplicates(files);
    addStep(edit);
  };
  const requested = request.settings?.files;
  if (requested) {
    if (requested.length>200) throw Error('XSD_SCENARIO_UNAVAILABLE');
    requested.forEach(({path})=>checkPath(path));
    checkDuplicates(requested);
    const equal = (a,b)=>a.path===b.path && a.path_mode===b.path_mode;
    for (let i=files.length-1;i>=0;i--) if (!requested.some(file=>equal(file,files[i]))) apply({op:'remove',index:i});
    for (const [index,file] of requested.entries()) {
      if (!files.some(current=>equal(current,file))) apply({op:'add',...file});
      apply({op:'move',index:files.findIndex(current=>equal(current,file)),to_index:index});
    }
  }
  for (const edit of request.file_ops??[]) apply(edit);
  files.forEach(({path})=>checkPath(path));
  checkDuplicates(files);
  return {files,steps};
}
