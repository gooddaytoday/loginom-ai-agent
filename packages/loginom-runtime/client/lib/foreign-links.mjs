// The graph reader cannot type every link: a PostgreSQL or 1C connection, an execution order. It names the two native
// nodes of each such link, or of none if any is unbound. A node those links do not touch stays editable; an unbound
// link may touch any node, so it still refuses.
export const foreignLinksMiss=(graph,nodeId,ends=['source','target'])=>Array.isArray(graph?.foreign_links)&&(graph.foreign_links.length===0
 ||graph.foreign_link_ends?.length===graph.foreign_links.length
  &&graph.foreign_link_ends.every(link=>ends.every(end=>typeof link?.[end]==='string'&&link[end]!==nodeId)));
