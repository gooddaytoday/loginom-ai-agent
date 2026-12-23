export function rocSurface(ui) {
  const {
    rt, args, q, base, provider, trained, reportRoot, dom, usable, item, suffix, button, val, data, safe,
    storeRows, columns, colId, cell, combo, click, unavailable, done,
  } = ui;
  const control = id => item(id) ?? rt.native(suffix(reportRoot, id)) ?? base.FView?.down?.('#' + id)
    ?? rt.native(rt.one([...reportRoot.querySelectorAll('[data-tid]')].filter(el =>
      (el.getAttribute('data-tid') ?? '').endsWith(';' + id)), id));
  const chartGroup = control('rgpROCChartType');
  const radios = chartGroup?.getBoxes?.() ?? chartGroup?.items?.items ?? [];
  const selectedChart = () => radios.find(radio => val(radio) === true)?.inputValue ?? null;
  const cutoff = control('cbxCutoffType'), slider = control('spnUserCutoff'), input = control('fldUserCutoff');
  const bins = [10, 20, 50];
  const checkboxes = {train: 'chkDataSetTrain', test: 'chkDataSetTest', probability_correction: 'chkProbCorrection',
    cumulative: 'chkCumulative'};
  const panels = {show_settings: 'pnlSettings', show_ratings: 'pnlRatings'};
  const units = {confusion_units: ['btnConfusionMatrixSwitch', 'count'], recognition_units: ['btnRecognitionTableSwitch', 'fraction']};
  const shown = cmp => cmp ? !Boolean(cmp.getCollapsed?.() ?? cmp.collapsed) : null;
  const plotRoot = dom(control('cmpPlotArea'));
  const plot = rt.visible(plotRoot) ? rt.one(rt.all('.js-plotly-plot', plotRoot), 'ROC plot') : null;
  const curves = Array.isArray(plot?.data) ? plot.data : [];
  const paramsGrid = control('grdParams');
  const paramsRows = () => storeRows(paramsGrid?.getStore?.());
  const isVisible = curve => curve.visible ?? true;
  const numeric = value => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !/^[+-]?\d+(?:[.,]\d+)?%?$/.test(value.trim())) return null;
    return Number(value.trim().replace(',', '.').replace('%', '')) / (value.trim().endsWith('%') ? 100 : 1);
  };
  const effective = (rows = paramsRows()) => {
    const row = rows?.find(record => data(record, 'Name') === 'Значение');
    return [numeric(data(row, 'ValueTrain')), numeric(data(row, 'ValueTest'))];
  };
  const near = (a, b) => a !== null && Math.abs(a - b) < 0.0000051;
  const noDatasets = val(control('chkDataSetTrain')) === false && val(control('chkDataSetTest')) === false;

  if (args.step === 'option') {
    const field = args.field, value = q[field];
    if (field === 'chart_type') {
      const code = String(typeof value === 'string' ? provider.charts.indexOf(value) : value);
      if (String(selectedChart()) === code) return done;
      const radio = radios.find(radio => String(radio.inputValue) === code);
      return usable(radio) ? click(suffix(dom(radio), 'DisplayEl') ?? dom(radio)) : unavailable;
    }
    if (Object.hasOwn(checkboxes, field)) {
      const cmp = control(checkboxes[field]);
      if (val(cmp) === value) return done;
      if (!usable(cmp)) return unavailable;
      const display = suffix(dom(cmp), 'DisplayEl');
      return click(display ?? (field === 'cumulative' ? dom(cmp) : null));
    }
    if (Object.hasOwn(panels, field)) {
      const cmp = control(panels[field]);
      if (shown(cmp) === value) return done;
      const splitter = suffix(reportRoot, field === 'show_settings' ? 'bordersplitter' : 'bordersplitter-1');
      const root = splitter ?? dom(cmp);
      const toggle = root && rt.one(rt.all('.x-collapse-el', root), panels[field]);
      return usable(cmp) ? click(toggle) : unavailable;
    }
    if (Object.hasOwn(units, field)) {
      const [id, pressedUnit] = units[field];
      return button(control(id), value === pressedUnit);
    }
    if (field === 'bins') return combo(control('cbxNBins'), bins.indexOf(value));
    if (field === 'cutoff_type') {
      const code = typeof value === 'number' ? value : Number(Object.keys(provider.cutoffs)
        .find(key => provider.cutoffs[key] === value));
      return combo(cutoff, code);
    }
    if (field === 'manual_cutoff') {
      if (val(cutoff) !== 1 || !usable(input) || !usable(slider)) return unavailable;
      const editor = input.inputEl?.dom ?? suffix(dom(input), 'InputEl');
      if (args.checkFocus) return {focused: !!editor && document.activeElement === editor};
      const rows = paramsRows(), modes = effective(rows);
      const sliderValue = numeric(val(slider));
      const expected = Math.round(value * 10000) / 10000;
      const ratingsAgree = modes.some(mode => mode !== null)
        && modes.every(mode => mode === null || near(mode, expected));
      if (sliderValue !== null && Math.abs(sliderValue - expected) < 1e-8
        && (ratingsAgree || (noDatasets && !rows?.length))) return done;
      const target = click(editor);
      return target.point ? {...target, input: String(value).replace('.', input.decimalSeparator ?? ',')} : target;
    }
    if (field === 'legend') {
      const curve = curves[value.series_index];
      if (!curve || isVisible(curve) === false) return unavailable;
      if ((isVisible(curve) === true) === value.visible) return done;
      const traces = rt.all('.legend', plot).flatMap(root => rt.all('.traces', root));
      const target = rt.one(traces.filter(trace => {
        // Plotly's legend datum identifies the trace even when entries are grouped or hidden.
        const entry = Array.isArray(trace.__data__) ? trace.__data__[0] : trace.__data__;
        return (entry?.trace?.index ?? entry?.curveNumber) === value.series_index;
      }), 'ROC legend series');
      return click(target && (rt.one(rt.all('.legendtoggle', target), 'legend toggle') ?? target));
    }
  }

  const charts = provider.charts, chartCode = selectedChart();
  const confusion = control('trpConfusionMatrix');
  const recognition = control('grdRecognition');
  const grids = [paramsRows(), storeRows(confusion?.getStore?.()), storeRows(recognition?.getStore?.())];
  if (trained && (chartCode === null || grids.some(rows => !rows) || (!noDatasets && (!plot || !grids[0].length))))
    return null;
  const [params, matrix, recognized] = grids.map(rows => rows ?? []);
  const short = value => typeof value === 'string' ? value.slice(0, 256) : safe(value);
  const fields = (row, keys) => Object.fromEntries(keys.map(key => [key, short(data(row, key))]));
  const title = id => {
    const cmp = control(id), el = dom(cmp);
    return short(cmp?.getText?.() ?? (el ? rt.text(el) : null));
  };
  const pressed = id => control(id)?.pressed ?? null;
  const recognitionColumn = columns(recognition).find(col => colId(col) === 'colRecognized');
  const count = pressed('btnConfusionMatrixSwitch'), fraction = pressed('btnRecognitionTableSwitch');
  const layout = plot?._fullLayout, context = plot?._context;
  const axis = value => value ? {
    title: short(value.title?.text ?? value.title),
    range: Array.isArray(value.range) ? value.range.slice(0, 2).map(short) : null,
    fixedrange: short(value.fixedrange), scaleanchor: short(value.scaleanchor),
  } : null;
  const values = effective(params);
  return {
    chart_type: charts[chartCode] ?? null, chart_code: chartCode === null ? null : Number(chartCode),
    title: title('txtChartTitle'), event: title('txtSubtitleEvent'),
    ...Object.fromEntries(Object.entries(checkboxes).map(([field, id]) => [field, val(control(id))])),
    ...Object.fromEntries(Object.entries(panels).map(([field, id]) => [field, shown(control(id))])),
    bins: bins[val(control('cbxNBins'))] ?? null,
    cutoff_type: provider.cutoffs[val(cutoff)] ?? null, cutoff_code: val(cutoff),
    manual_cutoff: val(cutoff) === 1 ? numeric(val(slider)) : null,
    effective_cutoff: {train: values[0], test: values[1]},
    params: params.slice(0, 40).map(row => fields(row, ['Name', 'ValueTrain', 'ValueTest', 'Category'])),
    params_total: params.length,
    confusion_units: count === null ? null : count ? 'count' : 'percent',
    confusion_matrix: matrix.slice(0, 12).map(row => fields(row, ['text', 'DataSet', 'IsEvent', 'Event', 'NonEvent', 'Total'])),
    confusion_total: matrix.length,
    recognition_units: fraction === null ? null : fraction ? 'fraction' : 'percent',
    recognition: recognized.slice(0, 4).map(row => {
      const el = cell(recognition, row, recognitionColumn);
      return {...fields(row, ['DataSetCaption', 'Recognized', 'All', 'RecognizedProportion']),
        display_text: el ? short(rt.text(el)) : null};
    }),
    recognition_total: recognized.length,
    plot_message: rt.visible(dom(control('cmpPlotMessage'))) ? title('cmpPlotMessage') : null,
    plot: plot ? {
      series_total: curves.length,
      series: curves.slice(0, 24).map((curve, index) => {
        const length = Math.max(curve.x?.length ?? 0, curve.y?.length ?? 0);
        const point = i => [short(curve.x?.[i]), short(curve.y?.[i])];
        return {index, name: short(curve.name), visible: isVisible(curve), point_count: length,
          first: length ? point(0) : null, last: length ? point(length - 1) : null,
          marker_points: curve.mode === 'markers' && length <= 4 ? Array.from({length}, (_, i) => point(i)) : []};
      }),
      annotations: (layout?.annotations ?? []).slice(0, 12).map(a => ({
        text: short(a.text), x: short(a.x), y: short(a.y), xref: short(a.xref), yref: short(a.yref),
      })),
      xaxis: axis(layout?.xaxis), yaxis: axis(layout?.yaxis),
      context: context ? {scrollZoom: short(context.scrollZoom), displayModeBar: short(context.displayModeBar),
        doubleClick: short(context.doubleClick)} : null,
    } : null,
  };
}
