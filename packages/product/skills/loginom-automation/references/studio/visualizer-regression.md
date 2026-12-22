# Regression Report

Use **dock_visualizer_regression** for the Linear or Logistic Regression Report on the prepared node's Component port. Start on the prepared writable scenario. Pass a new operation_id, the prepared document_id and workflow_id, and the observed node_id.

- Use action read for an existing report or configure with explicit settings. Pass view_guid if more than one matching card exists. Set create_if_missing true only to add a missing card to the working package. It defaults to false.
- The model should already be trained. Use allow_untrained true with read to inspect an empty report and its criteria. The operation returns to the scenario by default. Set return_to_scenario false to leave the report open.
- The operation never runs or trains the node. It reports package_saved false, save 0, save_as 0 and wizard 0. For an unconfirmed mutation, inspect the original operation before deciding whether to retry.

## Settings

- Use layout tree or table and show_zero_values to control the coefficient view. Use show_model_info and show_model_steps for the independent panels.
- Use model_index with the Index returned by a step. Each step reports the current selection and Studio's separate final marker where available.
- Pass criterion by name or by its native code. Linear uses 0 f_pvalue, 1 r2, 2 adj_r2, 3 aic, 4 aicc, 5 bic, 6 hqc. Logistic uses 0 deviance, 1 aic, 2 aicc, 3 bic, 4 hqc.
- Pass sort with column and direction asc or desc. Use a visible column ID such as colRepCoefficient, colRepStdErr, colRepWaldStat or colRepPValue. colRepWaldStat is the t-statistic in the linear report and the Wald statistic in the logistic report.

## Reading coefficients

Use row_offset (zero based) and max_rows (1–100, default 32). Read report.coefficients.total_rows and truncated. For the next window, add the number of returned rows to row_offset. Keep the same selected model, view and sort across pages. Dock can reduce the page to fit the response budget.

FactorIndex -1 denotes the constant when present. Coefficient rows include raw values and available rendered cells. A rendered null denotes an empty value, a numeric zero denotes zero, and ∞ or −∞ denotes an infinite value. The report also includes model_info and, for logistic regression, event_info including reference counts.

See [Visualizers](visualizers.md) for the existing Studio visualizer commands.
