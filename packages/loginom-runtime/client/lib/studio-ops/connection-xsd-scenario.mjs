import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {xsdScenarioSurface} from './connection-xsd-scenario-browser.mjs';

const key = 'connection.xsd.scenario';
const uncertain = 'XSD_SCENARIO_UNCONFIRMED';
const id = STUDIO_ID_SCHEMA;
const text = {type:'string',maxLength:4096};
const nonempty = {...text,minLength:1};
const endpoints = {source_node_id:id,target_node_id:id};
const ops = {
  inspect_nodes:{},
  link_xsd:{...endpoints,target_port_tid:nonempty},
};
const inputIdentity = {operation_id:id,document_id:id,workflow_id:id};
const identity = {document_id:id,workflow_id:id,action:{enum:Object.keys(ops)}};
const writable = action => action !== 'inspect_nodes';
const nodeKind = {enum:['reference','derived']};
const status = studioObjectSchema({value:{type:'integer'},name:{enum:['unconfigured','configured','error','active']}});
const link = studioObjectSchema({...endpoints,source_port:nonempty,target_port:nonempty,link_id:id});
const nodeSummary = studioObjectSchema({
  node_id:id,label:text,node_kind:nodeKind,status,ports:{type:'array',items:nonempty},
  outgoing_xsd:{type:'array',items:link},incoming_control_variables:{type:'array',items:link},
});
const result = studioObjectSchema({
  ...identity,package_saved:{const:false},
  nodes:{type:'array',items:nodeSummary},
  ...endpoints,link,target_port_tid:nonempty,linked:{const:true},
},[...Object.keys(identity),'package_saved']);

export const connectionXsdScenarioOp = {
  tool:{
    name:'dock_connection_xsd_scenario',
    description:'Use inspect_nodes to read existing XSD nodes in the current Studio scenario or submodel and link_xsd to connect an existing XSD node to a free XML input. See references/studio/connections-xsd-scenario.md.',
    inputSchema:studioObjectSchema({...inputIdentity,action:identity.action,...Object.assign({},...Object.values(ops))},
      [...Object.keys(inputIdentity),'action']),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:key,capability:key,revision:'1',timeout_ms:60_000,output_schema:result},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original receipt and the XSD nodes and links on the original Studio scenario before making another change.',
  prepare(request,context) {
    const {action} = request;
    if (!Object.hasOwn(ops,action) || Object.keys(request).some(field=>!Object.hasOwn(inputIdentity,field)
      && field!=='action' && !Object.hasOwn(ops[action],field))) throw Error('Invalid XSD scenario action fields');
    if (action==='link_xsd' && (!request.source_node_id || !request.target_node_id
      || request.source_node_id===request.target_node_id)) throw Error('Use exact, distinct scenario node IDs');
    return prepareStudioScenario(request,context,{writable:writable(action),extraTask:{writable:writable(action),actionKey:key}});
  },
  browserCode:task=>makeStudioBrowserCode(runXsdScenario,task,xsdScenarioSurface,makeStudioReceipt),
  validateReceipt({parameters},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    for (const field of ['document_id','workflow_id','action','source_node_id','target_node_id']) {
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

async function runXsdScenario(page,task,runtime,poll,evaluate,surface,receipt) {
  const {action,document_id,workflow_id} = task.parameters;
  let activeStep = 'begin';
  const call = (step,args={})=>evaluate(page,task,runtime,surface,{task,step,...args});
  const wait = (step,args,reserve=2200)=>{
    activeStep = step;
    return poll(page,task.deadline-reserve,()=>call(step,args),{label:step});
  };
  const finish = (status,state,data={},code,message)=>receipt(task,{
    actionKey:task.actionKey,status,effectPossible:state.effect,cleanupComplete:state.clean,
    output:{action,document_id,workflow_id,package_saved:false,...data},code,message,
  });
  const settle = async ()=>{
    await wait('dismiss',{},400);
    return wait('settle',{},0);
  };
  try {
    await call('begin');
    if (action==='inspect_nodes') {
      const data = await wait('inspect');
      return finish('SUCCEEDED',await settle(),data);
    }
    const {existing} = await wait('link_target');
    if (!existing) {
      const {from,to} = await wait('drag_points');
      activeStep = 'drag_begin';
      await page.mouse.move(from.x,from.y);
      if (!await call('drag_begin')) throw Error('XSD_SCENARIO_UNAVAILABLE');
      try {
        try {
          await page.mouse.down();
          let destination = to;
          await page.mouse.move(destination.x,destination.y,{steps:10});
          let rehovers = 0;
          let lastRehoverAt = Date.now();
          activeStep = 'drag_guard';
          for (;;) {
            const guard = await poll(page,task.deadline-2200,async ()=>{
              const result = await call('drag_guard',{point:destination});
              return result?.rehover && Date.now()-lastRehoverAt<250 ? null : result;
            },{label:'drag_guard'});
            if (guard.ready) break;
            if (guard.rehover) {
              if (rehovers>=3) throw Error('XSD_SCENARIO_UNCONFIRMED');
              rehovers += 1;
              lastRehoverAt = Date.now();
              await page.mouse.move(destination.x+1,destination.y,{steps:1});
              destination = guard.point;
              await page.mouse.move(destination.x,destination.y,{steps:2});
            } else {
              destination = guard.point;
              await page.mouse.move(destination.x,destination.y);
            }
          }
        } catch (error) {
          await page.keyboard.press('Escape');
          throw error;
        } finally {
          await page.mouse.up();
        }
      } catch (error) {
        const failedStep = activeStep;
        await wait('drag_cancelled',{},400);
        activeStep = failedStep;
        throw error;
      }
    }
    const data = await wait('link_proof');
    return finish('SUCCEEDED',await settle(),data);
  } catch (error) {
    const failedStep = activeStep;
    let state = {effect:task.writable,clean:false};
    try {
      state = await settle();
    } catch { /* The original scenario could not be verified. */ }
    const errorCodes = ['XSD_SCENARIO_UNAVAILABLE','XSD_NODE_NOT_FOUND','XSD_INCOMPATIBLE_PORT'];
    const reported = error?.message?.match(/\bXSD_[A-Z_]+\b/)?.[0];
    const code = errorCodes.includes(reported) ? reported : 'XSD_SCENARIO_UNCONFIRMED';
    return finish(state.effect || !state.clean ? 'AMBIGUOUS' : 'NOT_APPLIED',state,{},code,`${code} (${failedStep})`);
  }
}
