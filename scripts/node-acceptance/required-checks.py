#!/usr/bin/env python3
"""List path-based acceptance obligations; verify report text without running checks.

verify outcomes: exit 0 | FAIL; журнал: path:N | NOT_RUN; причина: text | CI; <actions run URL>
| COVERED; LAB-N | APPROVED; решение id (ID without command only); prints a per-outcome summary.
"""
import argparse
from fnmatch import fnmatchcase
import json
from pathlib import Path
import re
import subprocess
import sys

C = 'packages/loginom-runtime/client/lib/'
CONTRACTS = (C + 'node-contracts.*', C + 'effect-contracts.mjs',
             C + 'node-read-contract.mjs', C + 'node-result-schema.mjs')
# Shared path rules: glob(s), stable check IDs, suggested run-check cases.
RULES = (
    ((C + 'loop-*.mjs', 'docs/node-development/nodes/control-loop/acceptance/**',
      'packages/product/skills/loginom-automation/references/nodes/control.loop.md'),
     ('live-ui',), ('loop-pages-offline', 'loop-pages-rest', 'supernode-calc', 'rest-get-plain')),
    ((C + 'supernode-*.mjs', 'scripts/node-acceptance/supernode-*.mjs',
      'docs/node-development/nodes/control-supernode/acceptance/**',
      'docs/node-development/nodes/control-supernode/fixtures/**'), ('live-ui',), ('supernode-calc',)),
    (('packages/loginom-runtime/src/**',), ('host-unit',), ()),
    (('packages/loginom-runtime/client/**',), ('client-full',), ()),
    (('packages/product/skills/**',), ('product-unit',), ()),
    (('scripts/node-acceptance/**',), ('acceptance-tests',), ()),
    (('packages/opencode/**', 'packages/protocol/**', 'packages/schema/**',
      'packages/loginom-host/src/host-port.ts', 'packages/loginom-runtime/executor/schemas/**',
      'packages/client/src/generated*/**', *CONTRACTS, C + 'bridge.mjs', C + 'executor.mjs',
      C + 'node-api.mjs', C + 'node-apply.mjs', C + 'text-export-output.mjs',
      C + 'package-cleanup.mjs', C + 'managed-entry.mjs', C + 'workspace.mjs',
      C + 'node-target-browser.mjs', C + 'node-output-context.mjs', C + 'crosstable-variables.mjs',
      C + 'storage-policy.mjs', C + 'imports-database-parameters.mjs', C + 'studio-ops/*'),
     ('main-chat-approval',), ()),
    ((C + 'imports-database-*', C + 'rest-connection*', C + 'studio-ops/connection-*',
      C + '*exports-database*', C + '*database-export*',
      'packages/product/skills/loginom-automation/references/nodes/exports.database.md',
      'docs/node-development/nodes/exports-database/acceptance/**',
      C + '*warehouse*', 'scripts/node-acceptance/required-checks.py',
      'scripts/studio-capabilities/merge-gate.py', 'scripts/node-acceptance/run-check.py',
      'scripts/node-acceptance/cold-check.mjs', 'scripts/node-acceptance/expected-outputs.mjs',
      'scripts/node-acceptance/dw-firebird-audit.mjs',
      'docs/node-development/nodes/*warehouse*/acceptance/**',
      'docs/node-development/nodes/*/acceptance/*expected*.json',
      'docs/node-development/nodes/*/acceptance/*oracle*.py',
      'scripts/node-acceptance/scenarios/*expected*.json',
      'scripts/node-acceptance/scenarios/*oracle*.py'),
     ('owner-approval-always',), ()),
    ((C + '*imports-warehouse*',
      'packages/product/skills/loginom-automation/references/nodes/imports.warehouse.md',
      'docs/node-development/nodes/imports-warehouse/acceptance/**'),
     ('live-ui',), ('imports-warehouse',)),
    ((C + '*exports-warehouse*', C + '*warehouse-export*',
      C + '*warehouse*export*.mjs', C + '*export*warehouse*.mjs',
      'packages/product/skills/loginom-automation/references/nodes/exports.warehouse*.md',
      'docs/node-development/nodes/exports-warehouse/acceptance/**'),
     ('live-ui',), ('exports-warehouse',)),
    ((C + '*read*.mjs', C + '*output*.mjs', C + '*context*.mjs', C + 'node-*.mjs',
      C + 'workspace*.mjs', C + 'ui*.mjs', C + 'observ*.mjs', C + 'native*.mjs',
      C + 'bridge.mjs', 'packages/loginom-runtime/src/connection-check.mjs'), ('live-ui',), ()),
    ((C + 'text-export*.mjs', C + 'browser-downloads.mjs'), ('live-ui', 'cold-export'), ('s1', 's8', 'text-export-cp1251', 'text-export-fixed-width', 'text-export-encodings')),
    ((C + 'calculator-*.mjs', C + 'grouping-*.mjs', C + 'sorting-*.mjs', C + 'filter-*.mjs'), ('live-ui',), ('s1', 'sorting-locale')),
    ((C + 'variables-datatovar-*.mjs', 'docs/node-development/nodes/variables-datatovar/acceptance/**', 'scripts/node-acceptance/variables-datatovar.mjs'), ('live-ui',), ('variables-datatovar', 'variables-datatovar-null', 'variables-datatovar-empty', 'variables-from-table-aggregates', 'variables-from-table-scalars')),
    ((C + 'calculator-*.mjs', 'docs/node-development/nodes/calculator/acceptance/**'),
     ('live-ui',), ('calculator-vars', 'calculator-vars-update', 'calculator-expression-options', 'calculator-javascript')),
    ((C + 'sorting-*.mjs', 'scripts/node-acceptance/sorting-modes.mjs'), ('live-ui',), ('sorting-case', 'sorting-threads', 'sorting-auto', 'sorting-variant')),
    ((C + 'grouping-*.mjs', 'docs/node-development/nodes/grouping/acceptance/unique/**'), ('live-ui',), ('grouping-unique',)),
    ((C + 'grouping-*.mjs', 'docs/node-development/nodes/grouping/acceptance/types/**'), ('live-ui',), ('group-real', 'group-boolean', 'group-date', 'group-mode-tie', 'group-empty', 'group-variant')),
    ((C + 'grouping-*.mjs', 'docs/node-development/nodes/grouping/acceptance/modes/**'), ('live-ui',), ('grouping-median', 'grouping-mode', 'grouping-stddev', 'grouping-null-count', 'grouping-first', 'grouping-last', 'grouping-only', 'grouping-concat', 'grouping-cache', 'grouping-sort-result')),
    ((C + 'filter-*.mjs', 'docs/node-development/nodes/row-filter/acceptance/**'), ('live-ui',), ('row-filter-variables', 'row-filter-list', 'row-filter-scalar', 'row-filter-empty', 'row-filter-none', 'row-filter-value-list', 'row-filter-top-n', 'row-filter-typed', 'row-filter-null')),
    ((C + 'variable-binding-*.mjs', 'scripts/node-acceptance/bindings-grouping-sort.mjs', 'docs/node-development/variables/bindings/acceptance/cycle3/**'), ('live-ui',), ('bindings-grouping-sort', 'bindings-sorting-locale')),
    ((C + 'variable-binding-*.mjs', C + 'filter-bindings.mjs', 'docs/node-development/variables/bindings/**', 'scripts/node-acceptance/filter-bindings.mjs'), ('live-ui',), ('filter-bindings',)),
    ((C + 'import-bindings.mjs', 'scripts/node-acceptance/import-bindings.mjs', 'docs/node-development/variables/bindings/acceptance/import/**'), ('live-ui',), ('import-bindings',)),
    ((C + 'duplicates-*.mjs',), ('live-ui',), ('s2',)),
    (('docs/node-development/nodes/duplicates/acceptance/**',
      'docs/node-development/nodes/duplicates/fixtures/typed-*.csv',
      'packages/product/skills/loginom-automation/references/nodes/research.duplicates.md'),
     ('live-ui',), ('duplicates-typed', 'duplicates-empty', 'duplicates-singleton')),
    ((C + 'variables-vartodata-*.mjs', 'docs/node-development/nodes/variables-vartodata/acceptance/**'), ('live-ui',), ('variables-columns', 'variables-rows', 'variables-totable-switch')),
    ((C + 'missing-values-*.mjs', 'docs/node-development/nodes/missing-values/acceptance/modes/**'), ('live-ui',),
     ('missing-zero', 'missing-zero-threshold', 'missing-zero-empty', 'missing-mean', 'missing-median-mode', 'missing-previous', 'missing-delete', 'missing-linear', 'missing-random')),
    ((C + 'enrich-*.mjs', 'docs/node-development/nodes/transform-enrichdata/acceptance/**'), ('live-ui',), ('enrich-data-left', 'enrich-data-composite', 'enrich-three-lookups', 'enrich-four-lookups')),
    ((C + 'join-*.mjs', 'docs/node-development/nodes/join/acceptance/**'), ('live-ui',), ('join-right', 'join-full', 'join-difference', 'join-full-no-keys', 'join-cross')),
    ((C + 'reform-*.mjs', 'scripts/node-acceptance/reform-cache.mjs', 'docs/node-development/nodes/field-parameters/acceptance/v040/**'), ('live-ui',), ('s3', 'reform-rename-lossy', 'reform-cache')),
    ((C + 'replacement-*.mjs',), ('live-ui',), ('replace-external', 'replace-boolean', 'replace-mixed', 'replace-keep-variant', 'regex-add', 'regex-replace', 's3')),
    ((C + 'union-*.mjs', 'docs/node-development/nodes/union/acceptance/**',
      'scripts/node-acceptance/tests/union-two-stage.test.mjs',
      'packages/product/skills/loginom-automation/references/nodes/transform.union_data.md'),
     ('live-ui',), ('union-auto-match', 's4', 'union-two-stage', 'union-auto-label')),
    ((C + 'crosstable-*.mjs',), ('live-ui',), ('s5', 'n13')),
    ((C + 'control-condition-*.mjs', 'scripts/node-acceptance/control-condition.mjs', 'docs/node-development/nodes/control-condition/acceptance/**',
      'packages/product/skills/loginom-automation/references/nodes/control.condition.md'), ('live-ui',), ('condition-variable',)),
    ((C + 'variables-replace-*.mjs', 'scripts/node-acceptance/variables-replace.mjs', 'docs/node-development/nodes/variables-replace/acceptance/**'), ('live-ui',), ('variables-replace-exact', 'variables-replace-match')),
    ((C + 'variables-coluniondatavar-*.mjs', 'docs/node-development/nodes/variables-coluniondatavar/acceptance/**', 'scripts/node-acceptance/variables-column-union.mjs'), ('live-ui',), ('variables-column-union', 'variables-union-inputs', 'variables-union-manual', 'variables-union-type-refusal')),
    ((C + 'variables-calculator-*.mjs', 'docs/node-development/nodes/variables-calculator/acceptance/**', 'scripts/node-acceptance/variables-calculator.mjs'),
     ('live-ui',), ('variables-calculator', 'variables-calculator-modes')),
    ((C + 'crosstable-variables.mjs', 'docs/node-development/nodes/variables-user/acceptance/**', 'scripts/node-acceptance/variables-user-real-date.mjs'), ('live-ui',), ('variables-user-real-date',)),
    ((C + 'javascript-*.mjs',), ('live-ui',), ('n18', 'throw1', 'js-declared-empty')),
    ((C + 'node-port-*.mjs', C + 'node-output-context.mjs', C + 'node-read*.mjs',
      C + '*tooltip*.mjs'), ('live-ui',), ('s1', 's3', 's5', 'n18', 'n19', 'n20', 'calculator-viewport')),
    ((C + 'calculator-*.mjs',
      'docs/node-development/nodes/transform-calculator/acceptance/calculator-viewport/**'),
     ('live-ui',), ('calculator-viewport',)),
    (('docs/node-development/nodes/transform-calculator/acceptance/calculator-eight/**',),
     ('live-ui',), ('calculator-eight',)),
    ((C + 'node-execution-*.mjs', C + 'node-process-context.mjs', C + 'node-procedure.mjs', C + 'executor.mjs',
      C + 'workspace-ui.mjs', C + '*toast*.mjs'),
     ('live-ui',), ('s1', 's3', 's5', 'n18', 'n19', 'n20', 'linreg-short', 'throw1')),
    (('docs/node-development/nodes/datamining-linregression/acceptance/linreg-short/**',
      'docs/node-development/nodes/programming-javascript/acceptance/throw1/**'),
     ('live-ui',), ('linreg-short', 'throw1')),
    (('docs/node-development/nodes/programming-javascript/acceptance/js-declared-empty/**',),
     ('live-ui',), ('js-declared-empty',)),
    ((C + 'auto-correlation-*.mjs', 'docs/node-development/nodes/research-autocorrelation/acceptance/edges/**',
      'packages/product/skills/loginom-automation/references/nodes/research.auto_correlation.md'),
     ('live-ui',), ('acf-nonzero', 'acf-empty', 'acf-null', 'acf-one', 'acf-series', 'acf-eight', 'acf-update')),
    ((C + 'col-union-*.mjs', 'scripts/node-acceptance/col-union-*.mjs', 'docs/node-development/nodes/transform-coluniondata/acceptance/v040/**'), ('live-ui',), ('colunion-third-determining', 'colunion-third-repeat', 'colunion-edit', 'colunion-repeat', 'union-auto-match')),
    ((C + 'quality-*.mjs', 'scripts/node-acceptance/quality*.mjs',
      'docs/node-development/nodes/research-quality/acceptance/**',
      'docs/node-development/nodes/research-quality/fixtures/**'), ('live-ui',), ('quality-default', 'quality-spikes', 'quality-types')),

    ((C + 'ungroup-*.mjs', 'docs/node-development/nodes/transform-ungroupdata/acceptance/**'), ('live-ui',), ('ungroup-shares', 'ungroup-null', 'ungroup-empty', 'ungroup-rounding', 'ungroup-weights', 'ungroup-seasonal', 'ungroup-seasonal-zero', 'ungroup-seasonal-null', 'ungroup-seasonal-empty-support', 'ungroup-seasonal-empty-totals')),
    ((C + 'python-*.mjs',), ('live-ui',), ('py-stdlib', 'py-pandas')),
    ((C + 'corr-analysis-*.mjs',), ('live-ui',), ('corr-pairs', 'corr-null', 'corr-age', 'corr-ranks', 'corr-discrete')),
    ((C + 'elim-outlier-*.mjs', 'docs/node-development/nodes/preprocessing-elimoutlier/acceptance/**',
      'docs/node-development/nodes/preprocessing-elimoutlier/fixtures/**'), ('live-ui',),
     ('outlier-replacement-limit', 'outlier-delete', 'outlier-constant',
      'outlier-replacement-mean', 'outlier-replacement-median', 'outlier-replacement-most-probable',
      'outlier-quartile-boundaries', 'outlier-sd', 'outlier-iqr')),
    (('scripts/node-acceptance/clustering-apply.mjs',), ('live-ui',), ('clustering-apply',)),
    (('scripts/node-acceptance/clustering-gmeans.mjs', 'docs/node-development/nodes/datamining-clustering/acceptance/v040/**'), ('live-ui',), ('clustering-gmeans',)),
    ((C + 'clustering-*.mjs',), ('live-ui',), ('clustering-apply', 'clustering-gmeans', 'n19', 'r1', 'r2', 'clustering-scale-minus-one-one', 'clustering-scale-zero-one', 'clustering-scale-absolute')),
    (('docs/node-development/nodes/datamining-clustering/acceptance/scaling/**',), ('live-ui',),
     ('clustering-scale-minus-one-one', 'clustering-scale-zero-one', 'clustering-scale-absolute')),
    ((C + 'factor-analysis-*.mjs', 'docs/node-development/nodes/research-factoranalysis/acceptance/**'), ('live-ui',), ('factor-pca', 'factor-retrain', 'factor-auto', 'factor-cap', 'factor-rotation', 'factor-apply')),
    ((C + 'assn-rules-*.mjs', 'scripts/node-acceptance/assnrules-holdout.mjs', 'scripts/node-acceptance/assnrules-exclude.mjs', 'packages/product/skills/loginom-automation/references/nodes/datamining.assn_rules.md', 'docs/node-development/nodes/datamining-assnrules/acceptance/**', 'docs/node-development/nodes/datamining-assnrules/fixtures/v040/**'), ('live-ui',), ('assnrules-exclude', 'assnrules-holdout', 'assnrules-recommend', 'assnrules-consequents', 'assnrules-basic', 'assnrules-length', 'assnrules-retrain')),
    (('scripts/node-acceptance/clustering-normalized.mjs',
      'docs/node-development/nodes/datamining-clustering/acceptance/normalized/**'), ('live-ui',), ('clustering-normalized',)),
    ((C + 'coarse-classes-*.mjs', 'docs/node-development/nodes/preprocessing-coarseclasses/acceptance/modes/**'), ('live-ui',), ('coarse-classes-frozen-zero', 'coarse-classes-continuous-manual', 'coarse-classes-train', 'coarse-classes-apply')),
    ((C + 'binning-*.mjs', 'docs/node-development/nodes/preprocessing-binning/acceptance/modes/**'), ('live-ui',), ('binning-auto', 'binning-sd', 'binning-count', 'binning-width', 'binning-frequency', 'binning-apply', 'binning-datetime-manual', 'binning-ties-current', 'binning-frequency-ties')),
    (('scripts/node-acceptance/logreg-normalization.mjs', 'docs/node-development/nodes/datamining-logregression/acceptance/modes/normalization/**'), ('live-ui',), ('logreg-normalization',)),
    (('docs/node-development/nodes/datamining-logregression/acceptance/modes/validation-kfold/**',), ('live-ui',), ('logreg-validation-kfold',)),
    (('docs/node-development/nodes/datamining-logregression/acceptance/modes/partition-column/**',), ('live-ui',), ('logreg-partition-column',)),
    ((C + 'log-regression-*.mjs',), ('live-ui',), ('logreg-validation-kfold', 'logreg-partition-sequential', 'logreg-partition-column', 'logreg-elastic-net', 'logreg-lasso', 'logreg-ridge', 'logreg-weights', 'logreg-normalization', 'logreg-coefficients', 'logreg-apply', 'logreg-enter', 'logreg-forward', 'logreg-backward', 'logreg-stepwise', 'logreg-selection-forward', 'logreg-selection-backward', 'logreg-selection-stepwise', 'logreg-stepwise-aic', 'logreg-stepwise-aicc', 'logreg-stepwise-bic', 'logreg-stepwise-hqic', 'logreg-stepwise-strict', 'logreg-stepwise-permissive')),
    (('scripts/node-acceptance/scenarios/linreg-elastic/**',), ('live-ui',), ('linreg-elastic',)),
    (('scripts/node-acceptance/scenarios/linreg-lasso/**',), ('live-ui',), ('linreg-lasso',)),
    ((C + 'linregression-*.mjs', 'packages/product/skills/loginom-automation/references/nodes/datamining.lin_regression.md'), ('live-ui',), ('n20', 'r3', 'r4', 'linreg-forward-f', 'linreg-backward-f', 'linreg-stepwise-f', 'linreg-ridge', 'linreg-lasso', 'linreg-coefficients', 'linreg-elastic', 'linreg-partition-sequential', 'linreg-summary', 'linreg-categorical')),
    ((C + 'rest-*.mjs',), ('live-ui',), ('n11', 'r5', 'r6')),
    ((C + 'rest-request*.mjs', C + 'rest-connection.mjs',
      'docs/node-development/nodes/integration-restrequest/acceptance/modes/*-body/**',
      'docs/node-development/nodes/integration-restrequest/acceptance/modes/delete/**',
      'docs/node-development/nodes/integration-restrequest/acceptance/modes/headers/**',
      'docs/node-development/nodes/integration-restrequest/acceptance/task-headers.md'),
     ('live-ui',), ('rest-post-body', 'rest-put-body', 'rest-patch-body', 'rest-delete', 'rest-headers')),
    (('docs/node-development/nodes/integration-restrequest/acceptance/plain/**',), ('live-ui',), ('rest-get-plain',)),
    ((C + 'rest-request*.mjs', 'docs/node-development/nodes/integration-restrequest/acceptance/modes/variables/**',
      'docs/node-development/nodes/integration-restrequest/acceptance/task-variables.md'), ('live-ui',), ('rest-variables',)),
    ((C + 'rest-request*.mjs',
      'docs/node-development/nodes/integration-restrequest/acceptance/modes/simulation/**',
      'docs/node-development/nodes/integration-restrequest/acceptance/task-simulation.md'),
     ('live-ui',), ('rest-simulation',)),
    ((C + 'rest-request*.mjs', C + 'rest-connection.mjs',
      'docs/node-development/nodes/integration-restrequest/acceptance/modes/content-types/**',
      'docs/node-development/nodes/integration-restrequest/acceptance/task-content-types.md'),
     ('live-ui',), ('rest-content-types',)),
    ((C + 'rest-request*.mjs',
      'docs/node-development/nodes/integration-restrequest/acceptance/modes/error-descriptions/**',
      'docs/node-development/nodes/integration-restrequest/acceptance/task-error-descriptions.md'),
     ('live-ui',), ('rest-error-descriptions',)),
    (('packages/product/skills/loginom-automation/references/nodes/integration.rest_request.md',),
     ('live-ui',), ('rest-headers', 'rest-variables')),
    (('docs/node-development/variables/acceptance/**', C + 'package-persistence.mjs'),
     ('live-ui',), ('rest-query-variables',)),
    (('docs/node-development/nodes/preprocessing-*/acceptance/v040/**', C + 'sampling-*.mjs', C + 'data-partition-*.mjs', 'scripts/node-acceptance/sampling-modes.mjs'), ('live-ui',), ('sampling-uniform', 'partition-uniform', 'partition-test-priority')),
    ((C + 'sampling-*.mjs', C + 'data-partition-*.mjs'), ('live-ui',), ('sampling', 'data-partition')),
    (('scripts/node-acceptance/sampling-modes.mjs',), ('live-ui',), ('sampling-random', 'partition-random', 'sampling-stratified', 'sampling-biased', 'partition-stratified', 'partition-biased')),
    ((C + 'date-time-*.mjs',), ('live-ui',), ('n17', 'date-time-iso', 'date-time-iso-empty', 'date-time-minsec', 'date-time-formats')),
    ((C + 'smoothing-*.mjs', 'docs/node-development/nodes/preprocessing-smoothing/acceptance/modes/**'), ('live-ui',), ('smoothing-hp', 'smoothing-haar', 'smoothing-haar-depth2', 'smoothing-db2', 'smoothing-db2-depth2', 'smoothing-coif1', 'smoothing-cdf97', 'smoothing-db2-zero', 'smoothing-cdf97-reflect')),
    ((C + 'sliding-window-*.mjs',), ('live-ui',), ('n21',)),
    ((C + 'tree-*.mjs', 'docs/node-development/nodes/trees-*/acceptance/**',
      'scripts/node-acceptance/tests/trees.test.mjs', 'scripts/node-acceptance/tests/tree-dates.test.mjs',
      'docs/node-development/nodes/trees-jsontotree/fixtures/nested-records/**'), ('live-ui',),
     ('table-tree-json', 'json-tree-json', 'tree-repeat', 'tree-no-repeat', 'trees-to-table-indices', 'trees-to-table-wide', 'trees-to-table-siblings',
      'tree-null-leaves', 'tree-nested-records', 'tree-empty-containers', 'tree-dates', 'tree-scalar-arrays',
      'table-tree-dates-variant', 'tree-to-table-typed', 'trees-to-table-composite')),
    (('packages/product/skills/loginom-automation/references/nodes/trees.to_table.md',), ('live-ui',), ('tree-to-table-typed', 'trees-to-table-siblings', 'trees-to-table-composite')),
    ((C + 'exports-excel-*.mjs', 'scripts/node-acceptance/exports-excel*.mjs'), ('live-ui',), ('exports-excel', 'excel-export-xls', 'excel-export-numeric', 'excel-export-replace')),
    ((C + 'imports-excel-*.mjs', 'docs/node-development/nodes/imports-excel/acceptance/**', 'scripts/node-acceptance/imports-excel-*.mjs'), ('live-ui',), ('excel-import-sheet', 'excel-import-wide', 'excel-import-single', 'excel-import-columns', 'excel-import-headers', 'excel-import-boolean', 'excel-import-named', 'excel-import-binding', 'excel-import-multi', 'excel-import-parallel', 'excel-import-auto-none', 'excel-import-auto-new', 'excel-import-auto-columns', 'excel-import-auto-types')),
    ((C + 'lgd-*.mjs', 'docs/node-development/nodes/imports-lgd/acceptance/**',
      'docs/node-development/nodes/exports-lgd/acceptance/**'), ('live-ui', 'cold-export'),
     ('lgd-import', 'lgd-properties', 'lgd-corrupt', 'lgd-export')),
    ((C + 'text-import-*.mjs', C + 'node-import-continuation.mjs',
      'docs/node-development/nodes/text-import/fixtures/multi-file/**',
      'docs/node-development/nodes/text-import/acceptance/task-multi-file-list.md',
      'docs/node-development/nodes/text-import/acceptance/task-multi-file.md',
      'scripts/node-acceptance/scenarios/text-mask/**',
      'docs/node-development/nodes/text-import/acceptance/task-variant.md',
      'scripts/node-acceptance/scenarios/text-auto-label/**',
      'scripts/node-acceptance/scenarios/text-parallel/**',
      'scripts/node-acceptance/scenarios/text-file-info/**',
      'packages/product/skills/loginom-automation/references/nodes/imports.text.md'),
     ('live-ui',), ('text-file-info', 'text-parallel', 'text-auto-label', 'text-variant', 'text-mask', 'text-multi-file-list', 'text-auto-types', 'text-auto-update', 'text-autodetect-types', 'import-bindings', 'text-folder-masks')),
    (('scripts/node-acceptance/scenarios/text-folder-masks/**', C + 'storage-policy.mjs'),
     ('live-ui',), ('text-folder-masks', 'text-mask', 'text-multi-file-list')),
    (('docs/node-development/nodes/text-import/acceptance/autodetect/**',), ('live-ui',), ('text-autodetect-types',)),
    ((C + 'text-import-*.mjs', C + 'collapse-*.mjs'), ('live-ui',), ('s1', 's4')),
    ((C + 'collapse-*.mjs', 'docs/node-development/nodes/collapse-columns/acceptance/**',
      'scripts/node-acceptance/tests/collapse-variant.test.mjs',
      'packages/product/skills/loginom-automation/references/nodes/transform.collapse_columns.md'),
     ('live-ui',), ('collapse-null', 'collapse-null-ignore', 'collapse-header', 'collapse-header-ignore', 'collapse-ignore', 'collapse-variant', 'collapse-mixed', 'variant-reader-collapse')),
    ((C + 'variant-native-*.mjs', C + 'node-port-output.mjs', C + 'node-procedure.mjs', 'docs/node-development/nodes/variant-reader/acceptance/**'),
     ('live-ui',), ('variant-reader-collapse', 'collapse-variant', 'collapse-mixed', 'replace-keep-variant', 'replace-boolean', 'variables-rows', 'lgd-import-empty-variant', 'sorting-variant')),
    ((C + 'crosstable-*.mjs', 'docs/node-development/nodes/transform-crosstable/acceptance/continuous-real/**'),
     ('live-ui',), ('crosstable-real-keys',)),
    (('docs/node-development/nodes/transform-crosstable/acceptance/modes/**',
      'docs/node-development/nodes/transform-crosstable/acceptance/task-*-aggregates.md',
      'docs/node-development/nodes/transform-crosstable/acceptance/task-null-cells.md',
      'packages/product/skills/loginom-automation/references/nodes/transform.cross_table.md'),
     ('live-ui',), ('crosstable-numeric', 'crosstable-scalar', 'crosstable-datetime', 'crosstable-null-cells')),
)
UNITS = {
    'host-unit': ('(cd packages/loginom-host && bun test)', '#447: runtime/src требует полный host bun test'),
    'product-unit': ('(cd packages/product && bun test)', 'бюджет навыка, ссылки и границы агента до живых прогонов'),
    'client-full': ('(cd packages/loginom-runtime/client && LOGINOM_DOCK_TEST_BROWSER="${LOGINOM_AI_AGENT_BROWSER_SOURCE:-$HOME/.cache/loginom-wave2-browsers}/chromium-1246/chrome-linux64/chrome" nice -n 19 node --test test/*.test.mjs)', 'полный client с закреплённым Chromium 1246 (кеш run-check)'),
    'acceptance-tests': ('node --test scripts/node-acceptance/tests/*.test.mjs', 'регрессия оснастки из корня'),
}


