/** Shared 02/03 contract. Runtime publication of node.apply belongs to 03. */
export type NodeType = 'control.loop' | 'control.supernode' | 'control.supernode_output' | 'imports.database' | 'imports.warehouse' | 'variables.replace' | 'variables.column_union' | 'variables.calculator' | 'variables.from_table' | 'variables.to_table' | 'variables.user' | 'research.quality' | 'imports.lgd' | 'exports.lgd' | 'preprocessing.coarse_classes' | 'research.factor_analysis' | 'trees.from_table' | 'trees.to_json' | 'datamining.assn_rules' | 'transform.ungroup_data' | 'preprocessing.smoothing' | 'preprocessing.binning' | 'research.auto_correlation' | 'exports.excel' | 'trees.from_json' | 'trees.to_table' | 'preprocessing.elim_outlier' | 'datamining.neural_net_class' | 'datamining.log_regression' | 'research.corr_analysis' | 'preprocessing.sampling' | 'preprocessing.data_partition' | 'imports.excel' | 'integration.rest_request' | 'datamining.lin_regression' | 'datamining.clustering' | 'exports.text' | 'transform.collapse_columns' | 'preprocessing.data_recovery' | 'transform.date_time' | 'transform.sliding_window' | 'imports.text' | 'transform.calculator' | 'transform.reform_columns'
  | 'research.duplicates' | 'transform.replace_columns' | 'transform.filter_data' | 'transform.group_data' | 'transform.sorting'
  | 'transform.enrich_data' | 'transform.join_data' | 'transform.union_data' | 'transform.cross_table' | 'programming.javascript' | 'programming.python';
export interface WorkflowRef { workflow_id: string; tab_tid: string; prefix: string; navigation_path: {tid: string; label: string}[] }
export interface NodeRef { document_id: string; workflow_id: string; node_id: string }
export interface Position { x: number; y: number }
export type NodeTarget<T extends NodeType = NodeType> =
  | {kind: 'new'; type: T; label?: string; position: Position}
  | {kind: 'existing'; type: T; ref: NodeRef; label?: string; position?: Position};
export interface InputLink { source: NodeRef; output: number; input: number; replace_existing?: boolean }
export interface VariableInputLink extends Omit<InputLink, 'replace_existing'> { kind: 'variables' | 'control' }
export interface VariableBinding { parameter: string; variable: {kind: 'variables' | 'control'; input: number; name: string} }
export interface VariableBindingReadback extends VariableBinding {
  mode: 'variable'; row_id: string;
  variable: VariableBinding['variable'] & {id: number} & (
    {type: 'integer' | 'string' | 'boolean'; is_null: false}
    | {kind: 'control'; input: 0; type: 'real'; is_null: boolean}
    | {kind: 'control'; input: 0; type: 'datetime'; is_null: false});
  source: {ref: NodeRef; type: NodeType; output: number; variable_id: number};
  input_port_guid: string; connected: true; verified: true;
}
export interface NodeTargetRequest<T extends NodeType = NodeType> {
  document_id: string; workflow_ref: WorkflowRef; target: NodeTarget<T>; inputs: InputLink[]; variable_inputs?: VariableInputLink[];
}
export interface FieldRef { schema_id: string; field_id: string }
/** Refers to this operation's fully configured source, resolved locally before mapping. */
export interface ConfiguredFieldRef { kind: 'configured_field'; name: string }
export interface PortMapping {
  direction: 'input' | 'output'; kind?: 'variables' | 'control'; port: number; autosync?: boolean;
  fields?: {source: FieldRef | ConfiguredFieldRef; name?: string; label?: string; excluded?: boolean}[];
  changes?: PortMapping['fields'];
}
/** Each handler binds and validates P through its pinned local JSON schema. */
export interface NodeApplyRequest<T extends NodeType, P> extends NodeTargetRequest<T> {
  operation_id: string; contract_revision: string; mode: string; parameters: P;
  bindings?: VariableBinding[];
  mappings: PortMapping[]; finish: 'done' | 'execute' | 'close';
  read: {ports: number[]; variable_ports?: number[]; sample_rows: number; require_exact_numbers: boolean; coverage?: 'sample' | (T extends 'transform.collapse_columns' | 'transform.cross_table' ? 'full' : never)};
  budgets: {configure_ms: number; execute_ms: number; total_ms: number};
}
export interface NodeHandler<T extends NodeType, P> {
  type?: T; revision: string; modes: readonly string[]; parameter_schema?: object;
  binding_schema?: object;
  output_wizard?: 'embedded' | 'separate';
  /** Host-only JavaScript lifecycle: await materialization before output mapping. */
  materialize_output?: boolean;
  /** Must reject invalid/unsupported parameters before the graph phase. */
  validate(parameters: unknown, mode: string, request?: NodeApplyRequest<T, P>): P | void;
  /** Runs inside the caller's gate, journal, deadline and cancellation scope. */
  configure(context: NodeProcedureContext, parameters: P): Promise<VerifiedNodePhase>;
  /** Pure projection of accepted receipts; never executes or rereads the UI. */
  configurationReadback?(context: {node: NodeRef; operation_id: string;
    phases: Array<PhaseReceipt & {value: VerifiedNodePhase}>}): LoopForConfigurationReadback | LoopConfigurationReadback | VariablesCalculatorConfigurationReadback | DataToVarConfigurationReadback | UserVariablesConfigurationReadback | AssnRulesConfigurationReadback | QualityConfigurationReadback | TextImportConfigurationReadback | CalculatorConfigurationReadback | JavascriptConfigurationReadback | GroupingConfigurationReadback | VariablesToTableConfigurationReadback | SortingConfigurationReadback | CollapseConfigurationReadback | MissingValuesConfigurationReadback | ExternalReplacementConfigurationReadback | ReplacementConfigurationReadback | DuplicatesConfigurationReadback | EnrichConfigurationReadback | JoinConfigurationReadback | CrossTableConfigurationReadback | AutoCorrelationConfigurationReadback | CorrAnalysisConfigurationReadback | PythonConfigurationReadback | FactorAnalysisApplyConfigurationReadback | FactorAnalysisModesConfigurationReadback | CorrAnalysisRanksConfigurationReadback | FactorAnalysisConfigurationReadback | ClusteringConfigurationReadback | ClusteringGmeansConfigurationReadback | ClusteringApplyConfigurationReadback | LinRegressionConfigurationReadback | ElimOutlierConfigurationReadback | ElimOutlierEditConfigurationReadback | NeuralNetClassConfigurationReadback | LogRegressionConfigurationReadback | TreeConversionConfigurationReadback | TreeConfigurationReadback | SamplingModesConfigurationReadback | SamplingUniformConfigurationReadback | CoarseClassesConfigurationReadback | BinningConfigurationReadback | SamplingConfigurationReadback | WarehouseImportConfigurationReadback;
}
export interface VerifiedNodePhase { verified: true; cleanup_complete: true; effect_possible: boolean }
export interface NodeProcedureContext {
  operation: {id: string; [key: string]: unknown}; request: NodeApplyRequest<NodeType, unknown>;
  node: NodeRef | null; execution: NodeExecution; deadline: number;
  signal?: AbortSignal; stopSignal?: AbortSignal; receipt_id?: string;
}
export type PhaseName = 'validate' | 'source' | 'workflow' | 'target' | 'input_mapping' | 'open' | 'configure'
  | 'node_finish' | 'materialization_start' | 'materialization_execute' | 'output_mapping' | 'finish' | 'execute' | 'read';
