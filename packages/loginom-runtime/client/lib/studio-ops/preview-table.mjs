import {previewOperation, shape, str, bool, count, row, name, nullable, names, columnChanges, copyOutput}
  from './preview-structured.mjs';
import {previewSurface, runPreviewTable} from './preview-table-browser.mjs';
import {tableFormSurface, runPreviewForm} from './preview-table-form-browser.mjs';

export {previewStructuredOp} from './preview-structured.mjs';

const mode = {enum: ['grid','form']};
const direction = {enum: ['up','down']};
const step = {enum: ['first','prev','next','last']};
const selection = shape({type: nullable(str), cells: {type: 'array', items: shape({row, column: name})}});
const display = {is_null: bool, value_truncated: bool, contains_replacement: bool};
const column = shape({index: count, name, label: str, data_type: nullable(str), visible: bool,
  locked: bool, group: {enum: ['locked','normal']}});
const cell = shape({column: name, display_text: str, ...display});
const field = shape({position: row, name, label: str, data_type: nullable(str), display_value: nullable(str),
  highlighted: bool, ...display});
const common = {total_rows: count, visible_rows_count: count, selected_row: nullable(row),
  total_label: nullable(str), selection};
const grid = {...common, view_mode: {const: 'grid'}, columns: {type: 'array', items: column},
  sample: {type: 'array', items: shape({row, cells: {type: 'array', items: cell}})}};
const form = {...common, view_mode: {const: 'form'}, show_display_name: bool, show_name: bool,
  row_number: nullable(row), row_input_text: str, row_count_label: str,
  nav_buttons: shape({first_disabled: bool, prev_disabled: bool, next_disabled: bool, last_disabled: bool}),
  search: shape({display_name_query: str, name_query: str, matches_count: count,
    current_match_index: nullable(row), up_disabled: bool, down_disabled: bool}),
  fields: {type: 'array', items: field}, fields_total: count, fields_truncated: bool};
const optional = {...copyOutput, readonly_edit_unchanged: bool, response_truncated: bool};
const boundedText = {...str, maxLength: 1024};
const surface = `(rt,p) => (${previewSurface})(rt,p,${tableFormSurface},null)`;

export const previewTableOp = previewOperation({
  type: 'table',
  actions: {
    read: shape({sample_rows: {...count, maximum: 50}}, []),
    set_mode: shape({view_mode: mode}),
    configure_columns: shape({...columnChanges, lock_columns: names, unlock_columns: names,
      move_column: shape({column: name, target: name, position: {enum: ['before','after']}})}, []),
    form_navigate: shape({step, row_input: boundedText, commit: {enum: ['enter','blur','keep']}}, []),
    form_search: shape({field: {enum: ['display_name','name']}, query: boundedText,
      clear: bool, navigate: {enum: ['next','prev']}}, []),
    form_configure: shape({show_display_name: bool, show_name: bool,
      move_field: shape({name, direction, steps: {...row, maximum: 50}}, ['name','direction'])}, []),
    select_and_copy: shape({surface: mode, row, rows: {type: 'array', items: row, minItems: 2, maxItems: 2},
      columns: names, copy: bool, focus_toolbar: bool, probe_readonly_edit: {enum: ['delete','paste']}}, ['surface']),
  },
  outputs: [shape({...grid, ...optional}, Object.keys(grid)), shape({...form, ...optional}, Object.keys(form))],
  headless: q => q.action === 'select_and_copy' && (q.copy === true || q.probe_readonly_edit === 'paste'),
  handlers: [surface, runPreviewTable, runPreviewForm],
  validate(q) {
    if (q.action === 'form_navigate' && (Boolean(q.step) === (q.row_input !== undefined) || q.step && q.commit)
      || q.query !== undefined && q.clear
      || q.row !== undefined && q.rows || q.rows && q.rows[0] > q.rows[1]
      || q.surface === 'form' && (q.rows || q.probe_readonly_edit)
      || q.focus_toolbar && (!q.copy || q.probe_readonly_edit)
      || q.show_display_name === false && q.show_name === false
      || q.show_columns?.some(c => q.hide_columns?.includes(c))
      || q.lock_columns?.some(c => q.unlock_columns?.includes(c)))
      throw Error('PREVIEW_INVALID_ARGUMENTS');
  },
});
