import test from 'node:test';
import assert from 'node:assert/strict';
import {describeNodeTypes} from '../lib/node-contracts.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {createSkillLoader} from '../lib/skill.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';

const bytes=value=>Buffer.byteLength(JSON.stringify(value),'utf8');

test('DataToXml card describes configured XSD execution and bare creation within 12000 bytes',async t=>{
 const source=await createBundledSkillFixture(t);
 const loader=createSkillLoader({resources:source.resources});
 const support=createCandidateNodeSupport({});
 const [card]=await loader.describeNodes(describeNodeTypes(['integration.data_to_xml'],undefined,undefined,support.nodeApplyHandlers),['xsd']);

 t.diagnostic(JSON.stringify({data_to_xml_card_bytes:bytes(card)}));
 assert.ok(bytes(card)<=12000);
 assert.match(card.guidance,/mode:"add_only"/);
 assert.match(card.guidance,/`link_xsd`/);
 assert.match(card.guidance,/`Input_Connection-0`/);
 assert.equal(card.candidate_node_apply_available,true);
 assert.ok(card.candidate_modes.includes('xsd'));
 assert.match(card.guidance,/xsd_source_node_id/);
});