export interface PhaseReceipt { phase: PhaseName; receipt_id: string; status: 'pending' | 'verified' | 'not_requested'; effect_possible: boolean }
export interface NodeApplyResult {
  operation_id: string; status: 'SUCCEEDED' | 'FAILED' | 'NOT_APPLIED' | 'AMBIGUOUS'; effect_possible: boolean;
  phases: PhaseReceipt[]; node: NodeRef | null;
  replaced_links?: {removed: {source: string; output: number; target: string; input: number}; created: {source: string; output: number; target: string; input: number}}[];
  execution: NodeExecution; output: NodeOutput;
  /** A local node checkpoint never proves that the package was saved. */
  package_saved: false; cleanup_complete: boolean; warnings: string[];
  configuration?: {status: 'applied' | 'discarded' | 'not_requested'; bindings?: VariableBindingReadback[]; variable_mappings?: VariableMappingReadback[]; readback?: LoopForConfigurationReadback | LoopConfigurationReadback | DataToVarConfigurationReadback | UserVariablesConfigurationReadback | QualityConfigurationReadback | TextImportConfigurationReadback | CalculatorConfigurationReadback | JavascriptConfigurationReadback | GroupingConfigurationReadback | VariablesToTableConfigurationReadback | SortingConfigurationReadback | CollapseConfigurationReadback | MissingValuesConfigurationReadback | ExternalReplacementConfigurationReadback | ReplacementConfigurationReadback | DuplicatesConfigurationReadback | EnrichConfigurationReadback | JoinConfigurationReadback | CrossTableConfigurationReadback | AutoCorrelationConfigurationReadback | CorrAnalysisConfigurationReadback | PythonConfigurationReadback | FactorAnalysisApplyConfigurationReadback | FactorAnalysisModesConfigurationReadback | CorrAnalysisRanksConfigurationReadback | FactorAnalysisConfigurationReadback | ClusteringConfigurationReadback | ClusteringGmeansConfigurationReadback | ClusteringApplyConfigurationReadback | LinRegressionConfigurationReadback | ElimOutlierConfigurationReadback | ElimOutlierEditConfigurationReadback | NeuralNetClassConfigurationReadback | LogRegressionConfigurationReadback | TreeConversionConfigurationReadback | TreeConfigurationReadback | SamplingModesConfigurationReadback | SamplingUniformConfigurationReadback | CoarseClassesConfigurationReadback | BinningConfigurationReadback | SamplingConfigurationReadback | WarehouseImportConfigurationReadback};
  checkpoint_kind?: 'local_node_checkpoint' | 'local_node_cancellation' | 'local_node_stopped' | 'local_node_failed';
  persisted_package_verified?: false; pending_phase?: PhaseName | null; error?: NodeError;
}
export interface TextImportConfigurationReadback {
  kind: 'text_import'; scope: 'observed_before_verified_finish'; node: NodeRef;
  receipt_ids: string[]; values_are: 'observed_ui_values'; package_persistence_verified: false;
  source: {source_path: string; connection: string; encoding: string; rows_to_skip: string; first_line_as_title: boolean};
  format: {delimiter: string; text_qualifier: string; null_marker: string; decimal_separator: string; multiple_delimiters?: boolean; date_format?: 'dd/mm/yyyy'|'mm/dd/yyyy'|'yyyy/mm/dd'|'dd/mm/yy'|'mm/dd/yy'|'yy/mm/dd'; date_separator?: '.'|'/'|'\\'|'-'};
  columns: Array<{index: number; name: string; label: string; type: string; data_kind: string; used: boolean}>;
  output_mapping: {port: 0; autosync: boolean;
    fields: Array<{index: number; name: string; label: string; type: string; data_kind: string; source_name: string}>};
}
export interface TextImportDetectionConfigurationReadback extends TextImportConfigurationReadback {
  format: TextImportConfigurationReadback['format'] & {auto_detect_columns?: string; analysis_rows?: string};
}
export interface JavascriptConfigurationReadback {
  kind: 'javascript'; scope: 'observed_after_verified_finish'; node: NodeRef;
  receipt_ids: string[]; values_are: 'independent_owned_source_readback'; schema_mode: 'code' | 'declared';
  columns?: Array<{index: number; name: string; label: string; type: string; data_kind: string;
    usage: string; usage_type: number; default_usage_type: number; required: boolean}>;
  source: {sha256: string; utf8_bytes: number; lf_lines: number};
  settings_preserved: true; wizard_commit_verified: true;
  /** Explicit execution is separate from Loginom's unknown internal Done effects. */
  execution_effects: {explicit_execute_requested: boolean; internal_execution_started: null};
  input_mapping?: {port: 0; autosync: boolean; fields: Array<{index: number; name: string; label: string;
    type: string; data_kind: string; source_name: string}>};
  output_mapping?: {port: 0; autosync: boolean; fields: Array<{index: number; name: string; label: string;
    type: string; data_kind: string; source_name: string; excluded: boolean}>};
  package_persistence_verified: false;
}
export interface JavascriptUnconnectedConfigurationReadback extends JavascriptConfigurationReadback {
  input_state: 'unconnected';
  input_mapping?: {port: 0; autosync: boolean; fields: []; input_state: 'unconnected'; no_incoming_links_verified: true};
}
export interface CalculatorParameters {
  expressions: Array<{target: {kind: 'new'} | {kind: 'existing'; name: string};
    name?: string; label?: string; type?: 'integer' | 'real' | 'string' | 'boolean' | 'datetime';
    formula?: string; replace?: boolean}>;
  /** Complete ordered list of resulting expression names. */
  order?: string[];
}
export interface CalculatorConfigurationReadback {
  kind: 'calculator'; scope: 'observed_before_verified_finish'; node: NodeRef;
  receipt_ids: string[]; values_are: 'observed_ui_values'; package_persistence_verified: false;
  mode: 'expression'; syntax_validation: 'accepted_by_loginom_next';
  expressions: Array<{index: number; name: string; label: string; type: string; formula: string;
    replace: boolean; intermediate: boolean; cached: boolean; description: string}>;
  input_fields: Array<{name: string; label: string; type: string}>;
  input_mapping: {port: 0; autosync: boolean;
    fields: Array<{index: number; name: string; label: string; type: string; data_kind: string; source_name: string; excluded: boolean}>};
  output_mapping: {port: 0; autosync: boolean;
    fields: Array<{index: number; name: string; label: string; type: string; data_kind: string; source_name: string; excluded: boolean}>};
}
export interface GroupingParameters {
  /** Full ordered lists, or both omitted to retain an existing configuration. */
  group_by?: Array<{kind: 'input_field'; name: string}>;
  measures?: Array<{field: {kind: 'input_field'; name: string};
    function: 'sum' | 'count' | 'avg' | 'min' | 'max' | 'median' | 'mode' | 'stddev' | 'null_count' | 'unique_count' | 'first' | 'last' | 'only' | 'concat'; name: string; label: string;
    concat?: {separator: string; wrapper: '' | '"' | "'"; unique: boolean; order: 'none' | 'ASC' | 'DESC'}}>;
}
export interface GroupingConfigurationReadback {
  kind: 'grouping'; scope: 'observed_before_verified_finish'; node: NodeRef;
  receipt_ids: string[]; values_are: 'observed_ui_values'; package_persistence_verified: false;
  mode: 'aggregate';
  group_by: Array<{name: string; label: string; type: string; order: number}>;
  measures: Array<{name: string; label: string; type: string; order: number; functions: number;
    concat?: {separator: string; wrapper: string; unique: boolean; sort: boolean; direction: number}}>;
  options: {pedDimCache: {value: boolean; switch_pressed: boolean}; pedSortResult: {value: boolean; switch_pressed: boolean}};
  input_mapping: {port: 0; autosync: boolean;
    fields: Array<{index: number; name: string; label: string; type: string; data_kind: string; source_name: string}>};
  output_mapping: {port: 0; autosync: boolean;
    fields: Array<{index: number; name: string; label: string; type: string; data_kind: string; source_name: string; excluded: boolean}>};
}
export interface VariablesToTableConfigurationReadback {
  kind: 'variables_to_table'; scope: 'observed_before_verified_finish'; node: NodeRef;
  receipt_ids: string[]; values_are: 'observed_ui_values'; package_persistence_verified: false; mode: 'columns' | 'rows';
  variable_input: {kind:'variables'; source:NodeRef; output:number; input:0; source_port_guid:string; target_port_guid:string};
  output_mapping: {port: 0; autosync: boolean;
    fields: Array<{index: number; name: string; label: string; type: string; data_kind: string; source_name: string; excluded: boolean}>};
}
export interface SortingParameters {
  /** Full replacement, or omitted to preserve existing keys. */
  keys?: Array<{field: {kind: 'input_field'; name: string}; direction: 'ASC' | 'DESC'; case_sensitive?: boolean}>;
  compare_with_locale?: boolean;
  max_threads?: 0 | 1 | 2 | 4 | 8 | 16 | 32;
}
export interface SortingConfigurationReadback {
  kind: 'sorting'; scope: 'observed_before_verified_finish'; node: NodeRef;
  receipt_ids: string[]; values_are: 'observed_ui_values'; package_persistence_verified: false; mode: 'keys';
  keys: Array<{name: string; label: string; type: string; order: number; direction: 'ASC' | 'DESC'; case_sensitive: boolean}>;
  options: {chkLocaleAware: {value: boolean; switch_pressed: boolean}; chkBufferWhole: {value: boolean; switch_pressed: boolean}; cbxMaxThreadCount: {value: number; switch_pressed: boolean}};
  comparison: {mode: 'binary' | 'user_locale'; locale: string | null; locale_verified: boolean; case_insensitivity: 'latin_only' | 'locale_dependent'};
  input_mapping: GroupingConfigurationReadback['input_mapping'];
  output_mapping: GroupingConfigurationReadback['output_mapping'];
}
export type ReplacementValue = {type: 'string'; value: string | null}
  | {type: 'integer'; value: number | string | null} | {type: 'real'; value: number | null};
