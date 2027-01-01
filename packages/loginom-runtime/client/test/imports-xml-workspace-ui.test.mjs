import test from 'node:test';
import assert from 'node:assert/strict';
import {Page} from './support/workspace-ui-fixture.mjs';

test('XML import wizard observes exact source and field pages',async()=>{
 const page=new Page(),root='MF;TF-1;WizrdMCF',form=page.add('div',root);
 page.add('div',root+';cardWizardPanel;p.h;p.t','Импорт из XML файла',undefined,form);
 const source=page.add('input',root+';ImportXmlPreviewWizard;edtFileName;ValueControl','',undefined,form);
 const fields=page.add('div',root+';ImportXmlFieldsWizard;trpXmlTree','',undefined,form);
 fields.style.display='none';
 assert.equal((await page.observe()).wizard.stage,'xml_import_source');
 source.style.display='none';fields.style.display='';
 assert.equal((await page.observe()).wizard.stage,'xml_import_fields');
 source.style.display='';
 assert.equal((await page.observe()).wizard.stage_status,'ambiguous');
});
