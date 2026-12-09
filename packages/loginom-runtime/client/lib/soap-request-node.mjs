import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {validateSoapRequestParameters,soapRequestParametersSchema} from './soap-request-parameters.mjs';
import {makeSoapConnectionCode} from './soap-connection.mjs';
import {makeSoapWizardCode} from './soap-request.mjs';
import {makeRestLinkCode} from './rest-request.mjs';
import {runRestStep} from './rest-step.mjs';
import {verifyTextImportSource} from './text-import-node.mjs';
import {preflightTabularSource} from './sorting-preflight.mjs';
import {preflightInactiveTabularSource} from './grouping-preflight.mjs';

const need=(condition,message)=>{if(!condition)throw Error('SOAP request: '+message);};
const sameNode=(a,b)=>['document_id','workflow_id','node_id'].every(key=>a?.[key]===b[key]);
const sameWorkflow=(graph,context)=>graph.complete===true&&graph.document_id===context.document_id
 &&JSON.stringify(graph.workflow_ref)===JSON.stringify(context.workflow_ref);
const tableEdges=(graph,id)=>graph.links.filter(e=>e.target===id&&e.input===0);
const serviceEdges=(graph,id)=>(graph.rest_connection_links??[]).filter(e=>e.target===id&&e.input==='connection:0');

export function validateSoapInputFields({soap},fields){
 const names=fields.map(f=>f.name);
 const requested=new Set(soap.input_mapping.map(m=>m.field));
 if(soap.request.group_field)requested.add(soap.request.group_field);
 for(const name of requested){
  const matching=fields.filter(f=>f.name===name);
  need(matching.length===1,(matching.length?'ambiguous':'unknown')+' SOAP input field '+name+'; available fields: '+names.slice(0,32).join(', '));
  if(name===soap.request.group_field)need(['string','integer'].includes(matching[0].type),'group_field must be a String or Integer column: '+name);
 }
}

export function soapRequestReadback({node,phases,operation_id}){
 const configured=phases.find(p=>p.phase==='configure'),saved=phases.find(p=>p.phase==='node_finish');
 const c=configured?.value?.configuration,finish=saved?.value;
 need(configured?.status==='verified'&&c?.verified&&sameNode(c.node_context,node),'configuration readback owner differs');
 need(saved?.status==='verified'&&finish?.settings_applied===true&&finish.mode==='done'&&sameNode(finish.node_context,node),'node settings were not committed to this node');
 const receipt_ids=[configured,saved].map(p=>{
  need(p.receipt_id===operation_id+':'+p.phase,'configuration receipt differs');
  return p.receipt_id;
 });
 return {kind:'soap_request',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node,connection:c.connection,
  operation:c.operation,request:c.request,input_mapping:c.input_mapping,output_fields:c.output_fields,fault_fields:c.fault_fields,
  ...(c.headers!==undefined?{headers:c.headers}:{}),...(c.comment!==undefined?{comment:c.comment}:{}),
  ...(c.log_row_count!==undefined?{log_row_count:c.log_row_count}:{}),...(c.response!==undefined?{response:c.response}:{}),
  ...(c.diagnostics!==undefined?{diagnostics:c.diagnostics}:{}),receipt_ids,package_persistence_verified:false};
}

async function resolveSoapConnection(connection,options){
 const result={...connection};
 for(const [key,extension] of [['wsdl',/\.wsdl$/i],['reserve_wsdl',/\.wsdl$/i],['wsdl_xslt',/\.xslt?$/i]]){
  const field=connection[key],source=key==='wsdl'?field:field?.source;
  if(source?.kind!=='file')continue;
  const ref=source.source,storage=ref.kind==='storage'?await options.resolveStorageSource(ref.server_source_ref):undefined;
  const {source:verified}=verifyTextImportSource({source:ref,settings:storage?{source:{source_path:storage.destination}}:{}},
   options.verifiedUploads(),options.uploadHistory?.(),storage,'parameters.soap.connection.'+key+'.source');
  need(extension.test(verified.destination),'verified file for '+key+' has the wrong extension');
  const file={kind:'file',path:verified.destination};
  result[key]=key==='wsdl'?file:{mode:field.mode,source:file};
 }
 return result;
}

// Passwords, tokens and key passwords reach only the browser procedure: the
// journaled step action and every readback omit them.
// The operation wizard step is journaled as well; it never needs the secrets.
export const soapConfigureSettings=soap=>({...soap,connection:splitSoapSecrets(soap.connection).connection});

export function splitSoapSecrets(connection){
 const result=structuredClone(connection),secrets={};
 for(const key of ['wsdl_auth','operation_auth'])if(result[key]?.secret!==undefined){secrets[key]=result[key].secret;delete result[key].secret;}
 return {connection:result,secrets};
}