def git(*args):
    return subprocess.check_output(['git', *args], stderr=subprocess.PIPE).decode('utf-8')


def changed(start, end):
    # Disable rename detection to retain BOTH old and new path obligations.
    return set(git('diff', '--no-renames', '--name-only', '-z', start + '..' + end, '--').split('\0')) - {''}


def select_with_explicit(paths):
    paths = set(paths)
    checks, cases = {}, set()
    # Legacy globs match across slashes. Studio has its own acceptance scope.
    studio_paths = {p for p in paths if p.startswith(C + 'studio-ops/')}
    legacy_live_paths = paths - studio_paths
    for patterns, ids, scenarios in RULES:
        scope = legacy_live_paths if 'live-ui' in ids else paths
        matches = sorted(p for p in scope if any(fnmatchcase(p, pattern) for pattern in patterns))
        if matches:
            cases.update(scenarios)
            for check in ids:
                checks.setdefault(check, set()).update(matches)
    # Case-insensitive protection for frozen expected/oracle fixtures across all acceptance roots.
    for path in sorted(paths):
        lower = path.lower()
        name = Path(lower).name
        if (lower.startswith(('docs/node-development/', 'scripts/node-acceptance/scenarios/'))
                and (fnmatchcase(name, '*expected*.json') or fnmatchcase(name, '*oracle*.py') or fnmatchcase(name, '*oracle*.mjs'))):
            checks.setdefault('owner-approval-always', set()).add(path)
    if studio_paths:
        # The default live-ui scenarios already include s1.
        if cases or 'live-ui' not in checks:
            cases.add('s1')
        checks.setdefault('live-ui', set()).update(studio_paths)
    explicit = sorted(cases)
    return checks, explicit or ['s1', 's3', 's5', 'n18', 'n19', 'n20'], explicit


