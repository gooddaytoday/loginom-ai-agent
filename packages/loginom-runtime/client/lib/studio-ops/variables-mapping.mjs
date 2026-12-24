import {studioBrowserRuntime} from './shared-browser.mjs';
import {observeMappingFilter} from './variables-mapping-filter.mjs';
import {checkDerivedVariableOutput} from './variables-mapping-output.mjs';

const actionKey = 'studio.variables.mapping';
const id = {type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const name = {type:'string',pattern:'^[A-Za-z_][A-Za-z0-9_]{0,127}$'};
const types = {boolean:1, datetime:2, real:3, integer:4, string:5, variant:6};
const shape = (properties, required=Object.keys(properties)) => ({type:'object',additionalProperties:false,properties,required});
const scalar = [{type:'boolean'},{type:'number'},{type:'string',maxLength:4096}];
const valueSchema = {oneOf:[...scalar,{const:null},shape({type:{enum:Object.keys(types).slice(0,5)},value:{oneOf:scalar}})]};
const identity = {document_id:id,workflow_id:id,node_id:id};
const kind = {enum:['scenario','submodel','control','mapping','derived_output']};
const change = {enum:['upsert','rename','show','hide','default','add','remove','cancel_remove',
  'link','clear_links','auto_link','sync','set_autosync','inspect','find','exclude','restore']};
const port = {oneOf:[{type:'integer',minimum:0,maximum:99},{const:'control'}]};
const observedName = {type:'string',minLength:1,maxLength:128};
const count = {type:'integer',minimum:0,maximum:128};
const dataType = {enum:Object.values(types)};
const side = {enum:['source','target']};
const targetProperties = {
  origin_type:{type:'integer'},usage_type:{type:'integer'},default_usage_type:{type:'integer'},
  group:{type:'string',maxLength:40},required:{type:'boolean'},derived:{type:'boolean'},broken:{type:'boolean'},reverse_broken:{type:'boolean'},
  description:{type:'string',maxLength:1000},
};
const targetSchema = shape({name:observedName,display_name:{type:'string',maxLength:5000},type:dataType,
  source:{oneOf:[observedName,{const:null}]},...targetProperties},['name','display_name','type','source']);
const linkSchema = shape({name:observedName,source:observedName,broken:{const:true}},['name','source']);
const maxReportedLinks = 12;
const localChanges = {upsert:['name','type','value'],rename:['name','new_name'],remove:['name'],cancel_remove:['name']};
const fields = {
  scenario:localChanges,
  submodel:localChanges,
  control:{show:[],hide:[],default:['name','type','value']},
  derived_output:{inspect:['port','port_guid'],exclude:['port','port_guid','name'],restore:['port','port_guid','name'],
    remove:['port','port_guid','name'],sync:['port','port_guid']},
  mapping:{add:['port','name','type','value'],remove:['port','name'],cancel_remove:['port','name'],
    link:['port','name','source'],clear_links:['port'],
    sync:['port'],auto_link:['port'],set_autosync:['port','enabled'],inspect:['port'],find:['port','side','query']},
};

export const variablesMappingOp = {
  tool:{
    name:'dock_variables_mapping',
    description:'Edit root scenario or submodel-local user variables, show or hide a control port, set an unlinked control default, or inspect and edit variable input mappings and supported derived outputs. Use IDs from dock_prepare and dock_workspace_observe. For mapping, pass the native Input_Var index or control. For derived_output, pass the native Output_Var index and port_guid. Inspect the original operation_id when the result is uncertain.',
    inputSchema:shape({operation_id:id,...identity,kind,change,port,port_guid:id,name,new_name:name,source:name,
      type:{enum:Object.keys(types)},value:valueSchema,enabled:{type:'boolean'},side,query:{type:'string',minLength:1,maxLength:128}},
      ['operation_id',...Object.keys(identity),'kind','change']),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
  },
  action:{
    action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,
    output_schema:shape({...identity,kind,change,port_guid:id,changed:{type:'boolean'},name,new_name:name,source:{oneOf:[name,{const:null}]},
      autosync:{type:'boolean'},links:{type:'array',maxItems:maxReportedLinks,items:linkSchema}, link_count:{type:'integer',minimum:0,maximum:128},
      target:targetSchema,target_count:count,source_count:count,excluded_count:count,links_available:{type:'boolean'},
      side,match_count:count,matches_truncated:{type:'boolean'},matches:{type:'array',maxItems:maxReportedLinks,items:shape({
        name:observedName,display_name:{type:'string',maxLength:5000},
      })},
      auto_relinked:{type:'boolean'},requested_state_reached:{type:'boolean'}},
      [...Object.keys(identity),'kind','change','port_guid','changed']),
  },
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl} = studioWorkspace;
    const source = metadata.workspacePreparation;
    const state = source?.state;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || state.workflow_ref?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || state.package_ref?.read_only!==false || !state.loginom_account)
      throw Error('The active writable workflow must match the identities from dock_prepare');

    const allowed = Object.hasOwn(fields,request.kind) && Object.hasOwn(fields[request.kind],request.change)
      ? fields[request.kind][request.change] : null;
    const {operation_id,...parameters} = request;
    const optional = request.change==='inspect'?['name']:[];
    if (!allowed || Object.keys(parameters).some(key=>!Object.hasOwn(identity,key) && !['kind','change',...allowed,...optional].includes(key))
      || allowed.some(key=>!Object.hasOwn(parameters,key)))
      throw Error('Supply the fields required for the selected variable change. Use explicit null for NULL.');
    if (['name','source','new_name'].some(key=>Object.hasOwn(parameters,key) && !/^[A-Za-z_][A-Za-z0-9_]{0,127}(?![\s\S])/.test(parameters[key])))
      throw Error('Use a Latin variable Name starting with a letter or underscore');
    if (allowed.includes('value') && (!Object.hasOwn(types,parameters.type) || !matchesValue(parameters.type,parameters.value)))
      throw Error('The value must match the declared variable type');
    if (parameters.change==='find' && (!parameters.query.trim() || /[\u0000-\u001f]/u.test(parameters.query)))
      throw Error('Enter a nonblank single-line label fragment');
    // JSON serializes negative zero as zero. Keep the requested value canonical.
    if (Object.is(parameters.value,-0)) parameters.value = 0;
    if (parameters.type==='variant' && Object.is(parameters.value?.value,-0))
      parameters.value = {...parameters.value,value:0};
    if (parameters.kind==='derived_output' && !Number.isInteger(parameters.port))
      throw Error('A derived variable output requires its observed native output index and port GUID');
    const {origin,pathname} = new URL(loginomUrl);
    const checkpoint = {source:source.operation_id, sessionId:metadata.sessionId, account:state.loginom_account,
      workflowRef:state.workflow_ref, origin, pathname, build:state.target.loginom_build};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters,types,actionKey,maxReportedLinks}};
  },
  browserCode: task => `(${runVariablesMapping.toString()})(page,${JSON.stringify(task)},
    input => {
      class Refusal extends Error {}
      try {
        return (${inspectVariablesMapping.toString()})(input,(${studioBrowserRuntime.toString()})(input.task),
          ${observeMappingFilter.toString()},Refusal);
      } catch (error) {
        if (error instanceof Refusal) return {refusal:error.message};
        throw error;
      }
    },${checkDerivedVariableOutput.toString()})`,
  verifyCode(task) {
    return `async page => ${this.browserCode({...task,verifyOnly:true})}`;
  },
  validateReceipt({parameters},outcome) {
    if (outcome.status==='SUCCEEDED' && ([...Object.keys(identity),'kind','change','name','new_name'].some(key=>outcome.output[key]!==parameters[key])
      || parameters.port_guid!==undefined && outcome.output.port_guid!==parameters.port_guid
      || parameters.change==='set_autosync' && outcome.output.autosync!==parameters.enabled))
      throw Error('The verified variable operation differs from the admitted request');
    if (outcome.status==='SUCCEEDED' && parameters.change==='inspect'
      && (outcome.output.changed || outcome.output.target?.name.toUpperCase()!==parameters.name?.toUpperCase()))
      throw Error('The inspected target differs from the admitted request');
    if (outcome.status==='SUCCEEDED' && parameters.change==='find'
      && (outcome.output.changed || outcome.output.side!==parameters.side || !outcome.output.matches
        || outcome.output.matches.length>Math.min(outcome.output.match_count,maxReportedLinks)
        || outcome.output.matches_truncated!==(outcome.output.matches.length<outcome.output.match_count)))
      throw Error('The filter receipt differs from the admitted request');
  },
  redactForLog(outcome) {
    if (!['inspect','find'].includes(outcome.output?.change)) return outcome;
    const {target,links,name,matches,...output} = outcome.output;
    return {...outcome,output};
  },
  uncertainCode:'VARIABLE_MAPPING_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation_id. If recovery is offered, observe the prepared workflow and use accept_observed_state for that same operation.',
};

function matchesValue(type,value) {
  if (value===null) return true;
  switch (type) {
    case 'boolean': return typeof value==='boolean';
    case 'string': return typeof value==='string' && value.length<=4096;
    case 'integer': return Number.isSafeInteger(value) || typeof value==='string' && /^-?(?:0|[1-9]\d{0,18})(?![\s\S])/.test(value)
      && value!=='-0' && BigInt(value)>=-(2n**63n) && BigInt(value)<2n**63n;
    case 'real': return Number.isFinite(value);
    case 'datetime': {
      // The native datetimefield accepts seconds. A zero fraction is lossless.
      if (typeof value!=='string' || !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.000)?(?![\s\S])/.test(value)) return false;
      const d = new Date(value+'Z');
      return Number.isFinite(+d) && d.toISOString()===(value.length===19?value+'.000Z':value+'Z');
    }
    case 'variant': return value && Object.hasOwn(types,value.type) && value.type!=='variant' && value.value!==null
      && matchesValue(value.type,value.value);
    default: return false;
  }
}

