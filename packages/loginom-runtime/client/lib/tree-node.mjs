import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {makeNodeOutputContextCode} from './node-output-context.mjs';
import {existingOutputExecution} from './node-execution-evidence.mjs';
import {makeNodeProcessContextCode} from './node-process-context.mjs';
import {makeNodePortOutputCode} from './node-port-output.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {jsonToTreeParametersSchema,treeToTableParametersSchema,treeLabelSeparators,TREE_LABEL_SEPARATOR_REQUIRES_COMPOSITE,validateTreeParameters,validateTreeJsonScope,validateJsonTreeSchema,validateSelectedTreePaths,treeColumnNames} from './tree-parameters.mjs';
const need=(v,m)=>{if(!v)throw Error(m);};
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'
 ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const owned=(state)=>state.prepared_node_context?.verified===true&&state.prepared_node_context.surface==='wizard';
const ready=s=>owned(s)&&s.node_tree?.verified===true;
const one=(state,predicate,message)=>{const matches=state.ui.elements.filter(predicate);need(matches.length===1,message);return matches[0];};

export function treeConfigurationReadback({node,phases,operation_id}){
 const phase=name=>{const matches=phases.filter(p=>p.phase===name),p=matches[0];
  need(matches.length===1&&p.status==='verified'&&p.receipt_id===operation_id+':'+name&&p.value?.verified&&p.value.cleanup_complete,'Verified tree '+name+' receipt required');return p;};
 const incoming=phase('input_mapping'),configured=phase('configure'),saved=phase('node_finish'),mapped=phase('output_mapping'),finished=phase('finish');
 const c=configured.value.configuration;
 need(c?.verified&&c.inventory_complete&&['document_id','workflow_id','node_id'].every(k=>c.node_context?.[k]===node[k])
  &&configured.value.validation?.status==='accepted_by_loginom_next'&&saved.value.settings_applied===true&&finished.value.settings_applied===true,'Tree settings readback or commit differs');
 const common={kind:c.kind,mode:c.kind==='json_to_tree'?'auto_structure':'selected_nodes',scope:'observed_before_verified_finish',values_are:'observed_ui_values',
  node:structuredClone(node),receipt_ids:[incoming,configured,saved,mapped,finished].map(p=>p.receipt_id),package_persistence_verified:false};
 return c.kind==='json_to_tree'?{...common,json_field:c.json_field,root_mode:c.root_mode,auto_structure:c.auto_structure,strict:c.strict,exclude_root:c.exclude_root}:
  {...common,selected_paths:c.nodes.filter(n=>!n.is_container&&n.selected).map(n=>n.path),repeat_parents:c.repeat_parents,
   composite_names:c.composite_names,composite_labels:c.composite_labels,label_separator:c.label_separator,
   global_index_paths:c.nodes.filter(n=>n.is_array&&n.selected_global_index).map(n=>n.path)};
}

