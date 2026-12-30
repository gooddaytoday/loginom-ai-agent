import {foreignLinksMiss} from './foreign-links.mjs';
const need=(condition,message)=>{if(!condition)throw Error(message);};
const same=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
// A request ref may list its three keys in any order; graph refs are canonical.
const sameRef=(ref,node)=>['document_id','workflow_id','node_id'].every(key=>ref?.[key]===node?.[key]);

export function javascriptUnconnectedInputVerified(graph,node,ownedVariableLinks=[]){
  const variableLinks=graph?.variable_links??[];
  return graph?.complete===true&&graph.document_id===node.document_id
    &&graph.workflow_ref?.workflow_id===node.workflow_id&&Array.isArray(graph.nodes)
    &&graph.nodes.filter(item=>sameRef(item.ref,node)).length===1
    &&Array.isArray(graph.links)&&foreignLinksMiss(graph,node.node_id,['target'])
    &&[graph.links,graph.service_links??[],graph.rest_connection_links??[]].every(edges=>Array.isArray(edges)
      &&edges.every(edge=>typeof edge?.target==='string'&&edge.target!==node.node_id))
    &&Array.isArray(variableLinks)&&variableLinks.every(edge=>typeof edge?.target==='string')
    &&same(variableLinks.filter(edge=>edge.target===node.node_id),ownedVariableLinks);
}

export function verifyJavascriptUnconnectedInput(graph,node,ownedVariableLinks){
  need(javascriptUnconnectedInputVerified(graph,node,ownedVariableLinks),
  'JavaScript unconnected input requires a complete owned graph without incoming table, service or unowned variable links');
  return true;
}

export function javascriptUnconnectedInputMapping(mapping,graph,node,ownedVariableLinks){
  verifyJavascriptUnconnectedInput(graph,node,ownedVariableLinks);
  const context=mapping?.node_context,port=context?.input_port;
  need(mapping?.verified===true&&mapping.inventory_complete===true&&mapping.source_identity_verified===true
    &&mapping.state_source==='cached_mapping_stores'&&mapping.mapping_wizard==='TuneDataSourceMappingWizard'
    &&mapping.settings_applied===false&&mapping.package_saved===false
    &&typeof mapping.autosync==='boolean'&&Array.isArray(mapping.source_fields)&&mapping.source_fields.length===0
    &&Array.isArray(mapping.target_fields)&&mapping.target_fields.length===0
    &&context?.verified===true&&context.surface==='wizard'
    &&['document_id','workflow_id','node_id'].every(key=>context[key]===node[key])
    &&port?.direction==='input'&&port.port===0&&typeof port.port_guid==='string'&&port.port_guid.length>0,
  'JavaScript unconnected input native mapping unavailable');
  return {...mapping,input_state:'unconnected',no_incoming_links_verified:true};
}

export function verifyJavascriptMappingGraph(before,after,node){
  const domain=value=>({document_id:value.document_id,workflow_ref:value.workflow_ref,
    nodes:value.nodes.map(({dom_epoch,...item})=>item),links:value.links,foreign_links:value.foreign_links,
    variable_links:value.variable_links??[],service_links:value.service_links??[],rest_connection_links:value.rest_connection_links??[]});
  need(before?.complete===true&&after?.complete===true&&before.document_id===node.document_id
    &&after.document_id===node.document_id&&before.workflow_ref.workflow_id===node.workflow_id
    &&after.workflow_ref.workflow_id===node.workflow_id,'JavaScript mapping graph owner changed');
  const previous=before.nodes.find(item=>sameRef(item.ref,node)),current=after.nodes.find(item=>sameRef(item.ref,node));
  need(previous&&current,'JavaScript mapping node disappeared');
  const expected=previous.locked===true&&current.locked===false
    ?{...before,nodes:before.nodes.map(item=>item===previous?{...item,locked:false}:item)}:before;
  need(same(domain(expected),domain(after)),'JavaScript complete mapping graph changed');
  return true;
}