export type ReplacementRule = {
  field: {kind: 'input_field'; name: string};
  pairs: Array<{from: ReplacementValue; to: ReplacementValue}>;
  other: {mode: 'keep' | 'null'} | {mode: 'value'; value: ReplacementValue};
} & ({type: 'string'; case_sensitive: boolean} | {type: 'integer' | 'real'; precision: 0});
export interface RegexReplacementRule {
  field: {kind: 'input_field'; name: string};
  type: 'string';
  pairs: Array<{from: {type: 'string'; value: string}; to: {type: 'string'; value: string}}>;
  other: {mode: 'keep' | 'null'};
}
export interface ExtendedReplacementRule {
  field: {kind: 'input_field'; name: string};
  type: 'string' | 'integer' | 'real';
  result_type?: 'string' | 'integer' | 'real' | 'datetime' | 'boolean';
  pairs: Array<{from: ReplacementValue; to: ReplacementValue | {type: 'datetime'; value: string | null} | {type: 'boolean'; value: boolean | null}}>;
  regex_pairs?: RegexReplacementRule['pairs'];
  other: {mode: 'keep' | 'null'} | {mode: 'value'; value: ReplacementValue | {type: 'datetime'; value: string | null}};
  case_sensitive?: boolean;
  precision?: number;
}
export interface ExternalReplacementRule {
 field: {kind: 'input_field'; name: string}; type: 'string'; case_sensitive: boolean; other: {mode: 'keep' | 'null'};
 external: {port: 1; value: string; replacement: string; information: string[]; unused: string[]};
}
export interface ExternalReplacementConfigurationReadback extends Omit<ReplacementConfigurationReadback, 'kind' | 'mode' | 'rules'> {
 kind: 'replacement_external'; mode: 'external'; rules: Array<ExternalReplacementRule | ExtendedReplacementRule>;
 input_mappings: Array<Omit<GroupingConfigurationReadback['input_mapping'], 'port'> & {port: 0 | 1}>;
 external_sources: Array<{field: string; source: string}>;
}
export interface ReplacementParameters {
  /** Each listed field replaces its entire table; unlisted fields are preserved. */
  rules?: Array<ReplacementRule | RegexReplacementRule | ExtendedReplacementRule | ExternalReplacementRule>;
  output_mode?: 'replace' | 'add';
}
export interface ReplacementConfigurationReadback {
  kind: 'replacement'; scope: 'observed_before_verified_finish'; node: NodeRef;
  receipt_ids: string[]; values_are: 'observed_ui_values'; package_persistence_verified: false;
  mode: 'exact' | 'regex' | 'mixed'; rules: Array<ReplacementRule | RegexReplacementRule | ExtendedReplacementRule>; output_mode: 'replace' | 'add';
  input_mapping: GroupingConfigurationReadback['input_mapping'];
  output_mapping: GroupingConfigurationReadback['output_mapping'];
}
export interface NodeError {code: string; message: string; cause?: {code: string; message: string}}
export type NodeExecution = {status: 'not_requested' | 'pending' | 'completed' | 'cancelled'; execution_id: string | null; stop_verified?: boolean}
  | {status: 'failed'; execution_id: string; failure_verified: true; root_id: string; group_id: string; group_record_id: string};
