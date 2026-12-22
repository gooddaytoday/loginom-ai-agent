import {modelVisualizerOp} from './visualizer-ml-models-common.mjs';
import {regressionSurface} from './visualizer-regression-browser.mjs';
import {studioObjectSchema} from './shared-browser.mjs';

const bool = {type: 'boolean'};
const index = {type: 'integer', minimum: 0};
const criteria = {
  linear: ['f_pvalue', 'r2', 'adj_r2', 'aic', 'aicc', 'bic', 'hqc'],
  logistic: ['deviance', 'aic', 'aicc', 'bic', 'hqc'],
};
const sortColumns = [
  'colRepNode', 'colRepAttribute', 'colRepCoefficient', 'colRepStdErr', 'colRepWaldStat',
  'colRepPValue', 'colRepOddsRatio', 'colRepOddsLowerBound', 'colRepOddsUpperBound',
];

export const visualizerRegressionOp = modelVisualizerOp({
  key: 'visualizer.regression',
  description: 'Read or configure a Linear or Logistic Regression Report on Component in the prepared Studio scenario. Read model steps, metrics, events and paged coefficients. Settings cover panel visibility, layout, zero values, criterion, model index and sort. See references/studio/visualizer-regression.md.',
  providers: {
    'bg-vendor-icon-linregression': {
      base: 'LinRegressReportView', vendor: 'LinRegressReportViewVendor',
      icon: 'bg-vendor-icon-linregressreportview', kind: 'linear', criteria: criteria.linear,
    },
    'bg-vendor-icon-logregression': {
      base: 'LogRegressReportView', vendor: 'LogRegressReportViewVendor',
      icon: 'bg-vendor-icon-logregressreportview', kind: 'logistic', criteria: criteria.logistic,
    },
  },
  fields: {
    criterion: {oneOf: [{...index, maximum: 6}, {enum: [...new Set(Object.values(criteria).flat())]}]},
    model_index: index,
    layout: {enum: ['table', 'tree']},
    show_zero_values: bool,
    show_model_info: bool,
    show_model_steps: bool,
    sort: studioObjectSchema({column: {enum: sortColumns}, direction: {enum: ['asc', 'desc']}}),
  },
  options: {row_offset: {...index, default: 0}, max_rows: {type: 'integer', minimum: 1, maximum: 100, default: 32}},
  panelButtons: {show_model_info: 'btnShowModelInfo', show_model_steps: 'btnShowModelSteps'},
  surface: regressionSurface,
});
