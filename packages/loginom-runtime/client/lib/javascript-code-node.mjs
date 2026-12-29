import {verifyJavascriptMappingGraph,verifyJavascriptUnconnectedInput,javascriptUnconnectedInputMapping,javascriptUnconnectedInputVerified} from './javascript-graph-preservation.mjs';
import {retainedJavascriptWizardRefusal} from './javascript-wizard-recovery.mjs';
export {verifyJavascriptMappingGraph} from './javascript-graph-preservation.mjs';
import {createJavascriptManagedSourceAdapter} from './javascript-managed-source-adapter.mjs';
import {createJavascriptSourceAdmission,javascriptSourceSettingsDigest} from './javascript-source-admission.mjs';
import {javascriptSourceDeliveryRefusal,javascriptSourceIdentity,prepareJavascriptSourceDelivery} from './javascript-source-read.mjs';
import {validateJavascriptParameters} from './javascript-parameters.mjs';
import {javascriptParametersSchema} from './node-api.mjs';
import {createNodeProcedure} from './node-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {createNodeExecutionProcedure,finishConfiguredGraph} from './node-execution-procedure.mjs';
import {closeJavascriptPortMapping} from './javascript-port-mapping-close.mjs';
import {validateJavascriptDeclaredPrimitiveColumns} from './javascript-managed-declared.mjs';
import {javascriptExistingLifecycleBaseline} from './javascript-existing-lifecycle.mjs';
import {admitJavascriptExistingSchema,refuseJavascriptExistingTarget} from './javascript-existing-schema-refusal.mjs';
import {isUnconfiguredJavascriptSchema} from './javascript-declared-schema.mjs';
import {javascriptExecutionWaitContext} from './javascript-execution-continuation.mjs';
import {NODE_READ_MODE,alignReadSchema} from './node-read-contract.mjs';
import {createNodeReadDrivers} from './node-read-driver.mjs';
import {withJavascriptSourcePolicyBoundary,javascriptEffectsSourceRefusal} from './javascript-source-policy-refusal.mjs';
import {inspectJavascriptModulePolicy} from './javascript-module-policy.mjs';
import {releasePendingNode,NODE_RELEASE_BUDGET_MS} from './node-pending-release.mjs';
import {refuseJavascriptPortFullRead} from './native-read-refusal.mjs';

const need=(condition,message)=>{if(!condition)throw Error(message);};
const same=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
const verified=(value={})=>({verified:true,cleanup_complete:true,effect_possible:false,...value});

// C/D lifecycle support, injected by acceptance until edit/reread and
// candidate delivery are complete. No operator fixture or expected data enters it.
// A port mapping proves what the JavaScript reads or emits. A reopened package has not executed the source of an
// unchanged existing node: its autosynced input is still empty on both sides, and Loginom fills it on Execute.
export function javascriptMaterializedMapping(mapping,{direction,unconnected,request}){
  if(unconnected||mapping.source_fields.length>0&&mapping.target_fields.length>0)return true;
  return direction==='input'&&request.target.kind==='existing'&&request.inputs.length===0
    &&Object.keys(request.parameters??{}).length===0&&mapping.autosync===true
    &&mapping.source_fields.length===0&&mapping.target_fields.length===0;
}
export function validateJavascriptCodeRequest(parameters,mode,request) {
  validateJavascriptParameters(parameters,mode,request);
  need(['done','close','execute'].includes(request.finish)
    &&request.mappings.length===0,'JavaScript lifecycle requires preserved port mappings');
  need(request.finish==='execute'||request.read?.ports?.length===0&&request.read.coverage===undefined,
    'JavaScript Done/Close cannot request output reading');
  if(parameters.input_state==='unconnected'&&request.variable_inputs?.length){
    const [input]=request.variable_inputs;
    need(request.variable_inputs.length===1&&input.kind==='variables'&&input.input===0,
      'JavaScript unconnected variable input requires the variable port 0');
  }
  if(request.target.kind==='new'){
    need(request.finish!=='close','JavaScript new Close cannot discard committed target/input effects');
    need(['code','declared'].includes(parameters.schema_mode),'JavaScript new schema mode unavailable');
    if(parameters.schema_mode==='declared')validateJavascriptDeclaredPrimitiveColumns(parameters.columns);
    return parameters;
  }
  need(!request.inputs.some(input=>input.replace_existing===true),'JavaScript existing lifecycle does not replace inputs');
  need(request.finish!=='close'||parameters.columns===undefined
    &&(parameters.input_state!=='unconnected'||!request.variable_inputs?.length),
  'JavaScript Close preserves inputs and declared columns');
  return parameters;
}