export interface LegacyTableCell {
  cell_type?: never; native?: never;
  type: string; is_null: boolean; precision: string;
  /** Exact integers are decimal strings; real values retain canonical decimal text. */
  value?: string | number | boolean | null; decimal?: string; representation?: string;
  display_text?: string; timezone?: string;
}
export type NativeScalarType = 'integer' | 'real' | 'string' | 'boolean' | 'datetime';
interface NativeCellBase<T extends NativeScalarType | 'null', V, R extends string, N> {
  type: T extends 'null' ? NativeScalarType | 'variant' : T | 'variant';
  cell_type: T; is_null: T extends 'null' ? true : false; precision: 'exact_native';
  value: V; representation: R; native: N; display_text?: never;
}
export type NativeTableCell =
  | NativeCellBase<'null', null, 'native_null', {tag: 1; encoding: 'null'}>
  | (NativeCellBase<'integer', string, 'decimal_integer', {tag: 20; encoding: 'signed-int64-le'; bits: 64; bytes_le: string}> & {decimal: string})
  | (NativeCellBase<'real', string, 'binary64_decimal', {tag: 5; encoding: 'ieee754-binary64-le'; bits: 64; bytes_le: string}> & {decimal: string})
  | NativeCellBase<'string', string, 'native_string', {tag: 8; encoding: 'utf8'; utf8_hex: string}>
  | NativeCellBase<'boolean', boolean, 'native_boolean', {tag: 11; encoding: 'boolean8'; bytes_le: '00' | '01'}>
  | (NativeCellBase<'datetime', string, 'native_oadate_binary64_le', {tag: 7; encoding: 'oadate-binary64-le'; bits: 64; bytes_le: string;
      temporal_profile: 'loginom-7.4.2-native-oadate'; semantic_scope: 'native_serial_only'; civil_time_verified: false; epoch_verified: false}> & {decimal: string; timezone: 'unspecified'});
export type TableCell = LegacyTableCell | NativeTableCell;
export interface ExactTable {rows: NativeTableCell[][]; complete: true}
export interface NativeReadCoverage {cells_read: number; rows_read: number; columns_read: number; table_complete: true}
export interface NativeReadConsistency {
  kind: 'observed_local'; changed: false; exclusive_operation: true; stability_basis: 'owned_static_completed_fixture';
  atomic_snapshot: false; unobserved_aba_excluded: false;
}
export interface NativeReadBinding {
  read_id: string; document_id: string; workflow_id: string; package_id: string; node_id: string; port_guid: string;
  execution: {status: 'completed'; execution_id: string};
}
export interface NodeOutputPortBase {

  port: number; port_guid: string; fresh: boolean; execution_id: string; freshness_basis?: string;
  table?: {view_guid: string; port_guid: string; table_tid: string};
  schema: {index: number; name: string; label: string; type: string; data_kind?: string; header_tid?: string}[];
  row_count: number; sample: TableCell[][]; sample_rows: number; sample_complete: boolean;
  precision: {numbers_verified: boolean; limitations: string[]; strings: string};
  table_schema_id?: string; filter_enabled?: boolean;
}
export interface LegacyNodeOutputPort extends NodeOutputPortBase {
  exact_table?: never; read_coverage?: never; read_consistency?: never; binding?: never; cell_precision?: never;
}
export interface NativeNodeOutputPort extends NodeOutputPortBase {
  sample: NativeTableCell[][]; exact_table: ExactTable; read_coverage: NativeReadCoverage;
  read_consistency: NativeReadConsistency; binding: NativeReadBinding;
  cell_precision: {cells: 'exact_native'; temporal: 'native_serial_only'}; limitations: string[];
}
export type NodeOutputPort = LegacyNodeOutputPort | NativeNodeOutputPort | TreeNodeOutputPort;
type NativeVariableCell =
  | NativeTableCell
  | (NativeCellBase<'integer', string, 'decimal_integer', {tag: 3; encoding: 'signed-int32-le'; bits: 32; bytes_le: string}> & {decimal: string})
  | (NativeCellBase<'datetime', string, 'local_datetime', {tag: 7; encoding: 'oadate-binary64-le'; bits: 64; bytes_le: string;
      temporal_profile: 'loginom-7.4.2-native-oadate'; semantic_scope: 'browser_civil_time'; civil_time_verified: true; epoch_verified: true}> & {decimal: string; timezone: string});
export interface NodeVariableOutput {
 port:number; kind:'variables'; port_guid:string; fresh:true; read_id:string; execution_id:string|null;
 source:'execution'|'snapshot'; native_source:'VariablesForm'|'VariablesEditValuesWizard'; complete:true; count:number; package_modified?:boolean;
 variables:Array<{id:string|number;index:number;name:string;label:string}&(
  {type:NativeScalarType;cell:TableCell}|{type:'variant';cell:NativeVariableCell&{type:'variant'}}
 )>;
 completeness:{count:number;store_count:number;unique_ids:number;loaded:true};
}
export interface NodeOutput {
  status: 'not_refreshed' | 'partial' | 'complete'; evidence_ref: string | null;
  execution_id?: string | null; ports?: NodeOutputPort[]; variable_ports?: NodeVariableOutput[]; no_output_requested?: boolean;
  verified?: boolean; cleanup_complete?: boolean; effect_possible?: boolean;
  /** Native format, read-setting and ownership evidence remains available. */
  [evidence: string]: unknown;
}
export interface NodeApplyOutcome {
  status: NodeApplyResult['status']; action_key: 'node.apply'; action_revision: string;
  operation_id: string; phase: string; effect_possible: boolean; cleanup_complete: boolean;
  output: NodeApplyResult; error: NodeError | null; trace: object[];
}
export interface NodeJobSnapshot {
  operation_id: string; attempt: number; state: 'running' | 'settled';
  cancel_requested: boolean; server_stop_requested: boolean;
  progress: {node: NodeRef | null; execution: NodeExecution; accepted_phases: PhaseName[];
    pending_phase: PhaseName | null; effect_possible: boolean; cleanup_complete: boolean} | null;
  outcome: NodeApplyOutcome | null; error: NodeError | null;
}
export const NODE_CONTRACT_REVISION: string;
export const NODE_TYPES: Readonly<Record<NodeType, {type: NodeType; title: string; palette_group: 'Переменные' | 'Data_Mining' | 'Импорт' | 'Трансформация' | 'Предобработка' | 'Исследование' | 'Экспорт' | 'Программирование'; tabular_inputs: number; tabular_outputs: number; additional_tabular_inputs: boolean; modes: readonly string[]}>>;
export function validateNodeReference(ref: unknown): void;
export function validateNodeTargetRequest(request: unknown): NodeTargetRequest;
export function describeNodeTypes(types: NodeType[], pins?: object, actions?: Map<string, object>, candidateHandlers?: Map<NodeType, {revision: string}>, observedBuild?: string): object[];

