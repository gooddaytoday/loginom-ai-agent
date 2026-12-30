import {cachingFieldsEditOp, cachingFieldsReadOp} from './caching-fields.mjs';
import {scenarioLinkOp} from './scenario-link.mjs';
import {scenarioLinkRemoveOp} from './scenario-link-remove.mjs';
import {scenarioCloneNodeOp} from './scenario-clone-node.mjs';
import {scenarioRenameOp} from './scenario-rename.mjs';
import {scenarioClipboardOp} from './scenario-clipboard.mjs';
import {scenarioLinkRetargetOp} from './scenario-link-retarget.mjs';
import {scenarioPortsOrderOp} from './scenario-ports-order.mjs';
import {canvasPortsReadOp} from './canvas-ports-read.mjs';
import {derivedInspectOp} from './derived-inspect.mjs';
import {portsInspectOp} from './ports-inspect.mjs';
import {scenarioInsertAutolinkOp} from './scenario-insert-autolink.mjs';
import {scenarioExecutionOp} from './scenario-execution.mjs';
import { scenarioNotesOp } from './scenario-notes.mjs';
import {canvasNodesViewOp} from './canvas-nodes-view.mjs';
import {canvasNodesLayoutOp} from './canvas-nodes-layout.mjs';
import {canvasNodesViewportOp} from './canvas-nodes-viewport.mjs';
import {canvasNodesPaletteOp} from './canvas-nodes-palette.mjs';
import {nodesPaletteOp} from './nodes-palette.mjs';
import {nodesPaletteItemOp} from './nodes-palette-item.mjs';
import {nodesPaletteNavigationOp} from './nodes-palette-navigation.mjs';
import {nodesPaletteSourceOp} from './nodes-palette-source.mjs';
import {canvasNodesLabelOp} from './canvas-nodes-label.mjs';
import {canvasNodesSetupOp} from './canvas-nodes-setup.mjs';
import {canvasNodesLabelEditOp} from './canvas-nodes-label-edit.mjs';
import {canvasNodesCommandsOp} from './canvas-nodes-commands.mjs';
import {canvasNodesClipboardOp} from './canvas-nodes-clipboard.mjs';
import {canvasNodesPortLabelOp} from './canvas-nodes-port-label.mjs';
import {canvasNodesQuickAccessOp} from './canvas-nodes-quick-access.mjs';
import {canvasNodesQuickAccessOrderOp} from './canvas-nodes-quick-access-order.mjs';
import {canvasNodesLinkLabelOp} from './canvas-nodes-link-label.mjs';
import {canvasNodesDeleteOp} from './canvas-nodes-delete.mjs';
import {canvasNodesInspectorOp} from './canvas-nodes-inspector.mjs';
import {propertyInspectorUiOp} from './property-inspector-ui.mjs';

export const SCENARIO_STUDIO_OPS = Object.freeze([
  cachingFieldsEditOp,
  cachingFieldsReadOp,
  scenarioLinkOp,
  scenarioLinkRemoveOp,
  scenarioCloneNodeOp,
  scenarioRenameOp,
  scenarioClipboardOp,
  scenarioLinkRetargetOp,
  scenarioPortsOrderOp,
  canvasPortsReadOp,
  derivedInspectOp,
  portsInspectOp,
  scenarioInsertAutolinkOp,
  scenarioExecutionOp,
  scenarioNotesOp,
  canvasNodesViewOp,
  canvasNodesLayoutOp,
  canvasNodesViewportOp,
  canvasNodesPaletteOp,
  nodesPaletteOp,
  nodesPaletteItemOp,
  nodesPaletteNavigationOp,
  nodesPaletteSourceOp,
  canvasNodesLabelOp,
  canvasNodesSetupOp,
  canvasNodesLabelEditOp,
  canvasNodesCommandsOp,
  canvasNodesClipboardOp,
  canvasNodesPortLabelOp,
  canvasNodesQuickAccessOp,
  canvasNodesQuickAccessOrderOp,
  canvasNodesLinkLabelOp,
  canvasNodesDeleteOp,
  canvasNodesInspectorOp,
  propertyInspectorUiOp,
]);
