import {visualizerRegressionReportOp} from './visualizer-regression-report.mjs';
import {visualizerRegressionOp} from './visualizer-regression.mjs';
import {visualizerRocOp} from './visualizer-roc.mjs';
import {visualizerChartCubeOp} from './visualizer-chart-cube.mjs';
import {visualizerChartManageOp} from './visualizer-chart-manage.mjs';
import {visualizerChartOp} from './visualizer-chart.mjs';
import {visualizerStatisticsSelectionOp} from './visualizer-statistics-selection.mjs';
import {visualizerStatisticsOp} from './visualizer-statistics.mjs';
import {visualizerMlManageOp} from './visualizer-ml-manage.mjs';
import {visualizerCoarseClassesOp} from './visualizer-coarse-classes.mjs';
import {visualizerClusterProfilesOp} from './visualizer-cluster-profiles.mjs';
import {visualizerDuplicatesOp} from './visualizer-duplicates.mjs';

export const VISUALIZERS_CHARTS_ML_STUDIO_OPS = Object.freeze([
  visualizerRegressionReportOp,
  visualizerRegressionOp,
  visualizerRocOp,
  visualizerChartCubeOp,
  visualizerChartManageOp,
  visualizerChartOp,
  visualizerStatisticsOp,
  visualizerStatisticsSelectionOp,
  visualizerMlManageOp,
  visualizerCoarseClassesOp,
  visualizerClusterProfilesOp,
  visualizerDuplicatesOp,
]);