export type JoinParameters = {keys: Array<{left: string; right: string}>;
  case_sensitive: boolean; include_joined_keys: boolean} | Record<string, never>;
export interface JoinConfigurationReadback {
  kind: 'join'; scope: 'observed_before_verified_finish'; node: NodeRef;
  receipt_ids: string[]; values_are: 'observed_ui_values'; package_persistence_verified: false;
  mode: 'inner' | 'left' | 'right' | 'full' | 'difference'; keys: Array<{left: string; right: string}>;
  case_sensitive: boolean; include_joined_keys: boolean;
  input_mappings: Array<{port: 0 | 1; autosync: boolean;
    fields: Array<{index: number; name: string; label: string; type: string; data_kind: string; source_name: string}>}>;
  output_mapping: GroupingConfigurationReadback['output_mapping'];
}

export interface DuplicatesParameters { input_fields: string[]; output_fields: string[] }
export interface DuplicatesConfigurationReadback {
  kind: 'duplicates'; scope: 'observed_before_verified_finish'; node: NodeRef;
  receipt_ids: string[]; values_are: 'observed_ui_values'; package_persistence_verified: false;
  fields: Array<{index: number; field_id: string; name: string; label: string; type: string; data_kind: string;
    usage_type: 0 | 3 | 4; input_field: {field_id: string; name: string; label: string; type: string; index: number; source_name: string; source_field_id: string}}>;
  input_mapping: {port: 0; fields: Array<{name: string; source_name: string}>};
  output_mapping: {port: 0; fields: Array<{name: string; label: string; type: string; source_name: string}>};
}

export interface MissingValuesParameters {
  fields: Array<{field:{kind:'input_field';name:string};method:'mean'} | {field:{kind:'input_field';name:string};method:'constant';value:string}>;
  max_nulls_percent:number; ordered:false;
}
export interface MissingValuesConfigurationReadback {
  kind:'missing_values';scope:'observed_before_verified_finish';node:NodeRef;
  receipt_ids:string[];values_are:'observed_ui_values';package_persistence_verified:false;
  mode:'impute';ordered:false;max_nulls_percent:number;
  fields:Array<{name:string;label:string;type:string;data_kind:string;used:boolean;method?:'mean'|'constant';value?:string}>;
  options:Record<string,{value:boolean|number|string;switch_pressed:boolean}>;
  input_mapping:SortingConfigurationReadback['input_mapping'];
  output_mapping:SortingConfigurationReadback['output_mapping'];
}

export interface MissingValuesModesParameters {
  fields: Array<{field:{kind:'input_field';name:string};method:'mean'|'zero'|'median'|'most_probable'|'previous'|'delete'|'random'|'linear'} | {field:{kind:'input_field';name:string};method:'constant';value:string}>;
  max_nulls_percent:number; ordered:boolean;
}
export interface MissingValuesModesConfigurationReadback extends Omit<MissingValuesConfigurationReadback,'ordered'|'fields'> {
  ordered:boolean;
  fields:Array<{name:string;label:string;type:string;data_kind:string;used:boolean;method?:'mean'|'zero'|'constant'|'median'|'most_probable'|'previous'|'delete'|'random'|'linear';value?:string}>;
}

export interface CollapseParameters {
  information?: Array<{kind: 'input_field'; name: string}>;
  transposed?: Array<{kind: 'input_field'; name: string}>;
  ignore_empty?: boolean;
}
export interface CollapseConfigurationReadback {
  kind: 'collapse'; scope: 'observed_before_verified_finish'; node: NodeRef;
  receipt_ids: string[]; values_are: 'observed_ui_values'; package_persistence_verified: false; mode: 'unpivot';
  information: Array<{name: string; label: string; type: string; order: number}>;
  transposed: Array<{name: string; label: string; type: string; order: number}>;
  ignore_empty: boolean;
  input_mapping: GroupingConfigurationReadback['input_mapping'];
  output_mapping: GroupingConfigurationReadback['output_mapping'];
}

export type CrossTableFunction='sum'|'count'|'min'|'max'|'avg'|'stddev'|'sum_squares'|'unique_count'|'null_count'|'first'|'last';
export interface CrossTableParameters {
 row_keys: ConfiguredInputField[]; column?: ConfiguredInputField; columns?: ConfiguredInputField[];
 facts: {field: ConfiguredInputField; functions: CrossTableFunction[]}[];
 category_mode: 'fixed'|'sliding'; include_null?: boolean; include_other?: boolean;
 local_variables?:{name:string;type:'integer'|'boolean'|'string';value:number|boolean|string}[];
 bindings?:{limit?:{variable:string};unique_names?:{variable:string};separator?:{variable:string}};
 min_values?: number; limit?: number; separator?: '|'|'.'|'->'|' '; unique_names?: boolean;
}
export interface ConfiguredInputField {kind:'input_field'; name:string}
export interface CrossTableConfigurationReadback {
 kind:'crosstable'; scope:'observed_before_verified_finish'; values_are:'observed_ui_values'; node:NodeRef;
 receipt_ids:string[]; mode:'pivot'; category_mode:'fixed'|'sliding';
 row_keys:{name:string;label:string;type:string;order:number}[]; column:{name:string;label:string;type:string}|null; columns:{name:string;label:string;type:string;order:number}[];
 facts:{name:string;label:string;type:'integer'|'real'|'string'|'boolean'|'datetime'|'variant';order:number;functions:CrossTableFunction[]}[];
 options:{separator:string;unique_names:boolean;limit:number;min_values:number;min_values_by_dimension?:{field:string;value:number}[];variable_bindings?:Partial<Record<'limit'|'unique_names'|'separator',{name:string;id:number;type:number;value:number|boolean|string;selected_proxy_equal:true}>>;include_null:boolean;include_other:boolean};
 output_scope:'not_materialized'|'observed_after_verified_execution'; execution_id:string|null;
 output_mapping?:{verified:true;inventory_complete:true;source_identity_verified:true;autosync:boolean;node_context:NodeRef&{verified:true;output_port:{port:0}};source_fields:{record_id:string;name:string;label:string;type:string;required:boolean}[];target_fields:{index:number;name:string;label:string;type:string;excluded:boolean;source:{record_id:string;name:string;label:string;type:string}}[]};
 category_fields:{reserved_possible?:boolean;category_identity_source?:'observed_caption';category:string|null;category_kind:'null'|'other'|'value';fact:string;function:CrossTableFunction;field:string;label:string;type:string;categories?:{dimension:string;caption:string;kind:'null'|'other'|'value';value:string|null}[]}[];
 package_persistence_verified:false;
}

