export async function pickerSurface(rt,state,tableSurface,tableFilter,groupsMatch) {
  const {step,arg,task}=state;
  if (step==='inventory') {
    const {app,model,active,workflow}=rt.requireSession({allowNested:true});
    // Launch may leave the original graph active until the next poll.
    if (active===workflow && model instanceof app.ModelForm) return null;
  }
  const filter=tableFilter();
  const originalEdit=filter.edit;
  filter.edit=async nav=>{
    const {filterDialog,dialog,tableOverlays,component,dataRows,button,end}=nav;
    if (!filterDialog || dialog('ValueListEditor')) return null;
    const interval=task.operators[task.parameters.operator].arity===2;
    const range=dialog('BetweenValuesEditor');
    const overlay=tableOverlays({ownedWizard:filterDialog,expectedModal:range??filterDialog});
    if (overlay.foreignDialogs.some(el=>!range || el!==filterDialog) || overlay.menus.length) return null;
    const {prepare}=rt.requireSession({allowNested:true});
    const owned=prepare.tableFilterPicker;
    if (step==='picker_capture' && !range) {
      prepare.tableFilterPicker={operation:task.operationId,dialog:filterDialog};
      return true;
    }
    if (owned?.operation!==task.operationId || owned.dialog!==filterDialog) return null;
    if (range && (!owned.openingInterval || owned.range && range!==owned.range)) return null;
    const pickerOpen=()=>owned.pickerTid && rt.exact(owned.pickerTid).length>0;
    if (step==='picker_interval_closed') return !range;
    if (step==='picker_capture_interval' || step==='picker_escape') {
      if (range) owned.range=range;
      if (step==='picker_capture_interval') return Boolean(range) && !overlay.blockingMasks.length;
    }
    if (step==='picker_cancel_interval') {
      if (!range) return {};
      if (!owned.range || overlay.blockingMasks.length || pickerOpen()) return null;
      const point=button(range,'btnCancel');
      return point?{point}:null;
    }
    if (range && owned.range!==range) return null;
    if (step==='cancel_filter') {
      // The dropdown floats outside BrowseFilter and must be dismissed first.
      if (range || pickerOpen()) return null;
      if (overlay.blockingMasks.length) return null;
      return button(filterDialog,'btnCancel');
    }
    if (step!=='picker_escape' && overlay.blockingMasks.length) return null;
    if (step==='filter_state' && arg?.expected) {
      const current=await originalEdit(nav);
      return current?.enabled===arg.expected.enabled
        && groupsMatch(current.groups,arg.expected.groups,current.fields)?current:null;
    }
    if (!step.startsWith('picker_')) return originalEdit(nav);

    const editor=rt.native(filterDialog)?.Controller?.FModalWindowContent;
    if (step==='picker_field') {
      const fields=dataRows(editor?.FColumnInfoStore);
      if (!fields) return null;
      const found=fields.filter(record=>record.data.Name===arg);
      if (found.length!==1) return {refusal:'VISUALIZER_FIELD_UNAVAILABLE'};
      const {DataType,DataKind}=found[0].data;
      return DataType===4 && DataKind===2?{}:{refusal:'TABLE_FILTER_OPERATOR_UNSUPPORTED'};
    }
    const grid=component(filterDialog,'BrowseFilter');
    const plugin=editor?.FCellEditing??grid?.editingPlugin;
    const column=id=>grid?.getColumnManager()?.getColumns()
      .find(col=>(col.getItemId?.()??col.itemId)===id);
    const field=()=>plugin?.getActiveEditor?.()?.field;
    if (step==='picker_prepare') {
      const record=dataRows(editor?.FFilterItemsStore)?.[0];
      if (!record || record.data.IsOperatorRecord || !plugin) return null;
      const edit=(id,value)=>{
        const col=column(id);
        if (!col) return false;
        plugin.startEdit(record,col);
        const active=field();
        if (!plugin.editing || plugin.context?.record!==record || plugin.context.column!==col || !active) return false;
        if (id==='colCaseSensitive') {
          const check=active.down?.('checkbox');
          if (!check) return false;
          check.setValue(value);
        } else {
          const combo=active.isXType?.('combobox')?active:active.down?.('combobox');
          const choice=combo?.getStore()?.findRecord(combo.valueField,value,0,false,true,true);
          if (!choice) return false;
          combo.setValue(value);
          combo.fireEvent('select',combo,choice);
        }
        plugin.completeEdit();
        return true;
      };
      const {field:name,operator,case_sensitive}=arg;
      const relation=task.operators[operator].code;
      if (record.data.Name!==name && !edit('colField',name)
        || record.data.RelationType!==relation && !edit('colRelationType',relation)
        || !interval && Boolean(record.data.CaseSensitive)!==case_sensitive && !edit('colCaseSensitive',case_sensitive)) return null;
      const valueColumn=column('colValue');
      if (!valueColumn || record.data.Name!==name || record.data.RelationType!==relation
        || record.data.DataType!==(interval?4:5) || record.data.UseVariables) return null;
      owned.record=record;
      owned.column=valueColumn;
      plugin.startEdit(record,valueColumn);
      return plugin.editing && plugin.context?.record===record && plugin.context.column===valueColumn;
    }

    const active=plugin?.editing && plugin.context?.record===owned.record && plugin.context.column===owned.column
      ?field()?.el?.dom:null;
    if (step==='picker_open_interval') {
      const position=!range && !owned.openingInterval && rt.hitPoint(end(active,'PropTriggerEditor;pickerfield;trg_picker'));
      if (position) owned.openingInterval=true;
      return position;
    }
    const controls=bound=>{
      const root=bound?range:active;
      const suffix=bound?bound+';ValueContainer;cbx':'VariantPropEdit;ValueContainer;cbx';
      const trigger=end(root,suffix+';trg_picker');
      const tid=trigger?.getAttribute('data-tid').slice(0,-';trg_picker'.length);
      return {trigger,tid,combo:tid && rt.native(rt.inside(root,tid))};
    };
    const selected=(combo,{value,display})=>{
      const input=combo?.inputEl?.dom;
      return rt.visible(input) && combo.getValue?.()===value && input.value===display;
    };
    if (step==='picker_confirm_interval') {
      if (!range || pickerOpen()) return null;
      return arg.every(choice=>selected(controls(choice.bound).combo,choice))?button(range,'btnApply'):null;
    }

    const slot=arg?.bound??owned.bound;
    const {trigger,tid,combo}=controls(slot);
    if (step==='picker_open') {
      if (!combo || pickerOpen() || rt.exact(tid+';boundlist').length) return null;
      owned.bound=slot;
      owned.pickerTid=tid+';boundlist';
      return rt.hitPoint(trigger);
    }
    const pickerEl=owned.pickerTid && rt.one(rt.exact(owned.pickerTid),'Table value list');
    const picker=rt.native(pickerEl);
    const bound=picker && combo && tid+';boundlist'===owned.pickerTid
      && combo.getPicker?.()===picker && picker.pickerField===combo;
    if (step==='picker_escape') return pickerEl?(bound?{escape:true}:null):{};
    if (step==='picker_selected') return !pickerEl && selected(combo,arg);
    if (!bound) return null;
    const store=picker.getStore?.();
    const count=store?.getCount?.(), total=store?.getTotalCount?.();
    if (store?.isLoading?.()!==false) return null;
    const option=record=>{
      const el=picker.getNode?.(record);
      return el?.matches('li[role="option"]') && pickerEl.contains(el)?rt.hitPoint(el):null;
    };
    if (count===1 && total===0) {
      if (arg.loaded) return null;
      const record=store.getAt?.(0)??store.getData?.().items?.[0];
      const el=record && picker.getNode?.(record);
      const point=record?.data?.DisplayText==='' && rt.text(el)==='Получить список' && option(record);
      return point?{load:point}:null;
    }
    const list=rt.readCompleteStoreRows(store,{maxItems:10000});
    if (!list.complete || total!==count || count===10000) return null;
    const matches=list.items.filter(record=>record.data?.Value===arg.value);
    if (matches.length!==1) return {refusal:matches.length?'TABLE_FILTER_VALUE_AMBIGUOUS':'TABLE_FILTER_VALUE_UNAVAILABLE'};
    const match=matches[0];
    const el=picker.getNode?.(match);
    if (el?.matches('li[role="option"]') && pickerEl.contains(el) && !rt.hitPoint(el))
      el.scrollIntoView?.({block:'nearest',inline:'nearest'});
    const point=option(match);
    const display=match.data.DisplayText;
    return point && typeof display==='string'?{point,display}:null;
  };
  return tableSurface(rt,state,filter,groupsMatch);
}

