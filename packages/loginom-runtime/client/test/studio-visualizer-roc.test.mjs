import assert from 'node:assert/strict';
import test from 'node:test';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {modelFixture} from './studio-visualizer-regression.test.mjs';

test('Dock exposes binary classification with all nine charts and eight cutoff rules',()=>{
  const op = findStudioOp('dock_visualizer_binary_classification');
  assert.equal(op?.action.action_key, 'visualizer.binary_classification');
  assert.equal(typeof op.verifyCode, 'function');
  assert.ok(op.enabled({userProfile:true}));
  assert.ok(Buffer.byteLength(op.tool.description) <= 1024);
  assert.deepEqual(op.tool.inputSchema.properties.cutoff_type.oneOf[0], {
    type: 'integer',
    minimum: 0,
    maximum: 8,
    description: 'Cutoff code: 0, 1, 2, 3, 5, 6, 7, or 8 (4 is unused).',
  });
  assert.equal(op.tool.inputSchema.properties.chart_type.oneOf[1].enum.length, 9);
});

function rocFixture({trained = true, testSet = true, acceptsCutoff = true, hideEmptyPlot = false} = {}) {
  const cutoffCodes = [0,1,2,3,5,6,7,8];
  const ui = modelFixture({kind: 'roc', trained, setup({ui, base, report, control, grid, combo, toggle, onClick}) {
    const {addElement, page} = ui;
    const tid = report.getAttribute('data-tid');
    let chartType = '0', manual = 0.5;
    const chart = control('rgpROCChartType');
    const radios = Array.from({length: 9}, (_, code) => {
      const id = 'radiofield' + (code ? '-' + code : '');
      const el = addElement(chart.el.dom, 'button', {tid: tid + ';rgpROCChartType;' + id});
      onClick(el, () => { chartType = String(code); });
      return {inputValue: String(code), getValue: () => chartType === String(code), el: {dom: el}};
    });
    chart.getBoxes = () => radios;
    const checkbox = (id, value, disabled = false, change = () => {}) => {
      const cmp = control(id, {getValue: () => value, disabled});
      const display = addElement(cmp.el.dom, 'span', {tid: tid + ';' + id + ';DisplayEl'});
      const input = addElement(cmp.el.dom, 'input', {tid: tid + ';' + id + ';InputEl'});
      onClick(input, () => assert.fail('DisplayEl owns the checkbox click'));
      onClick(display, () => { value = !value; change(); });
      return cmp;
    };
    const hidePlot = () => hideEmptyPlot && !trainBox.getValue() && !testBox.getValue();
    const refreshPlot = () => {
      plotRoot.el.dom.style.display = hidePlot() ? 'none' : '';
      plotMessage.el.dom.style.display = hidePlot() ? '' : 'none';
    };
    const trainBox = checkbox('chkDataSetTrain', true, false, refreshPlot);
    const testBox = checkbox('chkDataSetTest', testSet, !testSet, refreshPlot);
    checkbox('chkProbCorrection', false);
    const cumulative = checkbox('chkCumulative', false);
    const ranges = combo('cbxNBins', [0,1,2].map(Value => ({Value})), 'Value', 0);
    ranges.isDisabled = () => !['5','6','7'].includes(chartType) || cumulative.getValue();
    const cutoff = combo('cbxCutoffType', cutoffCodes.map(Value => ({Value})), 'Value', 0);
    const input = control('fldUserCutoff', {isDisabled: () => cutoff.getValue() !== 1});
    control('spnUserCutoff', {getValue: () => manual, isDisabled: input.isDisabled});
    input.inputEl = {dom: addElement(input.el.dom, 'input', {tid: tid + ';fldUserCutoff;InputEl'})};
    let focus = false, typed;
    onClick(input.inputEl.dom, () => { focus = true; ui.document.activeElement = input.inputEl.dom; });
    page.keyboard = {
      insertText(value) { assert.ok(focus); typed = Number(value.replace(',', '.')); },
      press(key) {
        assert.ok(focus);
        if (key === 'Tab') {
          if (acceptsCutoff) manual = Number(typed.toFixed(4));
          focus = false;
        }
      },
    };
    for (const [id, splitter] of [['pnlSettings', 'bordersplitter'], ['pnlRatings', 'bordersplitter-1']]) {
      const panel = control(id, {collapsed: false});
      const split = addElement(report, 'div', {tid: tid + ';pnl;' + splitter});
      onClick(addElement(split, 'button', {className: 'x-collapse-el'}), () => {
        panel.collapsed = !panel.collapsed;
        for (const el of [panel.el.dom, ...panel.el.dom.children]) {
          el.style.display = panel.collapsed ? 'none' : '';
        }
      });
    }
    const confusion = toggle('btnConfusionMatrixSwitch', false);
    const recognition = toggle('btnRecognitionTableSwitch', false);
    const threshold = () => cutoff.getValue() === 1 ? manual : (cutoff.getValue() + 1) / 10;
    grid('grdParams', () => trained && !hidePlot() ? [
      {Name: 'Значение', ValueTrain: threshold(), ValueTest: testSet ? threshold() : null, Category: 0},
    ] : []);
    grid('trpConfusionMatrix', () => trained ? [
      {text: 'Событие', IsEvent: true, DataSet: 0, Event: confusion.pressed ? 13 : 26, NonEvent: 0, Total: 50},
    ] : []);
    const rec = grid('grdRecognition', trained ? [
      {DataSetCaption: 'Обучение', Recognized: 28, All: 50, RecognizedProportion: 0.56},
    ] : [], {colRecognized: 'Recognized'});
    for (const id of ['trpConfusionMatrix', 'grdRecognition', 'btnConfusionMatrixSwitch', 'btnRecognitionTableSwitch']) {
      const cmp = base.Items[id];
      base.Items.pnlRatings.el.dom.appendChild(cmp.el.dom);
      cmp.el.dom.id = id;
      ui.components.set(id, cmp);
      delete base.Items[id];
    }
    rec.getView = () => ({getCell: () => ({textContent: recognition.pressed ? '28/50' : '56%'})});
    control('txtChartTitle', {getText: () => 'Диаграмма ' + chartType});
    control('txtSubtitleEvent', {getText: () => 'Событие'});
    const plotRoot = control('cmpPlotArea');
    const plotMessage = control('cmpPlotMessage', {getText: () => 'Выберите выборку'});
    refreshPlot();
    const plot = addElement(plotRoot.el.dom, 'div', {className: 'js-plotly-plot'});
    const train = {name: 'Обучение', x: [0,0.5,1], y: [0,0.75,1]};
    plot.data = trained ? [train, ...(testSet ? [{name: 'Тест', x: [0,1], y: [0,1]}] : [])] : [];
    plot._fullLayout = {annotations: [{text: 'AUC', x: 0.5, y: 1}],
      xaxis: {title: {text: 'FPR'}, range: [0,1], fixedrange: true}, yaxis: {scaleanchor: 'x'}};
    plot._context = {scrollZoom: false, displayModeBar: false, doubleClick: 'reset'};
    const legend = addElement(plot, 'div', {className: 'legend'});
    const entry = addElement(legend, 'div', {className: 'traces'});
    entry.__data__ = [{trace: {index: 0}}];
    onClick(entry, () => { train.visible = train.visible === 'legendonly' ? true : 'legendonly'; });
  }});
  return ui;
}