def select(paths):
    checks, cases, _ = select_with_explicit(paths)
    return checks, cases


def entries(text):
    """Split a declarative list, never evaluate JavaScript from the diff."""
    tokens = re.findall(r"'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|[A-Za-z_$][\w$]*|\s+|.", text, re.S)
    parts, part, stack = [], '', []
    for token in tokens:
        if token in '([{': stack.append(token)
        if token in ')]}':
            if not stack or stack.pop() != {')': '(', ']': '[', '}': '{'}[token]:
                raise ValueError('Unbalanced declaration')
        if token == ',' and not stack:
            if part.strip(): parts.append(part.strip())
            part = ''
        else: part += token
    if stack: raise ValueError('Unbalanced declaration')
    if part.strip(): parts.append(part.strip())
    return parts


def declarative_value(value):
    code = re.sub(r"'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"", '""', value)
    if re.search(r'[=;`]|\+\+|--|\b(?:new|function|await|import|delete)\b', code): return False
    return all(call in ['object', 'array', 'nullable', 'values', 'Object.freeze']
               for call in re.findall(r'([\w.]+)\s*\(', code))


def added_entries(before, after, key):
    old, new = entries(before), entries(after)
    keys = [key(item) for item in new]
    if any(k in [None, '__proto__', 'constructor', 'prototype'] for k in keys) or len(keys) != len(set(keys)): return False
    old_keys = {key(v) for v in old}
    return (len(new) > len(old) and [item for item in new if key(item) in old_keys] == old
            and all(declarative_value(item) for item in new if key(item) not in old_keys))


def additive_contract(before, after):
    # Only known declarative registration points may grow. Everything outside
    # them, including validators, old schema fields and helper code, stays exact.
    declaration = re.compile(r'(?m)^(?:export )?const ([A-Za-z_$][\w$]*)\s*=.*?;(?=\s*(?:\n|$))', re.S)
    old = {m[1]: m[0] for m in declaration.finditer(before)}
    new = {m[1]: m[0] for m in declaration.finditer(after)}
    if len(old) != len(list(declaration.finditer(before))) or len(new) != len(list(declaration.finditer(after))): return False
    added = set(new) - set(old)
    if not set(old) <= set(new): return False
    changed = False
    for name, value in new.items():
        previous = old.get(name)
        if previous == value: continue
        changed = True
        body = value.split('=', 1)[1].strip().removesuffix(';').strip()
        if previous is None:
            if not re.search(r'(?:Schema|Readback)$', name): return False
            if not body.startswith(('object(', '{', 'Object.freeze(')): return False
            # Data/schema constructors only, no executable handlers or mutation.
            if not declarative_value(body): return False
            entries(body)
            continue
        previous_body = previous.split('=', 1)[1].strip().removesuffix(';').strip()
        if name == 'definitions' and body.startswith('[') and body.endswith(']') and previous_body.startswith('[') and previous_body.endswith(']'):
            key = lambda item: (m[1] if (m := re.match(r"\[\s*['\"]([^'\"]+)['\"]\s*,", item)) else None)
            if added_entries(previous_body[1:-1], body[1:-1], key): continue
        if name in ['NODE_TYPES', 'EFFECT_CONTRACTS']:
            pattern = r'(?:Object\.freeze\()?\{(.*)\}\)?'
            a, b = re.fullmatch(pattern, previous_body, re.S), re.fullmatch(pattern, body, re.S)
            key = lambda item: (m[1] if (m := re.match(r"['\"]?([\w.]+)['\"]?\s*:", item)) else None)
            if a and b and added_entries(a[1], b[1], key): continue
        if name == 'configurationReadback':
            a = re.fullmatch(r'\{anyOf:\[(.*)\]\}', previous_body, re.S)
            b = re.fullmatch(r'\{anyOf:\[(.*)\]\}', body, re.S)
            if a and b and added_entries(a[1], b[1], lambda item: item if re.fullmatch(r'\w+', item) else None):
                if set(entries(b[1])) - set(entries(a[1])) <= added: continue
        return False
    # Strip only accepted declarations; source between them must be identical.
    before_rest = declaration.sub(lambda m: '@' + m[1] + '@', before)
    after_rest = declaration.sub(lambda m: '' if m[1] in added else '@' + m[1] + '@', after)
    # A new TS interface is a new schema; edits to old interfaces stay in rest.
    for match in reversed(list(re.finditer(r'(?m)^export interface (\w+)[^{\n]*\{', after_rest))):
        if re.search(r'\b(?:interface|type|const)\s+' + re.escape(match[1]) + r'\b', before): continue
        depth, end = 1, None
        for token in re.finditer(r"'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|[{}]", after_rest[match.end():]):
            if token[0] == '{': depth += 1
            if token[0] == '}': depth -= 1
            if depth == 0:
                end = match.end() + token.end()
                break
        if end is None: return False
        after_rest = after_rest[:match.start()] + after_rest[end:]
        changed = True
    # NodeType is the one existing TypeScript union whose members are node keys.
    union = re.compile(r"export type NodeType\s*=\s*([^;]+);")
    a, b = union.search(before_rest), union.search(after_rest)
    if a and b and a[0] != b[0]:
        values = lambda s: [v.strip() for v in s.split('|')]
        aa, bb = values(a[1]), values(b[1])
        if not all(re.fullmatch(r"'[^']+'", v) for v in bb) or len(set(bb)) != len(bb): return False
        if [v for v in bb if v in aa] != aa or len(bb) <= len(aa): return False
        before_rest, after_rest = union.sub('@NodeType@', before_rest), union.sub('@NodeType@', after_rest)
        changed = True
    return changed and [v for v in before_rest.splitlines() if v.strip()] == [v for v in after_rest.splitlines() if v.strip()]


def additive_paths(paths, base, head):
    result = set()
    for path in paths:
        if not any(fnmatchcase(path, pattern) for pattern in CONTRACTS): continue
        try:
            before, after = git('show', base + ':' + path), git('show', head + ':' + path)
            if additive_contract(before, after): result.add(path)
        except (subprocess.CalledProcessError, ValueError): pass  # Unknown/deleted syntax keeps the stop.
    return result


def obligations(base, head):
    base = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}').strip()
    head = git('rev-parse', '--verify', '--end-of-options', head + '^{commit}').strip()
    ancestor = git('merge-base', base, head).strip()
    paths = changed(ancestor, head)
    checks, cases = select(paths)
    additions = additive_paths(paths, ancestor, head)
    if additions:
        checks.get('main-chat-approval', set()).difference_update(additions)
        if not checks.get('main-chat-approval'): checks.pop('main-chat-approval', None)
        for key in ['client-full', 'acceptance-tests', 'live-ui']:
            checks.setdefault(key, set()).update(additions)
    # start alone only detaches: the required command includes foreground wait.
    live = ('result=$(python3 scripts/node-acceptance/run-check.py start --head ' + head
            + ' --scenarios ' + ('"${NODE_SCENARIOS:?set run-check scenarios for the new node}"' if additions else ','.join(cases)) + ' --pair "$PAIR" --cold)'
            + ' && python3 scripts/node-acceptance/run-check.py wait "$result" --timeout 5400')
    specs = dict(UNITS, **{
        'live-ui': (live, 'D79: живые сценарии обязательны; офлайн-replay не заменяет; сценарии по типу узла из run-check.md'),
        'cold-export': (live, 'cold Export только с --csv <скачанный CSV>; уже покрыто run-check --cold, тот же запуск'),
        'main-chat-approval': (None, 'стоп: нужно разрешение основного чата; agent / публичный контракт'),
        'owner-approval-always': (None, 'стоп: отдельное решение владельца для этого PR'),
    })
    overlap = paths & changed(ancestor, base)
    if overlap:
        affected, _ = select(overlap)
        commands = [UNITS[key][0] for key in UNITS if key in affected]
        tests = ' && '.join(commands) or 'sh -c "${HEAD_RETEST_COMMAND:?set tests for overlapping files}"'
        specs['head-retest'] = ('(cd "${MERGED_HEAD_REPO:?set checkout of combined head}" && ' + tests + ')',
                               '#193×#195: base продвинулся и изменил те же файлы; повторить тесты на объединённой голове ' + head + ' + ' + base)
        checks['head-retest'] = overlap
    return head, base, ancestor, [(key, *specs[key], sorted(checks[key])) for key in sorted(checks)]


