import {adminInspectOp} from './admin-inspect.mjs';
import {mainMenuOp, mainMenuLifecycleOp} from './main-menu.mjs';
import {processesPanelOp} from './processes-panel.mjs';
import {workspaceTabsOp} from './workspace-tabs.mjs';
import {userProfileOp} from './user-profile-menu.mjs';

export const ADMIN_WORKSPACE_STUDIO_OPS = Object.freeze([
  adminInspectOp,
  mainMenuOp, mainMenuLifecycleOp,
  processesPanelOp,
  workspaceTabsOp,
  userProfileOp,
]);
