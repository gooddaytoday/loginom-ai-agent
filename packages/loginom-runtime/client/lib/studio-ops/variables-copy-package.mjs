export function packageCopyInventory({opening, pkg, active, model, app, root, proxyClass}) {
  if (!opening?.packagePage || active?.ParentNode!==pkg || !(model instanceof app.PackageVariablesForm)
    || model.FRestricted!==false || model.FView?.el?.dom!==root) return null;
  const grid = model.Items?.grdPackageVariables;
  const element = grid?.el?.dom;
  const store = grid?.getStore();
  if (!element || !root.contains(element) || store!==model.FVariablesStore
    || store?.isLoaded()!==true || store.isLoading()) return null;
  if (!(store.getProxy() instanceof proxyClass) || store.getProxy().enablePaging!==false
    || store.getRemoteFilter()!==false) throw Error('Complete package variable store required');
  if (opening.packageForm && (opening.packageForm!==model || opening.packageStore!==store || opening.packageRoot!==root))
    throw Error('Package variable page owner changed');
  Object.assign(opening,{packageForm:model,packageStore:store,packageRoot:root});

  const data = store.getData();
  const items = data.items;
  const source = data.getSource();
  const full = (source ?? data).items;
  if (!Array.isArray(items) || !Array.isArray(full) || full.length>128 || items.length!==store.getCount()
    || !items.every(record=>full.includes(record)) || new Set(items).size!==items.length)
    throw Error('Incomplete package variable inventory');

  const filtered = store.isFiltered();
  const filters = filtered ? store.getFilters().items : [];
  if (typeof filtered!=='boolean' || !Array.isArray(filters) || filters.some(filter=>typeof filter.getDisabled?.()!=='boolean'))
    throw Error('Package variable filter unavailable');
  const enabled = filters.filter(filter=>!filter.getDisabled());
  if (enabled.length) {
    if (opening.side!=='source' || enabled.length!==1 || !source)
      throw Error('Only a copy source may have a package variable search');
    const searches = [...root.querySelectorAll('[data-tid$="PackageVariablesForm;edtFilter"]')];
    const query = searches.length===1 && globalThis.Ext.getCmp(searches[0].id)?.getValue?.();
    if (typeof query!=='string' || !query) throw Error('Package variable search unavailable');
    const matches = full.filter(row=>row.data.DisplayName.toLowerCase().includes(query.toLowerCase()));
    if (matches.length!==items.length || !matches.every(row=>items.includes(row)))
      throw Error('Package variable search differs from the visible rows');
  } else if (items.length!==full.length) throw Error('Incomplete package variable inventory');
  return {grid,element,store,items,full};
}

export function matchVariableClipboard(text, rows, typeNames, packageTransfer) {
  const newline = text.indexOf('\n');
  if (newline<0) return null;
  const header = text.slice(0,newline);
  const columns = header.split('\t');
  const columnOrder = ['Label','Name','DataType','Value','Description','Hidden','Readonly'];
  if (!['Name','DataType','Value'].every(name=>columns.includes(name))
    || columns.some((column,index)=>!columnOrder.includes(column)
      || index && columnOrder.indexOf(columns[index-1])>=columnOrder.indexOf(column))
    || !packageTransfer && header!=='Name\tDataType\tValue') return null;
  const encoded = new Map();
  for (const row of rows) {
    const properties = Object.fromEntries(row.metadata);
    const fields = {
      Label:properties.DisplayName ?? row.name,
      Name:row.name,DataType:typeNames[row.type],Value:row.encoded,
      Description:properties.Description || '',
      Hidden:String(properties.Hidden ?? false),Readonly:String(properties.Readonly ?? false),
    };
    if (packageTransfer && (fields.Label!==row.name && !columns.includes('Label')
      || fields.Description && !columns.includes('Description')
      || properties.Hidden && !columns.includes('Hidden') || properties.Readonly && !columns.includes('Readonly'))) return null;
    const variants = field=>{
      if (field==='Label' || field==='Description') {
        const value = fields[field];
        const quoted = '"'+value.replaceAll('"','""')+'"';
        return /[\t\r\n]/.test(value) ? [quoted] : [value,quoted];
      }
      if (field==='Value' && row.type===2 && fields.Value?.length===19)
        return [fields.Value,fields.Value+'.000'];
      if (packageTransfer && field==='Value' && typeof row.rawText==='string' && !/[\t\r\n]/.test(row.rawText)) {
        return [...new Set([fields[field],'"'+row.rawText+'"'])];
      }
      return [fields[field]];
    };
    if (columns.some(field=>fields[field]===undefined)) return null;
    let linesForRow = [''];
    for (const [index,column] of columns.entries())
      linesForRow = linesForRow.flatMap(line=>variants(column).map(value=>line+(index?'\t':'')+value));
    for (const line of linesForRow) {
      if (encoded.has(line) && encoded.get(line)!==row.name.toUpperCase()) return null;
      encoded.set(line,row.name.toUpperCase());
    }
  }
  const order = [];
  let offset = newline+1;
  while (offset<text.length && order.length<rows.length) {
    const matches = [...encoded].filter(([line])=>text.startsWith(line,offset)
      && (text[offset+line.length]==='\n' || offset+line.length===text.length));
    if (matches.length!==1) return null;
    const [[line,name]] = matches;
    order.push(name);
    offset+=line.length;
    if (offset<text.length) {
      offset++;
      if (offset===text.length) return null;
    }
  }
  return offset===text.length && order.length===rows.length && new Set(order).size===rows.length ? order : null;
}