export interface ClusteringConfigurationReadback {
  kind: 'clustering'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
  node: NodeRef; receipt_ids: string[]; mode: 'k_means'; features: string[];
  clusters: number; seed: number; normalization: 'none' | 'standardize' | 'scale_minus_one_one' | 'scale_zero_one' | 'absolute_scale'; package_persistence_verified: false;
  training: {status: 'not_requested'} | {status: 'trained'; node: NodeRef; execution_id: string;
    source: Array<{node: NodeRef; output: number; input: 0}>};
}

export interface ClusteringApplyConfigurationReadback extends Omit<ClusteringConfigurationReadback,'mode'|'normalization'|'training'> {
 mode:'apply'; normalization:'none'; training:{status:'not_requested'};
}

export interface ClusteringGmeansConfigurationReadback extends Omit<ClusteringConfigurationReadback,'mode'|'clusters'> {
 mode:'g_means'; min_clusters:number; max_clusters:number; threshold:number;
}

export interface AssnRulesConfigurationReadback {
  kind: 'assn_rules'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
  node: NodeRef; receipt_ids: string[]; mode: 'fp_growth' | 'apply'; transaction_field: string; item_field: string;
  min_support_pct: number; min_confidence_pct: number; max_items: 2 | 3;
  min_lift: number; exclude_support_above_pct: number | null; singletons: true; consequence_limit: 1 | 2;
  training: ClusteringConfigurationReadback['training']; package_persistence_verified: false;
}

export interface LinRegressionConfigurationReadback {
  kind: 'lin_regression'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
  node: NodeRef; receipt_ids: string[]; mode: 'enter' | 'apply' | 'forward' | 'backward' | 'stepwise' | 'ridge' | 'lasso' | 'elastic'; regularization?: {setup:'manual';lambda_l2:number} | {setup:'manual';lambda_l1:number} | {setup:'manual';lambda_l1:number;lambda_l2:number}; selection?: {criterion:'f'|'r2'|'adjusted_r2'|'aic'|'aicc'|'bic'|'hqc';add_significance?:number;remove_significance?:number}; epsilon?: 1e-10 | 1e-12; input_fields: string[]; target_field: string;
  intercept: true; normalization: 'none'; package_persistence_verified: false;
  training: ClusteringConfigurationReadback['training'];
}

export interface SamplingConfigurationReadback {
 kind:'sampling' | 'data_partition'; scope:'observed_before_verified_finish'; values_are:'observed_ui_values';
 node:NodeRef; receipt_ids:string[]; mode:'sequential'; counts:number[]; groups:string[];
 output_mappings:Array<{port:number;fields:Array<{index:number;name:string;label:string;type:string;data_kind:string;source_name:string}>}>;
 package_persistence_verified:false;
}

export interface SamplingModesConfigurationReadback extends Omit<SamplingConfigurationReadback,'mode'> {
 mode:'random' | 'stratified' | 'biased'; seed:number; strata_fields:string[];
 bias_field:string | null; bias_factors:Array<{value:string;factor:number}>; test_priority:false;
}

export interface CorrAnalysisRanksConfigurationReadback extends Omit<CorrAnalysisConfigurationReadback,'mode'|'coefficients'> {
 mode:'spearman' | 'kendall'; coefficients:['spearman'] | ['kendall'];
}

export interface CorrAnalysisConfigurationReadback {
 kind: 'corr_analysis'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
 node: NodeRef; receipt_ids: string[]; mode: 'pearson'; first_set: string[]; second_set: string[];
 coefficients: ['pearson']; package_persistence_verified: false;
}

export interface ElimOutlierConfigurationReadback {
 kind:'elim_outlier';scope:'observed_before_verified_finish';values_are:'observed_ui_values';node:NodeRef;receipt_ids:string[];mode:'detect';
 fields:Array<{name:string;method:'sd'|'iqr';outlier_factor:number;extreme_factor:number;outlier_policy:'keep';extreme_policy:'keep'}>;
 ordered:boolean;training_basis:'current_input';training:ClusteringConfigurationReadback['training'];
 output_mappings:Array<{port:number;fields:Array<{index:number;name:string;label:string;type:string;data_kind:string;source_name:string}>}>;package_persistence_verified:false;
}

export interface ElimOutlierEditConfigurationReadback extends Omit<ElimOutlierConfigurationReadback,'mode'|'fields'> {
 mode:'edit';
 fields:Array<{name:string;method:'sd'|'iqr';outlier_factor:number;extreme_factor:number;outlier_policy:'keep'|'mean'|'median'|'most_probable'|'limit'|'delete'|'constant';extreme_policy:'keep'|'mean'|'median'|'most_probable'|'limit'|'delete'|'constant';outlier_constant?:number;extreme_constant?:number}>;
}

export interface NeuralNetClassConfigurationReadback {
  kind: 'neural_net_class';
  scope: 'observed_before_verified_finish';
  values_are: 'observed_ui_values';
  node: NodeRef;
  receipt_ids: string[];
  mode: 'manual' | 'apply';
  input_fields: [string, string];
  target_field: string;
  normalization: 'none';
  settings: {
    seed: number;
    train_percent: 100;
    test_percent: 0;
    validation: 'none';
    layers: 0;
    restarts: number;
    regularization: number;
    max_epochs: number;
    continue_training: false;
    tune_structure: false;
    tune_regularization: false;
  };
  training: {status: 'not_requested'} | {
    status: 'trained';
    node: NodeRef;
    execution_id: string;
    source: [{node: NodeRef; input: number; output: number}];
  };
  model_identity_verified: false;
  package_persistence_verified: false;
}

