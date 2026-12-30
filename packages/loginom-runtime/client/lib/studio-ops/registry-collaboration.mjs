import {collaborationShareOp} from './collaboration-share.mjs';
import {collaborationAutosaveOp} from './collaboration-autosave.mjs';
import {collaborationWorkspaceOp} from './collaboration-workspace.mjs';
import {collaborationGraphCheckOp} from './collaboration-graph-check.mjs';
import {packageOpenUrlOp} from './package-open-url.mjs';

export const COLLABORATION_STUDIO_OPS = Object.freeze([
  collaborationShareOp,
  collaborationAutosaveOp,
  collaborationWorkspaceOp,
  collaborationGraphCheckOp,
  packageOpenUrlOp,
]);
