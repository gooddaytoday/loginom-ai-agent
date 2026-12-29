import {packageVariableOp, packageVariableUpdateOp, packageVariableDeleteOp} from './package-variable.mjs';
import {packageVariablesListOp} from './variables-package-list.mjs';
import {scenarioVariableReadOp} from './scenario-variable-read.mjs';
import {variablesMappingOp} from './variables-mapping.mjs';
import {variablesScenarioLinkOp} from './variables-scenario-link.mjs';
import {variablesCopyOp} from './variables-copy.mjs';

export const VARIABLES_STUDIO_OPS = Object.freeze([
  packageVariableOp,
  packageVariableUpdateOp,
  packageVariableDeleteOp,
  packageVariablesListOp,
  scenarioVariableReadOp,
  variablesMappingOp,
  variablesScenarioLinkOp,
  variablesCopyOp,
]);