export function javascriptCodeReadback({node,phases}) {
  const configured=phases.find(phase=>phase.phase==='node_finish')?.value;
  const input=phases.find(phase=>phase.phase==='input_mapping')?.value?.native_mapping;
  const unconnected=input?.input_state==='unconnected';
  if(unconnected)need(input.verified===true&&input.no_incoming_links_verified===true
    &&input.source_fields?.length===0&&input.target_fields?.length===0,'JavaScript unconnected input readback incomplete');
  if(!phases.some(phase=>phase.phase==='execute')){
    const finish=phases.find(phase=>phase.phase==='finish')?.value;
    need(configured?.source_readback_verified===true&&configured.wizard_commit_verified===true
      &&finish?.mode==='done'&&finish.source_readback_verified===true&&finish.wizard_commit_verified===true
      &&finish.graph_owner_verified===true&&finish.owned_done_settled===true
      &&finish.settings_applied===true&&finish.execution_id===null&&finish.execution_started===null
      &&finish.explicit_execute_requested===false&&finish.settings_preserved===true
      &&finish.source_sha256===configured.source_sha256&&finish.source_utf8_bytes===configured.source_utf8_bytes
      &&finish.source_lf_lines===configured.source_lf_lines&&same(finish.declared_columns,configured.declared_columns)
      &&/^[a-f0-9]{64}$/.test(finish.settings_sha256)&&finish.settings_sha256===configured.settings_sha256
      &&finish.schema_mode===configured.schema_mode&&['code','declared'].includes(finish.schema_mode)
      &&(finish.schema_mode!=='declared'||Array.isArray(finish.declared_columns)&&finish.declared_columns.length>0)
      &&!phases.some(phase=>['materialization_start','materialization_execute','output_mapping','read'].includes(phase.phase)),
    'JavaScript configuration-only readback incomplete');
    return {kind:'javascript',scope:'observed_after_verified_finish',node,
      receipt_ids:phases.map(phase=>phase.receipt_id),values_are:'independent_owned_source_readback',schema_mode:finish.schema_mode,
      ...(finish.schema_mode==='declared'?{columns:finish.declared_columns}:{}),
      source:{sha256:finish.source_sha256,utf8_bytes:finish.source_utf8_bytes,lf_lines:finish.source_lf_lines},
      settings_preserved:true,wizard_commit_verified:true,
      execution_effects:{explicit_execute_requested:false,internal_execution_started:null},
      ...(unconnected?{input_state:'unconnected'}:{}),package_persistence_verified:false};
  }
  const mapping=phases.find(phase=>phase.phase==='output_mapping')?.value?.native_mapping;
  const first=phases.find(phase=>phase.phase==='materialization_execute')?.value;
  const final=phases.find(phase=>phase.phase==='execute')?.value;
  const declarationOnly=configured?.schema_mode==='declared'
    &&['materialization_start','materialization_execute'].every(name=>{
      const receipt=phases.find(p=>p.phase===name);
      return receipt?.status==='not_requested'&&receipt.effect_possible===false
        &&receipt.value?.materialization_required===false&&receipt.value.schema_mode==='declared';
    });
  need(configured?.source_readback_verified===true&&configured.wizard_commit_verified===true
    &&(configured.schema_mode!=='declared'||Array.isArray(configured.declared_columns)&&configured.declared_columns.length>0)
    &&input?.verified===true&&input.source_identity_verified===true
    &&mapping?.verified===true&&mapping.source_identity_verified===true
    &&(declarationOnly||first?.owner_verified===true&&first.status==='completed'&&first.execution_id!==final?.execution_id)
    &&final?.owner_verified===true&&final.status==='completed',
    'JavaScript Code lifecycle readback incomplete');
  return {kind:'javascript',scope:'observed_after_verified_finish',node,
    receipt_ids:phases.map(phase=>phase.receipt_id),values_are:'independent_owned_source_readback',schema_mode:configured.schema_mode??'code',
    ...(configured.schema_mode==='declared'?{columns:configured.declared_columns}:{}),
    source:{sha256:configured.source_sha256,utf8_bytes:configured.source_utf8_bytes,lf_lines:configured.source_lf_lines},
    settings_preserved:true,wizard_commit_verified:true,
    execution_effects:{explicit_execute_requested:true,internal_execution_started:null},
    ...(unconnected?{input_state:'unconnected'}:{}),
    input_mapping:javascriptReadbackMapping(input,'input'),output_mapping:javascriptReadbackMapping(mapping,'output'),
    package_persistence_verified:false};
}

