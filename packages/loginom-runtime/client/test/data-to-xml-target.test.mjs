import test from 'node:test';
import assert from 'node:assert/strict';
import {bindDataToXmlTarget,verifiedDataToXmlConnection} from '../lib/data-to-xml-target.mjs';

const source='00000000-0000-0000-0000-000000000001';
const target='00000000-0000-0000-0000-000000000002';

test('DataToXml requires GUIDs for both nodes, both ports and the native edge',()=>{
 const edge={source,target,
  source_port_guid:'00000000-0000-0000-0000-000000000003',target_port_guid:'00000000-0000-0000-0000-000000000004',
  native_link_guid:'00000000-0000-0000-0000-000000000005',output:'Output_Connection-0',input:'Input_Connection-0'};
 assert.equal(verifiedDataToXmlConnection(edge,edge.target,edge.source),true);
 assert.equal(verifiedDataToXmlConnection({...edge,native_link_guid:'xsd-edge'},edge.target,edge.source),false);
 assert.equal(verifiedDataToXmlConnection({...edge,target_port_guid:edge.source_port_guid},edge.target,edge.source),false);
});

test('only an observed XSD refusal can settle the pre-target phase with no effect',async()=>{
 const document_id='doc',workflow_ref={workflow_id:'wf',tab_tid:'tab'};
 const request={document_id,workflow_ref,target:{kind:'existing',type:'integration.data_to_xml',
  ref:{document_id,workflow_id:'wf',node_id:target}},parameters:{xsd_source_node_id:source}};
 const operation={nodeApply:{pending:{phase:'target'}}};
 const failed=Error('graph transport lost');
 const native={complete:true,document_id,workflow_ref,foreign_links:['unverified edge']};
 const observe=observation=>bindDataToXmlTarget({observe:async()=>{
  if(observation instanceof Error)throw observation;
  return observation;
 }},request,operation).observe(request);

 await assert.rejects(observe(native),{nodePhaseRefusal:{
  phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true
 }});
 await assert.rejects(observe({...native,complete:false}),error=>!error.nodePhaseRefusal);
 await assert.rejects(observe(failed),error=>error===failed&&!error.nodePhaseRefusal);
});