OUTCOMES = ('exit 0', 'FAIL', 'NOT_RUN', 'CI', 'COVERED', 'APPROVED')


def outcome_of(outcome, command):
    patterns = (('FAIL', r'FAIL; журнал: \S+:[1-9][0-9]*'), ('NOT_RUN', r'NOT_RUN; причина: \S.*'),
                ('CI', r'CI; https://github\.com/gooddaytoday/loginom-ai-agent/actions/runs/[1-9][0-9]*(?:/job/[1-9][0-9]*)?'),
                ('COVERED', r'COVERED; LAB-[1-9][0-9]*'))
    patterns += (('exit 0', r'exit 0'),) if command is not None else (('APPROVED', r'APPROVED; решение \S+'),)
    return next((name for name, pattern in patterns if re.fullmatch(pattern, outcome)), None)


def verify(checks, report):
    missing, summary = [], {name: [] for name in OUTCOMES}
    for key, command, _, _ in checks:
        found = []
        for line in report.splitlines():
            fields = [field.strip() for field in line.strip().strip('|').split('|')]
            # One Markdown table row per ID, command, reason and result.
            if len(fields) != 4 or fields[0] != '`' + key + '`':
                continue
            if fields[1] != ('`' + command + '`' if command else '—'):
                continue
            name = outcome_of(fields[3], command)
            if name and name not in found: found.append(name)
        if not found:
            missing.append(key)
        for name in found:
            summary[name].append(key)
    return missing, summary