export interface LogRegressionConfigurationReadback {
 weight_field?:string;
 kind:'log_regression'; scope:'observed_before_verified_finish'; values_are:'observed_ui_values';
 node:NodeRef; receipt_ids:string[]; mode:'enter'|'forward'|'backward'|'stepwise'|'apply'|'ridge'|'lasso'|'elastic_net'; regularization?:{lambda_ridge:number}|{lambda_lasso:number}|{lambda_lasso:number;lambda_ridge:number}; selection?:{criterion:'deviance'|'aic'|'aicc'|'bic'|'hqic';entry_significance?:number;removal_significance?:number}; input_fields:string[]; target_field:string;
 classes:Array<{index:number;label:string}>; event:string; threshold:number; intercept:true; epsilon:1e-10;
 normalization:'none'|'standardize'; train_percent:number; partition?:{method:'sequential';train_percent:number;test_percent:number;train_count?:number;test_count?:number;total_count?:number}; validation:'none'; calibration:'train';
 training:ClusteringConfigurationReadback['training']; package_persistence_verified:false;
}

export interface TreeConfigurationReadback {
  kind: 'json_to_tree' | 'tree_to_table'; mode: 'auto_structure' | 'selected_nodes';
  scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
  node: NodeRef; receipt_ids: string[]; package_persistence_verified: false;
  json_field?: string; root_mode?: 'auto'; auto_structure?: true; strict?: true; exclude_root?: false;
  selected_paths?: string[]; repeat_parents?: boolean; composite_names?: boolean; composite_labels?: boolean; label_separator?: '.' | '|' | ' ' | '-' | '_'; global_index_paths?: string[];
}
export interface TreeNodeOutputPort {
  port: number; port_guid: string; port_kind: 'tree'; fresh: true; execution_id: string;
  freshness_basis: 'completed_execution_port_source'; sample_complete: boolean;
  tree: {complete: boolean; node_count: number; max_depth: number; limits: {max_nodes: 256; max_depth: 16; max_bytes: 1048576};
    schema: Array<{index: number; parent: number | null; path: string; name: string; label: string; type: string; is_container: boolean; is_array: boolean; children: number[]}>;
    instances: Array<{index: number; parent: number | null; schema_index: number; path: string; type: string; children?: number[]; value?: string | number | boolean | null; is_null?: boolean; precision?: string; timezone?: string}>};
}
export interface AutoCorrelationConfigurationReadback {
 kind: 'auto_correlation'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
 node: NodeRef; receipt_ids: string[]; mode: 'time_domain'; field: string; lag_count: number;
 domain: 'time'; pacf: false; output_port: 0; fields: Array<{name:string;label:string;type:string}>; package_persistence_verified: false;
}
export interface BinningConfigurationReadback {
 kind: 'binning'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values'; node: NodeRef; receipt_ids: string[];
 mode: 'internal' | 'apply'; field: string; type: 'integer' | 'real'; method: 'count' | 'width' | 'frequency'; size: number;
 limits: number[] | null; rounding: false; open_ends: false; ties: 'next' | null; state: 'settings' | 'materialized';
 intervals: {number: number; lower: number; upper: number; label: string; lower_included: boolean; upper_included: boolean}[];
 training: {status: 'not_requested'} | {status: 'trained'; node: NodeRef; execution_id: string; source: InputLink[]; model: {state: 'materialized'; intervals: BinningConfigurationReadback['intervals']}};
 output_mappings: {port: number; fields: {index: number; name: string; label: string; type: string; data_kind: string; source_name: string}[]}[];
 package_persistence_verified: false;
}

export interface QualityConfigurationReadback {
 kind: 'quality'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
 node: NodeRef; receipt_ids: string[]; mode: 'profile';
 fields: {name: string; label: string; type: 'integer'|'real'|'string'; data_kind: 'Непрерывный'|'Дискретный'}[];
 hidden_settings: 'not_exposed_by_native_wizard'; output_schema_scope: 'verified_on_read'; package_persistence_verified: false;
}
export interface CoarseClassesConfigurationReadback {
 kind: 'coarse_classes'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values'; node: NodeRef; receipt_ids: string[];
 mode: 'internal' | 'apply'; input_field: string; target_field: string; event_value: string; partition: 'automatic' | 'manual';
 min_class_percent: number; max_classes: number; uniformity_percent: number;
 roles: {name: string; role: 'unused' | 'input' | 'target'}[];
 state: 'settings' | 'materialized'; classes: {number: number; mark: string; woe: number; iv: number}[]; total_iv: number | null;
 training: {status: 'not_requested'} | {status: 'trained'; node: NodeRef; execution_id: string; source: InputLink[]; model: Pick<CoarseClassesConfigurationReadback,'state'|'classes'|'total_iv'>};
 output_mappings: BinningConfigurationReadback['output_mappings']; package_persistence_verified: false;
}

export interface CoarseClassesFrozenConfigurationReadback extends CoarseClassesConfigurationReadback { frozen: true; frozen_partition: {input_field: string; locked: true; edited: boolean; classes: {number: number; lower: number | null; upper: number | null}[]}; }
export interface FactorAnalysisConfigurationReadback {
  kind: 'factor_analysis'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
  node: NodeRef; receipt_ids: string[]; mode: 'pca_fixed'; features: string[];
  factors: number; rotation: 'none' | 'varimax' | 'quartimax'; training: ClusteringConfigurationReadback['training'];
  output_mappings: Array<{port: number; fields: Array<{index: number; name: string; label: string;
    type: string; data_kind: string; source_name: string}>}>;
  package_persistence_verified: false;
}

export interface FactorAnalysisModesConfigurationReadback extends Omit<FactorAnalysisConfigurationReadback, 'mode'> {
  mode: 'pca_fixed' | 'pca_eigenvalue' | 'pca_variance'; criterion: 'fixed' | 'eigenvalue' | 'variance';
  eigenvalue?: number; variance_percent?: number; output_factors: number | false;
}

export interface FactorAnalysisApplyConfigurationReadback extends Omit<FactorAnalysisModesConfigurationReadback, 'mode' | 'training'> {
  mode: 'apply'; training: {status: 'not_requested'};
}

export interface TreeConversionConfigurationReadback { kind: "table_to_tree" | "tree_to_json"; mode: "manual_structure" | "serialize"; scope: "observed_before_verified_finish"; values_are: "observed_ui_values"; node: NodeRef; receipt_ids: string[]; package_persistence_verified: false; input_port: 0; output_port: 0; nodes?: {path:string;name:string;label:string;type:"object"|"integer"|"real"|"string"|"boolean";is_array:boolean;source_field?:string}[]; exclude_root?: true; pretty?: false; keys?: "names"; multi_row?: false; datetime?: "iso8601" }

export interface EnrichParameters {enrichment?: {tables:Array<{port:number;keys:Array<{main:string;lookup:string}>}>;
  prefixes:{enabled:boolean;name:string;label:string}}}
