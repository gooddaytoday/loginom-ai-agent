import {createHash} from 'node:crypto';
import {requireTreeCalculator, treeExpressionButtons, verifyTreeCalculatorSource} from './trees-calculatortree-parameters.mjs';

const need = requireTreeCalculator;
const stage = 'tree_calculator';
const initialStages = ['tree_input_mapping', stage];
const destinations = ['tree_output_mapping', 'done'];
const owned = snapshot => snapshot.prepared_node_context?.verified === true
  && snapshot.prepared_node_context.surface === 'wizard' && snapshot.wizard?.status === 'observed';
const identity = snapshot => ({node: snapshot.prepared_node_context, root: snapshot.wizard.root_ref});
const inventoryReady = snapshot => owned(snapshot) && snapshot.wizard.stage === stage
  && snapshot.node_tree_calculator?.verified === true;

export const treeCalculatorOpening = {
  condition: 'owned tree calculator wizard',
  ready: snapshot => owned(snapshot) && initialStages.includes(snapshot.wizard.stage),
};

function control(snapshot, tid, verb) {
  const matches = snapshot.ui.elements.filter(element => element.tid === tid && element.allowed_actions.includes(verb));
  need(matches.length === 1, 'Expected one owned tree calculator control: ' + tid);
  return matches[0];
}

function advance(channel, snapshot, expectedStage) {
  return channel.perform({
    condition: 'advance the owned tree calculator wizard',
    initialObservation: snapshot,
    ready: owned,
    identity,
    resolve: state => ({
      verb: 'wizard_step',
      ref: control(state, state.wizard.root_tid + ';btnNext', 'wizard_step').ref,
      expected_stage: expectedStage,
    }),
  });
}

function expressionState(expressions) {
  return expressions.map(({id, name, label, type, description, replace, intermediate, cached, code}) =>
    ({id, name, label, type, description, replace, intermediate, cached, code}));
}

export async function configureTreeCalculator(channel, parameters, {request}) {
  let snapshot = await channel.observe(treeCalculatorOpening);
  if (snapshot.wizard.stage === 'tree_input_mapping') await advance(channel, snapshot, stage);
  const expression = parameters.tree_expression;
  const observe = condition => channel.observe({condition, readTreeCalculator: true, ready: inventoryReady});
  snapshot = await observe('read the native tree calculator expressions');
  const before = expressionState(snapshot.node_tree_calculator.expressions);
  need(before.every(item => !item.intermediate && !item.cached), 'Tree calculator stage 1 does not support intermediate or cached expressions');
  const name = request.target.kind === 'new' ? 'Expr1' : expression?.name;
  if (expression) {
    const matches = before.filter(item => item.name === name);
    need(matches.length === 1 && (request.target.kind !== 'new' || before.length === 1 && matches[0].code === ''),
      'Expected one unambiguous native tree expression: ' + name);
    const target = matches[0];
    if (snapshot.node_tree_calculator.selected !== target.id) {
      const row = snapshot.node_tree_calculator.expressions.find(item => item.id === target.id);
      need(row?.row_tid, 'Tree calculator expression row is unavailable: ' + name);
      await channel.perform({
        condition: 'select the exact native tree expression',
        initialObservation: snapshot,
        ready: inventoryReady,
        identity,
        resolve: state => ({verb: 'click', ref: control(state, row.row_tid, 'click').ref}),
      });
      snapshot = await observe('verify selected tree expression');
    }
    const originalInventory = JSON.stringify(before);
    const verifySelection = state => {
      const {selected, expressions} = state.node_tree_calculator;
      need(selected === target.id && JSON.stringify(expressionState(expressions)) === originalInventory,
        'Tree calculator expression inventory changed before editing');
    };
    verifySelection(snapshot);
    if (expression.action) {
      const index = before.indexOf(target);
      if (expression.action === 'delete') {
        before.splice(index, 1);
      } else {
        const next = index + (expression.action === 'move_up' ? -1 : 1);
        need(next >= 0 && next < before.length, 'Tree calculator expression is already at the requested edge');
        [before[index], before[next]] = [before[next], before[index]];
      }
      const button = treeExpressionButtons[expression.action];
      await channel.perform({
        condition: 'apply the requested operation to the selected tree expression',
        initialObservation: snapshot,
        ready: inventoryReady,
        identity,
        resolve: state => {
          verifySelection(state);
          return {verb: 'click', ref: control(state, state.wizard.root_tid + ';CalcTreeWizard;' + button, 'click').ref};
        },
      });
      snapshot = await observe('verify native tree expression list after the operation');
    } else if (target.code !== expression.code) {
      const findEditor = state => control(state, state.wizard.root_tid + ';CalcTreeWizard;cmpExpression', 'replace_expression');
      await channel.perform({
        condition: 'enter native tree calculator JavaScript',
        initialObservation: snapshot,
        ready: inventoryReady,
        identity,
        resolve: state => {
          const editor = findEditor(state);
          const document = editor.calculator_editor?.document;
          need(state.node_tree_calculator.selected === target.id && editor.calculator_editor?.mode === 'javascript'
            && document?.full_text_verified === true && document.text === target.code,
          'Owned tree calculator JavaScript document changed');
          return {verb: 'replace_expression', ref: editor.ref, text: expression.code};
        },
      });
      target.code = expression.code;
      snapshot = await observe('verify exact tree calculator text and unchanged adjacent expressions');
    }
  }
  const observed = expressionState(snapshot.node_tree_calculator.expressions);
  need(JSON.stringify(observed) === JSON.stringify(before), 'Tree calculator expressions or order differ from the requested edit');
  for (const item of observed) verifyTreeCalculatorSource(item.code);
  const configuration = {verified: true, node_context: snapshot.prepared_node_context,
    expressions: observed.map(({id, code, ...item}) => ({...item, source_sha256: createHash('sha256').update(code).digest('hex')}))};
  if (request.finish === 'close') return {verified: true, cleanup_complete: true, effect_possible: !!expression, configuration};
  await advance(channel, snapshot, destinations);
  snapshot = await channel.observe({condition: 'tree calculator validation destination',
    ready: state => owned(state) && destinations.includes(state.wizard.stage)});
  if (snapshot.wizard.stage === 'tree_output_mapping') {
    await advance(channel, snapshot, 'done');
    await channel.observe({condition: 'tree calculator completion', ready: state => owned(state) && state.wizard.stage === 'done'});
  }
  return {verified: true, cleanup_complete: true, effect_possible: true, configuration,
    validation: {status: 'accepted_by_loginom_next'}};
}