export function createTreeNodeSupport(config,{json}){
 const jsonFieldScopes=new WeakMap();
 const type=json?'trees.from_json':'trees.to_table',stage=json?'json_tree':'tree_table';
 return createTabularTransformNodeSupport(config,{
  type,mode:json?'auto_structure':'selected_nodes',revision:'tree-stage1-v3',
  parameterSchema:json?jsonToTreeParametersSchema:treeToTableParametersSchema,validate:validateTreeParameters,readback:treeConfigurationReadback,
  configurationObservation:{condition:'owned tree component wizard',ready:s=>owned(s)&&['input_mapping','tree_input_mapping',stage].includes(s.wizard?.stage)},
  async preflight(options,ctx){
   const request=options.operation.parameters,graph=await options.operation.nodeTargetAdapter.observe(request,ctx.deadline,ctx.signal);
   const links=request.inputs.length?request.inputs:graph.links.filter(e=>request.target.kind==='existing'&&e.target===request.target.ref.node_id&&e.input===0)
    .map(e=>({source:graph.nodes.find(n=>n.ref.node_id===e.source)?.ref,input:e.input,output:e.output}));
   need(links.length===1&&links[0].input===0&&links[0].source,'Tree stage 1 requires exactly one bound input 0');
   const input=links[0],history=options.nodeHistory?.()??[];
   // D30b: the JSON tree reads its whole source row; «Дерево в таблицу» takes the JSON tree's native port.
   const route=json?'read:{ports:['+input.output+'],sample_rows:100} (a complete readback of the source row)':'(a trees.from_json source with read:{ports:[]})';
   const refuse=reason=>{const error=Error(reason+' No node was changed. First execute the node feeding input 0 via dock_node_apply with its existing ref, inputs:[] and finish:"execute"'
    +(json?' and ':' ')+route+'; wait for SUCCEEDED, then repeat this apply with a NEW operation_id.');
    error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};throw error;};
   const related=history.filter(h=>same(h.outcome?.output?.node,input.source));
   const latest=related.at(-1),outcome=latest?.outcome,source=outcome?.output;
   if(!(latest?.cleanup_confirmed&&outcome.status==='SUCCEEDED'&&outcome.cleanup_complete===true&&source?.cleanup_complete===true
    &&source.execution?.status==='completed')){
    // D30: a reopened package has run nothing yet. Nothing was read or changed, so refuse before the target with the route.
    refuse('Read/execute the same source node successfully before tree conversion.');
   }
   let port=source.output?.ports?.find(p=>p.port===input.output);
   const readSchema=!json&&input.output===0&&latest.request?.target?.type==='trees.from_json'
    &&(!port&&latest.request.read?.ports?.length===0&&source.output?.ports?.length===0
     ||port?.port_kind==='tree'&&port.fresh===true&&port.sample_complete===false&&port.tree?.complete===false
      &&port.execution_id===source.execution.execution_id&&port.freshness_basis==='completed_execution_port_source');
   if(!readSchema&&!(port?.fresh===true&&port.sample_complete===true&&port.execution_id===source.execution.execution_id))
    refuse('Tree conversion requires a complete source readback from the same execution or the native port of a completed JSON tree.');
   const binding={document_id:request.document_id,workflow_ref:request.workflow_ref,node:input.source};
   const readNative=code=>{
    ctx.signal?.throwIfAborted();const remaining=ctx.deadline-(options.now??Date.now)();
    need(remaining>0,'Tree source proof deadline elapsed');
    return options.execute(code,{timeout:remaining+5000});
   };
   const inventory=await readNative(makeNodeOutputContextCode(binding));
   const observed=inventory?.ports?.find(p=>p.index===input.output);
   need(inventory?.verified&&observed?.active&&(!readSchema||observed.kind==='tree')&&(!port||observed.port_guid===port.port_guid),
    'Tree source port is inactive or changed');
   if(readSchema){
    // Link the native output from the same execution. Only its definition is
    // read here so large instance trees never travel through the preview.
    const execution=existingOutputExecution(await readNative(makeNodeProcessContextCode(binding,{existingOutput:true})),input.source);
    need(execution.status==='completed'&&execution.execution_id===source.execution.execution_id,'Native tree source execution changed');
    const pendingRead=readNative(makeNodePortOutputCode(binding,{port:input.output,execution,sampleRows:0,requireExactNumbers:true,treeSchemaOnly:true},
     {origin:config.targetOrigin,build:config.targetBuild,deadline:ctx.deadline}));
    const read=await pendingRead.catch(error=>{options.operation.transportUncertain=true;throw error;});
    if(read?.cleanup_complete!==true)options.operation.transportUncertain=true;
    port=read?.output;
    need(read?.verified&&read.cleanup_complete===true&&read.node_context?.verified&&read.node_context.surface==='graph'
     &&['document_id','workflow_id','node_id'].every(k=>read.node_context[k]===input.source[k])
     &&port?.port_kind==='tree'&&port.port===input.output&&port.port_guid===observed.port_guid&&port.fresh===true
     &&port.execution_id===execution.execution_id&&port.freshness_basis==='completed_execution_port_source'&&port.sample_complete===false,
     'Owned native tree schema could not be verified: '+(read?.reason??'binding changed'));
    validateJsonTreeSchema(port.tree?.schema);
   }
   const previous=request.target.kind==='existing'?history.filter(h=>same(h.outcome?.output?.node,request.target.ref)).at(-1)?.outcome?.output?.configuration?.readback:null;
   if(json){
    const field=request.parameters.json_field??previous?.json_field,index=port.schema?.findIndex(c=>c.name===field&&c.type==='string');
    // Native JSON-to-tree turns several rows into a root array, not root rows; refuse before mutation.
    need(!(port.port_kind!=='tree'&&Number.isSafeInteger(port.row_count)&&port.row_count>1),
     'Несколько документов JSON в одном импорте пока не поддержаны; подай один документ (multiple JSON documents per input are not supported yet)');
    if(field===undefined&&request.target.kind==='existing'){
     // A node configured outside this session keeps its field in the wizard; configure binds it to these JSON columns.
     need(port.port_kind!=='tree'&&port.row_count===1&&port.sample?.length===1,'Tree stage 1 needs one non-NULL JSON string row in the exact input field');
     const strings=(port.schema??[]).flatMap((c,i)=>c.type==='string'?[[c.name,port.sample[0][i]]]:[]);
     const fields=strings.filter(([,cell])=>{if(cell?.is_null!==false||typeof cell.value!=='string')return false;try{validateTreeJsonScope(cell.value);return true;}catch{return false;}}).map(([name])=>name);
     need(fields.length,'Existing JSON-to-tree node: no input string field holds one supported JSON document; pass parameters.json_field (string input fields: '+(strings.map(([name])=>name).join(', ')||'none')+')');
     const key=options.operation.nodeApply?.request;if(key)jsonFieldScopes.set(key,{fields,strings:strings.map(([name])=>name)});
    }else{
     need(port.port_kind!=='tree'&&port.row_count===1&&port.sample?.length===1&&index>=0&&port.sample[0][index]?.is_null===false
      &&typeof port.sample[0][index].value==='string','Tree stage 1 needs one non-NULL JSON string row in the exact input field');
     validateTreeJsonScope(port.sample[0][index].value);
    }
   }else{
    need(port.port_kind==='tree'&&(readSchema||port.tree?.complete===true),'Tree-to-table needs the actual typed tree port');
    validateSelectedTreePaths(port.tree.schema,request.parameters.selected_paths??previous?.selected_paths,
     request.parameters.global_index_paths??previous?.global_index_paths,request.parameters.composite_names??previous?.composite_names??null);
   }
   const event={phase:'tree_source_scope_verified',operation_id:options.operation.id,node:input.source,port:input.output,port_guid:port.port_guid,
    source_execution_id:source.execution.execution_id,source_kind:json?'table':'tree',...(readSchema?{source_schema_only:true}:{})};
   const ack=await options.onRecord(event);
   need(same(Object.fromEntries(Object.keys(event).map(k=>[k,ack?.[k]])),event),'Tree source scope journal acknowledgement differs');
   return {verified:true,cleanup_complete:true,effect_possible:false};
  },
  ...(!json?{async configureInputs(_channel,mappings){need(mappings.length===0,'Tree mapping edits are deferred');return {verified:true,cleanup_complete:true,effect_possible:false,default_tree_mapping:true};}}:{}),
  async configure(channel,p,{request,inputMapping}){
   const observe=condition=>channel.observe({condition,readTrees:true,ready});
   const step=async(s,destination)=>channel.perform({condition:'advance owned tree wizard',initialObservation:s,ready:owned,identity:s=>s.prepared_node_context,
    resolve:s=>({verb:'wizard_step',ref:one(s,e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'),'Tree Next unavailable').ref,expected_stage:destination})});
   let s=await channel.observe({condition:'initial tree page',ready:owned});
   if(['input_mapping','tree_input_mapping'].includes(s.wizard.stage)){await step(s,stage);s=await observe('native tree settings');}
   else s=await observe('native tree settings');
   const click=async(tid,condition)=>{
    s=await observe(condition);await channel.perform({condition,initialObservation:s,ready,identity:s=>s.prepared_node_context,
     resolve:s=>({verb:'click',ref:one(s,e=>e.tid===tid&&e.allowed_actions.includes('click'),condition+' control unavailable').ref})});
   };
   const setBool=async(key,value)=>{
    s=await observe('tree boolean '+key);const fields={pedBuildTreeAuto:'auto_structure',pedStrictMode:'strict',pedRootExcluded:'exclude_root',
     pedRepeatParentNodeValues:'repeat_parents',pedCompositeColumnNames:'composite_names',pedCompositeColumnDisplayNames:'composite_labels'};
    if(value===undefined||s.node_tree[fields[key]]===value)return;
    const base=s.node_tree.base+key+';ValueControl';
    const candidates=s.ui.elements.filter(e=>(e.tid===base||e.tid===base+';DisplayEl')&&e.allowed_actions.includes('click'));
    const display=candidates.filter(e=>e.tid.endsWith(';DisplayEl'));need(display.length===1||candidates.length===1,'Unique tree checkbox required');
    await click((display[0]??candidates[0]).tid,'set tree '+fields[key]);
    s=await observe('tree checkbox readback');need(s.node_tree[fields[key]]===value,'Tree checkbox did not settle');
   };
   if(request.finish==='close')return {verified:true,cleanup_complete:true,effect_possible:false,configuration:s.node_tree};
   if(!json&&request.target.kind==='existing'&&p.label_separator!==undefined&&p.composite_labels===undefined&&s.node_tree.composite_labels===false){
    const closed=await closePreparedWizard(channel,{initialObservation:s});
    throw Object.assign(Error(TREE_LABEL_SEPARATOR_REQUIRES_COMPOSITE),{
     nodePhaseRefusal:{phase:'configure',verification:'tree_label_separator_disabled',proof:{closed}}});
   }
   let jsonField;
   if(json){
    // The picker displays native input labels (REST: Response → Ответ сервера),
    // while json_field and its receipt must keep the technical field name.
    need(inputMapping?.verified===true&&inputMapping.inventory_complete===true&&inputMapping.source_identity_verified===true&&inputMapping.node_context?.verified===true
     &&['document_id','workflow_id','node_id'].every(k=>inputMapping.node_context?.[k]===s.prepared_node_context[k]),'Verified JSON input mapping of the same node required');
    const fields=inputMapping.target_fields.filter(f=>f.type==='string'&&f.source);
    const matches=fields.filter(f=>p.json_field===undefined?f.label===s.node_tree.json_field:f.name===p.json_field);
    const field=matches[0];
    const jsonFields=jsonFieldScopes.get(request);
    if(p.json_field===undefined&&jsonFields)need(matches.length===1&&jsonFields.fields.includes(field.name),'Existing JSON-to-tree node field «'+s.node_tree.json_field
     +'» is not a supported JSON input field; pass parameters.json_field (string input fields: '+(jsonFields.strings.join(', ')||'none')+')');
    need(matches.length===1&&typeof field.label==='string'&&field.label.length>0&&fields.filter(f=>f.label===field.label).length===1,
     'Unique JSON input field and display label required; pass parameters.json_field');
    jsonField=field.name;
    if(s.node_tree.json_field!==field.label){
     const list=s.node_tree.base+'pedSourceColumn;ValueControl;boundlist';
     const option=e=>e.role==='option'&&e.tid?.startsWith(list+';')&&e.label===field.label&&e.allowed_actions.includes('click');
     const bound=s=>ready(s)&&s.wizard.stage==='json_tree'&&s.observation_root?.identity?.anchor_tid===list;
     await click(s.node_tree.base+'pedSourceColumn;ValueControl;trg_picker','open JSON input column');
     s=await channel.observe({condition:'JSON column option',readTrees:true,ready:s=>bound(s)&&s.ui.elements.filter(option).length===1});
     await channel.perform({condition:'choose exact JSON input field',initialObservation:s,ready:bound,identity:s=>s.prepared_node_context,
      resolve:s=>({verb:'click',ref:one(s,option,'Unique JSON column option required').ref})});
    }
    await setBool('pedBuildTreeAuto',true);await setBool('pedStrictMode',true);await setBool('pedRootExcluded',false);
    s=await observe('complete JSON tree settings');need(s.node_tree.json_field===field.label
     &&s.node_tree.auto_structure&&s.node_tree.strict&&!s.node_tree.exclude_root&&s.node_tree.root_mode==='auto','JSON tree stage 1 settings differ');
   }else{
    for(let attempt=0;attempt<16&&!s.node_tree.inventory_complete;attempt++){
     const node=s.node_tree.nodes.find(n=>n.is_container&&!n.loaded&&n.expander_tid);need(node,'Tree schema is not completely loaded');
     await click(node.expander_tid,'expand owned tree schema');s=await observe('expanded tree schema');
    }
    need(s.node_tree.inventory_complete,'Complete tree schema required');
    const indexed=s=>s.node_tree.nodes.filter(n=>n.is_array&&n.selected_global_index).map(n=>n.path);
    const wantIndex=p.global_index_paths??(request.target.kind==='new'?[]:indexed(s));
    const clickLeaf=async(path,index=false)=>{
     for(let attempt=0;attempt<64;attempt++){
      s=await observe('reveal tree leaf '+path);const node=s.node_tree.nodes.find(n=>n.path===path);
      need(node,'Tree leaf disappeared');const tid=index?node.global_index_tid:node.checkbox_tid;
      const e=s.ui.elements.find(e=>e.tid===tid&&e.allowed_actions.includes('click')&&e.interaction?.state==='point_observed');
      if(e){await click(tid,'toggle tree leaf '+path);return;}
      const anchors=s.ui.elements.filter(e=>e.interaction?.state==='point_observed'&&e.allowed_actions.includes('scroll')&&e.scroll
       &&s.node_tree.nodes.some(n=>[n.checkbox_tid,n.global_index_tid,n.expander_tid].includes(e.tid)));
      need(anchors.length&&new Set(anchors.map(e=>e.scroll.ref)).size===1,'Tree leaf cannot be revealed');
      const anchor=anchors[0],first=s.node_tree.nodes.find(n=>[n.checkbox_tid,n.global_index_tid,n.expander_tid].includes(anchor.tid));
      const before=anchor.scroll;
      await channel.perform({condition:'scroll owned tree to leaf '+path,initialObservation:s,ready,identity:s=>s.prepared_node_context,
       resolve:()=>({verb:'scroll',ref:anchor.ref,delta_y:node.index<first.index?-350:350})});
      s=await observe('scrolled tree leaf');
      need(s.ui.elements.some(e=>e.scroll?.ref===before.ref&&e.scroll.top!==before.top),'Tree leaf scroll did not move');
     }
     throw Error('Tree leaf scroll bound exceeded');
    };
    if(p.selected_paths){
     const actual=s.node_tree.nodes.filter(n=>!n.is_container&&p.selected_paths.includes(n.path)).map(n=>n.path);
     need(same(actual,p.selected_paths),'Selected paths differ from the native schema');
     if(p.selected_paths.length===s.node_tree.nodes.filter(n=>!n.is_container).length)
      await click(s.node_tree.base+'btnSelectAll','select all owned tree leaves');
     else{
      if(s.node_tree.nodes.some(n=>n.selected))await click(s.node_tree.base+'btnDeselectAll','clear owned tree leaf selection');
      for(const path of p.selected_paths){s=await observe('tree path '+path);const node=s.node_tree.nodes.find(n=>n.path===path&&!n.is_container);
       if(!node.selected)await clickLeaf(path);}
     }
    }
    // Native «Глобальный индекс узла» is one Node-less leaf per array; new nodes have none unless requested.
    if(wantIndex)for(const path of s.node_tree.nodes.filter(n=>n.is_array).map(n=>n.path)){
     s=await observe('tree global index '+path);const node=s.node_tree.nodes.find(n=>n.path===path);
     if(node.selected_global_index!==wantIndex.includes(path))await clickLeaf(path,true);
    }
    await setBool('pedRepeatParentNodeValues',p.repeat_parents);await setBool('pedCompositeColumnNames',p.composite_names);
    await setBool('pedCompositeColumnDisplayNames',p.composite_labels);
    if(p.label_separator!==undefined&&s.node_tree.label_separator!==p.label_separator){
     // The native separator combo is enabled only with composite labels; option tids replace spaces with _ (LAB-1815 probe).
     const names={'.':'Точка (.)','|':'Вертикальная черта (|)',' ':'Пробел ( )','-':'Дефис (-)','_':'Подчёркивание (_)'};
     const control=s.node_tree.base+'pedCompositeDisplayNameSeparator;ValueControl',option=control+';boundlist;'+names[p.label_separator].replaceAll(' ','_');
     await click(control+';trg_picker','open tree label separator');
     s=await channel.observe({condition:'tree label separator option',readTrees:true,ready:s=>ready(s)&&s.ui.elements.some(e=>e.tid===option&&e.allowed_actions.includes('click'))});
     await channel.perform({condition:'choose tree label separator',initialObservation:s,ready,identity:s=>s.prepared_node_context,
      resolve:s=>({verb:'click',ref:one(s,e=>e.tid===option&&e.allowed_actions.includes('click'),'Unique tree label separator option required').ref})});
    }
    s=await observe('complete tree-to-table settings');
    need(['composite_names','composite_labels','label_separator'].every(k=>p[k]===undefined||s.node_tree[k]===p[k])
     &&treeLabelSeparators.includes(s.node_tree.label_separator)
     &&(wantIndex===undefined||same(indexed(s),wantIndex))&&s.node_tree.nodes.some(n=>!n.is_container&&n.selected),'Tree table stage 1 settings differ');
    const selected=s.node_tree.nodes.filter(n=>!n.is_container&&n.selected);
    if(p.selected_paths)need(same(selected.map(n=>n.path),p.selected_paths),'Tree leaf selection did not settle');
    need(!selected.some(n=>n.is_array)&&!s.node_tree.nodes.some(n=>n.selected_global_index&&!n.is_container),
     'Selected scalar arrays are unsupported');
    treeColumnNames(s.node_tree.nodes,selected,s.node_tree.composite_names);
   }
   const configuration=structuredClone(s.node_tree);
   if(json)configuration.json_field=jsonField;
   await step(s,json?['tree_output_mapping','done']:['output_mapping','done']);
   s=await channel.observe({condition:'tree output mapping or completion',ready:s=>owned(s)&&['tree_output_mapping','output_mapping','done'].includes(s.wizard?.stage)});
   if(s.wizard.stage!=='done'){await step(s,'done');s=await channel.observe({condition:'tree completion',ready:s=>owned(s)&&s.wizard?.stage==='done'});}
   return {verified:true,cleanup_complete:true,effect_possible:true,configuration,validation:{status:'accepted_by_loginom_next',node_context:s.prepared_node_context}};
  },
  async configureAllOutputs(_channel,configuration){return {verified:true,cleanup_complete:true,effect_possible:false,deferred_schema:true,configuration,ports:[{port:0,schema:null}]};},
  async readOutputs(channel,read,ctx,mapped){
   need(same(read.ports,[0]),'Tree stage 1 reads output 0');
   const {output}=await channel.readOutputPort({port:0,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:true});
   if(json){
    need(output.port_kind==='tree'&&typeof output.tree?.complete==='boolean'&&output.sample_complete===output.tree.complete,
     'Native tree preview coverage differs');
    validateJsonTreeSchema(output.tree.schema);
   }
   else{
    need(output.port_kind!=='tree','Tree-to-table requires a tabular output');
    const tree=mapped.configuration.nodes;
    const names=treeColumnNames(tree,tree.filter(n=>!n.is_container&&n.selected),mapped.configuration.composite_names);
    // A selected global index adds one native integer column; its generated name and position are read, not assumed.
    const indexes=mapped.configuration.nodes.filter(n=>n.is_array&&n.selected_global_index).length,extra=output.schema.filter(n=>!names.includes(n.name));
    need(output.schema.length===names.length+indexes&&extra.length===indexes&&extra.every(n=>n.type==='integer')
     &&same(output.schema.filter(n=>names.includes(n.name)).map(n=>n.name),names),'Native tree table field names or order differ');
   }
   return {verified:true,cleanup_complete:true,effect_possible:true,status:output.sample_complete?'complete':'partial',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports:[output]};
  },
 });
}
