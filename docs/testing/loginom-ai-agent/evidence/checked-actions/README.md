# Checked package improvements on macOS

The report lists the exact changes that can be applied to the inspected package. Advice stays in the report. An improvement turn has permission for the listed operations on a copy of that package. A caption change finishes when the graph shows the new caption. A separate copy checkpoint supplies the save receipt.

The screenshots use a synthetic package and model. In the advice-only case, the same report formerly offered to apply improvements. In the actionable case, the confirmed edit changes one node caption. The comparison uses independently read source and copy bytes.

| View | 1280 px | 390 px |
| --- | --- | --- |
| Advice-only report, previous Beta | [Desktop](before-report-1280.png) | [Narrow](before-report-390.png) |
| Same report after the change | [Desktop](after-advice-1280.png) | [Narrow](after-advice-390.png) |
| Report with one executable change | [Desktop](after-report-1280.png) | [Narrow](after-report-390.png) |
| Confirmed copy checkpoint and node comparison | [Desktop](after-changes-1280.png) | [Narrow](after-changes-390.png) |

The browser tests run with the real application and session runner, a scripted model and an isolated Host. They cover source and connection changes, read-only checks, permission refusal and comparison exports. They do not run production Loginom or a user package.