export function createJavascriptCodeNodeSupport({targetOrigin,targetBuild,redactor,requireWizardErrorDetails=false}) {
  need(targetBuild==='7.4.2'&&typeof targetOrigin==='string'&&typeof redactor?.text==='function'
    &&typeof redactor?.redact==='function'&&typeof requireWizardErrorDetails==='boolean','JavaScript Code runtime dependencies unavailable');
  const nodeApplyHandlers=new Map([['programming.javascript',{revision:'javascript-script-lifecycle-v7',modes:['script'],variable_inputs:{variables:[0]},
    parameter_schema:javascriptParametersSchema,output_wizard:'separate',materialize_output:true,fullUiOutput:true,
    validate:validateJavascriptCodeRequest,configure:(ctx,parameters,drivers)=>drivers.configureJavascript(ctx,parameters),
    configurationReadback:javascriptCodeReadback}]]);
  const nodeApplyDriverFactory=({operation,execute,onRecord,now,receiptOptions,readReceipt})=>{
    if(operation.parameters.mode===NODE_READ_MODE)return createNodeReadDrivers({operation,execute,onRecord,now,receiptOptions},
      {targetOrigin,targetBuild,redactor});
    const request=operation.parameters;
    const initialOwner={document_id:request.document_id,workflow_id:request.workflow_ref.workflow_id,
      node_id:request.target.kind==='existing'?request.target.ref.node_id:null,operation_id:operation.id,ui_epoch:Date.now()};
    let expected=request.parameters.source_text===undefined?null:javascriptSourceIdentity(request.parameters.source_text);
    let owner,channel,signal,adapter,handle,admission,admitted,configured,committed,
      executionDriver,executionReceipt,inputMapping,outputMapping,sourceSnapshot,existingBaseline,existingGraphBaseline,retainedVariableLink,doneReceipt,lastSourceAdapter,materializationSettled=false,finalExecutionSettled=false;
    const enter=ctx=>{
      signal=ctx.signal;signal?.throwIfAborted();operation.deadline=ctx.deadline;
      if(ctx.node){
        if(owner)need(['document_id','workflow_id','node_id'].every(key=>owner[key]===ctx.node[key]),
          'JavaScript Code node owner changed');
        owner??={...initialOwner,node_id:ctx.node.node_id};
        channel??=createNodeProcedure({operation,execute,record:onRecord,now,maxSteps:4096,targetOrigin,targetBuild,settleReportedErrorToast:true,
          signal:{throwIfAborted:()=>signal?.throwIfAborted(),get aborted(){return signal?.aborted;},get reason(){return signal?.reason;}},
          preparedNodeContext:{document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node},
          wrapMutation:(code,reference)=>withBrowserReceipt('('+code+')(page)',{
            ...receiptOptions(reference.id,reference.action_key,reference.signature),operation_id:reference.id})});
      }
      return channel;
    };
    const sourceAdapter=(boundOwner,deadline)=>{
      need(owner&&same(boundOwner,owner),'JavaScript source admission owner changed');
      const selected=createJavascriptManagedSourceAdapter({page:{},
        prepared:{document_id:owner.document_id,workflow_ref:request.workflow_ref,node:nodeRef(owner)},node:nodeRef(owner),
        uiEpoch:owner.ui_epoch,deadline,targetOrigin,execute,record:onRecord,receiptOptions,redactor,
        channel:remaining=>{operation.deadline=remaining;return channel;},openingBudgetMs:180000,requireErrorDetails:requireWizardErrorDetails});
      const open=selected.open.bind(selected);
      selected.open=async input=>{
        const opened=await open(input);
        sourceSnapshot={owner:{...input.owner},settings:structuredClone(opened.settings),
          schema:structuredClone(opened.schema)};
        return opened;
      };
      lastSourceAdapter=selected;return selected;
    };
    const policyAdmission=(kind,boundOwner,deadline,expectedSource,expectedSettings)=>createJavascriptSourceAdmission({kind,owner:boundOwner,
      deadline,sourceAdapter:current=>sourceAdapter(current,deadline),redactor,record:onRecord,expectedSource,expectedSettings,
      ...(request.finish==='execute'?{requireDeclaredOutput:()=>request.target.kind==='new'
        ?request.parameters.schema_mode==='code':isUnconfiguredJavascriptSchema(sourceSnapshot?.schema)
          ?request.parameters.schema_mode==='code':sourceSnapshot?.settings?.generation}:{})});
    const existingEvidence=deadline=>({receipt:admitted,snapshot:sourceSnapshot,baseline:existingBaseline,
      parameters:request.parameters,owner,record:onRecord,deadline,request});
    const ownedVariableLinks=node=>{
      const [input]=request.variable_inputs??[];
      if(!input)return [];
      // The target checkpoint witnesses the selected node and the requested
      // native edge, including both port GUIDs.
      const {completed,pending,result}=operation.targetPhase??{};
      const links=result?.variable_links,link=links?.[0];
      need(completed===true&&!pending&&result?.status==='SUCCEEDED'&&result.created===(request.target.kind==='new')
        &&(result.created||existingBaseline?.unconfigured===true)
        &&same(result.node?.ref,node)&&Array.isArray(links)&&links.length===1&&link?.target===node.node_id
        &&link.source===input.source.node_id&&link.output===input.output&&link.input===input.input&&link.kind===input.kind
        &&(!retainedVariableLink||same(retainedVariableLink,link))
        &&[link.source_port_guid,link.target_port_guid].every(guid=>typeof guid==='string'&&guid.length>0),
        'JavaScript unconnected variable input ownership unconfirmed');
      return links;
    };
    const graph=async(ctx,{beforeTarget=false}={})=>{
      need(typeof operation.nodeTargetAdapter?.observe==='function','JavaScript complete graph observer unavailable');
      const value=await operation.nodeTargetAdapter.observe({document_id:request.document_id,
        workflow_ref:request.workflow_ref,target:request.target,inputs:request.inputs},ctx.deadline,ctx.signal);
      need(value?.complete===true&&value.document_id===ctx.document_id&&same(value.workflow_ref,ctx.workflow_ref)
        &&Array.isArray(value.nodes)&&Array.isArray(value.links)&&Array.isArray(value.foreign_links),
      'JavaScript complete graph owner changed');
      if(!beforeTarget&&request.parameters.input_state==='unconnected'&&ctx.node){
        const node=nodeRef(owner);
        verifyJavascriptUnconnectedInput(value,node,ownedVariableLinks(node));
      }
      return value;
    };
    const readMapping=async(direction,ctx)=>{
      enter(ctx);const before=await graph(ctx);
      await channel.openPort(direction,0);
      const state=await channel.observe({condition:'complete owned JavaScript '+direction+' mapping',readMappings:true,
        ready:s=>s.node_mapping?.verified===true&&s.node_mapping.inventory_complete===true
          &&s.node_mapping.source_identity_verified===true&&s.prepared_node_context?.verified===true});
      const node=nodeRef(owner);
      const unconnected=direction==='input'&&request.parameters.input_state==='unconnected';
      const mapping=unconnected?javascriptUnconnectedInputMapping(state.node_mapping,before,node,ownedVariableLinks(node)):state.node_mapping;
      need(mapping.state_source==='cached_mapping_stores'&&mapping.settings_applied===false&&mapping.package_saved===false
        &&typeof mapping.autosync==='boolean'&&mapping.node_context?.surface==='wizard'
        &&['document_id','workflow_id','node_id'].every(key=>mapping.node_context[key]===owner[key])
        &&mapping.node_context[direction+'_port']?.direction===direction
        &&mapping.node_context[direction+'_port'].port===0
        &&javascriptMaterializedMapping(mapping,{direction,unconnected,request}),
        'JavaScript materialized mapping unavailable');
      await closeJavascriptPortMapping({reader:channel,direction,reference:node,record:onRecord,
        deadline:ctx.deadline,allowOwnedUnlock:true,verifyGraph:async()=>{
          const after=await graph(ctx);
          verifyJavascriptMappingGraph(before,after,node);
          await onRecord({phase:'javascript_mapping_graph_verified',direction,node,before,after});
        }});
      return mapping;
    };
    const launchOnce=async ctx=>{
      enter(ctx);
      if(request.parameters.input_state==='unconnected')await graph(ctx);
      need(committed?.owned_done_settled===true
        &&(configured?.phase==='configured'||configured?.phase==='admitted'
          &&configured.kind==='existing'&&configured.intent==='preserve'),
        'JavaScript source commit must precede execution');
      executionDriver=createNodeExecutionProcedure(channel,ctx.node,{allowDeactivate:true,verifyFailedChild:true,retainReadWait:true});
      // Retain the owned console before execution begins. Opening it during
      // a long JavaScript execution can lose the native Stop target to redraws.
      try{await executionDriver.prepare({keepConsoleOpen:true});}
      catch(error){
        // Source admission retires a failed host callback as "boundary".
        // Keep the actual preparation refusal in private redacted evidence;
        // this read-only diagnostic never authorizes a launch or replay.
        await onRecord({phase:'javascript_execution_prepare_refused',operation_id:operation.id,
          node:ctx.node,deadline:ctx.deadline,
          reason:redactor.text(String(error?.message??'Execution preparation failed')).slice(0,1024)});
        throw error;
      }
      const result=await finishConfiguredGraph(channel,executionDriver,'execute',ctx.node);
      return {...result,source_sha256:expected.source_sha256,explicit_execute_requested:true};
    };
    // The source admission can give up on its deadline while this callback still works on the page.
    let launching;
    const launch=ctx=>{const work=launchOnce(ctx);launching=work.then(()=>{},()=>{});return work;};
    return {
      verifySource:async parameters=>{
        validateJavascriptCodeRequest(parameters,request.mode,request);
        if(request.target.kind==='new'&&request.finish==='execute'&&parameters.schema_mode==='code'){
          const policy=inspectJavascriptModulePolicy(parameters.source_text);
          if(policy.effect_imports?.length)throw javascriptEffectsSourceRefusal(policy);
        }
        if(parameters.source_text!==undefined){
          try{prepareJavascriptSourceDelivery({source:parameters.source_text,owner:initialOwner,redactor});}
          catch{throw javascriptSourceDeliveryRefusal(parameters.source_text,redactor);}
        }
        return verified(parameters.source_text===undefined?{}:
          {source_sha256:javascriptSourceIdentity(parameters.source_text).source_sha256});
      },
      async beforeTarget(ctx){
        enter(request.target.kind==='existing'?{...ctx,node:request.target.ref}:ctx);
        admission=policyAdmission(request.target.kind,initialOwner,ctx.deadline);
        admitted=await withJavascriptSourcePolicyBoundary({phase:'target',owner:initialOwner,deadline:ctx.deadline,record:onRecord},
          ()=>admission.admit(request.parameters.source_text===undefined?{}:
          {source_text:request.parameters.source_text,
            ...(request.target.kind==='existing'?{expected_source_sha256:request.parameters.expected_source_sha256}:{})}));
        if(request.target.kind==='existing'){
          existingBaseline=await admitJavascriptExistingSchema(existingEvidence(ctx.deadline));
          const evidence=existingEvidence(ctx.deadline);
          if(admitted.effective_source.filesystem===true&&request.parameters.input_state!=='unconnected')
            await refuseJavascriptExistingTarget(evidence,'filesystem_input_required');
          // Preserve binds the reader's exact identity; effective_source also
          // contains module-policy/parser metadata and is not a source binding.
          expected??=admitted.previous_source;
          need(admitted.effective_source.source_sha256===expected.source_sha256,
            'JavaScript existing effective source admission differs');
          const node=nodeRef(owner);
          existingGraphBaseline=await graph({...ctx,node},{beforeTarget:true});
          const nodes=existingGraphBaseline.nodes.filter(item=>same(item.ref,node));
          need(nodes.length===1&&nodes[0].type===request.target.type,'JavaScript existing graph target owner changed');
          if(request.parameters.input_state==='unconnected'){
            const [input]=request.variable_inputs??[];
            retainedVariableLink=input?observedVariableLink(existingGraphBaseline,nodes[0],input):undefined;
            if(!javascriptUnconnectedInputVerified(existingGraphBaseline,node,retainedVariableLink?[retainedVariableLink]:[]))
              await refuseJavascriptExistingTarget(evidence,'unconnected_graph');
          }else if(existingBaseline.unconfigured&&!request.inputs.length
            &&!existingGraphBaseline.links.some(link=>link.target===node.node_id&&link.input===0)){
            await refuseJavascriptExistingTarget(evidence,'table_input_required');
          }
          return verified({effect_possible:true,source_sha256:expected.source_sha256,settings_changed:false});
        }
        need(admitted.effective_source.filesystem!==true||request.parameters.input_state==='unconnected',
          'JavaScript FS requires input_state:unconnected before mutation or execution');
        need(admitted.intent==='create'&&admitted.effective_source.source_sha256===expected.source_sha256,
          'JavaScript new source admission differs');
        return verified({source_sha256:expected.source_sha256,settings_changed:false});
      },
      async refuseUnappliedTarget(ctx,message){
        if(request.target.kind==='existing'&&existingBaseline&&!operation.transportUncertain)
          await refuseJavascriptExistingTarget(existingEvidence(ctx.deadline),'target_not_applied',message);
      },
      async mapPorts(mappings,ctx){
        need(mappings.length===0,'JavaScript Code lifecycle currently preserves default mappings');
        const direction=ctx.receipt_id===operation.id+':input_mapping'?'input'
          :ctx.receipt_id===operation.id+':output_mapping'?'output':null;
        need(direction,'JavaScript mapping phase unavailable');
        if(direction==='output')need(doneReceipt?.schema_mode==='declared'
          ||executionReceipt?.status==='completed'&&executionReceipt.owner_verified===true,
          'Owned materialization execution required before output mapping');
        const mapping=await readMapping(direction,ctx);
        if(direction==='output'&&doneReceipt?.schema_mode==='declared'){
          const columns=doneReceipt.declared_columns;
          need(Array.isArray(columns)&&columns.length>0&&mapping.source_fields.length===columns.length
            &&columns.every((column,index)=>['index','name','label','type'].every(key=>mapping.source_fields[index][key]===column[key])),
            'JavaScript declared output source schema changed before Execute');
        }
        if(direction==='input')inputMapping=mapping;
        if(direction==='output')outputMapping=mapping;
        return verified({effect_possible:true,native_mapping:mapping,mapping_changes:0});
      },
      async openWizard(ctx){
        enter(ctx);need(admitted&&inputMapping,'JavaScript source/input admission unavailable');
        const preserveSchema=existingBaseline&&!existingBaseline.unconfigured;
        const schema_mode=preserveSchema?existingBaseline.schema_mode:request.parameters.schema_mode;
        const target=operation.targetPhase;
        const [input]=request.inputs;
        const tableConnected=existingBaseline&&input&&target?.completed===true&&!target.pending
          &&target.receipts.some(effect=>effect.kind==='connect'&&effect.verified===true
            &&same(effect.parameters.edge,{source:input.source.node_id,output:input.output,target:owner.node_id,input:input.input}));
        if(existingBaseline?.unconfigured||tableConnected){
          existingGraphBaseline=await graph(ctx);
          if(tableConnected){
            verifyJavascriptMappingGraph(target.final_graph,existingGraphBaseline,nodeRef(owner));
            // The verified connection can populate the input fields. Preserve
            // grid identity, output fields, generation mode and the source digest.
            const stableSettings=settings=>({...settings,grids:settings.grids.map(grid=>
              grid.tid.endsWith(';grdSourceColumns;tbl')?{...grid,fields:[]}:grid)});
            const previous=stableSettings(sourceSnapshot.settings);
            const fresh=policyAdmission('existing',owner,ctx.deadline,admitted.previous_source);
            const receipt=await fresh.admit({});
            const baseline=javascriptExistingLifecycleBaseline({receipt,snapshot:sourceSnapshot,parameters:{},owner});
            need(baseline.unconfigured===existingBaseline.unconfigured&&same(previous,stableSettings(sourceSnapshot.settings)),
              'JavaScript existing settings changed after connecting the table input');
            existingBaseline=baseline;
          }
        }
        adapter=sourceAdapter(owner,ctx.deadline);handle=await adapter.open({owner,deadline:ctx.deadline,
          schemaMode:preserveSchema?'preserve':schema_mode,
          ...(!preserveSchema&&schema_mode==='declared'?{columns:request.parameters.columns}:{}),
          ...(existingBaseline?.unconfigured?{expectedSettings:existingBaseline.settings_sha256}:{})});
        need(handle.settings.generation===(schema_mode==='code'),'JavaScript schema mode unconfirmed');
        if(preserveSchema){
          need(javascriptSourceSettingsDigest(handle.settings)===existingBaseline.settings_sha256,
            'JavaScript existing settings changed before source mutation');
          if(existingBaseline.columns)handle.declaredColumns=structuredClone(existingBaseline.columns);
        }
        return verified({effect_possible:true,schema_mode,settings_observed:true});
      },
      async configureJavascript(ctx,parameters){
        enter(ctx);need(handle&&adapter,'JavaScript owned Code editor unavailable');
        const baseline=await adapter.read(handle,{owner,deadline:ctx.deadline});
        signal?.throwIfAborted();
        if(existingBaseline)need(javascriptSourceIdentity(baseline.source).source_sha256===admitted.previous_source.source_sha256,
          'JavaScript existing source changed before mutation');
        const written=await adapter.replace(handle,{owner,deadline:ctx.deadline,
          expected_source_sha256:javascriptSourceIdentity(baseline.source).source_sha256,
          source_text:parameters.source_text??baseline.source});
        signal?.throwIfAborted();
        need(written.draft_exact===true&&written.source_sha256===expected.source_sha256,'JavaScript draft digest differs');
        return verified({effect_possible:true,draft_source_sha256:written.source_sha256,wizard_commit_verified:false});
      },
      async finish(mode,ctx){
        enter(ctx);need(['done','close'].includes(mode)&&handle&&adapter&&admission&&admitted,'JavaScript owned finish unavailable');
        if(mode==='close'){
          need(request.finish==='close'&&existingBaseline&&existingGraphBaseline,
            'JavaScript Close requires an existing retained baseline');
          const closed=await adapter.discard(handle,{owner,deadline:ctx.deadline});
          need(closed.closed===true&&same(closed.owner,owner)&&closed.draft_discarded===true
            &&closed.settings_applied===false&&closed.execution_started===false
            &&adapter.active===false&&adapter.uncertain===false,'JavaScript Close discard unconfirmed');
          handle=null;
          const retained=policyAdmission('existing',owner,ctx.deadline,admitted.previous_source,existingBaseline.settings_sha256);
          const receipt=await retained.admit({});
          const baseline=javascriptExistingLifecycleBaseline({receipt,snapshot:sourceSnapshot,
            parameters:{schema_mode:existingBaseline.schema_mode},owner});
          need(same(baseline,existingBaseline)&&receipt.previous_source.source_sha256===admitted.previous_source.source_sha256,
            'JavaScript Close retained source/settings changed');
          const after=await graph(ctx);verifyJavascriptMappingGraph(existingGraphBaseline,after,nodeRef(owner));
          const proof={phase:'javascript_public_close_baseline_retained',operation_id:operation.id,node:nodeRef(owner),
            previous_source_sha256:admitted.previous_source.source_sha256,retained_source_sha256:receipt.previous_source.source_sha256,
            settings_sha256:baseline.settings_sha256,source_read_discard_verified:true,
            graph_before:existingGraphBaseline,graph_after:after,explicit_execute_requested:false};
          const ack=await onRecord(structuredClone(proof));
          need(Object.keys(proof).every(key=>same(ack?.[key],proof[key])),'JavaScript Close retained baseline ACK differs');
          return verified({effect_possible:true,mode,settings_applied:false,draft_discarded:true,
            execution_id:null,execution_started:false,explicit_execute_requested:false,source_readback_verified:true});
        }
        const settings=javascriptSourceSettingsDigest(handle.settings);
        const declaredColumns=handle.declaredColumns;
        if(existingBaseline){
          // Existing admission reopens the committed graph before mutation.
          // Here the owned writer already holds the changed draft. As in B,
          // commit that one-shot writer, then independently admit the actual
          // committed source/settings before allowing an execution effect.
          try { committed=await adapter.commit(handle,{owner,deadline:ctx.deadline}); }
          catch(error) {
            if(!error.javascriptWizardRefusal)throw error;
            need(adapter.uncertain===false&&adapter.active===false,'JavaScript rejected draft remains unresolved');
            const recovery=policyAdmission('existing',owner,ctx.deadline);
            const afterReceipt=await recovery.admit({});
            const afterBaseline=javascriptExistingLifecycleBaseline({receipt:afterReceipt,snapshot:sourceSnapshot,
              parameters:{schema_mode:existingBaseline.schema_mode},owner});
            const afterGraph=await graph(ctx);
            await retainedJavascriptWizardRefusal({refusal:error.javascriptWizardRefusal,owner,admitted,afterReceipt,
              baseline:existingBaseline,afterBaseline,beforeGraph:existingGraphBaseline,afterGraph,record:onRecord,deadline:ctx.deadline});
          }
          admission=policyAdmission('existing',owner,ctx.deadline);
          configured=await admission.admit({});
          const after=javascriptExistingLifecycleBaseline({receipt:configured,snapshot:sourceSnapshot,
            parameters:{schema_mode:existingBaseline.unconfigured?request.parameters.schema_mode:existingBaseline.schema_mode},owner});
          need(!after.unconfigured&&after.settings_sha256===(existingBaseline.unconfigured?settings:existingBaseline.settings_sha256),
            'JavaScript existing settings changed across Done');
        }
        if(!existingBaseline)configured=await admission.withMutation({receipt:admitted,owner:initialOwner},async()=>{
          committed=await adapter.commit(handle,{owner,deadline:ctx.deadline});
          return {owner};
        });
        need(configured.effective_source.source_sha256===expected.source_sha256&&configured.settings_sha256===settings,
          'JavaScript committed source/settings readback differs');
        if(existingBaseline){
          const observation={phase:'javascript_existing_source_commit_verified',operation_id:operation.id,
            node:nodeRef(owner),previous_source_sha256:admitted.previous_source.source_sha256,
            effective_source_sha256:configured.effective_source.source_sha256,
            settings_sha256:configured.settings_sha256,committed_graph_owner_verified:true};
          const saved=await onRecord(structuredClone(observation));
          need(same(Object.fromEntries(Object.keys(observation).map(key=>[key,saved?.[key]])),observation),
            'JavaScript existing commit journal ACK differs');
        }
        handle=null;
        doneReceipt=verified({effect_possible:true,mode,settings_applied:true,execution_id:null,execution_started:null,
          schema_mode:existingBaseline&&!existingBaseline.unconfigured?existingBaseline.schema_mode:request.parameters.schema_mode,
          ...(declaredColumns?{declared_columns:declaredColumns}:{}),
          explicit_execute_requested:false,wizard_commit_verified:true,graph_owner_verified:committed.graph_owner_verified,
          owned_done_settled:committed.owned_done_settled,source_readback_verified:true,settings_preserved:true,settings_sha256:settings,
          source_sha256:expected.source_sha256,source_utf8_bytes:expected.source_utf8_bytes,source_lf_lines:expected.source_lf_lines});
        return doneReceipt;
      },
      async materializeOutput(ctx){
        enter(ctx);return withJavascriptSourcePolicyBoundary({phase:'materialization_start',owner,deadline:ctx.deadline,record:onRecord},
          ()=>admission.withEffect({receipt:configured,owner},async()=>{
            try{return await launch(ctx);}finally{materializationSettled=true;}
          }));
      },
      async finishGraph(mode,ctx){
        enter(ctx);
        if(mode==='done'){
          need(request.finish==='done'&&doneReceipt&&committed?.owned_done_settled===true,
            'JavaScript configuration-only Done receipt unavailable');
          const before=await graph(ctx);
          const fresh=policyAdmission('existing',owner,ctx.deadline,expected,configured.settings_sha256);
          const receipt=await fresh.admit({});
          need(receipt.intent==='preserve'&&receipt.effective_source.source_sha256===doneReceipt.source_sha256
            &&receipt.settings_sha256===doneReceipt.settings_sha256,'JavaScript final Done source/settings changed');
          const after=await graph(ctx);verifyJavascriptMappingGraph(before,after,nodeRef(owner));
          const proof={phase:'javascript_public_done_source_reconfirmed',operation_id:operation.id,node:nodeRef(owner),
            source_sha256:receipt.effective_source.source_sha256,settings_sha256:receipt.settings_sha256,
            graph_before:before,graph_after:after,explicit_execute_requested:false};
          const ack=await onRecord(structuredClone(proof));
          need(Object.keys(proof).every(key=>same(ack?.[key],proof[key])),'JavaScript final Done ACK differs');
          return {...doneReceipt};
        }
        need(mode==='execute'&&outputMapping&&(doneReceipt?.schema_mode==='declared'||executionReceipt?.status==='completed'),
          'JavaScript final Execute requires completed materialization and full output mapping');
        return withJavascriptSourcePolicyBoundary({phase:'finish',owner,deadline:ctx.deadline,record:onRecord},async()=>{
          const fresh=policyAdmission('existing',owner,ctx.deadline,expected,configured.settings_sha256),receipt=await fresh.admit({});
          return fresh.withEffect({receipt,owner},async()=>{
            try{return await launch(ctx);}finally{finalExecutionSettled=true;}
          });
        });
      },
      async waitExecution(ctx){
        enter(ctx);need(executionDriver,'JavaScript owned execution driver unavailable');
        try{executionReceipt=await executionDriver.waitCompleted({signal:ctx.signal,stopSignal:ctx.stopSignal});}
        catch(error){
          if(!ctx.stopSignal?.aborted||error!==ctx.stopSignal.reason||operation.transportUncertain)throw error;
          const saved=await onRecord({phase:'node_server_stop_requested',operation_id:operation.id,
            execution:structuredClone(ctx.execution),node:structuredClone(ctx.node)});
          need(saved?.phase==='node_server_stop_requested'&&saved.operation_id===operation.id
            &&saved.execution.execution_id===ctx.execution.execution_id,'JavaScript stop request ACK differs');
          executionReceipt=await executionDriver.stop();
        }
        return executionReceipt;
      },
      async readOutput(read,ctx){
        enter(ctx);need(executionReceipt?.verified===true&&executionReceipt.owner_verified===true
          &&executionReceipt.execution_id===ctx.execution.execution_id&&outputMapping,
        'JavaScript final owned execution and output mapping required');
        if(!read.ports.length)return verified({status:'complete',ports:[],execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id});
        const portRead=await channel.readOutputPort({port:0,execution:executionReceipt,
          sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
        const {output}=portRead;
        need(output.port===0&&output.port_guid===outputMapping.node_context.output_port.port_guid,'JavaScript physical output port changed');
        const expected=outputMapping.target_fields.filter(field=>!field.excluded);
        need(output.schema.every((field,index)=>field.name===expected[index]?.name),'JavaScript output field order differs from the configured output');
        const aligned=alignReadSchema(output.schema,expected);
        const data={...output,schema:output.schema.map((field,index)=>({...field,data_kind:aligned[index].data_kind}))};
        if(read.coverage==='full'&&(data.row_count>100||data.read_limit==='preview_cell_or_byte_budget'))
          refuseJavascriptPortFullRead(read,portRead,ctx,outputMapping.node_context.output_port.port_guid);
        if(read.coverage==='full')need(data.sample_complete===true&&data.sample_rows===data.row_count&&!data.limitations?.length,
          'Full JavaScript output exceeds bounded read coverage');
        return verified({effect_possible:true,status:data.sample_complete?'complete':'partial',execution_id:ctx.execution.execution_id,
          evidence_ref:ctx.receipt_id,ports:[data]});
      },
      // A materialization launch may settle before its process identity can
      // be read. Release proves cleanup only, never completion or a replay.
      // The retained REST child also uses the independently settled Done.
      launchSettled:()=>launching,
      releasePendingPhases:['target','input_mapping','open','configure','materialization_start'],
      async releasePending(state,{signal:releaseSignal}={}) {
        const afterDone=['node_finish','materialization_start','finish'].includes(state.pending?.phase)&&committed?.owned_done_settled===true
          &&(state.pending.phase==='node_finish'||state.pending.phase==='materialization_start'&&materializationSettled
            ||state.pending.phase==='finish'&&finalExecutionSettled)
          &&adapter?.active===false&&adapter.uncertain===false
          &&lastSourceAdapter?.active===false&&lastSourceAdapter.uncertain===false;
        need(['input_mapping','open','configure'].includes(state.pending?.phase)
          ||state.pending?.phase==='target'&&state.pending.boundary_settled===true||afterDone,
          'Only a stopped JavaScript draft or settled Done with no unresolved source opening can be released here');
        const deadline=now()+NODE_RELEASE_BUDGET_MS;
        enter({signal:releaseSignal,deadline,document_id:state.request.document_id,
          workflow_ref:state.request.workflow_ref,node:state.node});
        return releasePendingNode({operation,channel,deadline,now,readReceipt});
      },
      async verifyContinuation(state,{signal:nextSignal}) {
        const ctx=javascriptExecutionWaitContext(state,{operation,owner,expected,configured,committed,inputMapping,outputMapping,now:now()});
        if(!ctx||!executionDriver)return false;
        enter({...ctx,signal:nextSignal});
        const native_execution=await executionDriver.verifyReadWaitContinuation(state.execution_wait);
        const proof={phase:'javascript_execution_wait_continuation_verified',operation_id:operation.id,
          node:ctx.node,execution_id:ctx.execution.execution_id,deadline:ctx.deadline,
          source_sha256:expected.source_sha256,settings_sha256:configured.settings_sha256,native_execution};
        const ack=await onRecord(structuredClone(proof));
        need(Object.keys(proof).every(key=>same(ack?.[key],proof[key])),'JavaScript execution continuation ACK differs');
        return true;
      },
    };
  };
  return {nodeApplyHandlers,nodeApplyDriverFactory};
}

function nodeRef(owner){return {document_id:owner.document_id,workflow_id:owner.workflow_id,node_id:owner.node_id};}

function observedVariableLink(graph,target,input) {
  const sources=graph.nodes.filter(item=>['document_id','workflow_id','node_id'].every(key=>item.ref[key]===input.source[key]));
  if(sources.length!==1)return;
  const output=sources[0].variable_outputs?.filter(port=>port.kind==='variables'&&port.port===input.output);
  const port=target.variable_inputs?.filter(port=>port.kind==='variables'&&port.port===input.input);
  if(output?.length!==1||port?.length!==1
    ||![output[0].port_guid,port[0].port_guid].every(guid=>typeof guid==='string'&&guid.length>0))return;
  return (graph.variable_links??[]).find(link=>link.source===input.source.node_id&&link.output===input.output
    &&link.target===target.ref.node_id&&link.input===input.input&&link.kind==='variables'
    &&link.source_port_guid===output[0].port_guid&&link.target_port_guid===port[0].port_guid);
}

function javascriptReadbackMapping(mapping,direction){
  if(direction==='input'&&mapping.input_state==='unconnected')return {port:0,autosync:mapping.autosync,fields:[],
    input_state:'unconnected',no_incoming_links_verified:true};
  return {port:0,autosync:mapping.autosync,fields:mapping.target_fields.map(field=>({index:field.index,
    name:field.name,label:field.label,type:field.type,data_kind:field.data_kind,source_name:field.source.name,
    ...(direction==='output'?{excluded:field.excluded}:{})}))};
}
