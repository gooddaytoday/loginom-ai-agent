import {schedulerJobsOp} from './scheduler-jobs.mjs';
import {schedulerSessionsOp, schedulerRunOp} from './scheduler-sessions.mjs';
import {schedulerTriggersOp} from './scheduler-triggers.mjs';

export const SCHEDULER_STUDIO_OPS = Object.freeze([
  schedulerJobsOp,
  schedulerSessionsOp,
  schedulerRunOp,
  schedulerTriggersOp,
]);
