import {NODE_TYPES} from './node-contracts.mjs';

// Dock cannot rename these two, and no kind outside NODE_TYPES: an offer to name such a node would never be finished.
const fixed=['variables.user','control.supernode_output'];
const generic=['Узел','Компонент','Фильтр','node','component','filter','grouping','calculator','sorting','join','union','submodel'];
const plain=caption=>caption.trim().toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ');
const standard=new Set([...Object.values(NODE_TYPES).filter(({type})=>!fixed.includes(type)).map(({title})=>title),...generic].map(plain));

/** Whether a caption only names the kind of the node, with or without a number, so it says nothing about the result. A year is a person's. */
export const isStandardCaption=caption=>!caption.trim()
 ||standard.has(plain(caption).replace(/[ _-]*(?<!\d)(?!(?:19|20)\d\d$)\d+$/,'').replace(/ \((?:импорт|экспорт)\)$/,''))||standard.has(plain(caption));