export interface EnrichConfigurationReadback {
  kind:'enrich';scope:'observed_before_verified_finish';node:NodeRef;
  receipt_ids:string[];values_are:'observed_ui_values';package_persistence_verified:false;mode:'left';
  prefixes:{enabled:boolean;name:string;label:string};
  tables:Array<{port:number;native_index:number;keys:Array<{main:string;lookup:string}>}>;
  input_mappings:Array<{port:number;native_index:number;port_guid:string;source:{node:NodeRef;output:number};
    autosync:boolean;fields:JoinConfigurationReadback['input_mappings'][number]['fields']}>;
  output_mapping:GroupingConfigurationReadback['output_mapping'];
}

export interface UngroupParameters {
 ungroup?: {keys:Array<{total:string;support:string}>;value_field:string;item_field:string;share_field:string;
  rounding:{format:'none'}|{format:'precision'|'multiple';value:number};balance:'none'|'last'|'proportional'|'equal'};
 seasonality?: {total_order_field:string;support_order_field:string;period:'year';multiplier:1;index_count:12;rare_density:0.25;absent_periods:1;novelty_periods:1;max_history_periods:0};
}
export interface UngroupConfigurationReadback extends Omit<JoinConfigurationReadback,'kind'|'mode'|'keys'|'case_sensitive'|'include_joined_keys'> {
 kind:'ungroup';mode:'shares'|'computed'|'seasonal';ungroup:NonNullable<UngroupParameters['ungroup']>&{total_order_field?:string;support_order_field?:string};
 seasonality?:{period:'year';multiplier:number;index_count:number;rare_density:number;absent_periods:number;novelty_periods:number;max_history_periods:number};
}

export interface UserVariablesParameters {
 remove?:string[];
 variables?:Array<{name:string;type:'integer';value:number|null}|{name:string;type:'boolean';value:boolean|null}|{name:string;type:'string';value:string|null}>;
}

export interface UserVariablesConfigurationReadback {
 kind:'user_variables'; mode:'values'; scope:'observed_after_verified_finish'; values_are:'independent_owned_user_variables';
 node:NodeRef; receipt_ids:string[]; variables:NodeVariableOutput['variables']; changed:string[]; removed?:string[]; package_persistence_verified:false;
}

export interface VariableMappingReadback {
 kind:'variables'|'control'; direction:'input'; port:number; native_index:number; port_guid:string; node:NodeRef;
 count:number; store_count:number; unique_ids:number; autosync:boolean; source_identity_verified:true; independent_readback:true;
 fields:Array<{id:number;index:number;name:string;label:string;type:number;origin_type:number;usage:number;description:string;
 value:string|number|boolean|null;is_null:boolean;source:{id:number;name:string;label:string;type:number}|null}>;
}

export interface VariablesCalculatorConfigurationReadback {
 kind: 'variables_calculator'; scope: 'observed_before_verified_finish'; node: NodeRef;
 receipt_ids: string[]; values_are: 'observed_ui_values'; package_persistence_verified: false;
 mode: 'expression'; syntax_validation: 'accepted_by_loginom_next';
 expressions: Array<{index: number; name: string; label: string; type: 'integer' | 'real' | 'string' | 'boolean'; formula: string; description: string; intermediate: boolean}>;
}

export interface DataToVarParameters { fields?: Array<{field: {kind: 'input_field'; name: string}; aggregations: Array<'sum'|'count'|'min'|'max'|'avg'>}> }
export interface DataToVarConfigurationReadback {
 kind: 'variables_from_table'; mode: 'aggregate'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
 node: NodeRef; receipt_ids: string[]; fields: Array<{name: string; label: string; type: 'integer'|'real'|'string'|'boolean'|'datetime'; order: number; aggregations: string[]}>;
 input_mapping: {port: 0; autosync: boolean; fields: Array<{index: number; name: string; label: string; type: string; source_name: string}>};
 output_port: 0; port_kind: 'variables'; package_persistence_verified: false;
}

export interface SamplingUniformConfigurationReadback extends Omit<SamplingModesConfigurationReadback,'mode'|'test_priority'> {
 mode:'uniform'; group_size_rows:number[]; test_priority:boolean; test_priority_position?:'beginning'|'end'|'algorithm'|null;
}

export interface PythonConfigurationReadback {
 kind: 'python'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
 node: NodeRef; receipt_ids: string[]; mode: 'script'; execution_mode: 'external_process'; schema_mode: 'code' | 'declared';
 columns?: {name: string; label: string; type: 'integer' | 'real' | 'string' | 'boolean' | 'datetime'}[];
 source_sha256: string; source_utf8_bytes: number; source_lf_lines: number; separate_process: boolean; package_persistence_verified: false;
}

export interface LoopConfigurationReadback {
 kind: 'loop'; mode: 'group_rows'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
 node: NodeRef; receipt_ids: string[]; body: {ref: NodeRef; label: string};
 derived_component: {module: string; instance: number}; group_size: 1;
 input_port: {direction: 'input'; index: 0; guid: string; label: string; kind: 'table'};
 parallel: false; iteration_identifiers: false; ignore_errors: false; save_configuration: false;
 ports: Array<{direction: 'input' | 'output'; index: 0; guid: string; label: string; kind: 'table'}>;
 package_persistence_verified: false;
}

export interface LoopForConfigurationReadback {
 kind: 'loop'; mode: 'for'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
 node: NodeRef; receipt_ids: string[]; body: {ref: NodeRef; label: string};
 derived_component: {module: string; instance: number}; count: number;
 variable: {port_guid: string; definition_id: number; name: string; type: 'integer'; proxy: {module: string; instance: number}};
 input_port: {direction: 'input'; index: 0; guid: string; label: string; kind: 'variables'};
 parallel: false; iteration_identifiers: boolean; ignore_errors: false; save_configuration: false;
 ports: Array<{direction: 'input' | 'output'; index: 0; guid: string; label: string; kind: 'table' | 'variables'}>;
 package_persistence_verified: false;
}

export type WarehouseAggregation = 'sum' | 'min' | 'max' | 'avg' | 'count';
export interface WarehouseImportConfigurationReadback {
  kind: 'warehouse_import'; scope: 'observed_before_verified_finish'; values_are: 'observed_ui_values';
  node: NodeRef; mode: 'process' | 'dimension'; object_id: string;
  connection: {provider: 'warehouse'; connection_id: string; reference_node_id: string};
  fields: {field: string; path: string; aggregations: WarehouseAggregation[]}[];
  output_mapping: {port: 0; fields: {source_field: string; aggregation?: WarehouseAggregation; name: string; label: string}[]};
  receipt_ids: string[]; package_persistence_verified: false;
}
