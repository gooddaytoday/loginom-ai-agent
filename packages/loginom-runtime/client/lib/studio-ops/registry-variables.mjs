import {packageVariableOp, packageVariableUpdateOp, packageVariableDeleteOp} from './package-variable.mjs';
import {packageVariablesListOp} from './variables-package-list.mjs';
import {packageVariableOrderOp} from './variables-package-order.mjs';
import {scenarioVariableReadOp} from './scenario-variable-read.mjs';
import {variablesMappingOp} from './variables-mapping.mjs';
import {variablesScenarioLinkOp} from './variables-scenario-link.mjs';
import {variablesCopyOp} from './variables-copy.mjs';
import {variablesOutputFormOp} from './variables-output-form.mjs';

export const VARIABLES_STUDIO_OPS = Object.freeze([
  packageVariableOp,
  packageVariableUpdateOp,
  packageVariableDeleteOp,
  packageVariablesListOp,
  packageVariableOrderOp,
  scenarioVariableReadOp,
  variablesMappingOp,
  variablesScenarioLinkOp,
  variablesCopyOp,
  variablesOutputFormOp,
]);
