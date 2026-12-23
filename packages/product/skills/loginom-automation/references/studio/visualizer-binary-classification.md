# Binary classification quality

Use **dock_visualizer_binary_classification** for ROCView on a logistic regression node's Component port. Start on the prepared writable scenario. Pass a new operation_id, the prepared document_id and workflow_id, and the observed node_id.

- Use action read or configure, with view_guid when several ROC cards match. Use create_if_missing true only to add a missing card to the working package. allow_untrained true lets read inspect an empty view. Both options default to false.
- The operation returns to the scenario by default. Set return_to_scenario false to leave the report open. The operation does not train or run the model and reports package_saved false, save 0, save_as 0 and wizard 0.
- If a change is unconfirmed, inspect the original operation before deciding whether to retry.

## Chart and data

- Use chart_type by name or code. The values in order from 0 to 8 are roc, pr, base_metrics, accuracy, balance, recognized_events, lift, response and gain.
- Use train and test for the displayed datasets. A 100/0 model can have no test series. Studio may retain plotted series when both flags are off. Read the flags and series independently.
- For recognized_events, lift and response use cumulative or set bins to 10, 20 or 50 with cumulative false.
- Use show_settings and show_ratings to expand or collapse the side panels. Open the corresponding panel to change hidden controls.
- Use legend with series_index from report.plot.series and visible true or false. Series index is scoped to the current chart and datasets. Read the new series before choosing an index after switching chart or datasets.

## Cutoff and reported values

- Use cutoff_type 0 node_settings, 1 manual, 2 balance, 3 max_tpr_tnr, 5 equilibrium, 6 max_accuracy, 7 max_f1 or 8 max_mcc.
- In the manual mode, pass manual_cutoff as a number from 0 through 1. Dock verifies the effective slider and the score row. Use probability_correction to toggle the prior probability adjustment.
- Use confusion_units count or percent, and recognition_units fraction or percent. Read params for ratings, confusion_matrix for outcome counts or percentages, and recognition for counts, proportions and available cell text.
- The Plotly summary reports series visibility and point counts, sampled points, annotations and axis settings. Compare *_total and series_total with the returned lengths.

See [Visualizers](visualizers.md) for the existing Studio visualizer commands.