export async function runTableFilterPicker(page,task,runtime,poll,evaluate,surface,receipt,groupsMatch) {
  const q=task.parameters;
  const {field,operator,value,case_sensitive,lower,upper}=q;
  const interval=task.operators[operator].arity===2;
  const row=interval?{field,operator,lower,upper}:{field,operator,value,case_sensitive};
  const expected={enabled:true,groups:[[row]]};
  const view=q.view_guid;
  let port, visited=false, dialog=false, applied=false, initial, before;
  let stage='target';
  const inspect=(step,arg)=>evaluate(page,task,runtime,surface,{task,step,arg,port,view});
  const wait=(step,arg,cleanup=false)=>{
    stage=step;
    return poll(page,task.deadline-(cleanup?0:5000),()=>inspect(step,arg),{label:step});
  };
  const mouse=point=>page.mouse.click(point.x,point.y,point.clickCount?{clickCount:point.clickCount}:undefined);
  const click=async(step,arg,cleanup)=>mouse(await wait(step,arg,cleanup));
  const graph=async cleanup=>{
    if (!await inspect('stable_graph')) await click('breadcrumb',null,cleanup);
    await wait('stable_graph',null,cleanup);
  };
  const result=(status,code=null,cleanupComplete=true,output={},reason)=>receipt(task,{
    actionKey:task.actionKey,status,code,effectPossible:applied,cleanupComplete,output,
    message:code?code+' (stage='+stage+')'+(reason?': '+reason:''):null,
  });
  const open=async (cleanup,expectedFilter)=>{
    const point=await wait('open_filter',null,cleanup);
    dialog=true;
    await mouse(point);
    await wait('picker_capture',null,cleanup);
    return wait('filter_state',{saved:true,expected:expectedFilter},cleanup);
  };
  const cancel=async cleanup=>{
    const picker=await wait('picker_escape',null,cleanup);
    if (picker.escape) await page.keyboard.press('Escape');
    if (interval) {
      const nested=await wait('picker_cancel_interval',null,cleanup);
      if (nested.point) {
        await mouse(nested.point);
        await wait('picker_interval_closed',null,cleanup);
      }
    }
    await click('cancel_filter',null,cleanup);
    await wait('grid',null,cleanup);
    dialog=false;
  };
  const choose=async operand=>{
    await click('picker_open',operand);
    let choice=await wait('picker_choice',operand);
    if (choice.load) {
      await mouse(choice.load);
      choice=await wait('picker_choice',{...operand,loaded:true});
    }
    if (choice.refusal) return choice;
    await mouse(choice.point);
    const selected={...operand,display:choice.display};
    await wait('picker_selected',selected);
    return selected;
  };
  const readResult=async enabled=>{
    const snapshot=await inspect('snapshot',{filter:{enabled,groups:[],fields:[]}});
    return snapshot?.data_ready?{table:snapshot.table,paging:snapshot.paging,sort:snapshot.sort}:null;
  };
  const refuse=async (code,reason)=>{
    const failed=stage;
    try {
      if (dialog) {
        await cancel(true);
        if (initial) {
          const observed=await open(true);
          await cancel(true);
          if (initial.enabled!==observed.enabled || !groupsMatch(observed.groups,initial.groups,initial.fields)
            || JSON.stringify(await readResult(initial.enabled))!==JSON.stringify(before))
            throw Error('Original Table filter or result changed');
        }
      }
      if (visited) await graph(true);
      stage=failed;
      const response=result('NOT_APPLIED',code,true,{},reason);
      await inspect('remember',{result:response});
      return response;
    } catch {
      stage=failed;
      return result('AMBIGUOUS',task.uncertain,false);
    }
  };
  if (task.verifyOnly) return inspect('recover');
  try {
    let target=await wait('target');
    if (target.return_to_graph) {
      visited=true;
      await graph();
      target=await wait('target');
    }
    if (target.refusal || target.return_to_graph)
      return await refuse(target.refusal??'VISUALIZER_SCENARIO_REQUIRED');
    ({port}=target);
    if (!target.view) {
      const position=await wait('select_node');
      if (position.hover) await page.mouse.move(position.hover.x,position.hover.y);
      if (position.point) await mouse(position.point);
      const launch=await wait('launch');
      visited=true;
      await mouse(launch);
      const inventory=await wait('inventory');
      if (!inventory.matches.includes(view)) return await refuse('VISUALIZER_CARD_NOT_FOUND');
      await click('card');
    }
    visited=true;
    if (!(await wait('grid')).data_ready) return await refuse('TABLE_DATA_NOT_READY');
    before=await poll(page,task.deadline-5000,async()=>await readResult(false)??await readResult(true),
      {label:'original Table result'});

    initial=await open();
    if (interval) {
      const {refusal}=await wait('picker_field',field);
      if (refusal) return await refuse(refusal);
    } else {
      const meta=initial.fields.find(candidate=>candidate.name===field);
      if (!meta) return await refuse('VISUALIZER_FIELD_UNAVAILABLE');
      if (meta.data_type!==5) return await refuse('TABLE_FILTER_OPERATOR_UNSUPPORTED');
    }
    if (initial.groups.length && !q.replace_existing) return await refuse('TABLE_FILTER_REPLACE_REQUIRED');
    for (let index=initial.rows-1;index>=0;index--) {
      await click('filter_delete',index);
      await wait('filter_rows',index);
    }
    await click('filter_add');
    await wait('filter_rows',1);
    await wait('picker_prepare',row);
    if (interval) {
      await click('picker_open_interval');
      await wait('picker_capture_interval');
      const min=await choose({bound:'edtMinValue',value:lower});
      if (min.refusal) return await refuse(min.refusal);
      const max=await choose({bound:'edtMaxValue',value:upper});
      if (max.refusal) return await refuse(max.refusal);
      await click('picker_confirm_interval',[min,max]);
      await wait('picker_interval_closed');
      await wait('filter_commit',{index:0,row});
    } else {
      const choice=await choose({value});
      if (choice.refusal) return await refuse(choice.refusal);
      await page.keyboard.press('Enter');
    }
    const draft=await wait('filter_state');
    if (!draft.enabled) await click('filter_enable');
    await wait('filter_matches',expected);
    const apply=await wait('apply_filter');
    applied=true;
    await mouse(apply);
    await wait('grid');
    dialog=false;

    const confirmed=await open(false,expected);
    await cancel();
    const sample=await wait('snapshot',{filter:confirmed});
    if (!sample.data_ready) throw Error('Table result is unavailable');
    const {table,paging}=sample;
    const response=result('SUCCEEDED',null,true,{
      document_id:q.document_id,workflow_id:q.workflow_id,node_id:q.node_id,output_port:q.output_port,
      port_guid:port,view_guid:view,condition:confirmed.groups[0][0],page:paging.page,row_count:paging.row_count,
      columns:table.columns.map(col=>col.name),
      rows:table.rows.map(cells=>cells.map(cell=>cell?.slice(0,96)??null)),
      preview_truncated:table.rows.length<paging.row_count || table.columns_truncated
        || table.rows.some(cells=>cells.some(cell=>cell?.length>96)),
      returned_to_scenario:true,
    });
    await graph();
    if (!await inspect('remember',{result:response})) throw Error('Table filter picker receipt could not be recorded');
    return response;
  } catch (error) {
    const failed=stage;
    if (!applied) {
      if (failed.startsWith('picker_')) return refuse('TABLE_FILTER_LIST_UNCONFIRMED');
      // Playwright can prefix the browser error and append its stack. Only fixed diagnostics are public.
      const message=error?.message;
      const candidate=typeof message==='string' && message.startsWith('page.evaluate: ')
        ?message.replace(/^page\.evaluate: (?:Error: )?/,'').split('\n    at ',1)[0]:message;
      const reason=[
        'Table port changed','Table graph changed','Table view changed','Ambiguous Table node','Ambiguous Table output',
        'The original Studio session is unavailable','The active Studio workflow changed','Ambiguous active workflow tab',
        'Timed out waiting for '+failed,
      ].find(allowed=>allowed===candidate);
      return refuse('VISUALIZER_PREFLIGHT',reason);
    }
    try { if (dialog) await cancel(true); } catch {}
    stage=failed;
    return result('AMBIGUOUS',task.uncertain,false);
  }
}