async function roc(ui, options) {
  const result = await ui.run(options);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual([result.output.package_saved, result.output.save, result.output.save_as, result.output.wizard],
    [false, 0, 0, 0]);
  return result.output.report;
}

test('reads and selects each typed chart, retaining Plotly summaries when both datasets are off', async () => {
  const ui = rocFixture();
  const names = ['roc','pr','base_metrics','accuracy','balance','recognized_events','lift','response','gain'];
  for (let i = 0; i < names.length; i++) {
    const report = await roc(ui, {action: 'configure', chart_type: i % 2 ? i : names[i]});
    assert.equal(report.chart_code, i);
    assert.equal(report.chart_type, names[i]);
    assert.equal(report.title, 'Диаграмма ' + i);
  }
  const report = await roc(ui, {action: 'configure', train: false, test: false, probability_correction: true});
  assert.equal(report.train, false);
  assert.equal(report.test, false);
  assert.equal(report.probability_correction, true);
  assert.equal(report.plot.series_total, 2);
  assert.equal(report.plot_message, null);
  assert.deepEqual(report.plot.series[0].last, [1,1]);
  assert.equal(report.plot.xaxis.title, 'FPR');
  assert.equal(report.plot.yaxis.scaleanchor, 'x');
  assert.equal(report.plot.annotations[0].text, 'AUC');
  assert.equal(report.plot.context.scrollZoom, false);
  assert.equal(ui.clicks.filter(tid => tid.endsWith(';DisplayEl')).length, 3);
});

