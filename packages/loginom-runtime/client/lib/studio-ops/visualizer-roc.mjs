import {modelVisualizerOp} from './visualizer-ml-models-common.mjs';
import {rocSurface} from './visualizer-roc-browser.mjs';
import {studioObjectSchema} from './shared-browser.mjs';

const bool = {type: 'boolean'};
const charts = ['roc', 'pr', 'base_metrics', 'accuracy', 'balance', 'recognized_events', 'lift', 'response', 'gain'];
const cutoffs = {
  0: 'node_settings', 1: 'manual', 2: 'balance', 3: 'max_tpr_tnr',
  5: 'equilibrium', 6: 'max_accuracy', 7: 'max_f1', 8: 'max_mcc',
};

export const visualizerRocOp = modelVisualizerOp({
  key: 'visualizer.binary_classification',
  description: 'Read or configure Quality of Binary Classification (ROCView) on Logistic Regression Component in prepared Studio. Read curves, evaluations, confusion matrix and recognition. Configure chart, datasets, ranges, cutoff, prior correction, panels, units and legend. See references/studio/visualizer-binary-classification.md.',
  providers: {
    'bg-vendor-icon-logregression': {
      base: 'ROCView', vendor: 'ROCViewVendor', icon: 'bg-vendor-icon-rocview', charts, cutoffs,
    },
  },
  fields: {
    show_settings: bool,
    show_ratings: bool,
    chart_type: {oneOf: [
      {type: 'integer', minimum: 0, maximum: charts.length - 1, description: 'Chart code 0..8.'},
      {type: 'string', enum: charts},
    ]},
    train: bool,
    test: bool,
    cumulative: bool,
    bins: {type: 'integer', minimum: 10, maximum: 50, description: 'Number of bins: 10, 20, or 50.'},
    cutoff_type: {oneOf: [
      {type: 'integer', minimum: 0, maximum: 8, description: 'Cutoff code: 0, 1, 2, 3, 5, 6, 7, or 8 (4 is unused).'},
      {type: 'string', enum: Object.values(cutoffs)},
    ]},
    manual_cutoff: {type: 'number', minimum: 0, maximum: 1},
    probability_correction: bool,
    confusion_units: {enum: ['count', 'percent']},
    recognition_units: {enum: ['fraction', 'percent']},
    legend: studioObjectSchema({series_index: {type: 'integer', minimum: 0, maximum: 23}, visible: bool}),
  },
  validate(q) {
    if (q.bins !== undefined && ![10, 20, 50].includes(q.bins)) throw Error('bins must be 10, 20, or 50.');
    if (typeof q.cutoff_type === 'number' && !Object.hasOwn(cutoffs, q.cutoff_type))
      throw Error('cutoff_type enum code must be 0, 1, 2, 3, 5, 6, 7, or 8.');
    if (q.manual_cutoff !== undefined && q.cutoff_type !== undefined && !['manual', 1].includes(q.cutoff_type))
      throw Error('manual_cutoff requires the manual cutoff rule.');
    if (q.cumulative && q.bins !== undefined) throw Error('bins requires cumulative mode to be off.');
  },
  surface: rocSurface,
});
