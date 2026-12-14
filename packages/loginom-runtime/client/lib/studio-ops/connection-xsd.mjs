import {requireStorageDestination} from '../storage-policy.mjs';

export function validateXsdPath(path,binding,workspace) {
  if (!binding || binding.session_id!==workspace.sessionId || binding.origin!==workspace.origin
    || binding.loginom_build!==workspace.build || binding.loginom_account!==workspace.account
    || binding.document_id!==workspace.documentId) throw Error('A matching prepared inputs directory is required');
  requireStorageDestination(path,binding.directories,'inputs');
  if (!/\.xsd$/i.test(path) || /["'<>:;|*]/u.test(path)) throw Error('Use exactly one XSD file in the prepared inputs directory');
}

export async function configureXsd({parameters,wait,withDialog,stage,page,remaining}) {
  const deadline=Date.now()+remaining()-5_000;
  stage('xsd_picker_open');
  await withDialog('picker',async({read,confirm,verify})=>{
    stage('xsd_picker_input');
    const selector=await wait(()=>read('fileField'),deadline);
    const input=page.locator(selector);
    await input.click({trial:true,timeout:remaining(deadline)});
    if (await read('fileField')!==selector) throw Error('file field changed');
    stage('xsd_picker_fill');
    await input.fill(parameters.xsd_path,{timeout:remaining(deadline)});
    stage('xsd_picker_binding');
    await wait(async()=>await read('fileValue')===selector,deadline);
    stage('xsd_picker_confirm');
    await confirm('openFile');
    stage('xsd_picker_readback');
    await wait(verify);
  },{deadline});
}

export async function xsdSurface({phase,args,parameters,field,committed,native,selector,visible,
  exact,all,wizard,windows,opening,session,requireOwnership,build,packagePath}) {
  if (phase==='providerPreflight') {
    const read=globalThis.bg?.TBGFileOpenMode?.fomRead;
    const denyWrite=globalThis.bg?.TBGShareFileMode?.sfmShareDenyWrite;
    if (!Number.isInteger(read) || !Number.isInteger(denyWrite) || typeof globalThis.ReleaseObject!=='function') return null;
    const lease={stream:null,info:null,verified:false};
    try {
      const storage=await session.get_FileStorage();
      requireOwnership();
      lease.stream=await storage.OpenFile(parameters.xsd_path,read,denyWrite);
      if (!lease.stream) return null;
      requireOwnership();
      lease.info=await storage.GetFileInfo(parameters.xsd_path);
      const size=await lease.info?.Size;
      if (!Number.isSafeInteger(size) || size<1 || size>16_384) return lease;
      const bytes=new Uint8Array(size);
      requireOwnership();
      await lease.stream.ReadBuffer(bytes);
      requireOwnership();
      const xml=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      // Disallow DTDs, processing instructions and alternate encodings before parsing.
      const body=xml.replace(/^<\?xml\s+version\s*=\s*(['"])1\.0\1(?:\s+encoding\s*=\s*(['"])UTF-8\2)?(?:\s+standalone\s*=\s*(['"])(?:yes|no)\3)?\s*\?>/i,'');
      if (/<!(?!--)|<\?|\0/u.test(body)) return lease;
      const doc=new DOMParser().parseFromString(body,'application/xml');
      const xsd='http://www.w3.org/2001/XMLSchema';
      const tags=new Set(['schema','element','attribute','simpleType','complexType','sequence','all','choice','restriction',
        'extension','complexContent','simpleContent','enumeration','pattern','minLength','maxLength','length',
        'minInclusive','maxInclusive','minExclusive','maxExclusive','totalDigits','fractionDigits','whiteSpace','list','union']);
      lease.verified=doc.documentElement?.localName==='schema' && [...doc.getElementsByTagName('*')].every(element=>{
        if (element.namespaceURI!==xsd) return false;
        const {localName}=element;
        const attributes=[...element.attributes].filter(attribute=>attribute.namespaceURI!=='http://www.w3.org/2000/xmlns/');
        if (localName==='annotation') return [...element.children].every(child=>child.localName==='documentation')
          && attributes.every(attribute=>attribute.namespaceURI===null && attribute.localName==='id');
        if (localName==='documentation') return element.parentElement?.localName==='annotation'
          && attributes.every(attribute=>attribute.namespaceURI==='http://www.w3.org/XML/1998/namespace' && attribute.localName==='lang')
          && [...element.childNodes].every(node=>node.nodeType===Node.TEXT_NODE);
        return tags.has(localName) && attributes.every(attribute=>attribute.namespaceURI===null
          && !['schemaLocation','source'].includes(attribute.localName));
      });
    } catch { /* The lease still owns any objects already opened. */ }
    return lease;
  }

  if (phase==='providerDialog') {
    const [window]=windows;
    if (windows.length!==1 || !opening) return null;
    if (args.kind==='picker') {
      const picker=exact('OpenDialogForm'), component=native(picker);
      const manager=globalThis.Ext?.WindowManager;
      if (!picker || window!==picker || component?.el?.dom!==picker || component.$className!=='bg.filedialog.view.OpenDialogForm'
        || component.modal!==true || component.zIndexManager!==manager || manager?.getActive?.()!==component) return null;
      const ownedControl=name=>{
        const element=exact('OpenDialogForm;'+name), control=native(element);
        return visible(element) && picker.contains(element) && control?.el?.dom===element ? control:null;
      };
      const control=ownedControl('edtFileName'), field=control?.el.dom, input=control?.inputEl?.dom;
      const open=ownedControl('btnOpen'), cancel=ownedControl('btnCancel');
      const inputs=field?.querySelectorAll('input');
      if (!open || !cancel || cancel.el.dom.textContent.trim()!=='Отмена' || control?.disabled!==false
        || inputs?.length!==1 || inputs[0]!==input || input?.type!=='text' || !selector(input)
        || input.disabled || input.readOnly) return null;
      const controls=[manager,picker,component,field,control,input,open,open.el.dom,cancel,cancel.el.dom];
      if (opening.pickerControls?.some((control,index)=>control!==controls[index])) return null;
      if (args.control==='cancel') return opening.pickerControls && cancel.disabled===false ? selector(cancel.el.dom):null;
      opening.pickerControls=controls;
      opening.picker=picker;
      opening.pickerComponent=component;
      opening.pickerManager=manager;
      if (args.control==='fileField') return selector(input);
      if (input.value!==parameters.xsd_path || control.getValue?.()!==parameters.xsd_path) return null;
      if (args.control==='fileValue') return selector(input);
      return args.control==='openFile' && open.disabled===false ? selector(open.el.dom):null;
    }
    const box=globalThis.Ext?.Msg, message=box?.msg?.el?.dom, ok=box?.msgButtons?.ok, button=ok?.el?.dom;
    return args.kind==='test' && box?.el?.dom===window && native(window)===box && box.cfg && box.cfg!==opening.prior
      && box.cfg.title==='Loginom '+build && window.contains(message)
      && message.textContent.trim()==='Тестирование соединения прошло успешно' && window.contains(button)
      && native(button)===ok && ok.disabled===false && /^msgbox(?:-\d+)?;tlb;ok$/.test(button.getAttribute('data-tid'))
      && button.textContent.trim()==='OK' ? selector(button):null;
  }

  const grids=all('[data-tid$=";tbl"]').filter(grid=>wizard.contains(grid) && visible(grid)).flatMap(grid=>{
    const control=native(grid);
    const owner=control?.ownerGrid??control;
    const columns=owner?.getColumnManager?.()?.getColumns?.()??[];
    return columns.filter(column=>column.text==='Имя файла' && typeof column.dataIndex==='string')
      .map(column=>({store:owner.getStore?.(),key:column.dataIndex}));
  });
  if (grids.length!==1) return null;
  const {store,key}=grids[0];
  const source=store && globalThis.bg.ext.GetStoreSource?.(store), rows=source?.getRange?.();
  if (!Array.isArray(rows) || rows.length!==source.getCount?.() || source.isBufferedStore
    || source.getTotalCount?.()>rows.length || store.isLoading?.() || source.isLoading?.()) return null;
  if (phase==='providerButton') {
    const control=field('btnAdd'), button=native(control);
    return args.kind==='picker' && rows.length===0 && button?.el?.dom===control && button.disabled===false ? selector(control):null;
  }
  const fileName=rows.length===1?rows[0].data?.[key]:null;
  if (typeof fileName!=='string' || !fileName) return null;
  const rowPath=fileName.replaceAll('\\','/');
  if (rowPath.endsWith('/') || (!rowPath.startsWith('/') && !packagePath)) return null;
  const absolutePath=rowPath.startsWith('/')?rowPath:packagePath.slice(0,packagePath.lastIndexOf('/')+1)+rowPath;
  const parts=[];
  for (const part of absolutePath.split('/')) {
    if (part==='..') parts.pop();
    else if (part && part!=='.') parts.push(part);
  }
  const exactPath='/'+parts.join('/')===parameters.xsd_path;
  return exactPath && (!(args.configured || phase==='providerApply') || committed(field('fldLabel'),parameters.label))
    ? {xsd_path_verified:true}:null;
}
