import test from 'node:test';
import assert from 'node:assert/strict';
import {Page,wizardStepFixture} from './support/workspace-ui-fixture.mjs';

test('UnionTree identifies each observed input wizard and its native mode controls',async()=>{
 const page=new Page(),c=wizardStepFixture(page);
 c.marker.attrs['data-tid']=c.base+';TuneDataTreeInputPortWizard-1';
 const form=page.add('div',c.base+';UnionTreeWizard','',undefined,c.form);
 form.style.display='none';
 let snapshot=await page.observe();
 assert.equal(snapshot.wizard.stage,'tree_union_joined');
 const button=snapshot.ui.elements.find(e=>e.wizard_step);
 const click=page.mouse.click;
 page.waitForTimeout=async ms=>page.clock.advance(ms);
 let extra;
 page.mouse.click=async(...args)=>{await click(...args);c.marker.remove();extra=page.add('div',c.base+';TuneDataTreeInputPortWizard-2','',undefined,c.form);};
 const result=await page.act({verb:'wizard_step',ref:button.ref,expected_stage:'tree_union_extra'},snapshot);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 extra.remove();delete form.style.display;
 for(const [name,checked] of [['rbConcatAllActive',true],['rbSelectFirstActive',false]]){
  const radio=page.add('input',c.base+';UnionTreeWizard;'+name+';InputEl','',undefined,form);
  radio.attrs.type='radio';radio.checked=checked;
 }
 snapshot=await page.observe();
 assert.equal(snapshot.wizard.stage,'tree_union');
 assert.deepEqual(snapshot.ui.elements.filter(e=>e.check_state?.kind==='radio').map(e=>e.check_state.checked),[true,false]);
 form.remove();
 page.add('div',c.base+';TuneDataTreeInputPortWizard-1','',undefined,c.form);
 assert.equal((await page.observe()).wizard.stage,null);
});