test('reads the plot message and empty parameters when both datasets are off', async () => {
  const ui = rocFixture({hideEmptyPlot: true});
  const report = await roc(ui, {
    action: 'configure', train: false, test: false, cutoff_type: 'manual', manual_cutoff: 0.25,
  });
  assert.equal(report.train, false);
  assert.equal(report.test, false);
  assert.equal(report.manual_cutoff, 0.25);
  assert.deepEqual(report.effective_cutoff, {train: null, test: null});
  assert.equal(report.plot, null);
  assert.equal(report.plot_message, 'Выберите выборку');
  assert.deepEqual(report.params, []);
});

test('sets each cutoff rule and confirms a manual cutoff in the slider and score grid', async () => {
  const ui = rocFixture();
  for (const cutoff_type of [0,1,2,3,5,6,7,8]) {
    const report = await roc(ui, {action: 'configure', cutoff_type});
    assert.equal(report.cutoff_code, cutoff_type);
  }
  const report = await roc(ui, {action: 'configure', cutoff_type: 'manual', manual_cutoff: 0.37});
  assert.equal(report.manual_cutoff, 0.37);
  assert.deepEqual(report.effective_cutoff, {train: 0.37, test: 0.37});
  assert.equal(report.params[0].ValueTrain, 0.37);
  await assert.rejects(ui.run({action: 'configure', cutoff_type: 4}), /enum|shape/);
  await assert.rejects(ui.run({action: 'configure', cutoff_type: 'balance', manual_cutoff: 0.37}), /manual cutoff/);
});

test('keeps a rejected manual value unconfirmed and returns to the scenario', async () => {
  const ui = rocFixture({acceptsCutoff: false});
  const result = await ui.run({action: 'configure', cutoff_type: 'manual', manual_cutoff: 0.37});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'VISUALIZER_UNCONFIRMED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.controller.FController, ui.scenario);
});

test('confirms the four-decimal manual cutoff committed on blur', async () => {
  const ui = rocFixture();
  const report = await roc(ui, {action: 'configure', cutoff_type: 'manual', manual_cutoff: 0.123456});
  assert.equal(report.manual_cutoff, 0.1235);
  assert.deepEqual(report.effective_cutoff, {train: 0.1235, test: 0.1235});
});

test('configures ranges, count/fraction units, panels and legend visibility', async () => {
  const ui = rocFixture();
  for (const bins of [10,20,50]) {
    const report = await roc(ui, {action: 'configure', chart_type: 'lift', bins});
    assert.equal(report.bins, bins);
  }
  await assert.rejects(ui.run({action: 'configure', chart_type: 'lift', bins: 15}), /bins must be 10, 20, or 50/);
  const compressed = await roc(ui, {action: 'configure', cumulative: true, confusion_units: 'count',
    recognition_units: 'fraction', show_ratings: false, show_settings: false, legend: {series_index: 0, visible: false}});
  assert.equal(compressed.cumulative, true);
  assert.equal(compressed.confusion_units, 'count');
  assert.equal(compressed.confusion_matrix[0].Event, 13);
  assert.equal(compressed.recognition_units, 'fraction');
  assert.equal(compressed.recognition[0].display_text, '28/50');
  assert.equal(compressed.recognition[0].RecognizedProportion, 0.56);
  assert.equal(compressed.show_settings, false);
  assert.equal(compressed.show_ratings, false);
  assert.equal(compressed.plot.series[0].visible, 'legendonly');
  const percent = await roc(ui, {action: 'configure', show_settings: true, show_ratings: true, cumulative: false,
    confusion_units: 'percent', recognition_units: 'percent', legend: {series_index: 0, visible: true}});
  assert.equal(percent.confusion_matrix[0].Event, 26);
  assert.equal(percent.show_settings, true);
  assert.equal(percent.show_ratings, true);
  assert.equal(percent.recognition[0].display_text, '56%');
  assert.equal(percent.plot.series[0].visible, true);
});

test('accepts 100/0 and inspects an untrained shell only with explicit opt-in', async () => {
  const justTrain = rocFixture({testSet: false});
  assert.equal((await roc(justTrain)).plot.series_total, 1);
  assert.equal((await justTrain.run({action: 'configure', test: true})).error.code, 'VISUALIZER_SETTING_UNAVAILABLE');
  const untrained = rocFixture({trained: false});
  assert.equal((await untrained.run()).error.code, 'VISUALIZER_INACTIVE');
  assert.deepEqual(untrained.clicks, []);
  const shell = await roc(untrained, {allow_untrained: true});
  assert.equal(shell.params_total, 0);
});