export function createSoapRequestNodeSupport(config){
 const handler={type:'integration.soap_request',mode:'operation',revision:'soap-request-operation-v1',
  parameterSchema:soapRequestParametersSchema,validate:(parameters,mode,request)=>validateSoapRequestParameters(parameters,mode,request,config.storageDirectories),readback:soapRequestReadback,
  keepExecutionConsoleOpen:true,
  configurationObservation:{condition:'owned SOAP wizard',ready:s=>s.wizard?.status==='observed'&&s.prepared_node_context?.surface==='wizard'},
  configureAllOutputs:async()=>({verified:true,cleanup_complete:true,effect_possible:false,not_applicable:true,native_output_definitions_preserved:true}),
  async readOutputs(channel,read,ctx){
   const ports=[];
   for(const port of read.ports){
    const {output}=await channel.readOutputPort({port,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
    need(output.port===port&&typeof output.port_guid==='string'&&output.port_guid,'output does not belong to the requested native port');
    ports.push(output);
   }
   need(new Set(ports.map(port=>port.port_guid)).size===ports.length,'outputs must have distinct native ports');
   return {verified:true,cleanup_complete:true,effect_possible:true,status:ports.every(port=>port.sample_complete)?'complete':'partial',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports};
  }};
 const support=createTabularTransformNodeSupport(config,handler);
 return {...support,nodeApplyDriverFactory(options){
  const request=options.operation.parameters,soap=request.parameters.soap;
  let connection,inputSchema=[];
  const step=(ctx,kind,makeCode,parameters)=>runRestStep(options,ctx,kind,makeCode,parameters,config,'soap');
  const observe=async ctx=>{
   const graph=await options.operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
   need(sameWorkflow(graph,ctx),'complete owned workflow graph required');
   return graph;
  };
  return createTabularTransformNodeSupport(config,{...handler,
   async preflight(_,phase){
    const ctx={...phase,document_id:request.document_id,workflow_ref:request.workflow_ref};
    if(!soap)return {verified:true,not_applicable:true};
    let input=request.inputs[0];
    if(request.target.kind==='existing'&&!request.inputs.length){
     const graph=await observe(ctx),target=graph.nodes.filter(n=>sameNode(n.ref,request.target.ref)&&n.type===handler.type);
     need(target.length===1,'existing SOAP target owner differs');
     const edges=tableEdges(graph,request.target.ref.node_id);
     need(edges.length===(soap.request.kind==='no_input'?0:1),'table input does not match request.kind');
     if(edges.length){
      const {source,output}=edges[0],upstream=graph.nodes.filter(n=>n.ref.node_id===source);
      need(upstream.length===1,'existing SOAP input owner differs');
      input={source:upstream[0].ref,input:0,output};
     }
    }
    if(soap.input_mapping.length||soap.request.group_field){
     const resolve=(parameters,fields)=>{
      validateSoapInputFields(parameters,fields);
      inputSchema=fields.map(({name,label})=>({name,label}));
     };
     const label='soap';
     await preflightTabularSource(options,ctx,config,{required:true,existingSource:true,input,label,resolve,
      inactiveSource:source=>preflightInactiveTabularSource(options,source,{label,resolve,
       sourceIcons:['bg-vendor-icon-importtextfile','bg-vendor-icon-calcdata']})});
    }
    const {connection:resolved,secrets}=splitSoapSecrets(await resolveSoapConnection(soap.connection,options));
    const result=await step(ctx,'connection',task=>makeSoapConnectionCode({...task,secrets}),{connection:resolved,...(request.target.kind==='existing'?{existing_target:request.target.ref}:{})});
    connection=result.connection;
    return result;
   },
   async configureInputs(_,mappings,ctx){
    const before=await observe(ctx),target=before.nodes.filter(n=>n.type===handler.type&&sameNode(n.ref,ctx.node));
    const refs=before.nodes.filter(n=>n.type==='bg-vendor-icon-wsdlclientconnection'&&n.ref.node_id===connection.reference_node_id);
    need(target.length===1&&refs.length===1,'prepared SOAP nodes are unavailable');
    const id=ctx.node.node_id,table=tableEdges(before,id),edges=serviceEdges(before,id);
    need(table.length===(soap.request.kind==='no_input'?0:1),'owned table input does not match request.kind');
    need(edges.length<=1&&(!edges.length||edges[0].source===connection.reference_node_id),'a different SOAP service is connected');
    const result=edges.length?{effect_possible:false}:await step(ctx,'link',makeRestLinkCode,{connection,dom_epoch:before.dom_epoch});
    const after=edges.length?before:await observe(ctx);
    const linked=serviceEdges(after,id);
    need(linked.length===1&&linked[0].source===connection.reference_node_id&&JSON.stringify(tableEdges(after,id))===JSON.stringify(table),'SOAP connection edge or table input changed');
    return {verified:true,cleanup_complete:true,effect_possible:result.effect_possible,not_applicable:true,mappings};
   },
   async configure(_,p,{request}){
    const ctx={document_id:request.document_id,workflow_ref:request.workflow_ref,node:options.operation.nodeApply.node,deadline:options.operation.deadline};
    const result=await step(ctx,'configure',makeSoapWizardCode,{...soapConfigureSettings(p.soap),input_schema:inputSchema});
    return {...result,configuration:{...result.configuration,connection}};
   }
  }).nodeApplyDriverFactory(options);
 }};
}
