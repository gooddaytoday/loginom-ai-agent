// Serialized with createCubeSurface. All chart lookups stay within the bound Cube.
export async function cubeChartsSurface({ base, root, clear, isPauseMask, rt, task, step, arg }) {
  const q = task.parameters;
  const controller = base.FCubeChartController;
  if (!Array.isArray(controller?.FCharts) || base.FStatus !== 4 && !base.FCachedCubeView?.FSuspendUpdate) return null;
  const entries = [...controller.FCharts];
  const admission = () => rt.requireSession({ allowNested: true }).prepare;
  const typeNames = ['ctLines', 'ctArea', 'ctSpline', 'ctColumns', 'ctAreaSpline', 'ctScatter'];
  const typeEnum = globalThis.bg?.TBGCubeChartType ?? globalThis.bg?.TBGChartType;
  const types = typeNames.map((name, i) => typeEnum?.[name] ?? i);
  const hoverModes = ['x unified', 'closest', false];
  const moveMethods = { left: 'MoveLeft', right: 'MoveRight', up: 'MoveUp', down: 'MoveDown', rotate: 'MovePivot' };
  const dataFields = {
    chart_type: ['ChartType', value => types[task.types.indexOf(value)]],
    series_position: ['SeriesPosition', value => value === 'rows' ? 1 : 0],
    show_totals: ['HideTotal', value => !value],
    show_sublevels: ['HideSubLevels', value => !value],
  };
  const read = (chart, key) => chart['get_' + key]();
  const write = (chart, key, value) => chart['set_' + key](value);
  const refusal = suffix => ({ refusal: 'CUBE_CHART_' + suffix });
  const dom = cmp => cmp?.el?.dom ?? cmp?.FView?.el?.dom;
  const panelRoot = ({ Panel }) => {
    const element = dom(Panel);
    return element && root.contains(element) ? element : null;
  };
  const plotFor = entry => {
    const element = panelRoot(entry);
    return element && rt.one(rt.all('.js-plotly-plot', element), 'Cube chart plot');
  };
  const ranges = (plot, raw = {}) => {
    const pair = key => {
      const result = plot?._fullLayout?.[key.toLowerCase() + 'axis']?.range ??
        raw[key.toLowerCase()] ?? raw[key] ?? [raw[key + 'Min'], raw[key + 'Max']];
      return Array.isArray(result) && result.length === 2 && result.every(Number.isFinite) ? [...result] : null;
    };
    const x = pair('X'), y = pair('Y');
    return x && y ? { x, y } : null;
  };
  const hexColor = color => {
    if (typeof color !== 'string') return undefined;
    const hex = /^(#[0-9a-f]{6})(?:ff)?$/i.exec(color);
    if (hex) return hex[1].toLowerCase();
    const rgb = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(color);
    return rgb ? '#' + rgb.slice(1).map(n => Number(n).toString(16).padStart(2, '0')).join('') : color;
  };
  const tooltip = (entry, group = false) => {
    const tip = entry.Panel?.FTooltip?.FPanel?.el?.dom;
    const nativeText = rt.visible(tip) && (
      (!group && rt.text(rt.all('.bg-viewers-cube-chart-tooltip', tip)[0])) || rt.text(tip));
    const plot = nativeText ? null : plotFor(entry);
    const boxes = nativeText ? [tip] : plot
      ? rt.all('.hoverlayer', plot).flatMap(layer => rt.all('.hovertext,.axistext,.legendtext', layer))
        .filter(el => rt.text(el) && el.getBoundingClientRect().width > 0)
      : [];
    if (!boxes.length) return { tooltip_visible: false };
    const box = boxes[0].getBoundingClientRect();
    const text = nativeText || boxes.map(rt.text).join('\n');
    return { tooltip_visible: true, tooltip_text: text.slice(0, 1200), tooltip_truncated: text.length > 1200,
      tooltip_position: { x: Math.max(0, Math.round(box.left)), y: Math.max(0, Math.round(box.top)) },
      inside: boxes.every(el => {
        const rect = el.getBoundingClientRect();
        return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
      }) };
  };
  const isLimitWarning = text => /сер[иі]|точ(?:ек|к)|series|points/i.test(text) &&
    /превыш|лимит|допустим|максим|больше|exceed|limit|too many|maximum/i.test(text);
  const counts = candidate => {
    const panel = panelRoot(candidate);
    const warning = panel && rt.all('.bg-mask-message,.x-mask-msg,[role="alert"]', panel).map(rt.text)
      .find(isLimitWarning);
    return {
      truncated_series: Boolean(warning && /сер[иі]|series/i.test(warning)),
      truncated_points: Boolean(warning && /точ(?:ек|к)|points/i.test(warning)),
      ...(warning ? { warning: warning.slice(0, 420) } : {}),
    };
  };
  const snapshot = async () => {
    const charts = await Promise.all(entries.map(async (entry, index) => {
      const { Chart } = entry;
      const [title, expanded, position, maxSeries, maxDots, chartType, seriesPosition, hideTotal, hideSublevels,
        tooltipMode, dragMode, width, height, rawRanges] = await Promise.all([
        'Title', 'Show', 'Position', 'MaxSeriesCount', 'MaxDotsCount', 'ChartType', 'SeriesPosition', 'HideTotal',
        'HideSubLevels', 'TooltipMode', 'DragMode', 'PanelWidth', 'PanelHeight', 'AxisRanges',
      ].map(key => read(Chart, key)));
      const chart_type = task.types[types.indexOf(chartType)];
      const series_position = ['columns', 'rows'][seriesPosition];
      const tooltip_mode = ['group', 'single', 'none'][tooltipMode];
      if ([chart_type, series_position, tooltip_mode].some(value => typeof value !== 'string')) return null;
      const plot = expanded ? plotFor(entry) : null;
      const traces = plot?._fullData ?? [];
      const series = traces.map((trace, index) => ({
        index, name: String(trace.name ?? '').slice(0, 200), visible: ![false, 'legendonly'].includes(trace.visible),
        points: trace.y?.length ?? 0,
        ...(typeof (trace.marker?.color ?? trace.line?.color) === 'string'
          ? { color: hexColor(trace.marker?.color ?? trace.line?.color) } : {}),
      }));
      const shown = series.filter(item => item.visible);
      const limits = { series: maxSeries, points: maxDots };
      const axis_ranges = ranges(plot, rawRanges);
      const axisState = entry.Panel?.FState;
      const view = entry.Panel?.View;
      const panelCollapsed = Boolean(view?.getCollapsed?.()) ||
        Boolean(controller.FVertContainer?.getCollapsed?.() && controller.FVertContainerItems?.includes?.(entry));
      const verification = {
        panelExpanded: typeof view?.getCollapsed === 'function' ? !panelCollapsed : Boolean(expanded),
        nativeAxes: Boolean(axisState),
        valueAxisReset: axisState?.ValueAxisRange == null,
        dotRange: axisState?.DotAxisRange,
        defaultDotRange: axisState?.DefaultDotAxisRange ?? entry.Panel?.DefaultDotAxisRange,
        xAuto: plot?._fullLayout?.xaxis?.autorange === true,
        yAuto: plot?._fullLayout?.yaxis?.autorange === true,
        tooltipSynced: !plot || plot._fullLayout?.hovermode === hoverModes[tooltipMode],
      };
      if (q.facts !== undefined) {
        const facts = await chartFacts(entry.Panel);
        const active = activeFactIndexes(entry.Panel, plot, facts);
        const wanted = facts.filter(fact => q.facts.includes(fact.CaseName));
        verification.factsMatch = active.length === wanted.length &&
          wanted.every(fact => active.includes(fact.SubFunctionIndex));
      }
      return {
        index, title, expanded, position, limits, ...counts(entry),
        chart_type, series_position, tooltip_mode, show_totals: !hideTotal, show_sublevels: !hideSublevels,
        drag_mode: dragMode === true || dragMode === 1 ? 'pan' : 'zoom',
        panel_width: width, panel_height: height, ...(axis_ranges ? { axis_ranges } : {}),
        series_count: shown.length, points_count: shown.reduce((n, item) => n + item.points, 0),
        series_total: series.length, series_truncated: false, series, verification,
      };
    }));
    return charts.every(Boolean) ? { charts, chart_group_position: controller.ChartGroupPosition } : null;
  };
  const legendButtons = plot => {
    const traces = plot?._fullData?.filter(trace => trace.showlegend !== false);
    const buttons = plot && rt.all('.legendtoggle', plot);
    return traces && buttons.length === traces.length ? buttons : [];
  };
  const addButton = base.Items?.btnChartAdd;
  const ready = () => clear() || ownedWarningsOnly();
  if (step === 'chart_target') {
    const overlay = rt.classifyOverlays();
    const warnings = overlay.blockingMasks.filter(mask => !isPauseMask?.(mask));
    return onlyChartWarnings(overlay) && warnings.length ? warnings : null;
  }
  if (step === 'chart_breadcrumb') {
    if (!ready()) return null;
    const { workflow } = rt.requireSession({ allowNested: true });
    const tid = task.workflowRef.navigation_path?.at(-1)?.tid;
    const el = tid ? rt.one(rt.exact(tid)) : null;
    return rt.native(el)?._node?.data?.node === workflow ? rt.hitPoint(el) : null;
  }
  if (step === 'snapshot') return ready() ? snapshot() : null;
  if (step === 'added' && ready()) {
    const original = admission().cubeChartAdmission;
    if (original?.id !== task.operationId || original.controller !== controller) return null;
    const added = entries.filter(entry => !original.entries.includes(entry));
    if (added.length !== 1 || !original.entries.every(entry => entries.includes(entry))) return null;
    original.entries = entries;
    return { index: entries.indexOf(added[0]), count: entries.length };
  }
  if (step === 'plan') {
    if (!ready()) return null;
    const before = await snapshot();
    if (!before) return null;
    const { charts } = before;
    if (q.action === 'add') {
      if (charts.length >= 3) return refusal('LIMIT_REACHED');
      const point = rt.hitPoint(dom(addButton));
      if (!point || base.FCachedCubeView?.FSuspendUpdate) return refusal('UNAVAILABLE');
      admission().cubeChartAdmission = { id: task.operationId, controller, entries };
      return { before, point };
    }
    const explicit = q.chart_index !== undefined || q.chart_title !== undefined;
    if (q.action === 'toggle' && !explicit) admission().cubeChartAdmission = { id: task.operationId, controller, entries };
    if (!explicit && ['read', 'toggle'].includes(q.action)) return { before };
    const matches = charts.filter(chart => q.chart_index !== undefined ? chart.index === q.chart_index
      : q.chart_title !== undefined ? chart.title === q.chart_title : true);
    if (!matches.length) return refusal('NOT_FOUND');
    const highlight = q.interaction === 'highlight_cell';
    if (matches.length !== 1 && (explicit || !highlight)) return refusal('REQUIRED');
    if (highlight) {
      const targets = matches.filter(chart => chart.expanded && chart.verification.panelExpanded);
      if (base.FCachedCubeView?.FSuspendUpdate || !targets.length) return refusal('UNAVAILABLE');
      if (!pivotPoint()) return refusal('POINT_NOT_FOUND');
      const points = await Promise.all(targets.map(({ index }) => mapCell(entries[index])));
      if (!points.some(Boolean)) return refusal('POINT_NOT_FOUND');
      const observedTargets = targets.map(({ index, title }, i) => {
        const point = points[i];
        return { index, title, point, before: highlightState(entries[index], point) };
      });
      admission().cubeChartAdmission = { id: task.operationId, controller, entries, targets: observedTargets };
      return { before, index: matches.length === 1 ? matches[0].index : undefined };
    }
    const chart = matches[0];
    const entry = entries[chart.index];
    const suspended = base.FCachedCubeView?.FSuspendUpdate;
    if (suspended && ['configure', 'move', 'export', 'legend', 'interact'].includes(q.action) ||
      !chart.expanded && ['export', 'legend', 'interact'].includes(q.action)) return refusal('UNAVAILABLE');
    if (q.action === 'move' && !moveAvailable(entry)) return refusal('UNAVAILABLE');
    if (q.facts !== undefined) {
      const facts = await chartFacts(entry.Panel);
      if (q.facts.some(name => !facts.some(fact => fact.CaseName === name))) return refusal('FACT_NOT_FOUND');
    }
    if (q.series_index !== undefined && !chart.series[q.series_index]) return refusal('SERIES_NOT_FOUND');
    if (q.point_index !== undefined && !(q.point_index < chart.series[q.series_index].points)) return refusal('POINT_NOT_FOUND');
    if (q.action === 'export' && typeof entry.Panel[exportMethod(q.format)] !== 'function') return refusal('UNAVAILABLE');
    if (['zoom_box', 'pan_drag', 'zoom_in', 'zoom_out', 'reset_y', 'reset_zoom'].includes(q.interaction)
      && !chart.axis_ranges) return refusal('UNAVAILABLE');
    if (q.interaction === 'pan_drag' && ['x', 'y'].some(axis => {
      const [a, b] = chart.axis_ranges[axis], [min, max] = q.axis_ranges[axis];
      return Math.abs((b - a) - (max - min)) > 1e-8 * Math.max(1, b - a);
    })) return refusal('AXIS_INVALID');
    if (q.point_index !== undefined && !pointFor(entry)) return refusal('POINT_NOT_FOUND');
    if (q.interaction === 'select_point') {
      const cell = pivotCell(await toPivot(entry, q.series_index, q.point_index));
      if (!cell || !pivotElement(cell.row_index, cell.col_index)) return refusal('POINT_NOT_FOUND');
    }
    if (q.action !== 'read') admission().cubeChartAdmission = { id: task.operationId, controller, entries };
    if (q.action === 'legend' && !['set_color', 'reset_color'].includes(q.legend_action)) {
      const shown = q.legend_action.startsWith('show') ? true : q.legend_action.startsWith('hide') ? false : null;
      const legend = chart.series.filter(item => (q.series_index === undefined || item.index === q.series_index)
        && shown !== item.visible).map(item => item.index);
      if (typeof globalThis.Plotly?.restyle !== 'function') {
        if (legend.length && !legendButtons(plotFor(entry)).length) return refusal('UNAVAILABLE');
        return { before, index: chart.index, legend };
      }
    }
    return { before, index: chart.index };
  }

  const entry = entries[arg?.index];
  if (step === 'delete_confirm' || step === 'deleted') {
    const original = admission().cubeChartAdmission;
    const deletion = original?.deletion;
    if (original?.id !== task.operationId || original.controller !== controller || !deletion) return null;
    rt.need(!deletion.failed, 'Cube chart deletion failed');
    if (step === 'deleted') return deletion.settled && ready() && !entries.includes(deletion.entry);
    if (entry !== deletion.entry || deletion.settled) return null;
    const dialog = rt.one(rt.classifyOverlays().dialogs, 'Cube chart delete confirmation');
    if (!dialog?.matches('.x-message-box')) return null;
    const maskedRoot = root.closest?.('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') ?? root;
    const overlay = rt.classifyOverlays({ expectedModal: dialog, ownedWizard: maskedRoot });
    if (!onlyChartWarnings(overlay) || overlay.errorDialogs.length) return null;
    const message = deletePromptText(dialog);
    const title = /^Вы действительно хотите удалить диаграмму "(.+)"\?$/.exec(message)?.[1];
    if (!title || (deletion.dialog
      ? dialog !== deletion.dialog || message !== deletion.message
      : title !== String(deletion.title).replace(/\s+/g, ' '))) return null;
    const yes = rt.inside(dialog, 'msgbox;tlb;yes');
    return rt.text(yes) === 'Удалить' ? rt.hitPoint(yes) : null;
  }
  const needsAdmission = ['apply', 'point', 'legend_point', 'legend_changed'].includes(step) ||
    step === 'selection' && q.interaction === 'highlight_cell';
  const original = needsAdmission ? admission().cubeChartAdmission : null;
  if (needsAdmission) {
    if (original?.id !== task.operationId || original.controller !== controller ||
      entries.length !== original.entries.length || entries.some((item, i) => original.entries[i] !== item)) return null;
  }
  if (step === 'tooltip_cleared' && entry && ready()) return !tooltip(entry).tooltip_visible;
  if (step === 'selection' && (entry || original?.targets) && ready()) {
    const grid = base.FPivotGrid;
    const highlight = q.interaction === 'highlight_cell';
    const pivot_cell = highlight ? { row_index: q.row_index, col_index: q.col_index }
      : pivotCell(await toPivot(entry, q.series_index, q.point_index));
    const cell = pivot_cell && pivotElement(pivot_cell.row_index, pivot_cell.col_index);
    if (!cell) return null;
    const selected = grid.FSelectedEl === cell ||
      cell.classList?.contains?.('bg-viewers-cube-pivot-cell-item-selected') ||
      grid.FSelection?.y === pivot_cell.row_index && grid.FSelection?.x === pivot_cell.col_index ||
      cell.getAttribute?.('aria-selected') === 'true' ||
      grid.FCurrentSelectedCell?.[0] === pivot_cell.row_index && grid.FCurrentSelectedCell?.[1] === pivot_cell.col_index;
    if (!selected) return null;
    if (!highlight) return { pivot_cell, plot_point: { series_index: q.series_index, point_index: q.point_index } };
    const mapped = original.targets.map(({ index, title, point, before }) => {
      const { trace, selectedPoint, marker, restarted } = highlightState(entries[index], point);
      if (!trace && before.trace) return null;
      const skipped_hidden = Boolean(trace && [false, 'legendonly'].includes(trace.visible));
      const value = trace?.y?.[point?.point_index];
      const displayable = !skipped_hidden && value != null && !Number.isNaN(value);
      const markerDrawn = marker && (marker !== before.marker || restarted !== before.restarted);
      const highlighted = displayable && Boolean(markerDrawn || selectedPoint && !before.selectedPoint);
      if (displayable && !highlighted || !displayable && marker) return null;
      return { point, chart: {
        chart_index: index, title, highlighted, skipped_hidden, plot_point: highlighted ? point : null,
      } };
    });
    if (!mapped.every(Boolean)) return null;
    const point = mapped.find(({ chart }) => chart.highlighted)?.point ?? mapped.find(({ point }) => point)?.point;
    return {
      pivot_cell, highlighted_charts: mapped.map(({ chart }) => chart),
      ...(point ? { plot_point: point } : {}),
    };
  }
  if (step === 'hover' && entry && ready()) {
    const mode = await read(entry.Chart, 'TooltipMode');
    const { inside, ...result } = tooltip(entry, mode === 0);
    return mode === 2 ? result.tooltip_visible ? null : result : inside ? result : null;
  }
  if (step === 'legend_point' && entry && ready()) {
    const plot = plotFor(entry);
    const trace = plot?._fullData[arg.series];
    const visibleTraces = plot?._fullData?.filter(item => item.showlegend !== false);
    return rt.hitPoint(legendButtons(plot)[visibleTraces?.indexOf(trace)]);
  }
  if (step === 'legend_changed' && entry && ready()) {
    const trace = plotFor(entry)?._fullData?.[arg.series];
    return Boolean(trace && ![false, 'legendonly'].includes(trace.visible) !== arg.before);
  }
  if (step === 'point' && ready()) {
    if (q.interaction === 'highlight_cell') return pivotPoint();
    return entry && pointFor(entry);
  }
  if (step === 'leave_point' && ready()) return rt.hitPoint(dom(base.Items?.btnChartToggle));
  // The caller retries null only while this step has made no writes.
  if (step !== 'apply' || !ready()) return null;
  const chart = entry?.Chart;
  const panel = entry?.Panel;
  const plot = entry && plotFor(entry);
  if (q.action === 'export') {
    await panel[exportMethod(q.format)]();
    return true;
  }
  if (q.action === 'add' || q.action === 'rename') {
    if (await read(chart, 'Title') !== q.title) {
      await write(chart, 'Title', q.title);
      if (panel?.FState) panel.FState.Title = q.title;
      if (typeof panel?.UpdateChart === 'function') await panel.UpdateChart(true);
    }
    return await read(chart, 'Title') === q.title;
  }
  if (q.action === 'delete') {
    const deletion = { entry, title: await read(chart, 'Title') };
    if (!ready() || controller.FCharts[arg.index] !== entry) return null;
    admission().cubeChartAdmission.deletion = deletion;
    // Studio resolves DeleteChart only after the user responds to the prompt.
    Promise.resolve(controller.DeleteChart(entry)).then(
      () => { deletion.settled = true; },
      () => { deletion.failed = true; },
    );
    // The prompt opened by this call can use the panel's original title.
    const dialogs = rt.classifyOverlays().dialogs;
    if (dialogs.length === 1 && dialogs[0].matches('.x-message-box')) {
      deletion.dialog = dialogs[0];
      deletion.message = deletePromptText(deletion.dialog);
    }
    return true;
  }
  if (q.action === 'toggle') {
    if (!entry) {
      await controller[q.expanded ? 'ExpandAllCharts' : 'CollapseAllCharts']();
    } else {
      const view = panel?.View;
      if (typeof view?.collapse === 'function' && typeof view.expand === 'function') {
        const container = controller.FVertContainer;
        if (q.expanded && container?.getCollapsed?.() && controller.FVertContainerItems?.includes?.(entry)) {
          container.expand();
        }
        if (q.expanded) view.expand();
        else view.collapse();
      }
    }
    const targets = entry ? [entry] : controller.FCharts;
    for (const { Chart } of targets) {
      if (await read(Chart, 'Show') !== q.expanded) await write(Chart, 'Show', q.expanded);
    }
    return (await Promise.all(targets.map(({ Chart }) => read(Chart, 'Show'))))
      .every(value => value === q.expanded);
  }
  if (q.action === 'move') {
    const position = await read(chart, 'Position'), group = controller.ChartGroupPosition;
    if (!moveAvailable(entry)) return refusal('UNAVAILABLE');
    await controller[moveMethods[q.direction]](entry);
    if (await read(chart, 'Position') === position && controller.ChartGroupPosition === group) return refusal('UNAVAILABLE');
    return true;
  }
  if (q.action === 'configure') {
    const state = panel?.FState;
    const store = panel?.FStore;
    let dirtyData = false;
    for (const [field, [name, convert]] of Object.entries(dataFields)) {
      if (q[field] === undefined) continue;
      const value = convert(q[field]);
      const setter = 'Set' + name;
      if (name !== 'ChartType' && typeof store?.[setter] === 'function') {
        await store[setter](value);
        if (name === 'SeriesPosition') store.Clear?.();
        rt.need(await read(chart, name) === value, 'Cube chart setting not confirmed');
      } else {
        await setVerified(name, value);
      }
      if (name === 'ChartType') {
        if (state) state.ChartType = value;
        panel?.UpdateDefaultDotAxisRange?.();
      }
      dirtyData = true;
    }
    for (const [field, name] of [['series', 'MaxSeriesCount'], ['points', 'MaxDotsCount']]) {
      if (q.limits?.[field] === undefined) continue;
      await setVerified(name, q.limits[field]);
      if (state) state[name] = q.limits[field];
      dirtyData = true;
    }
    const pan = q.drag_mode === 'pan';
    if (q.drag_mode !== undefined) {
      await setVerified('DragMode', pan);
      if (state) state.DragMode = pan;
    }
    // Chart data requests require the native store to reload its header names after these settings.
    if (dirtyData && typeof panel?.UpdateChart === 'function') await panel.UpdateChart(true);
    if (q.facts !== undefined) {
      const facts = await chartFacts(panel);
      const active = activeFactIndexes(panel, plotFor(entry), facts);
      for (const { CaseName, SubFunctionIndex } of facts) {
        const wanted = q.facts.includes(CaseName);
        if (wanted === active.includes(SubFunctionIndex)) continue;
        if (typeof panel.OnCaseCheckChange === 'function') {
          await panel.OnCaseCheckChange(null, SubFunctionIndex, wanted);
        } else {
          await chart[wanted ? 'AddCase' : 'RemoveCase'](SubFunctionIndex);
        }
      }
    }
    if (q.tooltip_mode !== undefined) {
      const value = ['group', 'single', 'none'].indexOf(q.tooltip_mode);
      await setVerified('TooltipMode', value);
      if (panel?.FState) panel.FState.TooltipMode = value;
      if (panel?.FTooltip) panel.FTooltip.AnchorMode = value === 0 ? 1 : 0;
      await panel?.SetTooltipDisabled?.(value === 2);
      const currentPlot = plotFor(entry);
      if (currentPlot && globalThis.Plotly?.relayout) {
        await globalThis.Plotly.relayout(currentPlot, { hovermode: hoverModes[value] });
      }
    }
    if (q.drag_mode !== undefined) {
      const currentPlot = plotFor(entry);
      if (currentPlot && globalThis.Plotly?.relayout) {
        await globalThis.Plotly.relayout(currentPlot, { dragmode: pan ? 'pan' : 'zoom' });
      }
    }
    return true;
  }
  if (q.action === 'legend') {
    if (!plot) return false;
    const { legend_action: action, series_index: index } = q;
    if (action === 'set_color' || action === 'reset_color') {
      const reset = action === 'reset_color';
      const handler = reset ? 'OnTraceColorReset' : 'OnTraceColorApply';
      const trace = plot._fullData?.[index];
      if (trace && !reset && typeof panel.ShowColorPicker === 'function') {
        const rawTrace = plot.data?.[index] ?? trace;
        const waitForPicker = () => new Promise(resolve => setTimeout(resolve, 10));
        panel.FClickedTraceInfo = {
          Trace: rawTrace, TraceIndex: index, DotIndex: 0,
          OriginalColor: rawTrace.marker?.color ?? rawTrace.line?.color,
          Pos: { pageX: 600, pageY: 400 },
        };
        try {
          panel.ShowColorPicker();
          const selector = panel.FColorPicker?.queryById?.('colorselector') ?? panel.FColorPicker?.down?.('bg_selector');
          if (!selector) return false;
          if (selector.rendered === false) {
            for (let attempt = 0; selector.rendered === false && attempt < 300; attempt++) {
              await waitForPicker();
            }
            if (selector.rendered === false) return false;
            // Studio restores OriginalColor in the deferred first-render callback.
            await waitForPicker();
          }
          selector.setValue(q.color);
          const formatted = selector.getValue?.() || q.color;
          if (typeof panel.OnTraceColorApply === 'function') {
            await panel.OnTraceColorApply(selector, formatted);
          } else {
            selector.fireEvent('ok', selector, formatted);
            await waitForPicker();
          }
        } finally {
          panel.FColorPicker?.hide?.();
        }
        return true;
      }
      if (trace && 'FClickedTraceInfo' in panel && typeof panel[handler] === 'function') {
        panel.FClickedTraceInfo = { Trace: reset ? plot.data?.[index] ?? trace : trace, TraceIndex: index, DotIndex: 0 };
        if (reset) {
          const palette = panel.FTheme?.ColorWay;
          const defaultColor = hexColor(palette?.[index % palette.length]);
          if (!defaultColor) return false;
          await panel.OnTraceColorReset();
          return { defaultColor };
        }
        await panel.OnTraceColorApply(null, q.color);
        return true;
      }
      const params = await chart.GetSeriesParams(index);
      if (reset) await chart.ResetSerieColor(params.HeaderID ?? index);
      else {
        const rgb = Number.parseInt(q.color.slice(1), 16);
        const color = (rgb >> 16) | (rgb & 0x00ff00) | ((rgb & 0xff) << 16);
        await chart.SetSerieColor(params.HeaderID ?? index, color);
      }
      return true;
    }
    const set = action === 'show' || action === 'show_all' ? true : action === 'hide' || action === 'hide_all' ? false : null;
    const indices = index === undefined ? plot._fullData.map((_, i) => i) : [index];
    const shown = trace => ![false, 'legendonly'].includes(trace.visible);
    const states = indices.map(i => set ?? !shown(plot._fullData[i]));
    await globalThis.Plotly.restyle(plot, { visible: states.map(show => show ? true : 'legendonly') }, indices);
    return indices.every((i, j) => shown(plot._fullData[i]) === states[j]);
  }
  if (q.action === 'interact') {
    const action = q.interaction;
    const before = ranges(plot, await read(chart, 'AxisRanges'));
    if (action === 'reset_zoom') await panel.OnZoomResetClick();
    else if (action === 'reset_y') await panel.OnZoomYResetClick();
    else {
      if (!before) return false;
      const factor = action === 'zoom_in' ? 0.5 : 2;
      const scale = ([lo, hi]) => [lo - (hi - lo) * (factor - 1) / 2, hi + (hi - lo) * (factor - 1) / 2];
      const next = q.axis_ranges ?? { x: scale(before.x), y: scale(before.y) };
      if (panel.FState && typeof panel.SetDotAxisRange === 'function' &&
        typeof panel.SetValueAxisRange === 'function' &&
        (typeof panel.OnAxisRangesChangedAsync === 'function' || typeof panel.OnAxisRangesChanged === 'function')) {
        panel.FState.DotAxisRange = [...next.x];
        panel.FState.ValueAxisRange = [...next.y];
        await panel.SetDotAxisRange(...next.x);
        await panel.SetValueAxisRange(...next.y);
        if (typeof panel.OnAxisRangesChangedAsync === 'function') await panel.OnAxisRangesChangedAsync(true, true);
        else await panel.OnAxisRangesChanged(true, true);
        await panel.UpdateZoomControls?.();
      } else if (globalThis.Plotly?.relayout && plot) {
        await globalThis.Plotly.relayout(plot, { 'xaxis.range': next.x, 'yaxis.range': next.y });
      } else {
        await chart.SetXRange(...next.x);
        await chart.SetYRange(...next.y);
      }
    }
    return true;
  }
  return false;

  async function setVerified(name, value) {
    if (await read(chart, name) === value) return;
    await write(chart, name, value);
    rt.need(await read(chart, name) === value, 'Cube chart setting not confirmed');
  }

  async function chartFacts(panel) {
    const subFunctions = panel?.FPivotDataSource?.CaseStore?.SubFunctions;
    if (Array.isArray(subFunctions)) return subFunctions;
    const cases = base.FCachedCubeView?.Cases;
    return Promise.all(Array.from({ length: await cases?.get_Count() }, async (_, index) => {
      const fact = await cases.getItem(index);
      return { SubFunctionIndex: index, CaseName: await fact.get_Name() };
    }));
  }

  function activeFactIndexes(panel, plot, facts) {
    const selection = panel?.FState?.SubFunctionIndexes;
    if (Array.isArray(selection)) return selection;
    return facts.filter(fact => plot?._fullData?.some(trace => trace.name === fact.CaseName))
      .map(fact => fact.SubFunctionIndex);
  }

  function exportMethod(format) {
    return 'OnExport' + { jpg: 'JPEG', png: 'PNG', svg: 'SVG', pdf: 'PDF' }[format] + 'Click';
  }

  function deletePromptText(dialog) {
    return rt.text(rt.inside(dialog, 'msgbox;cnt;cnt') ?? dialog);
  }

  function moveAvailable(entry) {
    const method = moveMethods[q.direction];
    if (typeof controller[method] !== 'function') return false;
    controller.UpdateMenuMoveItems?.(entry.Panel);
    const item = entry.Panel?.Items?.['mni' + method];
    if (item?.disabled === true || item?.isDisabled?.() === true) return false;
    if (q.direction === 'rotate' && typeof controller.GetPivotedPosition === 'function' && entry.Panel?.Position !== undefined) {
      const next = controller.GetPivotedPosition(entry.Panel.Position, entry.Panel.InGroupPosition);
      if (!next || next.Position === undefined || next.GroupPosition === undefined) return false;
    }
    const panel = panelRoot(entry);
    const button = panel && rt.one([...panel.querySelectorAll('[data-tid]')].filter(el =>
      el.getAttribute('data-tid').split(';').at(-1) === 'btn' + method), 'Cube chart move button');
    return !button || rt.visible(button) && !button.disabled && rt.native(button)?.disabled !== true &&
      !button.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]');
  }

  function ownedWarningsOnly() {
    return onlyChartWarnings(rt.classifyOverlays());
  }

  function onlyChartWarnings(overlay) {
    return !overlay.foreignDialogs.length && !overlay.menus.length && overlay.blockingMasks.every(mask =>
      isPauseMask?.(mask) || (isLimitWarning(rt.text(mask)) && entries.some(entry => panelRoot(entry)?.contains(mask))));
  }

  async function toPivot(entry, series, point) {
    const store = entry.Panel?.FStore;
    if (typeof store?.ToPivotIndexes === 'function') return store.ToPivotIndexes(series, point);
    const col = { $: -1 }, row = { $: -1 };
    const result = await entry.Chart.ToPivotIndexes(series, point, col, row);
    return result ?? { RowIndex: row.$, ColIndex: col.$ };
  }

  async function fromPivot(entry, row, col) {
    const store = entry.Panel?.FStore;
    if (typeof store?.FromPivotIndexes === 'function') return store.FromPivotIndexes(col, row);
    const series = { $: -1 }, point = { $: -1 };
    const result = await entry.Chart.FromPivotIndexes?.(col, row, series, point);
    return result ?? { SerieIndex: series.$, DotIndex: point.$ };
  }

  async function mapCell(entry) {
    const value = await fromPivot(entry, q.row_index, q.col_index);
    const series_index = value?.SerieIndex ?? value?.SeriesIndex ?? value?.[0];
    const point_index = value?.DotIndex ?? value?.PointIndex ?? value?.[1];
    return [series_index, point_index].every(n => Number.isInteger(n) && n >= 0) ? { series_index, point_index } : null;
  }

  function highlightState(entry, point) {
    const panel = panelRoot(entry);
    const plot = point && plotFor(entry);
    const trace = plot?._fullData?.[point.series_index];
    const marker = panel && rt.one(rt.all('.bg-viewers-cube-chart-highlighter', panel), 'Cube chart highlighter');
    return {
      trace,
      selectedPoint: trace?.selectedpoints?.includes(point.point_index) === true,
      marker,
      // Studio flips this class to replay the animation even when highlighting the same point.
      restarted: marker?.classList.contains('bg-viewers-cube-chart-highlighter-restart'),
    };
  }

  function pivotCell(value) {
    const row_index = value?.RowIndex ?? value?.[1];
    const col_index = value?.ColIndex ?? value?.ColumnIndex ?? value?.[0];
    return [row_index, col_index].every(n => Number.isInteger(n) && n >= 0) ? { row_index, col_index } : null;
  }

  function pivotElement(row, col) {
    const grid = base.FPivotGrid;
    return grid?.FCellEls?.[row - (grid.FromRow ?? 0)]?.[col - (grid.FromCol ?? 0)];
  }

  function pivotPoint() {
    return rt.hitPoint(pivotElement(q.row_index, q.col_index));
  }

  function pointFor(candidate) {
    const plot = plotFor(candidate);
    const trace = plot?._fullData?.[q.series_index];
    if (!trace || [false, 'legendonly'].includes(trace.visible)) return null;
    const index = q.point_index;
    const { xaxis, yaxis } = plot._fullLayout;
    const bar = trace.type === 'bar' && plot.calcdata?.[q.series_index]?.[index];
    const xValue = Number.isFinite(bar?.x) ? bar.x : bar?.p ?? trace.x?.[index] ?? index;
    const yValue = bar ? bar.b + bar.s / 2 : trace.y?.[index];
    if (yValue == null) return null;
    const px = (axis, value, calculated) => calculated ? axis.c2p(value) : axis.d2p(value);
    const [dx, dy] = [px(xaxis, xValue, bar), px(yaxis, yValue, bar)];
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx < 0 || dy < 0 ||
      dx > xaxis._length || dy > yaxis._length) return null;
    const box = plot.getBoundingClientRect();
    const x = box.left + xaxis._offset + dx, y = box.top + yaxis._offset + dy;
    return plot.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  }
}
