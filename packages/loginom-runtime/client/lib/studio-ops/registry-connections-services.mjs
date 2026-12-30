import {connectionKafkaOp} from './connection-kafka.mjs';
import {connectionKafkaScenarioOp} from './connection-kafka-scenario.mjs';
import {connectionRestWizardOp} from './connection-rest-wizard.mjs';
import {connectionRestScenarioOp} from './connection-rest-scenario.mjs';
import {connectionSoapOp} from './connection-soap.mjs';
import {connectionXsdScenarioOp} from './connection-xsd-scenario.mjs';
import {connectionXsdWizardOp} from './connection-xsd-wizard.mjs';
import {webServicesOp} from './web-services.mjs';
import {webServicesModesOp} from './web-services-modes.mjs';
import {soapRequestOp} from './soap-request.mjs';
import {webMethodSelectionOp} from './web-method-selection.mjs';

export const CONNECTIONS_SERVICES_STUDIO_OPS = Object.freeze([
  connectionKafkaOp,
  connectionKafkaScenarioOp,
  connectionRestWizardOp,
  connectionRestScenarioOp,
  connectionSoapOp,
  connectionXsdScenarioOp,
  connectionXsdWizardOp,
  webServicesOp,
  webServicesModesOp,
  soapRequestOp,
  webMethodSelectionOp,
]);
