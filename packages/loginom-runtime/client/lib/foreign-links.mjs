// The graph reader cannot type every link: a PostgreSQL or 1C connection, an execution order. It names the two native
// nodes of each such link, or of none if any is unbound. A node those links do not touch stays editable; an unbound
// link may touch any node, so it still refuses.
export const foreignLinksMiss=(graph,nodeId,ends=['source','target'])=>Array.isArray(graph?.foreign_links)&&(graph.foreign_links.length===0
 ||graph.foreign_link_ends?.length===graph.foreign_links.length
  &&graph.foreign_link_ends.every(link=>ends.every(end=>typeof link?.[end]==='string'&&link[end]!==nodeId)));
// An execution-order link decides when a node runs, not which fields it gets. A caption may contain «|».
export const isOrderLink=tid=>/\|Output_Order\|.*\|Input_Order$/.test(tid);
export const withoutOrderLinks=graph=>{
 const kept=(graph.foreign_links??[]).flatMap((tid,i)=>isOrderLink(tid)?[]:[i]),{foreign_link_ends:ends,...rest}=graph;
 return {...rest,foreign_links:kept.map(i=>graph.foreign_links[i]),...(ends&&kept.length?{foreign_link_ends:kept.map(i=>ends[i])}:{})};
};
