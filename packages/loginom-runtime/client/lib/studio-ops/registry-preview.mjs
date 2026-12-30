import {interactiveModeInspectOp} from './interactive-mode-inspect.mjs';
import {scenarioPreviewOp} from './scenario-preview.mjs';
import {previewPanelOp} from './preview-panel.mjs';
import {previewTableOp, previewStructuredOp} from './preview-table.mjs';
import {previewFormSelectionOp} from './preview-form-selection.mjs';

export const PREVIEW_STUDIO_OPS = Object.freeze([
  interactiveModeInspectOp,
  scenarioPreviewOp,
  previewPanelOp,
  previewTableOp,
  previewStructuredOp,
  previewFormSelectionOp,
]);
