export async function accessManageInStudio(api) {
  const {ui,task,context,entry,active,guard,wait,matching,popup,ready,click,press,navigate,close,canvas,refuse,unavailable,readStoreRows,contextMenu}=api;
  const {pkg,workflow,controller,prep,prepare,prefix}=context;
  const input=task.parameters, action=input.action;
  const normalize=value=>String(value??'').replace(/^\{|\}$/g,'').toLowerCase();
  const appView=()=>controller.FController?.FView?.el?.dom;
  const form=async name=>await wait(()=>{
    const root=matching(prefix+';'+name);
    return root && root===appView() && ready() ? root : null;
  },'ACCESS_LIST_UNAVAILABLE');
  const dialog=async name=>await wait(()=>{
    const root=popup(name);
    return root && ready(root) ? root : null;
  },'ACCESS_DIALOG_UNAVAILABLE');
  const control=(root,name)=>ui.native(matching(name,root));
  const field=(root,name)=>{
    const cmp=control(root,name);
    if (!cmp) refuse('ACCESS_FIELD_UNAVAILABLE');
    return cmp;
  };
  const disabled=cmp=>unavailable(cmp.el.dom,cmp);
  const set=(cmp,value)=>{
    guard();
    if (disabled(cmp) || cmp.readOnly || cmp.inputEl?.dom?.readOnly) refuse('ACCESS_FIELD_READONLY');
    cmp.setValue(value);
    if (cmp.getValue()!==value || cmp.isValid?.()===false) refuse('ACCESS_FIELD_VALUE_UNVERIFIED');
  };
  const choose=(cmp,predicate,{maxItems,valueFor=record=>record.get(cmp.valueField)}={})=>{
    const store=readStoreRows(cmp.getStore?.(),{maxItems});
    const matches=store.items.filter(record=>predicate(record.data));
    if (!store.complete || matches.length!==1 || cmp.readOnly || disabled(cmp)) refuse('ACCESS_CHOICE_UNAVAILABLE');
    guard();
    const value=valueFor(matches[0]);
    if (typeof cmp.select==='function') {
      cmp.select(matches[0]);
      cmp.fireEvent?.('select',cmp,matches[0]);
    }
    else cmp.setValue(value);
    if (cmp.getValue()!==value) refuse('ACCESS_CHOICE_UNVERIFIED');
  };
  const availableButton=(root,name,modal=null)=>{
    const el=matching(name,root);
    return el && !unavailable(el) && ready(modal) ? el : null;
  };
  const opened=async (root,button,name)=>{
    const target=await wait(()=>availableButton(root,button),'ACCESS_CONTROL_UNAVAILABLE');
    click(target);
    return await dialog(name);
  };
  const apply=async (root,button='btnApply')=>{
    const target=await wait(()=>availableButton(root,button,root),'ACCESS_CONTROL_UNAVAILABLE');
    click(target,{modal:root,effect:true});
    await wait(()=>!ui.visible(root) && ready(),'ACCESS_APPLY_UNCONFIRMED');
  };
  const rows=async (root,name='ListView')=>await wait(()=>{
    const cmp=control(root,name);
    const result=readStoreRows(cmp?.getStore?.());
    return result.complete ? {cmp,records:result.items} : null;
  },'ACCESS_STORE_INCOMPLETE');
  const cell=(root,column,suffix)=>matching(column+'_'+suffix,root);
  const rowCell=(table,record,root,column,suffix)=>{
    const row=(table.cmp.getView?.()??table.cmp).getNode?.(record);
    if (row) return cell(row,column,suffix)??ui.one(ui.all('[data-tid]',row)
      .filter(el=>el.getAttribute('data-tid').split(';').at(-1).startsWith(column+'_')));
    const key=column==='colName' ? 'Name' : 'Title';
    if (table.records.filter(item=>item.data[key]===record.data[key]).length===1) return cell(root,column,suffix);
  };
  const selectRow=(table,record,root,column,suffix,modal=null)=>{
    const selection=table.cmp.getSelectionModel?.()??table.cmp.getView?.()?.getSelectionModel?.();
    if (selection?.getSelection?.().length===1 && selection.getSelection()[0]===record) return;
    const target=rowCell(table,record,root,column,suffix);
    if (!target) refuse('ACCESS_ROW_UNAVAILABLE');
    click(target,{modal});
    const selected=selection?.getSelection?.();
    if (selected?.length!==1 || selected[0]!==record) refuse('ACCESS_SELECTION_UNVERIFIED');
  };
  const exactly=(items,code='ACCESS_TARGET_NOT_UNIQUE')=>{
    if (items.length!==1) refuse(code);
    return items[0];
  };
  const message=root=>ui.text(matching('msgbox;cnt;cnt;cmp',root)??matching('msgbox;cnt;cnt',root));
  const visibility=['private',null,'internal','public'];
  const children=node=>node?.FSubNodes?.FItems??[];
  const byType=(node,type)=>exactly(children(node).filter(child=>child.constructor.name===type));
  const rootModule=node=>{
    while (node && node.ParentNode!==pkg) node=node.ParentNode;
    return node;
  };
  const oldModule=rootModule(workflow);

  if (action.startsWith('module_')) {
    await navigate(pkg);
    const root=await form('PackageListForm');
    const read=async()=>{
      const table=await rows(root);
      const nodes=children(pkg).filter(node=>node.ParentNode===pkg && node.FWorkflowNode);
      const moduleRows=table.records.filter(record=>Number.isInteger(record.data?.Visibility));
      if (nodes.length!==moduleRows.length) return null;
      const records=await Promise.all(nodes.map(async node=>{
        const [module_id,guid]=await node.GetNodeName();
        const label=node.DisplayName, unit=await node.FModelUnit;
        const byIdentity=moduleRows.filter(({data:{Data:source}})=>source===node || unit!=null
          && (source===unit || (source!=null && globalThis.bg.ObjectEqualsCached?.(source,unit)===true)));
        const byTitle=moduleRows.filter(record=>record.data.Title===label);
        const row=byIdentity.length===1 ? byIdentity[0] : !byIdentity.length && byTitle.length===1
          && nodes.filter(n=>n.DisplayName===label).length===1 ? byTitle[0] : null;
        const nativeLevel=(await unit?.Visibility)??(await node.Visibility)??(await row?.data.Data?.Visibility);
        const level=visibility[row?.data.Visibility];
        if (!row || !level || !/^Unit[0-9]+$/.test(module_id) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(normalize(guid))) return null;
        return {node,row,nativeLevel,output:{module_id,guid:normalize(guid),label,visibility:level,is_active:node===oldModule,
          available_actions:pkg.ReadOnly===false ? ['module_set_visibility','module_rename','module_delete'] : []}};
      }));
      return records.every(Boolean) && new Set(records.map(item=>item.row)).size===nodes.length ? {table,records} : null;
    };
    const inventory=await wait(read,'ACCESS_MODULES_UNVERIFIED');
    if (action==='module_list') return {modules:inventory.records.map(item=>item.output)};
    const source=task.workflowRef??task.packageTab;
    const replaceWorkflow=(workflowId,targetWorkflow,crumbs)=>{
      for (const receipt of prep.receipts.values()) if (receipt.workflowId===prepare.workflowId) receipt.phase='superseded';
      prep.receipts.set(task.operationId,{...prepare,phase:'verified',workflowId,nodeTargetWorkflowNode:targetWorkflow,
        stepWorkflowNode:targetWorkflow,crumbs});
    };
    const workflowReference=async (targetWorkflow,label,switched)=>{
      entry.returnTo=targetWorkflow;
      await navigate(targetWorkflow);
      await wait(canvas,'ACCESS_SCENARIO_NOT_READY');
      const breadcrumbs=await wait(()=>{
        const path=ui.all('[data-tid]').filter(el=>el.getAttribute('data-tid').startsWith(prefix+';cnrNaviMode;b.s_'))
          .map(el=>({tid:el.getAttribute('data-tid'),label:ui.text(el)}));
        return path.length>=5 && source.navigation_path.slice(0,3).every((crumb,i)=>crumb.tid===path[i].tid && crumb.label===path[i].label)
          && path[3].label===label ? path : null;
      },'ACCESS_BREADCRUMBS_UNVERIFIED');
      const workflow_id=switched ? prep.id+'-'+(prep.sequence=(prep.sequence??0)+1) : task.workflowRef.workflow_id;
      if (switched) {
        replaceWorkflow(workflow_id,targetWorkflow,breadcrumbs);
      } else {
        for (const receipt of prep.receipts.values()) if (receipt.workflowId===workflow_id) receipt.crumbs=breadcrumbs;
      }
      return {...source,workflow_id,navigation_path:breadcrumbs};
    };
    if (action==='module_create') {
      press(root,'btnAdd',{effect:true});
      const added=await wait(async()=>{
        const current=await read();
        const newItems=current?.records.filter(item=>!inventory.records.some(old=>old.output.guid===item.output.guid));
        return current?.records.length===inventory.records.length+1 && newItems?.length===1
          && newItems[0].output.visibility==='public' ? newItems[0] : null;
      },'ACCESS_MODULE_CREATE_UNVERIFIED');
      const {module_id,label,visibility}=added.output;
      return {module_id,label,visibility,
        ...(!workflow?{workflow_ref:await workflowReference(added.node.FWorkflowNode,label,true)}:{})};
    }
    const target=exactly(inventory.records.filter(({output})=>input.module_id
      ? output.module_id===input.module_id || output.guid===normalize(input.module_id) : output.label===input.module_label));
    const previous=target.output;
    selectRow(inventory.table,target.row,root,'title',previous.label);
    if (action==='module_set_visibility') {
      const modal=await opened(root,'btnVisibility','SelectVisibilityForm');
      if (['rdoPrivateEx','rdoPublished','edtName','edtGUID'].some(name=>matching(name,modal)))
        refuse('ACCESS_MODULE_VISIBILITY_UNSUPPORTED');
      const levels={private:'rdoPrivate',internal:'rdoInternal',public:'rdoPublic'};
      if (!Object.values(levels).every(name=>control(modal,name))) refuse('ACCESS_MODULE_VISIBILITY_UNSUPPORTED');
      const radio=field(modal,levels[input.visibility]);
      const wrapper=radio.el?.dom;
      if (unavailable(wrapper,radio)) refuse('ACCESS_CONTROL_UNAVAILABLE');
      const targetEl=radio.inputEl?.dom ?? wrapper.querySelector?.('[data-tid$=";InputEl"],input') ?? wrapper;
      if (radio.getRawValue()!==true) click(targetEl,{modal});
      if (radio.getRawValue()!==true) refuse('ACCESS_MODULE_VISIBILITY_UNVERIFIED');
      await apply(modal);
      const changed=await wait(async()=>{
        const snapshot=await read();
        const current=snapshot?.records.find(item=>item.output.guid===previous.guid);
        const rendered=current && rowCell(snapshot.table,current.row,root,'visibility',previous.label);
        const label=ui.text(rendered) || rendered?.getAttribute('title') || '';
        const observed=label.match(/^(закрыт|внутрен|открыт)/i)?.[1]?.toLowerCase();
        const expected={private:'закрыт',internal:'внутрен',public:'открыт'}[input.visibility];
        return current?.output.visibility===input.visibility && visibility[current.nativeLevel]===input.visibility
          && rendered && (!observed || observed===expected) ? current.output : null;
      },'ACCESS_MODULE_VISIBILITY_UNVERIFIED');
      return {module:changed};
    }
    if (action==='module_rename') {
      const modal=await opened(root,'btnEdit','msgbox');
      if (ui.text(matching('msgbox;p.h;p.t',modal))!=='Редактирование метки модуля')
        refuse('ACCESS_MODULE_DIALOG_UNVERIFIED');
      set(field(modal,'msgbox;cnt;cnt;txt'),input.new_label);
      await apply(modal,'msgbox;tlb;ok');
      const changed=await wait(async()=>{
        const current=(await read())?.records.find(item=>item.output.guid===previous.guid);
        return current?.output.label===input.new_label && current.output.visibility===previous.visibility
          && current.output.module_id===previous.module_id && current.nativeLevel===target.nativeLevel ? current.output : null;
      },'ACCESS_MODULE_RENAME_UNVERIFIED');
      return {module:changed,...(previous.is_active?{workflow_ref:await workflowReference(workflow,changed.label,false)}:{})};
    }
    if (!input.confirm_delete) refuse('ACCESS_CONFIRM_DELETE_REQUIRED');
    const modal=await opened(root,'btnDelete','msgbox');
    const confirmation_text=message(modal);
    if (confirmation_text!==`Вы действительно хотите удалить модуль "${previous.label}"?`)
      refuse('ACCESS_MODULE_DIALOG_UNVERIFIED');
    if (previous.is_active) entry.returnTo=pkg;
    await apply(modal,'msgbox;tlb;yes');
    const remaining=await wait(async()=>{
      const current=(await read())?.records;
      return current?.length===inventory.records.length-1
        && !current.some(item=>item.output.guid===previous.guid) ? current : null;
    },'ACCESS_MODULE_DELETE_UNVERIFIED');
    const next=previous.is_active && remaining[0];
    if (previous.is_active && !next) replaceWorkflow(null,null,source.navigation_path.slice(0,3));
    return {module_id:previous.module_id,deleted:true,confirmation_text,remaining_modules:remaining.length,
      active_scenario_removed:previous.is_active,
      ...(next?{workflow_ref:await workflowReference(next.node.FWorkflowNode,next.output.label,true)}:{})};
  }

  if (action.startsWith('reference_')) {
    await navigate(byType(pkg,'ReferencesTreeNode'));
    const root=await form('ReferencesListForm');
    const read=async()=>{
      const table=await rows(root);
      return {table,records:table.records.map((row,index)=>({row,index,output:{
        name:row.data.Title??ui.text(cell(root,'title',index)),
        hint_path:row.data.HintPath??ui.text(cell(root,'hintpath',index)),
        version_mask:row.data.VersionMask??ui.text(cell(root,'versionmask',index)),
      }}))};
    };
    const before=await read();
    if (action==='reference_list') return {references:before.records.map(item=>item.output)};
    if (action==='reference_add') {
      const modal=await opened(root,'btnAdd','AddPackageLinkForm');
      if (input.package_path) set(field(modal,'edtPath'),input.package_path);
      else {
        const table=await rows(modal,'grdOpenPackages');
        const record=exactly(table.records.filter((row,index)=>ui.text(cell(modal,'colPackage',index))===input.open_package_name));
        selectRow(table,record,modal,'colPackage',table.records.indexOf(record),modal);
        if (ui.text(modal).includes('Пакет не сохранён')) {
          await close(modal);
          refuse('ACCESS_DRAFT_PROVIDER_FORBIDDEN');
        }
      }
      press(modal,'btnApply',{modal,effect:true});
      const prompt=await wait(()=>{
        const error=popup('msgbox');
        return error && ready(error) ? {error} : !ui.visible(modal) ? {} : null;
      },'ACCESS_REFERENCE_ADD_UNCONFIRMED');
      if (prompt.error) {
        const msg=message(prompt.error);
        const code=/цикл|циклич/i.test(msg) ? 'ACCESS_REFERENCE_CYCLE'
          : /уже (?:существует|добавлен)|повтор/i.test(msg) ? 'ACCESS_REFERENCE_DUPLICATE'
          : /не сохран[её]н/i.test(msg) ? 'ACCESS_DRAFT_PROVIDER_FORBIDDEN' : null;
        if (!code) refuse('ACCESS_REFERENCE_ADD_UNCONFIRMED');
        await close(prompt.error,'msgbox;tlb;ok');
        await close(modal);
        if (JSON.stringify((await read()).records.map(item=>item.output))===JSON.stringify(before.records.map(item=>item.output)))
          entry.effect=false;
        refuse(code);
      }
      const result=await wait(async()=>{
        const current=(await read()).records;
        const added=current.filter(item=>!before.records.some(old=>old.output.name===item.output.name
          && old.output.hint_path===item.output.hint_path));
        return current.length===before.records.length+1 && added.length===1 ? added[0].output : null;
      },'ACCESS_REFERENCE_ADD_UNVERIFIED');
      return {reference:result};
    }
    const matches=records=>records.filter(({output})=>input.name!==undefined
      ? output.name===input.name : output.hint_path===input.hint_path);
    const target=exactly(matches(before.records));
    selectRow(before.table,target.row,root,'title',target.index);
    if (action==='reference_set_version') {
      const modal=await opened(root,'btnSetup','PackageLinkForm');
      const version=field(modal,'edtVersion');
      if (version.readOnly || version.inputEl?.dom?.readOnly || disabled(version)) refuse('ACCESS_VERSION_MASK_READONLY');
      set(version,input.version_mask);
      await apply(modal);
      const changed=await wait(async()=>{
        const current=matches((await read()).records);
        return current.length===1 && current[0].output.version_mask===input.version_mask ? current[0].output : null;
      },'ACCESS_VERSION_MASK_UNVERIFIED');
      return {reference:changed};
    }
    if (!input.confirm_delete) refuse('ACCESS_CONFIRM_DELETE_REQUIRED');
    const deleteButton=()=>availableButton(root,'btnDelete');
    const button=await wait(deleteButton,'ACCESS_CONTROL_UNAVAILABLE');
    const selection=before.table.cmp.getSelectionModel?.()??before.table.cmp.getView?.()?.getSelectionModel?.();
    const openConfirmation=targetButton=>{
      const selected=selection?.getSelection?.();
      if (selected?.length!==1 || selected[0]!==target.row) refuse('ACCESS_SELECTION_UNVERIFIED');
      click(targetButton);
    };
    openConfirmation(button);
    const retryAt=Date.now()+800;
    let retried=false;
    const modal=await wait(()=>{
      const prompt=popup('msgbox');
      if (prompt) return ready(prompt) ? prompt : null;
      if (!retried && Date.now()>=retryAt) {
        const retry=deleteButton();
        if (retry) {
          openConfirmation(retry);
          retried=true;
        }
      }
      return null;
    },'ACCESS_DIALOG_UNAVAILABLE');
    const confirmation_text=message(modal);
    if (!/^удалить\s+ссылку\s*\?$/i.test(confirmation_text)
      && (!/удалить/i.test(confirmation_text) || !confirmation_text.includes(target.output.name)))
      refuse('ACCESS_REFERENCE_DIALOG_UNVERIFIED');
    await apply(modal,'msgbox;tlb;yes');
    await wait(async()=>{
      const current=(await read()).records;
      return current.length===before.records.length-1 && matches(current).length===0;
    },'ACCESS_REFERENCE_DELETE_UNVERIFIED');
    return {reference:target.output,deleted:true,confirmation_text};
  }

  if (action==='find_object') {
    const tree=()=>matching('MF;MapTreeForm;tree');
    const navButton=matching('MF;cntMain;tlbMainToolbar;btnNavigator');
    const initiallyOpen=Boolean(tree());
    if (!initiallyOpen) click(navButton);
    let restoreSelection;
    entry.restoreView=async({click,wait})=>{
      await restoreSelection?.();
      if (!initiallyOpen && tree()) {
        click(navButton);
        await wait(()=>!tree(),'ACCESS_NAVIGATOR_UNCONFIRMED');
      }
    };
    const nav=await wait(tree,'ACCESS_NAVIGATOR_UNAVAILABLE');
    const panelCmp=ui.native(matching('MF;MapTreeForm')), treeCmp=ui.native(nav);
    const view=typeof treeCmp?.getView==='function' ? treeCmp.getView() : (panelCmp?.getView?.()??treeCmp);
    const selection=panelCmp?.getSelectionModel?.()??treeCmp?.getSelectionModel?.();
    if (!selection || !view) refuse('ACCESS_NAVIGATOR_UNAVAILABLE');
    const selected=()=>selection.getSelection()[0];
    const original=selection.getSelection().slice();
    const scroll=view.getScrollable?.(), position=scroll?.getPosition();
    const treeRoot=(panelCmp?.getStore?.()??treeCmp?.getStore?.())?.getRoot?.();
    const originallyExpanded=new Set();
    treeRoot?.cascadeBy(record=>{
      if (record.isExpanded?.()) originallyExpanded.add(record);
    });
    restoreSelection=()=>{
      const current=selection.getSelection();
      if (current.length!==original.length || current.some((item,i)=>item!==original[i])) {
        if (original.length) selection.select(original,false,true);
        else selection.deselectAll(true);
      }
      if (treeRoot) {
        for (const record of [...current,...original]) {
          for (let parent=record.parentNode;parent && parent!==treeRoot;parent=parent.parentNode) {
            if (parent.isExpanded?.() && !originallyExpanded.has(parent)) parent.collapse(false);
          }
        }
      }
      if (position) scroll.scrollTo(position.x,position.y);
      const restored=selection.getSelection();
      if (restored.length!==original.length || restored.some((item,i)=>item!==original[i]))
        refuse('ACCESS_NAVIGATOR_UNCONFIRMED');
    };
    const isNavCell=el=>{
      const tid=el?.getAttribute('data-tid');
      return tid?.startsWith('MF;MapTreeForm;colNavigation_')
        && !tid.endsWith(';TreeExpander') && !tid.endsWith(';TreeText');
    };
    const navCells=root=>ui.all('[data-tid]',root).filter(isNavCell);
    if (selected()) (panelCmp??treeCmp)?.ensureVisible?.(selected(),{select:false,focus:false,animate:false});
    const navCell=await wait(()=>{
      const row=selected() && view.getNode?.(selected());
      if (ui.visible(row)) return isNavCell(row)?row:navCells(row)[0];
      return navCells(nav)[0];
    },'ACCESS_FIND_UNAVAILABLE');
    const {control:find,menu}=await contextMenu(navCell,'mn;btnFindNode');
    click(find,{menu});
    const modal=await dialog('FindNodeForm');
    const typeLabels={
      node:/^(?:узел(?:\s+сценария)?|узлы)$/i,
      connection:/^подключени[ея]$/i,
      component:/^(?:производн[а-яё]+\s+)?компонент(?:ы)?$/i,
    };
    const searchLabels={
      label:/^по\s+метке$/i,
      name:/^по\s+имени$/i,
      guid:/^(?:по\s+)?(?:guid|идентификатору)(?=$|\s|\()/i,
    };
    const comboMatch=(cmp,pattern)=>data=>pattern.test(String(data[cmp.displayField]??''));
    const type=field(modal,'cbxNodeType');
    choose(type,comboMatch(type,typeLabels[input.object_type]));
    const criteria=field(modal,'cbxSearchBy');
    const effective_search_by=input.object_type!=='node' && input.search_by==='name' ? 'label' : input.search_by;
    const expected=searchLabels[effective_search_by];
    if (!expected.test(criteria.getRawValue?.()??'')) choose(criteria,comboMatch(criteria,expected));
    if (!expected.test(criteria.getRawValue?.()??'')) refuse('ACCESS_FIND_CRITERION_UNVERIFIED');
    const editors={label:'edtLabel',name:'edtName',guid:'edtGUID'};
    const fromSelection=control(modal,'chkFindFromSelection');
    if (fromSelection?.getValue()===true) set(fromSelection,false);
    const editor=await wait(()=>{
      const cmp=control(modal,editors[effective_search_by]);
      return cmp && !disabled(cmp) && ready(modal) ? cmp : null;
    },'ACCESS_FIELD_UNAVAILABLE');
    set(editor,input.query);
    const toasts=()=>ui.all('.bg-notify-msg,[data-tid="toast"]');
    const previousToasts=new Map(toasts().map(el=>[el,ui.text(el)]));
    const notFound=/ничего\s+не\s+найдено/i;
    selection.deselectAll?.(true);
    const stale=selected();
    const applyButton=await wait(()=>availableButton(modal,'btnApply',modal),'ACCESS_CONTROL_UNAVAILABLE');
    click(applyButton,{modal});
    const completion=await wait(async()=>{
      const msgbox=popup('msgbox');
      if (msgbox && notFound.test(message(msgbox)||ui.text(msgbox))) return {found:false,msgbox};
      if (toasts().some(el=>previousToasts.get(el)!==ui.text(el) && notFound.test(ui.text(el)))) return {found:false};
      if (msgbox) return null;
      const result=selected();
      if (!result || result===stale) return null;
      const row=view.getNode?.(result);
      const object=result.data?.node??result.data;
      const displayName=await object?.DisplayName;
      const cells=row ? (isNavCell(row)?[row]:navCells(row)) : navCells(nav).filter(el=>ui.text(el)===displayName);
      const cell=ui.one(cells,'Navigator result');
      const tid=cell?.getAttribute('data-tid')??row?.getAttribute('data-tid');
      if (!tid) return null;
      const label=displayName??ui.text(cell??row);
      let native=label;
      if (effective_search_by==='guid') {
        native=(await (await object?.Vendor)?.VendorGuid)??(await (await object?.ModelNode)?.GlobalNodeID)
          ??(await object?.FModelNode?.GlobalNodeID)??(await object?.Guid)??object?.FGuid;
      } else if (effective_search_by==='name') {
        native=(await object?.Name)??(await (await object?.ModelNode)?.Name)
          ??(await object?.FModelNode?.Name)??(await object?.GetNodeName?.())?.[0];
      }
      const equal=effective_search_by==='guid' ? normalize(native)===normalize(input.query) : native===input.query;
      if (!equal) return null;
      const classes=[
        object?.constructor?.name,
        object?.ParentNode?.constructor?.name,
        result.parentNode?.data?.node?.constructor?.name,
      ];
      const component=classes.some(name=>/Vendor/i.test(name));
      const connection=classes.some(name=>/Connection/i.test(name));
      let resultType;
      if (component!==connection) {
        resultType=component?'component':'connection';
      } else if (!component && classes.some(name=>/Workflow/i.test(name) || (/Node/i.test(name) && !/TreeNode/i.test(name)))) {
        resultType='node';
      }
      if (!resultType) {
        const sectionTypes={'Сценарий':'node','Компоненты':'component','Подключения':'connection'};
        const parents=tid.replace(/^MF;MapTreeForm;colNavigation_/,'').split('>').slice(0,-1);
        const section=parents.reverse().find(label=>Object.hasOwn(sectionTypes,label));
        resultType=sectionTypes[section]??'node';
      }
      if (resultType!==input.object_type) return null;
      return {found:true,navigation_tid:tid,label:ui.text(cell??row)};
    },'ACCESS_FIND_UNCONFIRMED');
    const {msgbox,...result}=completion;
    if (msgbox) await close(msgbox,'msgbox;tlb;ok');
    await close(modal);
    return {object_type:input.object_type,effective_search_by,...result};
  }

  await navigate(pkg.ParentNode);
  const root=await form('PackagesListForm');
  const selectPackage=async()=>{
    const packages=await rows(root,'grdPackagesList');
    const ownedRows=packages.records.filter(row=>row.data.PackageNode===pkg || row.data.Data===pkg);
    const record=exactly(ownedRows.length ? ownedRows : packages.records.filter(row=>row.data.Name===pkg.DisplayName));
    selectRow(packages,record,root,'colName',record.data.Name);
  };
  await selectPackage();
  const readProperties=modal=>{
    const version=field(modal,'edtVersion'), locale=field(modal,'cbxLocale'), storage=field(modal,'chbUseBasePackageFileStorage');
    return {version:String(version.getValue()??''),locale:locale.getValue()==null?null:String(locale.getValue()),
      use_base_package_file_storage:storage.getValue()===true,
      disabled:{version:disabled(version),locale:disabled(locale),use_base_package_file_storage:disabled(storage)}};
  };
  const modal=await opened(root,'btnEdit','PackageForm');
  if (action==='package_properties_read') return readProperties(modal);
  if (input.locale!==undefined) {
    const cmp=field(modal,'cbxLocale');
    choose(cmp,data=>[data.Name,data.DisplayText,data.text,data[cmp.valueField],data[cmp.displayField]].includes(input.locale),
      {maxItems:1000,valueFor:record=>record.data.Name??record.get(cmp.valueField)});
  }
  if (input.use_base_package_file_storage!==undefined)
    set(field(modal,'chbUseBasePackageFileStorage'),input.use_base_package_file_storage);
  const expected=readProperties(modal);
  await apply(modal);
  await selectPackage();
  const persisted=readProperties(await opened(root,'btnEdit','PackageForm'));
  if (JSON.stringify(persisted)!==JSON.stringify(expected)) refuse('ACCESS_PACKAGE_PROPERTIES_UNVERIFIED');
  return persisted;
}