def summary_line(summary):
    return 'Исходы: ' + '; '.join(name + ': ' + str(len(keys)) + (' (' + ', '.join(keys) + ')' if keys else '')
                                  for name, keys in summary.items())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action', required=True)
    for name in ['list', 'verify']:
        p = sub.add_parser(name)
        p.add_argument('--base', required=True)
        p.add_argument('--head', default='HEAD')
        if name == 'list':
            p.add_argument('--json', action='store_true', help='Print resolved commits and paths per check as JSON.')
        if name == 'verify':
            p.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    try:
        head, base, ancestor, checks = obligations(args.base, args.head)
        if args.action == 'verify':
            missing, summary = verify(checks, args.report.read_text(encoding='utf-8'))
            print(summary_line(summary))
            print('Недостающие / неполные ID: ' + ', '.join(missing) if missing
                  else 'Все ID отражены (только сверка текста; FAIL и NOT_RUN не означают приёмку).')
            return 1 if missing else 0
        if args.json:
            _, _, explicit_cases = select_with_explicit(changed(ancestor, head))
            print(json.dumps({
                'head': head, 'base': base, 'merge_base': ancestor,
                'paths': {key: paths for key, _, _, paths in checks},
                'explicit_cases': explicit_cases,
            }))
            return 0
        print(f'head: {head}; base: {base}; merge-base: {ancestor}\n')
        print('Команды из корня репозитория. $PAIR — каталог тестовой пары. Проверки здесь не запускаются.\n')
        print('| ID | Команда | Почему / пути |\n|---|---|---|')
        for key, command, why, paths in checks:
            # Escape path delimiters/newlines so Git filenames cannot break report rows.
            names = ', '.join(p.replace('|', '&#124;').replace('\n', '&#10;').replace('\r', '&#13;') for p in paths)
            print(f'| `{key}` | ' + ('`' + command + '`' if command else '—') + f' | {why}; пути: {names} |')
        if not checks:
            print('\nНет обязательных проверок по таблице путей.')
        return 0
    except (OSError, UnicodeError, subprocess.CalledProcessError) as exc:
        detail = exc.stderr.decode('utf-8', errors='replace').strip() if isinstance(exc, subprocess.CalledProcessError) else str(exc)
        print('required-checks: ' + detail, file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
