export function observeMappingFilter({owner,field,grid,records,point,step,query}) {
  const store = grid?.getStore();
  const input = field?.inputEl?.dom;
  if (!store || !input || !field.el.dom.contains(input)
    || store.isLoading() || store.isBufferedStore || store.getRemoteFilter?.()) return null;

  if (step==='filter_field') {
    if (!input.id || !point(input) || field.getValue()!=='') return null;
    const full = records(grid);
    if (!full || !full.every(({data})=>typeof data.DisplayName==='string' && data.DisplayName.length<=5000)) return null;
    owner.filter = {store,field,full:[...full]};
    return '[id='+JSON.stringify(input.id)+']:visible';
  }
  const filter = owner.filter;
  if (store!==filter?.store || field!==filter.field || field.getValue()!==query) return null;
  if (step==='clear_filter_field') {
    return input.id && point(input)?'[id='+JSON.stringify(input.id)+']:visible':null;
  }
  const data = store.getData();
  const items = data.items;
  const full = data.getSource?.()?.items ?? items;
  if (!Array.isArray(items) || items.length!==store.getCount() || !Array.isArray(full)
    || full.length!==filter.full.length || full.some((row,index)=>row!==filter.full[index])) return null;

  // Verify that the observed store has settled on the requested label filter.
  const folded = query.toLowerCase();
  const expected = full.filter(({data})=>data.DisplayName.toLowerCase().includes(folded));
  if (items.length!==expected.length || items.some((row,index)=>row!==expected[index])) return null;
  return items.map(({data})=>({name:data.Name,display_name:data.DisplayName}));
}
