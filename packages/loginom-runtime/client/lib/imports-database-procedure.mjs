import {readPreparedNodeContext} from './node-context.mjs';
import {studioBrowserRuntime} from './studio-ops/shared-browser.mjs';
export const makeDatabaseImportConfigureCode=t=>`async page=>(${configureDatabaseImportBrowser.toString()})(page,${JSON.stringify(t)},${readPreparedNodeContext.toString()},${studioBrowserRuntime.toString()})`;
// Fixed native gestures on the owned DBImportWizard: activate the linked
// connection, choose table/view or SQL mode, then page to "Описание узла".
export async function configureDatabaseImportBrowser(page,t,readContext,runtime=studioBrowserRuntime){
 const need=(v,m)=>{if(!v)throw Error('Database import: '+m);};
 const binding={document_id:t.document_id,workflow_ref:t.workflow_ref,node:t.node};
 const root=t.workflow_ref.prefix+';WizrdMCF',wiz=root+';DBImportWizard;';
 const find=tid=>page.locator('[data-tid='+JSON.stringify(tid)+']');
 let effect=false;
 try{
  const guard=async()=>{need(Date.now()<t.deadline,'deadline elapsed');const c=await readContext(page,binding);
   need(c.verified&&c.surface==='wizard'&&!c.input_port&&!c.output_port,'owned node wizard changed');
   need(await page.evaluate(t=>location.origin===t.origin&&bg.app.Version===t.build,t),'target changed');return c;};
  const nativeError=async()=>{
   const error=find(root+';btnError');
   if(await error.count()===1&&await error.isVisible())throw Error('Database import: '+(t.postgres?'Loginom refused this wizard page':(await error.getAttribute('data-qtip'))??'Loginom refused this wizard page'));
   const boxes=page.locator('[data-tid="msgbox;cnt"]:visible');
   if(await boxes.count()===1)throw Error('Database import: '+(t.postgres?'Loginom reported a database import error':(await boxes.innerText()).replace(/\s+/g,' ').trim().slice(0,500)));
  };
  const wait=async(label,read,until=t.deadline,ownedDialog=false)=>{while(Date.now()<until){await guard();if(!ownedDialog)await nativeError();const r=await read();if(r)return r;await page.waitForTimeout(Math.min(80,until-Date.now()));}throw Error('Database import: '+label+' did not settle');};
  // Run 05 (SQL mode) timed out here waiting for every .x-mask. Waiting for
  // loading messages and windows only, SQL mode reached Done in lab1555-06
  // (execution-events.jsonl:80); point() still hit-tests each control. The
  // wait is bounded to 30 s and names every visible blocker when it expires.
  const quiet=async()=>{
   const until=Math.min(t.deadline,Date.now()+30000);
   while(Date.now()<until){await guard();await nativeError();if(await page.locator('.x-mask-msg:visible,.bg-mask-message:visible,.x-window:visible').count()===0)return;await page.waitForTimeout(80);}
   const blockers=await page.locator('.x-mask:visible,.x-mask-msg:visible,.bg-mask-message:visible,.x-window:visible').evaluateAll(es=>es.slice(0,8).map(e=>e.className.split(' ').filter(c=>/^(x-mask|x-mask-msg|bg-mask-message|x-window)$/.test(c)).join('.')+'@'+(e.closest('[data-tid]')?.getAttribute('data-tid')??'-')));
   throw Error('Database import: loading did not settle in 30 s; visible blockers: '+JSON.stringify(blockers));
  };
  const point=async l=>{await quiet();need(await l.count()===1,'control missing or ambiguous');return wait('control reachable',()=>l.evaluate(e=>{
   const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,h=document.elementFromPoint(x,y);
   return r.width>0&&r.height>0&&h&&(h===e||e.contains(h))&&!e.closest('.x-item-disabled,.x-btn-disabled')?{x,y}:null;
  }));};
  const click=async(l,double=false)=>{const p=await point(l);await guard();effect=true;await page.mouse[double?'dblclick':'click'](p.x,p.y);};
  const state=async()=>{await guard();return page.evaluate(wiz=>{
   const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
   const ws=(c.FWizardItems??[]).map(x=>x.FWizard).filter(x=>x?.constructor?.name==='DBImportWizard');
   if(ws.length!==1)throw Error('Database import: owned DBImportWizard is unavailable');
   const w=ws[0],one=tid=>{const es=document.querySelectorAll('[data-tid='+JSON.stringify(wiz+tid)+']');if(es.length!==1)throw Error('Database import: control '+tid+' is missing');return es[0];};
   const input=tid=>one(tid).querySelector('input')?.value??null;
   const records=w.Items?.grdTableFields?.getStore?.()?.getRange?.()??[];
   return {connection:input('edtConnection'),connected:w.Connected===true,sql_mode:w.IsNowSQLImportMode===true,
    table:input('pedTableName;ValueControl'),sql:w.IsNowSQLImportMode&&w.FImportObjSql?w.FImportObjSql.GetQuery():null,
    fields:records.map(r=>({name:r.data.Name??r.data.FieldName??null,checked:r.data.Checked===true})),
    page:c.FCardLayout.getActiveItem().el.dom.getAttribute('data-tid')};
  },wiz);};
  await wait('database import page',async()=>await find(wiz+'btnConnect').count()===1&&await find(wiz+'edtConnection').isVisible());
  let s=await state(), table=t.table;
  const expected=Object.hasOwn(t,'expected_connection')?t.expected_connection:(t.database_path??null);
  need(expected===null?!!s.connection:s.connection===expected,'linked connection differs from the requested source');
  if(t.mode){
   if(!s.connected&&!t.postgres){
    await click(find(wiz+'btnConnect'));
    s=await wait('connection activation',async()=>{const v=await state();return v.connected?v:null;});
   }else if(!s.connected){
    const readDialog=(phase,prior)=>page.evaluateHandle(({phase,prior,build})=>{
     const visible=e=>e.checkVisibility({checkVisibilityCSS:true});
     const windows=[...document.querySelectorAll('.x-window')].filter(visible);
     if(windows.length!==1)return null;
     const [dialog]=windows, form=globalThis.Ext?.getCmp?.(dialog.id);
     if(form?.el?.dom!==dialog)return null;
     const title=form.cfg?.title??form.title;
     if(phase==='prompt'){
      if(dialog.getAttribute('data-tid')!=='DBLoginPromptForm'||form.$className!=='bg.app.view.DBLoginPromptForm'
       ||form.modal!==true||title!=='Подключение к БД')return null;
     }else{
      const box=bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
      if(form!==box||!form.cfg||form.cfg===prior||title!=='Loginom '+build||!dialog.innerText.includes('Подключение прервано'))return null;
     }
     const buttons=[...dialog.querySelectorAll('[data-tid]')].filter(e=>{
      const tid=e.getAttribute('data-tid');
      return visible(e)&&(phase==='prompt'?tid.endsWith(';btnCancel')&&e.textContent.trim()==='Отмена'
       :/^msgbox(?:-\d+)?;tlb;ok$/.test(tid)&&e.textContent.trim()==='OK');
     });
     return buttons.length===1?buttons[0]:null;
    },{phase,prior,build:t.build});
    const activationDeadline=Math.min(t.deadline,Date.now()+30000);
    await click(find(wiz+'btnConnect'));
    let settled;
    while(Date.now()<activationDeadline){
     await guard();
     const cancel=await readDialog('prompt',null);
     try{
      if(cancel.asElement()){
       const before=await page.evaluateHandle(()=>bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox?.cfg??null);
       try{
        await cancel.asElement().click({timeout:Math.max(1,activationDeadline-Date.now())});
        const closed=async()=>{
         if(await page.evaluate('('+runtime.toString()+')({}).classifyOverlays().hasBlockingOverlay'))return null;
         if(await page.locator('[data-tid="DBLoginPromptForm"]:visible').count())return null;
         return state();
        };
        const result=await wait('cancelled login closed or acknowledged',async()=>{
         const button=await readDialog('error',before);
         if(button.asElement())return {ok:button};
         await button.dispose();
         const clean=await closed();
         return clean?{clean}:null;
        },activationDeadline,true);
        if(result.ok){
         try{await result.ok.asElement().click({timeout:Math.max(1,activationDeadline-Date.now())});}
         finally{await result.ok.dispose();}
        }
        const clean=result.clean??await wait('cancelled login closed',closed,activationDeadline,true);
        need(!clean.connected&&clean.page===s.page&&(clean.connection===s.connection||clean.connection==='Ошибка'),
         'login prompt cleanup could not be verified');
        return {verified:false,cleanup_complete:true,effect_possible:true,login_prompt_cancelled:true,
         error:'Database import: PostgreSQL requested authentication. Enter the password directly in Studio, then retry.'};
       }finally{await before.dispose();}
      }
     }finally{await cancel.dispose();}
     await nativeError();
     const current=await state();
     if(current.connected){settled=current;break;}
     await page.waitForTimeout(80);
    }
    need(settled,'connection activation did not settle');
    s=settled;
   }
   if(s.sql_mode!==(t.mode==='sql')){await click(find(wiz+(t.mode==='sql'?'rbSQL':'rbTable')+';DisplayEl'));s=await wait('import mode',async()=>{const v=await state();return v.sql_mode===(t.mode==='sql')?v:null;});}
   if(t.mode==='table'&&t.postgres){
    const tree=wiz+'pnlDBObjects;headercontainer;text_0>';
    const groups=['Таблицы','Представления'];
    const entries=()=>page.locator('[data-tid^='+JSON.stringify(tree)+'][data-tid$=";TreeText"]:visible')
     .evaluateAll((els,prefix)=>els.map(el=>{
      const tid=el.getAttribute('data-tid');
      return {tid,path:tid.slice(prefix.length,-';TreeText'.length).split('>'),name:el.textContent.trim()};
     }),tree);
    const expand=async path=>{
     const tid=tree+path.join('>');
     const expanded=()=>find(tid+';TreeText').evaluate(el=>{
      const row=el.closest('[data-recordid]'),dom=el.closest('.x-tree-view');
      const view=dom&&globalThis.Ext?.getCmp?.(dom.id);
      const record=view?.getRecord?.(row);
      if(record)return record.isExpanded?.()===true&&record.isLoading?.()!==true
       &&record.get?.('loading')!==true&&record.isLoaded?.()!==false;
      return el.closest('[aria-expanded]')?.getAttribute('aria-expanded')==='true';
     });
     if(!await expanded()){
      await click(find(tid+';TreeExpander'));
      await wait('expanded database tree path '+path.join('.'),expanded);
     }
    };
    const [schema,name]=t.table.includes('.')?[t.table.slice(0,t.table.indexOf('.')),t.table.slice(t.table.indexOf('.')+1)]:[null,t.table];
    const schemas=await wait('database schemas',async()=>{
     const paths=(await entries()).filter(e=>e.path.length===1&&(!schema||e.path[0]===schema)).map(e=>e.path);
     return paths.length?paths:null;
    });
    for(const path of schemas){
     await expand(path);
     const children=(await entries()).filter(e=>e.path.length===2&&e.path[0]===path[0]&&groups.includes(e.path[1]));
     for(const child of children)await expand(child.path);
    }
    const selected=await wait('PostgreSQL table or view '+t.table,async()=>{
     const matches=(await entries()).filter(e=>e.path.length===3&&(!schema||e.path[0]===schema)&&groups.includes(e.path[1])&&e.name===name);
     need(matches.length<=1,'table or view name is ambiguous; use schema.table');
     return matches[0];
    });
    table=selected.path[0]+'.'+selected.name;
    await click(find(selected.tid),true);
    s=await wait('selected PostgreSQL table',async()=>{const v=await state();return v.table===table&&v.fields.length>0?v:null;});
    if(!s.fields.every(f=>f.checked)){
     await click(find(wiz+'btnExtractAll'));
     s=await wait('all fields selected',async()=>{const v=await state();return v.fields.length>0&&v.fields.every(f=>f.checked)?v:null;});
    }
   }else if(t.mode==='table'&&s.table!==t.table){
    const item=async()=>page.locator('[data-tid^='+JSON.stringify(wiz+'pnlDBObjects;headercontainer;text_0>')+'][data-tid$=";TreeText"]').evaluateAll((es,name)=>es
     .filter(e=>/;headercontainer;text_0>(Таблицы|Представления)>[^>]+;TreeText$/.test(e.getAttribute('data-tid'))&&e.textContent.trim()===name).map(e=>e.getAttribute('data-tid')),t.table);
    let found=await item();
    if(!found.length)for(const group of ['Таблицы','Представления']){
     const expander=find(wiz+'pnlDBObjects;headercontainer;text_0>'+group+';TreeExpander');
     if(await expander.count()===1&&!(await item()).length){await click(expander);await page.waitForTimeout(200);}
    }
    found=await wait('table or view '+t.table,async()=>{const f=await item();need(f.length<=1,'table or view name is ambiguous');return f.length?f:null;});
    await click(find(found[0]),true);
    s=await wait('selected table',async()=>{const v=await state();return v.table===t.table&&v.fields.length>0?v:null;});
    if(!s.fields.every(f=>f.checked)){await click(find(wiz+'btnExtractAll'));s=await wait('all fields selected',async()=>{const v=await state();return v.fields.every(f=>f.checked)?v:null;});}
   }
   if(t.mode==='sql'&&(s.sql??'').replace(/\r\n/g,'\n')!==t.sql){
    const editor=find(wiz+'cmpQueryCM').locator('.CodeMirror');
    // SQL mode becomes active before its editor is rendered on the first switch.
    await wait('SQL editor readiness',async()=>await editor.count()===1&&await editor.isVisible(),Math.min(t.deadline,Date.now()+15000));
    await click(editor);await page.keyboard.press('Control+A');await page.keyboard.insertText(t.sql);
    s=await wait('SQL text',async()=>{const v=await state();return (v.sql??'').replace(/\r\n/g,'\n')===t.sql?v:null;});
   }
   need(s.connected&&s.sql_mode===(t.mode==='sql')&&(t.mode==='sql'?s.sql.replace(/\r\n/g,'\n')===t.sql:s.table===table),'requested source readback differs');
  }
  const selected={mode:s.sql_mode?'sql':'table',...(s.sql_mode?{sql:(s.sql??'').replace(/\r\n/g,'\n')}:{table:s.table}),database_path:s.connection};
  need(selected.mode==='sql'?selected.sql.length>0:!!selected.table,'saved import source is empty; supply database with mode table or sql');
  const pages=[];
  for(let i=0;i<5;i++){
   const active=(await state()).page;pages.push(active.split(';').at(-1));
   if(active.endsWith(';DoneWizard'))return {verified:true,cleanup_complete:true,effect_possible:effect,configuration:{verified:true,node_context:{...t.node,verified:true},...selected,pages}};
   await nativeError();await click(find(root+';btnNext'));
   await wait('wizard page after '+pages.at(-1),async()=>(await state()).page!==active);
  }
  throw Error('Database import: description page was not reached');
 }catch(error){return {verified:false,cleanup_complete:!effect,effect_possible:effect,error:String(error.message).slice(0,1000)};}
}
