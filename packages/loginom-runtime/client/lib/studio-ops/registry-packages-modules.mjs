import {moduleScenarioOp} from './module-scenario.mjs';
import {submodelStructureOp} from './submodel-structure.mjs';
import {submodelAccessOp} from './submodel-access.mjs';
import {derivedComponentOp} from './derived-component.mjs';
import {accessManageOp} from './access-manage.mjs';
import {localLocaleCheckOp} from './local-locale-check.mjs';
import {referenceMaskCheckOp} from './reference-mask-check.mjs';
import {packagePropertiesOp} from './package-properties.mjs';

export const PACKAGES_MODULES_STUDIO_OPS = Object.freeze([
  moduleScenarioOp,
  submodelStructureOp,
  submodelAccessOp,
  derivedComponentOp,
  accessManageOp,
  localLocaleCheckOp,
  referenceMaskCheckOp,
  packagePropertiesOp,
]);
