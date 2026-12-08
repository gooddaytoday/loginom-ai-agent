import { NODE_RENAME_MODE, NODE_TYPES } from './node-contracts.mjs';

const graphTypes = new Map(Object.values(NODE_TYPES).map(card => [card.icon_class.slice('bg-vendor-icon-'.length), card]));

// A saved engine can identify a graph component without opening the package.
// Boundary nodes and built-in scenario variables have native, fixed identities.
export function checkedNodeActions(engine, boundary) {
  if (boundary) return;
  const stem = engine.replace(/^bg-vendor-icon-/, '').replace(/^TBG(.+?)(?:ComponentEngine|Engine|Component)?$/, '$1').toLowerCase();
  const card = graphTypes.get(stem) ?? (Object.hasOwn(NODE_TYPES, engine) ? NODE_TYPES[engine] : undefined);
  if (card?.graph_handler !== 'node_target_v1' || card.target_modes?.includes('new') === false) return;
  return { type: card.type, modes: [NODE_RENAME_MODE] };
}