async function runVariablesMapping(page,task,inspect,checkOutput) {
  const {kind,change,name,new_name,source,type,value,enabled,document_id,workflow_id,node_id} = task.parameters;
  const derivedOutput = kind==='derived_output';
  const visibilityChange = change==='show' || change==='hide';
  const automatic = change==='set_autosync';
  const synchronization = automatic || change==='sync' || change==='auto_link';
  const wantedVisible = change==='show';
  const proofKey = Symbol.for('loginom-dock.variables-mapping-proof.v1');
  let effect = false;
  let started = false;
  let cleanup = true;
  let portGuid = task.parameters.port_guid;
  let originalEdges;
  let before;
  let draft;
  let matches;
  let donePending = false;
  let lastStep = task.verifyOnly?'verify':'start';
  const safeSteps = new Set([
    'start','target','dismiss_hover','node_menu','port_menu','open','links_mode_active','links_mode','inventory',
    'refresh_sources','sources_refreshed',
    'autosync_state','row','add','edit','editor','name','label','type','null','value','apply','exclude','remove',
    'confirm_remove','decline','clear_links','confirm_clear_links','clear_links_state','link_start','link_end',
    'auto_link','sync','set_autosync','filter_field','filter_matches','clear_filter_field','clear_target_filter',
    'done','close','confirm_close','closed_wizard','surface','escape_editor','escape_menu','verify','unknown',
  ]);
  const stepAliases = {
    show:'node_menu',hide:'node_menu',type_picker:'type',type_choice:'type',variant_picker:'type',variant_choice:'type',
    toggle_null:'null',boolean:'value',boolean_picker:'value',boolean_choice:'value',filter_results:'filter_matches',
  };
  class Refusal extends Error {}
  // Keep time for closing owned surfaces inside the original browser deadline.
  let deadline = task.deadline-Math.min(5000,Math.floor((task.deadline-Date.now())/2));
  const surfaces = ['graph','editor','node','port','deactivate','confirm_remove','confirm_clear_links',
    'wizard','wizard_error','cancel_wizard'];
  const captureProof = changed => {
    page[proofKey] = {operationId:task.operationId,sessionId:task.sessionId,portGuid,before,draft,matches,changed,originalEdges};
  };
  const observe = async (step,detail) => {
    const observed = await page.evaluate(inspect,{task,step,detail});
    if (typeof observed?.refusal==='string') throw new Refusal(observed.refusal);
    return observed;
  };
  const wait = async (step,detail,until=deadline) => {
    const stage = stepAliases[step]??step;
    lastStep = safeSteps.has(stage)?stage:'unknown';
    const end = step==='closed_wizard'?until:Math.min(until,Date.now()+4000);
    while (Date.now()<end) {
      const result = await observe(step,detail);
      if (step==='port_menu' && result?.dismiss_tooltip) {
        await page.mouse.move(1,1);
      } else if (result!==null) return result;
      await page.waitForTimeout(60);
    }
    const buttons = step==='clear_links' ? await observe('clear_links_diagnostics').catch(()=>null) : null;
    throw new Refusal('Timed out waiting for '+step+(buttons ? ' (visible button TID suffixes: '+buttons+')' : ''));
  };
  const require = (condition,message) => {if (!condition) throw new Refusal(message);};
  const click = async (step,detail,options={},end) => {
    const point = await wait(step,detail,end);
    if (end!==undefined) require(Date.now()<end,'Timed out waiting for '+step);
    if (step==='show' || step==='hide' || step==='done') {
      captureProof(true);
      effect = true;
    }
    if (step==='done') donePending = true;
    await page.mouse.click(point.x,point.y,options);
  };
  const untilSurface = async (expected,{end=Date.now()+4000,opening=false}={}) => {
    lastStep = 'surface';
    const limit = Math.min(deadline,end);
    while (Date.now()<limit) {
      const surface = await observe('surface',opening);
      if (expected.includes(surface)) return surface;
      const remaining = limit-Date.now();
      if (remaining>0) await page.waitForTimeout(Math.min(60,remaining));
    }
    throw new Refusal('The expected Studio surface did not appear');
  };
  const inventory = async () => {
    lastStep = 'inventory';
    const end = Math.min(deadline,Date.now()+4000);
    let previous, since, valueRefusal;
    while (Date.now()<end) {
      const observation = await observe('inventory');
      if (observation) valueRefusal = observation.valueRefusal;
      const next = valueRefusal ? null : observation;
      if (!next || !same(next,previous)) {
        previous = next;
        since = Date.now();
      } else if (Date.now()-since>=(synchronization || derivedOutput?200:0)) return next;
      await page.waitForTimeout(60);
    }
    throw new Refusal(valueRefusal ?? 'The variable inventory did not settle');
  };
  const open = async () => {
    const target = await wait('target');
    require(target.visible && (!portGuid || target.guid===portGuid),'The requested variable port is unavailable');
    portGuid = target.guid;
    if (derivedOutput) {
      originalEdges ??= target.edges;
      require(same(originalEdges,target.edges),'The original graph edges changed');
    }
    const rightClick = {button:'right'};
    await click('port_menu',null,rightClick);
    await click('open');
    const end = Math.min(deadline,Date.now()+4000);
    const openingSurfaces = ['wizard','deactivate','port_locked'];
    let surface = await untilSurface(openingSurfaces,{end,opening:true});
    while (surface==='port_locked') {
      if (await untilSurface(['graph','port'],{end})==='port') {
        await wait('escape_menu',null,end);
        require(Date.now()<end,'Timed out waiting for escape_menu');
        await page.keyboard.press('Escape');
        await untilSurface(['graph'],{end});
      }
      await page.waitForTimeout(Math.min(250,Math.max(0,end-Date.now())));
      await click('port_menu',null,rightClick,end);
      await click('open',null,{},end);
      surface = await untilSurface(openingSurfaces,{end,opening:true});
    }
    require(surface==='wizard','Studio requires deactivating the node before editing this port');
    if (kind==='mapping') {
      const linksMode = await wait('links_mode_active');
      if (linksMode==='unavailable') {
        require(!['link','clear_links','sync','auto_link'].includes(change),'There is no connected variable source to configure links');
      } else if (!linksMode) await click('links_mode');
    }
    const state = await inventory();
    if (derivedOutput && state.sources.length===0) {
      const refresh = await wait('refresh_sources');
      if (refresh==='populated') return inventory();
      if (refresh) {
        await page.mouse.click(refresh.x,refresh.y);
        await wait('sources_refreshed');
        return inventory();
      }
    }
    return state;
  };
  const close = async () => {
    deadline = task.deadline;
    let surface = await untilSurface(surfaces);
    if (surface==='editor') {
      const cancel = await wait('escape_editor');
      if (cancel===true) await page.keyboard.press('Escape');
      else await page.mouse.click(cancel.x,cancel.y);
      surface = await untilSurface(['wizard','wizard_error','graph']);
    }
    if (surface==='node' || surface==='port') {
      await wait('escape_menu');
      await page.keyboard.press('Escape');
      surface = await untilSurface(['graph']);
    }
    if (['deactivate','confirm_remove','confirm_clear_links'].includes(surface)) {
      await click('decline');
      surface = await untilSurface(['graph','wizard','wizard_error']);
    }
    if (surface==='wizard' || surface==='wizard_error') {
      await click('close');
      surface = await untilSurface(['graph','cancel_wizard']);
    }
    if (surface==='cancel_wizard') {
      await click('confirm_close');
      surface = await untilSurface(['graph']);
    }
    require(surface==='graph','The original prepared graph could not be confirmed');
    await wait('closed_wizard');
    if (derivedOutput && originalEdges)
      require(same(originalEdges,(await wait('target')).edges),'The original graph edges changed');
  };
  const result = (status,error,output={}) => ({
    action_key:task.actionKey,action_revision:'1',operation_id:task.operationId,
    status,phase:status==='SUCCEEDED'?'verified':effect?'unverified':'preconditions',
    effect_possible:effect || !cleanup,cleanup_complete:cleanup,trace:[],output,error,
  });
  const succeeded = (changed,details) => result('SUCCEEDED',null,{
    document_id,workflow_id,node_id,kind,change,port_guid:portGuid,changed,
    ...(name?{name}:{}),...(new_name?{new_name}:{}),...details,
  });
  const success = (changed,details={}) => {
    if (!task.verifyOnly) page[proofKey].confirmed = true;
    return succeeded(changed,details);
  };
  const isMapping = kind==='mapping' || derivedOutput;
  const same = (left,right) => JSON.stringify(left)===JSON.stringify(right);
  const withoutIds = ({rows,...inventory}) => ({...inventory,rows:rows.map(({id,...row})=>row)});
  const targetRow = state => state.rows.find(row=>row.name.toUpperCase()===name?.toUpperCase());
  const renamedLabel = old => old.label===old.name?new_name:old.label;
  const links = state => state.rows.flatMap(row=>row.source?[{
    name:row.name,source:row.source,
    ...((change==='inspect' || change==='find') && row.broken===true?{broken:true}:{}),
  }]:[]);
  const mappingOutput = state => {
    const actual = links(state);
    return {autosync:state.autosync,links:actual.slice(0,task.maxReportedLinks),link_count:actual.length};
  };
  const confirmed = (state,changed) => {
    if (!isMapping) return success(changed);
    const details = mappingOutput(state);
    if (change==='link') details.source = targetRow(state).source;
    if (change==='clear_links') {
      details.auto_relinked = details.link_count>0;
      details.requested_state_reached = !details.auto_relinked;
    }
    if (derivedOutput) details.excluded_count = state.rows.filter(row=>row.group==='Исключенные').length;
    if (change==='inspect') {
      const target = targetRow(state);
      if (target) details.target = {name:target.name,display_name:target.label,type:target.type,source:target.source,...target.properties};
      details.source_count = state.sources.length;
      details.target_count = state.rows.length;
      details.links_available = state.linksAvailable;
      if (!state.autosyncAvailable) delete details.autosync;
    }
    if (change==='find') {
      details.side = task.parameters.side;
      details.match_count = matches.length;
      details.matches = [];
      // Count the receipt, including adjacent links, in both MCP copies.
      // Keep space for the public envelope around an inspected receipt.
      // The Playwright MCP sandbox has no TextEncoder.
      for (const match of matches.slice(0,task.maxReportedLinks)) {
        const candidate = [...details.matches,match];
        const serialized = succeeded(false,{...details,matches:candidate,matches_truncated:candidate.length<matches.length});
        const text = JSON.stringify(serialized);
        const receipt = JSON.stringify({content:[{type:'text',text}],structuredContent:serialized});
        let bytes = 0;
        for (const character of receipt) {
          const point = character.codePointAt(0);
          bytes += point<=0x7f?1:point<=0x7ff?2:point<=0xffff?3:4;
        }
        if (bytes>42_000) break;
        details.matches.push(match);
      }
      details.matches_truncated = details.matches.length<matches.length;
    }
    return success(changed,details);
  };
  const civil = text => text.length===19?text+'.000':text;
  const canonical = (type,value) => {
    if (value===null) return null;
    if (type==='variant') return [task.types[value.type],canonical(value.type,value.value)];
    if (type==='integer') return String(BigInt(value));
    if (type==='datetime') return civil(value);
    return value;
  };
  const wanted = type===undefined ? undefined : canonical(type,value);
  const editRow = async old => {
    const edit = Boolean(old);
    if (edit) await click('row',{name:old.name});
    await click(edit?'edit':'add',old?.name);
    const editor = await wait('editor',old?.name);
    const fill = async (key,text,options) => {
      const {field} = await wait(key,options);
      const input = page.locator(field);
      require(await input.count()===1,'The variable editor field is not unique');
      const fieldTimeout = () => {
        require(Date.now()<deadline,'The variable editor deadline expired');
        return Math.min(1500,Math.max(1,deadline-Date.now()));
      };
      await input.fill(text,{timeout:fieldTimeout()});
      await input.press('Tab',{timeout:fieldTimeout()});
    };
    if (change==='rename') {
      await fill('name',new_name);
      await fill('label',renamedLabel(old));
      await click('apply',{name:new_name,type:old.type,isNull:old.value===null});
      await untilSurface(['wizard']);
      return;
    }
    require(!editor.disabled,'The type or value of this variable is locked');
    if (!edit) {
      await fill('name',name);
      await fill('label',name);
    }
    if (editor.type!==task.types[type]) {
      await click('type_picker');
      await click('type_choice',task.types[type]);
    }
    const selected = await wait('editor');
    require(selected.type===task.types[type] && !selected.disabled,'The variable type was not selected');
    if (selected.isNull!==(value===null)) await click('toggle_null');
    if (value!==null) {
      const scalar = type==='variant'?value:{type,value};
      if (type==='variant') {
        await click('variant_picker');
        await click('variant_choice',task.types[scalar.type]);
      }
      if (scalar.type==='boolean') {
        if (type==='variant') {
          await click('boolean_picker');
          await click('boolean_choice',scalar.value);
        } else await click('boolean',scalar.value);
      } else {
        const text = scalar.type==='real'?scalar.value.toLocaleString('en-US',{useGrouping:false,maximumSignificantDigits:21})
          : scalar.type==='datetime'?civil(scalar.value).replace(/\.000$/,''):String(scalar.value);
        await fill('value',text,{type:scalar.type,variant:type==='variant'});
      }
    }
    await click('apply',old?.name??name);
    await untilSurface(['wizard']);
  };
  const clearLinks = async () => {
    await click('clear_links');
    if (await wait('clear_links_state')==='confirm_clear_links') {
      await click('confirm_clear_links');
      await untilSurface(['wizard']);
      await wait('clear_links_state');
    }
  };
  const findLabels = async state => {
    const {query} = task.parameters;
    const fill = async (step,value) => {
      const input = page.locator(await wait(step,query));
      require(await input.count()===1,'The label filter is not unique');
      const timeout = () => {
        require(Date.now()<deadline,'The variable filter deadline expired');
        return Math.min(1500,Math.max(1,deadline-Date.now()));
      };
      await input.fill(value,{timeout:timeout()});
      await input.press('Tab',{timeout:timeout()});
    };
    await fill('filter_field',query);
    matches = await wait('filter_results',query);
    if (task.parameters.side==='target') await click('clear_target_filter',query);
    else await fill('clear_filter_field','');
    await wait('filter_results','');
    require(same(await inventory(),state),'The original variable inventory changed after clearing the filter');
  };
  const dragLink = async (fromName,toName) => {
    const from = await wait('link_start',{name:fromName});
    await page.mouse.move(from.x,from.y);
    try {
      await page.mouse.down();
      const to = await wait('link_end',{name:toName});
      await page.mouse.move(to.x,to.y,{steps:10});
    } finally {await page.mouse.up();}
  };
  const check = (before,snapshot,readback) => {
    const old = targetRow(before);
    if (derivedOutput) {
      if (readback) require(same(withoutIds(snapshot),withoutIds(draft)),'The output mappings changed after reopening');
      else checkOutput(change,before,snapshot,old,require);
      return;
    }
    // Studio can compact numeric IDs when reopening the port. Name is the
    // persistent identity, while ID is useful within a single wizard.
    const identity = ({id,...row}) => readback?row:{id,...row};
    const current = targetRow(snapshot);
    const comparable = row => {
      const {source,value,broken,reverseBroken,...definition} = identity(row);
      return definition;
    };
    const inventoryChanged = 'The output inventory changed beyond its links';
    if (change==='rename') {
      const expected = before.rows.map(row=>identity(row===old?{...row,name:new_name,label:renamedLabel(old)}:row));
      require(same(snapshot.rows.map(identity),expected),'The renamed variable or one of its neighbors changed');
      return;
    }
    if (synchronization) {
      require(snapshot.autosync===(automatic?enabled:before.autosync) && same(snapshot.sources,before.sources),
        'The sources or automatic synchronization setting changed');
      if (readback) {
        require(draft && same(withoutIds(snapshot),withoutIds(draft)),
          'The synchronized mappings changed after reopening');
        return;
      }
      if (automatic && !enabled) {
        require(same(snapshot.rows,before.rows),inventoryChanged);
        return;
      }
      const autoLink = change==='auto_link';
      const nativeSync = change==='sync' || automatic && enabled;
      const sourceByName = new Map(before.sources.map(source=>[source.name,source]));
      const obsolete = row => nativeSync && row.origin===0 && row.derived===false && row.required===false
        && row.group==='' && (!row.source || row.broken===true && !sourceByName.has(row.source));
      const compatible = (source,row) => source.type===row.type || row.type===6 || source.type===4 && row.type===3;
      const available = new Map(before.sources.map(source=>[source.name,source]));
      for (const row of before.rows) available.delete(row.source);
      const namePairs = new Map();
      if (autoLink) {
        const byFoldedName = new Map([...available.values()].map(source=>[source.name.toUpperCase(),source]));
        for (const row of before.rows) {
          const source = byFoldedName.get(row.name.toUpperCase());
          if (!row.source && source && compatible(source,row)) {
            namePairs.set(row.name,source.name);
            available.delete(source.name);
          }
        }
      }
      const byName = new Map(snapshot.rows.map(row=>[row.name,row]));
      for (const previous of before.rows) {
        const row = byName.get(previous.name);
        if (!row && obsolete(previous)) continue;
        require(row && same(comparable(row),comparable(previous)),inventoryChanged);
        if (autoLink) {
          require(row.broken===previous.broken && row.reverseBroken===previous.reverseBroken,
            'Automatic linking changed broken-link flags');
          const preferred = namePairs.get(row.name);
          if (preferred) {
            require(row.source===preferred,'Automatic linking did not prefer the compatible Name');
          } else if (row.source!==previous.source) {
            const source = available.get(row.source);
            require(!previous.source && source && compatible(source,row) && row.label
              && source.label?.toUpperCase()===row.label.toUpperCase(),
              'Automatic linking changed a previous pair or linked incompatible labels');
            available.delete(row.source);
          }
        }
        if (nativeSync && row.source!==previous.source) {
          require(!previous.source || previous.broken===true && !sourceByName.has(previous.source),
            'Synchronization changed an existing live pair');
          const source = sourceByName.get(row.source);
          require(!row.source || source?.type===row.type && source.name.toUpperCase()===row.name.toUpperCase(),
            'Synchronization did not match the previously unlinked target by Name and type');
        }
        if (!row.source && !previous.source) require(same(row.value,previous.value),'An unlinked variable value changed');
        byName.delete(row.name);
      }
      require((change!=='auto_link' || byName.size===0) &&
        [...byName.values()].every(row=>snapshot.sources.some(source=>source.name===row.source && source.type===row.type)),
        'Synchronization added a target without a matching source');
      return;
    }
    if (change==='link') {
      const remaining = new Map(snapshot.rows.map(row=>[row.name.toUpperCase(),row]));
      for (const previous of before.rows) {
        const key = previous.name.toUpperCase();
        const row = remaining.get(key);
        if (!row) {
          // Studio removes the same-name passthrough when its source is reassigned with autosync on.
          require(before.autosync===true && previous!==old && previous.source===source
            && key===source.toUpperCase(),inventoryChanged);
          continue;
        }
        remaining.delete(key);
        require(same(comparable(row),comparable(previous)),inventoryChanged);
        if (previous===old) {
          require(row.source===source,'The requested mapping link was not verified');
          continue;
        }
        const expected = previous.source===source?null:previous.source;
        require(row.source===expected,inventoryChanged);
        if (!previous.source && !row.source)
          require(same(row.value,previous.value),inventoryChanged);
      }
      require(remaining.size===0,inventoryChanged);
      require(before.autosync!==false || snapshot.autosync===false,'The automatic synchronization setting changed');
      return;
    }
    if (change==='clear_links') {
      require(same(snapshot.rows.map(comparable),before.rows.map(comparable)),
        inventoryChanged);
      for (const [index,row] of snapshot.rows.entries()) {
        const previous = before.rows[index];
        if (!previous.source && !row.source)
          require(same(row.value,previous.value),'An unlinked variable value changed');
      }
      if (!readback)
        require(!links(snapshot).length,'Studio did not clear the links in the wizard');
      return;
    }
    const survivors = rows => rows.filter(row=>row.name!==(old?.name??name)).map(identity);
    require(same(survivors(snapshot.rows),survivors(before.rows)),'A neighboring variable changed');
    if (change==='remove') {
      require(!current && (!isMapping || snapshot.autosync===false),'Variable deletion or autosync was not verified');
    } else {
      require(current?.name===(old?.name??name) && current.type===task.types[type] && same(current.value,wanted)
        && current.label===(old?.label??name)
        && (!old || (readback || current.id===old.id) && same(current.metadata,old.metadata))
        && current.source===null,'The typed variable or its metadata did not match');
    }
  };
  try {
    const proof = task.verifyOnly ? page[proofKey] : null;
    if (task.verifyOnly) {
      require(proof?.operationId===task.operationId && proof.sessionId===task.sessionId
        && proof.changed===!task.verifyNoOp && proof.portGuid,'The original variable port proof is unavailable');
      ({portGuid,before,draft,originalEdges} = proof);
      effect = proof.changed;
    } else {
      delete page[proofKey];
    }
    await wait('start',task.verifyOnly?portGuid:undefined);
    started = true;
    if (task.verifyOnly) {
      if (visibilityChange) {
        const target = await wait('target',wantedVisible);
        require(target.guid===portGuid && (wantedVisible || same(target.edges,before.edges)),
          'The original control port or its graph changed');
        return success(effect);
      }
      const after = await open();
      if (effect) {
        check(before,after,true);
        if (change==='clear_links' && !proof.confirmed)
          require(!links(after).length,'The original link clear could not be confirmed');
      } else {
        require(same(withoutIds(before),withoutIds(after)),'The original variable inventory changed');
        if (change==='find') {
          await findLabels(after);
          require(same(matches,proof.matches),'The original label search results changed');
        }
      }
      await close();
      return confirmed(after,effect);
    }
    if (visibilityChange) {
      before = await wait('target');
      portGuid = before.guid;
      const changed = before.visible!==wantedVisible;
      if (changed) {
        lastStep = 'dismiss_hover';
        const label = await observe('dismiss_hover');
        if (label) await page.mouse.click(label.x,label.y);
        await click('node_menu',null,{button:'right'});
        await click(change);
        await untilSurface(['graph']);
        const after = await wait('target',wantedVisible);
        require(after.guid===portGuid && (wantedVisible || same(after.edges,before.edges)),
          'The original control port or its graph changed');
      } else captureProof(false);
      return success(changed);
    }
    before = await open();
    if (automatic) require(await wait('autosync_state')===before.autosync,'The automatic synchronization setting changed');
    const old = targetRow(before);
    if (change==='inspect' || change==='find') {
      if (change==='inspect' && name) require(old,'The requested variable is unavailable');
      if (change==='find') await findLabels(before);
      await close();
      captureProof(false);
      return confirmed(before,false);
    }
    if (change==='default') {
      require(old && old.source===null && old.type===task.types[type],
        'An existing unlinked control variable of the requested type is required');
    }
    if (change==='add') require(!old,'An output variable already uses this Name');
    if (change==='rename') require(old && !before.rows.some(row=>row!==old && row.name.toUpperCase()===new_name.toUpperCase()),
      'Renaming requires an existing variable and a free new Name');
    if (change==='link')
      require(old && before.sources.some(row=>row.name===source),'A unique source and target are required');
    const unchanged = change==='remove'&&!old || change==='clear_links'&&!links(before).length
      || change==='link'&&old.source===source
      || automatic && before.autosync===enabled
      || change==='rename' && old.name===new_name
      || ['upsert','default'].includes(change) && old?.type===task.types[type] && same(old.value,wanted);
    if (unchanged) {
      await close();
      captureProof(false);
      return confirmed(before,false);
    }
    if (derivedOutput && ['exclude','restore','remove'].includes(change)) {
      require(old && (change==='restore' ? old.group==='Исключенные' &&
        before.sources.some(row=>row.name.toUpperCase()===old.name.toUpperCase() && row.type===old.type)
        : old.group===''), 'The addressed output row or its source is unavailable');
      if (change==='exclude') {
        await click('row',{name:old.name});
        await click('exclude',{name:old.name});
      } else {
        require(change==='restore' || old.usage===0 && old.required===false,'The output row is in use');
        await click('remove',{name:old.name});
        const remaining = await inventory();
        require(!targetRow(remaining) && same(remaining.rows,before.rows.filter(row=>row!==old))
          && same(remaining.sources,before.sources),'Another output row or source changed during removal');
        if (change==='restore') {
          await click('sync');
          require((await inventory()).autosync===remaining.autosync,'Restoring a row changed the automatic synchronization setting');
        }
      }
    } else if (change==='remove' || change==='cancel_remove') {
      require(old,'The requested variable is unavailable');
      await click('row',{name:old.name});
      await click('remove',{name:old.name});
      if (await untilSurface(['wizard','confirm_remove'])==='confirm_remove') {
        await click(change==='cancel_remove'?'decline':'confirm_remove');
        await untilSurface(['wizard']);
      }
      if (change==='cancel_remove') {
        await close();
        deadline = task.deadline-Math.min(5000,Math.floor((task.deadline-Date.now())/2));
        const after = await open();
        require(same(withoutIds(before),withoutIds(after)),'The original inventory changed after cancellation');
        await close();
        captureProof(false);
        return confirmed(after,false);
      }
    } else if (change==='link') {
      if (old.source || before.rows.some(row=>row.source===source)) {
        await clearLinks();
        for (const row of before.rows) {
          if (row!==old && row.source && row.source!==source) await dragLink(row.source,row.name);
        }
      }
      await dragLink(source,old.name);
    } else if (change==='clear_links') {
      await clearLinks();
    } else if (change==='sync' || change==='auto_link') {
      await click(change);
    } else if (automatic) {
      await click('set_autosync',before.autosync);
    } else {
      await editRow(old);
    }

    draft = await inventory();
    check(before,draft,false);
    if (synchronization && same(before,draft)) {
      await close();
      captureProof(false);
      return confirmed(before,false);
    }
    await click('done');
    const postDone = await untilSurface(['graph','wizard_error']);
    donePending = false;
    if (postDone==='wizard_error') {
      cleanup = false;
      await close();
      cleanup = true;
      effect = false;
      captureProof(false);
      return result('NOT_APPLIED',{
        code:'VARIABLE_MAPPING_REFUSED',
        message:'Studio rejected saving the variable port changes [stage=done cleanup=ok]',
      });
    }
    await wait('closed_wizard');
    // Studio may reattach same-name links as soon as the wizard reopens.
    if (change==='clear_links') page[proofKey].confirmed = true;
    const after = await open();
    check(before,after,true);
    await close();
    return confirmed(after,true);
  } catch (error) {
    const stage = lastStep;
    let cleanupStage = cleanup?'skipped':stage;
    if (started && cleanup) {
      try {
        deadline = task.deadline;
        if (donePending) await untilSurface(['graph'],{end:Date.now()+1000}).catch(()=>{});
        await close();
        cleanupStage = 'ok';
      } catch {
        cleanup = false;
        cleanupStage = lastStep;
      }
    }
    const suffix = ' [stage='+stage+' cleanup='+cleanupStage+']';
    const message = error instanceof Refusal ? error.message : 'The Studio variable operation failed';
    return result(effect || !cleanup?'AMBIGUOUS':'NOT_APPLIED',{
      code:effect || !cleanup?'VARIABLE_MAPPING_UNCONFIRMED':'VARIABLE_MAPPING_REFUSED',
      message: message.slice(0,240-suffix.length)+suffix,
    });
  } finally {
    if (started) await observe('release').catch(()=>{});
  }
}

function inspectVariablesMapping({task,step,detail},studio,observeFilter,Refusal) {
  const {kind,change,port:ordinal,document_id,node_id,workflow_id} = task.parameters;
  const {prefix,tab_tid} = task.workflowRef;
  const bg = globalThis.bg;
  const app = bg?.app;
  const prep = globalThis.__loginomDockPreparationV1;
  const receipt = prep?.receipts?.get(task.source);
  const receipts = prep?.variablesMappingReceipts;
  const endObserverKey = Symbol.for('loginom-dock.end-op-observer.v1');
  const endObserver = bg?.[endObserverKey];
  if (step==='release') {
    endObserver?.activeOwners.delete(task.operationId);
    endObserver?.failedOwners.delete(task.operationId);
    endObserver?.restore();
    return receipts?.delete(task.operationId);
  }
  const observeEndOperation = () => {
    if (endObserver) {
      endObserver.activeOwners.add(task.operationId);
      return;
    }
    const original = bg.EndOperationExNotify;
    if (typeof original!=='function') return;
    const tracker = {
      pending:0,
      activeOwners:new Set([task.operationId]),
      failedOwners:new Set(),
      restore() {
        if (tracker.pending || tracker.activeOwners.size) return;
        if (bg.EndOperationExNotify===track) bg.EndOperationExNotify = original;
        delete bg[endObserverKey];
      },
    };
    const recordFailure = () => {
      for (const id of tracker.activeOwners) tracker.failedOwners.add(id);
    };
    const resolved = () => {
      tracker.pending--;
      tracker.restore();
    };
    const rejected = () => {
      recordFailure();
      resolved();
    };
    function track(...args) {
      let result;
      try {
        result = Reflect.apply(original,this,args);
      } catch (error) {
        recordFailure();
        throw error;
      }
      try {
        if (typeof result?.then==='function') {
          const completion = Promise.resolve(result);
          tracker.pending++;
          completion.then(resolved,rejected);
        }
      } catch {
        // A failure in the observer must leave the native result intact.
      }
      return result;
    }
    // View.destroy calls EndOperationExNotify without awaiting server cleanup.
    bg.EndOperationExNotify = track;
    bg[endObserverKey] = tracker;
  };
  const owned = (ok,message) => {if (!ok) throw new Refusal(message);};
  const source = receipt?.stepSession;
  const workflow = receipt?.nodeTargetWorkflowNode??receipt?.stepWorkflowNode;
  const main = app?.Application?.FInstance?.FMainForm;
  const connection = main?.FMapTree?.FServerConnection;
  const {visible,all,exact,native,isInfoToast} = studio;
  const unique = matches => {
    owned(matches.length<=1,'Several matching Studio controls are visible');
    return matches[0];
  };
  const disabled = el => el?.disabled || el?.readOnly || el?.getAttribute('aria-disabled')==='true'
    || !!el?.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled') || native(el)?.disabled===true;
  const point = (el,hitTest=()=>true,onMiss) => {
    if (!visible(el)) return null;
    owned(!disabled(el),'The owned Studio control is disabled');
    const box = el.getBoundingClientRect();
    for (const dy of [.5,.25,.75]) for (const dx of [.5,.25,.75,.1,.9]) {
      const x = box.left+box.width*dx, y = box.top+box.height*dy;
      const hit = document.elementFromPoint(x,y);
      if (hit && (hit===el || el.contains(hit)) && hitTest(x,y,hit)) return {x,y};
      onMiss?.(x,y,hit);
    }
    return null;
  };
  owned(Date.now()<task.deadline && prep?.document===document && prep.id===document_id
    && location.origin===task.origin && location.pathname===task.pathname && app?.Version===task.build
    && receipt?.phase==='verified' && receipt.workflowId===workflow_id && JSON.parse(receipt.request).session===task.sessionId
    && workflow && receipt.packageNode?.ReadOnly===false && !prep.stepActivation
    && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
    && !prep.connectionGuard?.get(task.sessionId)?.pending && connection?.Connected===true && connection.Session
    && main.FReconnecting!==true && connection.UserName===task.account
    && source?.account===task.account && source.connection===connection && source.nativeSession===connection.Session
    && source.remote===connection.FRemoteSession && source.local===connection.FSession,
    'The original prepared writable Studio session is unavailable');
  const activeTab = unique(exact(tab_tid));
  owned(activeTab && activeTab===receipt.tab && activeTab.classList.contains('x-tab-active'),'The prepared Studio tab changed');
  const card = main.Items.Workspace.getActiveTab();
  const model = card?.Controller?.FController;
  const active = card?.Controller?.Node?.data?.node;
  const local = kind==='submodel' || kind==='scenario';
  const derivedOutput = kind==='derived_output';
  const control = kind==='control' || ordinal==='control';
  const belongsTo = (candidate,ancestor) => {
    for (let n=candidate,depth=0;n && depth<32;n=n.ParentNode,depth++) if (n===ancestor) return true;
    return false;
  };
  owned(belongsTo(workflow,receipt.packageNode),'The workflow no longer belongs to the prepared package');
  if (kind==='submodel') {
    // Overflow can suppress breadcrumbs. Native ancestry and the enter receipt
    // pin the child even when its builtin shares the parent's GUID and label.
    owned(receipt.navigationParentWorkflow && receipt.navigationParentWorkflow!==workflow
      && belongsTo(workflow.ParentNode,receipt.navigationParentWorkflow),'Enter the submodel with dock_prepare first');
  }
  const graph = model instanceof app.ModelForm && active===workflow ? model.FDiagram.FmxGraph : null;
  if (kind==='scenario') {
    owned(!receipt.navigationParentWorkflow && (!graph || model.FDiagram.FIsSubmodel!==true),
      'Prepare the root module scenario first');
  }
  const canvas = graph?.container;
  if (graph && unique(exact(prefix+';ModelForm;cmpDiagram'))!==canvas) return null;
  const wizardRoot = prefix+';WizrdMCF';
  const engineForm = wizardRoot+';DerivedVariablesMappingEngineOutputPortWizard';
  const formTids = derivedOutput ? [wizardRoot+';DerivedVariablesOutputSocketWizard',engineForm]
    : [wizardRoot+';'+(local?'VariablesEditValuesWizard':'TuneVariablesMappingWizard')];
  const windows = all('[role="dialog"],[role="alertdialog"],.x-window,.bg-dialog,.x-message-box');
  const dialog = unique(windows.filter(el=>!isInfoToast(el)));
  const menu = unique(exact('mn'));
  const wrapper = unique(exact(wizardRoot));
  const owner = receipts?.get(task.operationId);

  const closed = () => !all('.x-mask-msg,.bg-mask-message').length;
  const unmasked = () => closed() && !all('[data-tid="MF"] > .x-mask').length;
  if (step==='start') {
    owned(!owner && graph && !dialog && !menu && !wrapper && unmasked(),'A quiet prepared diagram is required');
    if (endObserver?.pending) return null;
    const map = prep.variablesMappingReceipts??=new Map();
    map.set(task.operationId,{workflow,package:receipt.packageNode,guid:detail});
    return true;
  }
  owned(owner?.workflow===workflow && owner.package===receipt.packageNode,'The original variable operation was lost');

  const inside = (root,tid) => unique(exact(tid).filter(el=>root?.contains(el)));
  const button = (root,tid) => {
    const el = inside(root,tid);
    if (!el) return null;
    owned(native(el),'The button has no owned Studio component');
    return point(el);
  };
  const menuKind = () => {
    if (owner.menu==='node' && native(menu)===model.FNodeContextMenu) {
      const cells = graph.getSelectionCells();
      if (cells.length===1 && [owner.node.FCell,owner.node.FLabel?.FCell].includes(cells[0])) return 'node';
    }
    if (owner.menu==='port' && native(menu)===model.FPortContextMenu && model.FCurrentPortMenu===owner.port) return 'port';
    throw new Refusal('A different Studio context menu is open');
  };
  const messageKind = () => {
    const text = dialog.innerText.replace(/\s+/g,' ').trim();
    if (graph && owner.open && model.FCurrentPortMenu===owner.port
      && text==='Loginom '+task.build+' Настройка порта приведет к деактивации узла. Вы действительно хотите начать настраивать порт? Да Да, больше не спрашивать Нет') return 'deactivate';
    if (wrapper && owner.removing && /^Подтвердить .*удал.* Да Нет$/iu.test(text)) return 'confirm_remove';
    if (wrapper && owner.wizard===model && owner.clearing && /удалить все связи/iu.test(text)
      && native(inside(dialog,'msgbox;tlb;yes')) && native(inside(dialog,'msgbox;tlb;no'))) return 'confirm_clear_links';
    if (wrapper && owner.closing && text==='Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет') return 'cancel_wizard';
    return null;
  };
  if (step==='surface' && detail && owner.openToasts && !dialog) {
    const newToasts = windows.filter(el=>isInfoToast(el) && !owner.openToasts.includes(el));
    const lockMessage = 'Информация Узел временно недоступен для редактирования. Попробуйте повторить это действие позже.';
    owned(newToasts.every(el=>el.matches('.x-window.bg-notify-msg-color-info')
      && /^toast(?:-\d+)?$/.test(el.getAttribute('data-tid') ?? '')
      && el.innerText.replace(/\s+/g,' ').trim()===lockMessage),'Studio displayed an unexpected notification while opening the variable port');
    if (newToasts.length && graph && !wrapper && unmasked()) return 'port_locked';
  }
  if (graph) {
    if (step==='surface') {
      if (dialog) return messageKind();
      if (menu) return menuKind();
      return !wrapper && unmasked()?'graph':null;
    }
    if (step==='decline' && dialog && messageKind()==='deactivate') return button(dialog,'msgbox;tlb;cancel');
    if (!unmasked() || dialog || wrapper) return null;
    if (step==='escape_menu' && menu) return !!menuKind();
    const nodes = model.FDiagram.FNodes.FCollection;
    owned(Array.isArray(nodes) && nodes.length<=200,'The prepared graph exceeds the node inventory bound');
    const node = unique(nodes.filter(node=>node.FGuid===node_id));
    if (step==='closed_wizard') {
      if (menu) return null;
      if (!owner.wizard) return true;
      owned(model===owner.model && graph===owner.graph && node===owner.node && node.data===owner.nodeData
        && node.FPorts.some(group=>group.FCollection.includes(owner.port))
        && owner.port.parent===node && owner.port.data===owner.portData && owner.port.FGuid===owner.guid,
        'The original variable node, port or diagram changed during closing');
      if ((endObserver?.pending??0)>0) return null;
      owned(!endObserver?.failedOwners.has(task.operationId),'Studio failed to finish closing the variable wizard');
      // Studio can restore the canvas while it still holds the wizard's node lock.
      return node.FLocked===false && node.FRunning!==true ? true : null;
    }
    if (node?.FLocked===true && owner.guid && (!owner.node || owner.node===node)) return null;
    owned(node && node.FLocked===false && node.FRunning!==true && (!local || node.FIconCls==='bg-vendor-icon-modelvariables'),
      'The requested unlocked native variable node is unavailable');
    const state = cell => graph.view.getState(cell)?.shape?.node;
    const body = state(node.FCell);
    const nodeTid = body?.getAttribute('data-tid');
    if (!nodeTid || !canvas.contains(body)) return null;
    const suffix = local?'Output_Var-4':derivedOutput?'Output_Var-'+ordinal:control?'Input_ControlVar':'Input_Var-'+ordinal;
    const portTid = nodeTid+';'+suffix;
    const drawing = inside(canvas,portTid);
    const canvasBox = canvas.getBoundingClientRect();
    const cellAt = (x,y) => graph.getCellAt(x-canvasBox.left+canvas.scrollLeft,y-canvasBox.top+canvas.scrollTop);
    // The renderer can retain the TID on a different SVG than mxGraph's current shape.
    const drawingBox = drawing?.getBoundingClientRect();
    const drawingCell = drawingBox && cellAt(drawingBox.left+drawingBox.width/2,drawingBox.top+drawingBox.height/2);
    const matchesDrawing = p => {
      const ownsCell = p.FCell?.parent===node.FCell && p.FCell===drawingCell;
      return local ? ownsCell : drawing && (state(p.FCell)===drawing || ownsCell);
    };
    owned(Array.isArray(node.FPorts) && node.FPorts.length<=16 && node.FPorts.every(group=>
      Array.isArray(group.FCollection) && group.FCollection.length<=100),'The prepared node exceeds the port inventory bound');
    const endpoint = unique(node.FPorts.flatMap(group=>group.FCollection).filter(p=>p.parent===node && p.data
      && p.FType===(local || derivedOutput?1:0) && p.FSubType===(control?4:3)
      && (control && !drawing || matchesDrawing(p))));
    owned(endpoint && typeof endpoint.FGuid==='string' && endpoint.FGuid.length>0
      && (!local || endpoint.FPortIndex===undefined || endpoint.FPortIndex===4),'The native variable port is unavailable');
    owned(!drawing || matchesDrawing(endpoint),'The rendered variable port has another owner');
    if (derivedOutput) owned(endpoint.FGuid===task.parameters.port_guid && endpoint.FCell?.parent===node.FCell &&
      endpoint.FPortIndex===ordinal,'The output port no longer matches the admitted GUID and index');
    if (owner.guid) owned(owner.guid===endpoint.FGuid,'The native variable port identity changed');
    owned(!derivedOutput || ordinal!==4 || node.FIconCls!=='bg-vendor-icon-modelvariables',
      'Scenario Variables output 4 opens the values wizard. Use scenario or submodel variable operations.');

    const graphLinks = () => {
      const edges = model.FDiagram.FLinks?.FCollection;
      owned(Array.isArray(edges) && edges.length<=400
        && edges.every(edge=>edge.FGuid && edge.FSourcePort?.FGuid && edge.FTargetPort?.FGuid),
        'The original graph links are unavailable');
      owned(derivedOutput || !endpoint.FCell?.edges?.length && !edges.some(edge=>edge.FTargetPort===endpoint),
        'Disconnect the control port before hiding it');
      if (derivedOutput) owned(edges.every(edge=>edge.FCell?.source===edge.FSourcePort.FCell &&
        edge.FCell?.target===edge.FTargetPort.FCell && edge.FSourcePort.FCell?.edges?.includes(edge.FCell) &&
        edge.FTargetPort.FCell?.edges?.includes(edge.FCell)) &&
        new Set(edges.map(edge=>edge.FGuid)).size===edges.length,'The original output graph has unbound or ambiguous edges');
      return edges.map(edge=>[edge.FGuid,edge.FSourcePort.FGuid,edge.FTargetPort.FGuid]);
    };
    if (step==='target') {
      owned(!menu,'A Studio context menu is already open');
      if (typeof detail==='boolean' && !!drawing!==detail) return null;
      return {visible:!!drawing,guid:endpoint.FGuid,...(change==='hide' || derivedOutput?{edges:graphLinks()}:{})};
    }
    if (step==='dismiss_hover') {
      owned(!menu,'A Studio context menu is already open');
      const label = node.FLabel;
      const el = label && graph.view.getState(label.FCell)?.text?.node;
      return label?.parent===node && label.FCell?.parent===node.FCell && el===inside(canvas,nodeTid+';Label;Label')
        ? point(el) : null;
    }
    if (step==='node_menu' || step==='port_menu') {
      owned(!menu,'A Studio context menu is already open');
      const bodyMenu = step==='node_menu';
      owned(!bodyMenu || control && !!drawing===(change==='hide'),'The control port visibility changed');
      let tooltip = false;
      const p = point(bodyMenu?body:drawing,(x,y,hit)=>cellAt(x,y)
        ===(bodyMenu?node.FCell:endpoint.FCell) && (!bodyMenu || hit.closest('[data-tid]')===body),
      (x,y,hit)=>{
        if (!bodyMenu && !tooltip && visible(hit?.closest('[data-tid="ttip"],.x-tip')))
          tooltip = cellAt(x,y)===endpoint.FCell;
      });
      if (!p) return tooltip?{dismiss_tooltip:true}:null;
      Object.assign(owner,{model,graph,node,port:endpoint,guid:endpoint.FGuid,nodeData:node.data,portData:endpoint.data,menu:bodyMenu?'node':'port',
        open:false,wizard:null,wizardPort:null,editor:null,closing:false,removing:false,clearing:false});
      return p;
    }
    if (!menu) return null;
    owned(node===owner.node && node.data===owner.nodeData && endpoint===owner.port && endpoint.data===owner.portData,
      'The context menu target changed');
    const actual = menuKind();
    if (step==='open' && actual==='port') {
      const p = point(inside(menu,'mn;mniConfigurePort'));
      if (p) {
        owner.open = true;
        owner.openToasts = windows.filter(isInfoToast);
      }
      return p;
    }
    if ((step==='show' || step==='hide') && actual==='node') {
      owned(step===change && !!drawing===(step==='hide'),'The control port visibility changed');
      if (step==='hide') graphLinks();
      return point(inside(menu,step==='hide'?'mn;mniHideControlVariablesPort':'mn;mniShowControlVariablesPort'));
    }
    throw new Refusal('Unexpected variable port menu action');
  }

  const form = unique(formTids.map(tid=>inside(wrapper,tid)).filter(Boolean));
  if (!form) return null;
  const formTid = form.getAttribute('data-tid');
  const wizardPort = !derivedOutput ? model?.FModelSocket
    : formTid===engineForm ? model?.FModelEnginePort : model?.FModelEnginePort??model?.FModelSocket;
  const portTree = active?.ParentNode;
  const group = portTree?.ParentNode;
  const nodeTree = group?.ParentNode;
  owned(owner.open && model?.constructor?.name==='WizardModelComponentForm'
    && model.FView?.el?.dom===wrapper && wizardPort && !model.FModelNode
    && active instanceof app.WizardTreeNode && portTree instanceof app.ModelPortTreeNode
    && group instanceof (local || derivedOutput?app.ModelOutputPortsTreeNode:app.ModelInputPortsTreeNode)
    && nodeTree instanceof (local?app.ModelServiceNodeTreeNode:app.ModelNodeTreeNode)
    && nodeTree.ParentNode===workflow && nodeTree.FGuid===node_id && nodeTree.FModelNode===owner.nodeData
    && portTree.FModelNodePort===owner.portData && owner.port.parent===owner.node && owner.port.data===owner.portData && owner.port.FGuid===owner.guid
    && (!owner.wizard || owner.wizard===model),'The opened wizard belongs to another port');
  if (derivedOutput) {
    owned(!owner.wizardPort || owner.wizardPort===wizardPort,'The owned output wizard port changed');
    owner.wizardPort = wizardPort;
  }
  owner.wizard = model;
  const hasWizardError = () => Boolean(
    model.FException != null
    || model.IgnoreAbortExceptions === true
    || wrapper.classList.contains('bg-wizard-panel-error'),
  );
  const formControl = key => inside(form,formTid+';'+key);
  const localGrid = key => native(unique([...form.querySelectorAll('[data-tid='+JSON.stringify(formTid+';'+key)+']')]));
  const editorTid = local?'EditVariableForm':'EditTuneVariableForm';
  const editor = dialog?.getAttribute('data-tid')===editorTid && native(dialog)?.$className==='bg.wizards.variables.view.EditVariableForm'
    && owner.editing!==undefined && (!owner.editor || owner.editor===dialog) ? native(dialog).Controller : null;
  if (editor) owner.editor = dialog;
  if (step==='surface') {
    if (dialog) return editor?'editor':messageKind();
    if (menu || !unmasked()) return null;
    return hasWizardError()?'wizard_error':'wizard';
  }
  if (dialog && !editor) {
    const message = messageKind();
    if (step==='clear_links_state' && message==='confirm_clear_links') return message;
    if (step==='decline' && ['confirm_remove','confirm_clear_links'].includes(message)) return button(dialog,'msgbox;tlb;no');
    if (step===message && ['confirm_remove','confirm_clear_links'].includes(message)
      || step==='confirm_close' && message==='cancel_wizard')
      return button(dialog,'msgbox;tlb;yes');
    return null;
  }
  if (!dialog && step==='close') {
    if (owner.closing || !unmasked()) return null;
    const p = button(wrapper,wizardRoot+';btnClose');
    if (p) {
      observeEndOperation();
      owner.closing = true;
    }
    return p;
  }
  if (!dialog && step==='done') {
    owned(!hasWizardError(),'The variable wizard already reports a validation error');
    const p = unmasked()?button(wrapper,wizardRoot+';btnDone'):null;
    if (p) observeEndOperation();
    return p;
  }

  if (editor) {
    const editorElement = key => inside(dialog,editorTid+';'+key);
    if (step==='escape_editor') {
      const cancel = ['btnCancel','btnClose'].flatMap(key=>exact(editorTid+';'+key)).filter(el=>dialog.contains(el));
      const el = unique(cancel);
      if (el) return point(el);
      return true;
    }
    if (!closed()) return null;
    const combo = native(editorElement('cbxDataType'));
    const nullBox = native(editorElement('cbxNullValue'));
    const nameField = native(editorElement('edtName'));
    if (!combo || !nullBox || !nameField) return null;
    const api = editor.FVariantEditor;
    const sub = api?.FVariantEditor;
    const current = api?.CurrentEditor;
    const valuePanel = editorElement('pgcValue');
    const locked = () => disabled(combo.el.dom) || disabled(nullBox.el.dom)
      || (nullBox.getValue()===false && (disabled(valuePanel) || disabled(current?.el?.dom)));
    const pickerOption = (picker,value,field='Value') => {
      if (!visible(picker?.el?.dom)) return null;
      const record = unique(picker.getStore().getData().items.filter(record=>record.data[field]===value));
      const el = record && picker.getNode(record);
      return el && picker.el.dom.contains(el) && picker.getRecord(el)===record?point(el):null;
    };
    if (step==='editor') {
      owned(!detail || nameField.getValue()===detail,'The variable editor selected a different Name');
      return {type:combo.getValue(),isNull:nullBox.getValue(),disabled:locked()};
    }
    owned(change==='rename' || !locked(),'The type or value of this variable is locked');
    if (step==='type_picker') return point(editorElement('cbxDataType;trg_picker'));
    if (step==='type_choice') return pickerOption(combo.picker,detail,combo.valueField);
    if (step==='toggle_null') return point(nullBox.displayEl?.dom);
    if (step==='variant_picker') {
      const trigger = sub?.GetDataTypeTrigger?.()?.el?.dom;
      return dialog.contains(trigger??null)?point(trigger):null;
    }
    if (step==='variant_choice') return sub?.FDataTypeList?.pickerField===current
      ? pickerOption(sub.FDataTypeList,detail):null;
    if (step==='boolean_picker') {
      const trigger = current?.getTrigger?.('picker')?.el?.dom;
      return dialog.contains(trigger??null)?point(trigger):null;
    }
    if (step==='boolean_choice') return pickerOption(current?.picker,detail,current?.valueField);
    if (step==='boolean') {
      const key = 'pgcValue;radiogroup;radiofield'+(detail?'-1':'');
      const radio = native(editorElement(key));
      return radio?.$className==='Ext.form.field.Radio' && radio.el.dom.textContent===String(detail)
        ? point(editorElement(key+';DisplayEl')) : null;
    }
    if (step==='apply') {
      const expected = change==='rename'?detail:{name:detail,type:task.types[task.parameters.type],isNull:task.parameters.value===null};
      owned(nameField.getValue()===expected.name && combo.getValue()===expected.type
        && nullBox.getValue()===expected.isNull,'The variable editor changed before Apply');
      return button(dialog,editorTid+';btnApply');
    }
    const fieldInput = key => {
      const field = editorElement(key);
      return native(field)?.inputEl?.dom ?? unique([...field?.querySelectorAll('input')??[]].filter(visible));
    };
    const input = {
      name:()=>fieldInput('edtName'),
      label:()=>fieldInput('edtDisplayName'),
      value:()=>detail.variant?current?.inputEl?.dom:fieldInput('pgcValue;'+({
        integer:'Int64Field',datetime:'datetimefield',real:'num',string:'txt',
      })[detail.type]),
    }[step]?.();
    if (!input || !dialog.contains(input) || !point(input)) return null;
    // The editor is unique and the input ID came from its native component.
    owned(typeof input.id==='string' && input.id.length>0,'The variable input identity is unavailable');
    return {field:'[id='+JSON.stringify(input.id)+']:visible'};
  }

  if (!unmasked()) return null;
  const grid = localGrid('grdTargetColumns');
  const radioElement = formControl('rbLinks');
  const radio = native(radioElement);
  if (step==='links_mode_active') {
    if (!radioElement && visible(grid?.el?.dom)) return 'unavailable';
    return radio?.getValue()??null;
  }
  if (step==='links_mode') return point(formControl('rbLinks;DisplayEl'));
  const hasLinksMode = kind==='mapping' && !!radioElement;
  const sourceGrid = hasLinksMode || derivedOutput ? localGrid('grdSourceColumns') : null;
  const records = component => {
    const store = component?.getStore();
    if (!store || store.isLoading()) return null;
    const data = store.getData();
    const rows = data?.items;
    const full = data?.getSource?.()?.items;
    const total = store.getTotalCount?.();
    const proxy = store.getProxy?.();
    // CollectionProxy retains the last loaded total after a local target deletion.
    const staleLocalTotal = component===grid && Number.isSafeInteger(total) && total>rows?.length
      && proxy?.$className==='bg.ext.CollectionProxy' && proxy.enablePaging===false
      && store.getRemoteFilter?.()===false && store.isLoaded?.()===true
      && store.complete===true && store.loadCount>=1 && Array.isArray(full);
    if (derivedOutput) {
      const inventory = studio.readCompleteStoreRows(store,{maxItems:128});
      if (!inventory.complete && !(inventory.reason==='store_count_or_limit' && staleLocalTotal)) return null;
    }
    owned(!store.isBufferedStore && store.getRemoteFilter?.()!==true && proxy?.enablePaging!==true
      && Array.isArray(rows) && rows.length===store.getCount() && rows.length<=128
      && (staleLocalTotal || typeof store.getTotalCount!=='function' || total<=rows.length)
      && (full || store.isFiltered?.()!==true)
      && (!full || Array.isArray(full) && full.length===rows.length
        && new Set(full).size===rows.length && full.every(row=>rows.includes(row))),
    'A complete unfiltered variable inventory is required');
    owned(rows.every(r=>r.isModel && (Number.isSafeInteger(r.data.ID) || typeof r.data.ID==='string' && r.data.ID.length<=128)
      && typeof r.data.Name==='string' && r.data.Name.length>0 && r.data.Name.length<=128
      && [1,2,3,4,5,6].includes(r.data.DataType))
      && new Set(rows.map(r=>r.data.ID)).size===rows.length
      && new Set(rows.map(r=>r.data.Name.toUpperCase())).size===rows.length,'The variable inventory has ambiguous Names or IDs');
    return rows;
  };
  if (step==='clear_target_filter') {
    const field = native(formControl('TargetFilter'));
    const trigger = formControl('TargetFilter;trg_ClearFilterTrigger');
    owned(field===owner.filter?.field && field.getValue()===detail && field.el.dom.contains(trigger),
      'The original target label filter is unavailable');
    return point(trigger);
  }
  if (['filter_field','filter_results','clear_filter_field'].includes(step)) {
    const source = task.parameters.side==='source';
    const field = native(formControl(source?'SourceFilter':'TargetFilter'));
    return observeFilter({owner,field,grid:source?sourceGrid:grid,records,point,step,query:detail});
  }
  const rows = records(grid);
  if (!rows) return null;
  const sources = hasLinksMode || derivedOutput ? records(sourceGrid) : [];
  if (!sources) return null;
  if (step==='refresh_sources' || step==='sources_refreshed') {
    if (formTid!==engineForm) return step==='refresh_sources'?false:null;
    owned(!hasWizardError(),'The variable wizard reports a validation error');
    const refresh = formControl('btnGetSourceColumns');
    if (step==='sources_refreshed') return refresh && native(refresh) && disabled(refresh) ? true : null;
    if (sources.length) return 'populated';
    if (!refresh || disabled(refresh)) return false;
    owned(native(refresh),'The button has no owned Studio component');
    return point(refresh);
  }
  class ImpreciseValue extends Refusal {}
  const encode = (raw,type) => {
    if (type===6) {
      const scalar = bg.GetValueType(raw);
      owned([1,2,3,4,5].includes(scalar),'The Variant subtype is unavailable');
      return [scalar,encode(raw,scalar)];
    }
    if (type===4) {
      const integer = ['Int64','UInt64'].includes(raw?.constructor?.name)?raw.toString():raw;
      if (typeof integer==='bigint' || Number.isSafeInteger(integer) || typeof integer==='string' && /^-?\d+$/.test(integer))
        return String(BigInt(integer));
    }
    if (type===2 && raw instanceof Date && Number.isFinite(+raw)) {
      const pad = (n,length=2)=>String(n).padStart(length,'0');
      return [pad(raw.getFullYear(),4),pad(raw.getMonth()+1),pad(raw.getDate())].join('-')
        +'T'+[pad(raw.getHours()),pad(raw.getMinutes()),pad(raw.getSeconds())].join(':')+'.'+pad(raw.getMilliseconds(),3);
    }
    if (type===2 && typeof raw==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?$/.test(raw))
      return raw.length===19?raw+'.000':raw;
    if (type===1 && typeof raw==='boolean' || type===5 && typeof raw==='string') return raw;
    if (type===3 && typeof raw==='number') return Object.is(raw,-0)?'-0':Number.isFinite(raw)?raw:String(raw);
    throw new ImpreciseValue('A variable value cannot be verified without losing precision');
  };
  const target = record => {
    const data = record.data;
    const connected = data.ConnectedRecord;
    owned(typeof data.DisplayName==='string' && (derivedOutput || typeof data.ValueIsNull==='boolean')
      && (!local || data.OriginType===1 && connected==null)
      && (connected==null || typeof connected.data?.Name==='string' && connected.data.Name.length>0 && connected.data.Name.length<=128
        && (kind!=='mapping' && !derivedOutput || sources.includes(connected)
          || ['inspect','find','sync','set_autosync'].includes(change) && data.Broken===true)),
      'The native variable row or its link is unavailable');
    const observed = {id:data.ID,name:data.Name,label:data.DisplayName,type:data.DataType,source:connected?.data.Name??null};
    if (derivedOutput) owned(['','Исключенные'].includes(data.GroupField) && [0,1].includes(data.OriginType)
      && (data.GroupField==='' || connected==null && data.OriginType===0),
    'The output row group, provenance or link is unavailable');
    if (change==='inspect') {
      const integers = [
        ['origin_type',data.OriginType],['usage_type',data.UsageType],['default_usage_type',data.DefaultUsageType],
      ];
      const flags = [
        ['required',data.Required],['derived',data.IsDerived],['broken',data.Broken],['reverse_broken',data.ReverseBroken],
      ];
      const properties = Object.fromEntries([...integers.filter(([,value])=>Number.isSafeInteger(value)),
        ...flags.filter(([,value])=>typeof value==='boolean')]);
      if (typeof data.Description==='string' && data.Description.length<=1000) properties.description = data.Description;
      return {...observed,broken:data.Broken,properties:{...properties,...(derivedOutput?{group:data.GroupField}:{})},
        ...(derivedOutput?{group:data.GroupField}:{})};
    }
    if (derivedOutput) return {...observed,group:data.GroupField,origin:data.OriginType,
      required:data.Required,usage:data.UsageType,derived:data.IsDerived,broken:data.Broken,
      metadata:[data.Description,data.DefaultUsageType,data.ReverseBroken]};

    return {...observed,
      value:change==='find' || data.ValueIsNull || connected!=null?null:encode(data.DisplayValue,data.DataType),
      ...(change==='find'?{broken:data.Broken}:{}),
      ...(['sync','set_autosync','auto_link'].includes(change)?{
        origin:data.OriginType,derived:data.IsDerived,required:data.Required,group:data.GroupField,
        defaultUsage:data.DefaultUsageType,broken:data.Broken,reverseBroken:data.ReverseBroken,
      }:{}),
      metadata:[data.Description,data.UsageType,data.Required,data.IsDerived,data.Hidden,data.Readonly]};
  };
  const auto = native(formControl('btnAutoSyncThroughColumns'));
  if (step==='inventory') {
    if ((hasLinksMode || derivedOutput) && typeof auto?.pressed!=='boolean' ||
      hasLinksMode && radio?.getValue()!==true) return null;
    let targets;
    try {
      targets = rows.map(target);
    } catch (error) {
      // PrepareRelations can populate ConnectedRecord after the target store loads.
      if (hasLinksMode && error instanceof ImpreciseValue) return {valueRefusal:error.message};
      throw error;
    }
    return {rows:targets,sources:sources.map(({data})=>({name:data.Name,type:data.DataType,
      ...(change==='auto_link'?{label:data.DisplayName}:{})})),
      autosync:auto?.pressed??false,...(change==='inspect'?{linksAvailable:hasLinksMode || derivedOutput,autosyncAvailable:typeof auto?.pressed==='boolean'}:{})};
  }
  if (step==='autosync_state') return typeof auto?.pressed==='boolean'?auto.pressed:null;
  if (step==='sync' || step==='set_autosync' || step==='auto_link') {
    if (hasLinksMode && radio?.getValue()!==true || typeof auto?.pressed!=='boolean') return null;
    if (step==='set_autosync') {
      owned(auto.pressed===detail,'The automatic synchronization setting changed');
      return point(auto.el.dom);
    }
    const buttons = step==='sync'
      ? ['btnSyncThroughColumns','tlbTarget;btnSyncThroughColumns'].map(formControl).filter(Boolean)
      : all('[data-tid$=";btnTargetAutoLink"],[data-tid$=";btnAutoLink"]',form)
        .map(el=>el.closest('.x-btn')??el).filter(el=>form.contains(el) && native(el));
    const el = unique([...new Set(buttons)]);
    return el && native(el)?point(el):null;
  }
  if (step==='clear_links_state') return rows.every(row=>row.data.ConnectedRecord==null)?'cleared':null;
  if (step==='clear_links' || step==='clear_links_diagnostics') {
    const suffixes = ['btnTargetClearLinks','btnClearLinks','btnTargetClearAllLinks','btnRemoveAllLinks','btnDeleteAllLinks'];
    if (step==='clear_links_diagnostics') {
      // Unknown TIDs can contain user data, even in the suffix.
      const safe = new Set([...suffixes,'btnAutoSyncThroughColumns','btnAutoLink','btnOrderLinks',
        'btnShowLostLinks','btnAddMappingColumn','btnEditMappingColumn']);
      const tids = [...form.querySelectorAll('.x-btn[data-tid],:scope .x-btn [data-tid]')].filter(visible)
        .map(el=>el.getAttribute('data-tid').split(';').at(-1))
        .map(suffix=>safe.has(suffix)?suffix:'[redacted]');
      return [...new Set(tids)].slice(0,6).join(', ') || 'none';
    }
    if (radio?.getValue()!==true) return null;
    const selector = suffixes.map(suffix=>'[data-tid$=";'+suffix+'"]').join(',');
    const matches = [...form.querySelectorAll(selector)].filter(visible)
      .map(el=>el.closest('.x-btn')??el)
      .filter(el=>form.contains(el) && visible(el) && native(el));
    const clearLabel = /^(?:Удалить все связи|Clear all links|Remove all links)$/iu;
    const el = unique([...new Set(matches)]) ?? unique([...form.querySelectorAll('.x-btn')].filter(el=>{
      if (!visible(el)) return false;
      const component = native(el);
      if (!component?.isXType?.('button')) return false;
      return [el.innerText,el.getAttribute('aria-label'),el.getAttribute('title'),el.getAttribute('data-qtip'),component.tooltip]
        .some(value=>typeof value==='string' && clearLabel.test(value.replace(/\s+/g,' ').trim()));
    }));
    if (!el) return null;
    owned(!disabled(el),auto?.pressed?'The clear links button is disabled with autosync on':'The clear links button is disabled');
    const p = point(el);
    if (p) owner.clearing = true;
    return p;
  }
  if (step==='add' || step==='edit') {
    if (step==='edit') {
      const selected = grid.getSelectionModel().getSelection();
      owned(selected.length===1 && rows.includes(selected[0]) && selected[0].data.Name===detail
        && selected[0].data.ConnectedRecord==null,'The selected variable is not the requested unlinked row');
    }
    const p = button(form,formTid+';'+(step==='edit'?'btnEditMappingColumn':'btnAddMappingColumn'));
    if (p) {owner.editing=detail??null;owner.editor=null;}
    return p;
  }
  const from = step==='link_start';
  const view = (from?sourceGrid:grid).getView();
  const record = (from?sources:rows).find(row=>row.data.Name===detail?.name);
  owned(record,'The exact variable row is unavailable');
  const row = view.getNode(record);
  if (!row) return null;
  owned(form.contains(row) && view.getRecord(row)===record,'The visible row no longer owns the variable');
  if (step==='row') return point(row);
  if (step==='exclude') {
    const selected = grid.getSelectionModel().getSelection();
    owned(derivedOutput && selected.length===1 && selected[0]===record && record.data.GroupField==='',
      'The selected output cannot be excluded');
    return button(form,formTid+';btnAddMappingToExcluded');
  }
  if (step==='remove') {
    if (derivedOutput) {
      const cell = inside(row,formTid+';colTargetDelete_'+record.data.Name);
      return point(cell && unique(all('.x-action-col-icon',cell)));
    }
    owned(!record.data.Required,'The requested output is required');
    const column = '[data-tid^='+JSON.stringify(formTid+';colTargetDelete')+']';
    const icon = unique([...row.querySelectorAll(column+' img')].filter(visible));
    const p = point(icon);
    if (p) owner.removing = true;
    return p;
  }
  owned((from || step==='link_end') && radio?.getValue()===true,'The wizard is outside Links mode');
  const column = formTid+';'+(from?'colSourceName_':'colDisplayName_');
  const cell = unique([...row.querySelectorAll('[data-tid^='+JSON.stringify(column)+']')].filter(visible))
    ?? [...row.querySelectorAll('.x-grid-cell')].find(visible);
  return point(cell);
}
