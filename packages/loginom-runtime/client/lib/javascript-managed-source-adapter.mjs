import {openManagedJavascriptExistingWizard} from './javascript-managed-existing.mjs';
import {dispatchManagedJavascriptNext, dispatchManagedJavascriptGeneration} from './javascript-managed-next.mjs';
import {makeJavascriptManagedPageCode} from './javascript-managed-page.mjs';
import {makeJavascriptManagedSourceCode} from './javascript-managed-source.mjs';
import {closeManagedJavascriptWizard} from './javascript-managed-close.mjs';
import {makeJavascriptManagedSelectionReadCode} from './javascript-managed-selection.mjs';
import {makeJavascriptSchemaContextCode} from './javascript-schema-context.mjs';
import {makeJavascriptExistingGraphTypeCode} from './javascript-existing-type.mjs';
import {replaceManagedJavascriptSource} from './javascript-managed-source-write.mjs';
import {dispatchManagedJavascriptCodeNext} from './javascript-managed-code-next.mjs';
import {dispatchManagedJavascriptDone} from './javascript-managed-done.mjs';
import {waitManagedJavascriptDoneSettlement} from './javascript-managed-done-settlement.mjs';
import {dispatchManagedJavascriptDeclared,validateJavascriptDeclaredPrimitiveColumns} from './javascript-managed-declared.mjs';
import {isUnconfiguredJavascriptSchema} from './javascript-declared-schema.mjs';
import {javascriptSourceSettingsDigest} from './javascript-source-admission.mjs';
import {makeJavascriptManagedStageCode} from './javascript-managed-stage.mjs';
import {waitManagedJavascriptCodeSettlement} from './javascript-managed-code-settlement.mjs';
import {captureManagedJavascriptWizardError,journalManagedJavascriptError} from './javascript-managed-wizard-error.mjs';
import {createRedactor} from './redact.mjs';

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const need = (condition, message, diagnostic) => { if (!condition) {
  const error=Error(message);
  if(diagnostic)try{Object.defineProperty(error,'javascriptSourceBoundary',{value:diagnostic()});}catch{}
  throw error;
} };

// Failure-only summaries of the already returned cache. Never retain names,
// IDs, source text, cell values or arbitrary refusal messages in these details.
function sourceSettingsDiagnostic(schema,owner) {
  const checks=[],type=value=>value===null?'null':Array.isArray(value)?'array':typeof value;
  const check=(field,value,expected,index)=>{
    const observed=expected==='true'?String(value===true):type(value);
    if(observed!==expected)checks.push({field,expected,observed,...(index===undefined?{}:{index})});
  };
  check('settings.verified',schema?.verified,'true');
  check('settings.generation_checked',schema?.generation?.checked,'boolean');
  check('mappings.grids',schema?.grids,'array');
  if(Array.isArray(schema?.grids))for(const [index,grid] of schema.grids.slice(0,128).entries()) {
    check('mappings.grid_tid',grid?.tid,'string',index);
    check('mappings.grid_fields',grid?.fields,'array',index);
  }
  if(owner){
    check('settings.owner_verified',schema?.node_context?.verified,'true');
    check('settings.wizard_surface',schema?.node_context?.surface==='wizard','true');
    for(const key of ['document_id','workflow_id','node_id'])check('settings.'+key+'_matches',schema?.node_context?.[key]===owner[key],'true');
  }
  if(schema?.reason==='native_field_contract_unconfirmed') {
    const fields=schema.grids?.find(grid=>grid.tid?.endsWith(';grdTargetColumns;tbl'))?.fields,names=new Set();
    if(Array.isArray(fields))for(const [index,field] of fields.slice(0,128).entries()) {
      check('mappings.Name_type',field.Name,'string',index);check('mappings.Name_present',!!field.Name,'true',index);
      check('mappings.Name_unique',!names.has(field.Name),'true',index);names.add(field.Name);
      check('mappings.DataType_supported',[1,2,3,4,5,6].includes(field.DataType),'true',index);
      check('mappings.Index_matches',field.Index===index,'true',index);check('mappings.Required_type',field.Required,'boolean',index);
      check('mappings.Broken_clear',field.Broken!==true,'true',index);
      if(checks.some(c=>c.index===index&&c.field.startsWith('mappings.')&&c.field!=='mappings.grid_tid'&&c.field!=='mappings.grid_fields'))break;
    }
  }
  if(schema?.reason==='mapping_reciprocity_unconfirmed')check('mappings.reciprocity_verified',false,'true');
  if(schema?.reason==='source_grid_ambiguous')check('mappings.source_grid_unique',false,'true');
  const refused={
    'JavaScript schema store is unavailable':'mappings.store_available',
    'JavaScript schema cache is filtered or incomplete':'mappings.cache_complete',
    'JavaScript schema record identity invalid':'mappings.record_identity',
    'JavaScript target schema unavailable':'mappings.target_grid_unique',
    'JavaScript schema control is ambiguous':'mappings.control_unique',
    'JavaScript schema control binding missing':'mappings.control_bound',
    'Unique JavaScript schema page required':'settings.schema_page_unique',
    'JavaScript generation checkbox binding unavailable':'settings.generation_binding',
  };
  if(Object.hasOwn(refused,schema?.reason??''))check(refused[schema.reason],false,'true');
  return {scope:'settings',checks};
}

// Native record IDs are transient across wizard openings. Preserve the complete
// semantic grid values, including order, so source admission can detect drift.
export function javascriptManagedSourceSettings(schema) {
  need(schema?.verified === true && typeof schema.generation?.checked === 'boolean'
    && Array.isArray(schema.grids) && schema.grids.every(grid => typeof grid.tid === 'string'
      && Array.isArray(grid.fields)), 'Managed JavaScript source settings unavailable',()=>sourceSettingsDiagnostic(schema));
  return {generation: schema.generation.checked, grids: schema.grids.map(grid => ({
    tid: grid.tid, fields: grid.fields.map(({record_id, connected_record_id, connected_back_id, ...field}) => {
      // Loginom 7.4.2 adds this empty native cache reference after declared
      // Done. It is absent before Done; both mean no connected record.
      // Keep every other scalar, including an unexpected non-null value.
      if (field.ConnectedRecord === null) delete field.ConnectedRecord;
      return field;
    })
  }))};
}

// Host-only adapter for createJavascriptSourceReader/Admission. The caller owns
// the graph/workflow gate, and supplies trusted browser execution and journaling.
// No model-provided script, navigation target, or executable callback enters it.
export function createJavascriptManagedSourceAdapter({page, prepared, node, uiEpoch, deadline, targetOrigin,
  execute, record, receiptOptions, channel, wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  redactor=createRedactor(),requireErrorDetails=false,
  openingBudgetMs = 90000,
  driver = {openManagedJavascriptExistingWizard, dispatchManagedJavascriptNext, dispatchManagedJavascriptGeneration,
    dispatchManagedJavascriptCodeNext, dispatchManagedJavascriptDone, dispatchManagedJavascriptDeclared,
    makeJavascriptManagedStageCode,waitManagedJavascriptCodeSettlement,waitManagedJavascriptDoneSettlement,captureManagedJavascriptWizardError,
    closeManagedJavascriptWizard, makeJavascriptManagedPageCode, makeJavascriptManagedSourceCode,
    makeJavascriptManagedSelectionReadCode, makeJavascriptSchemaContextCode,
    makeJavascriptExistingGraphTypeCode, replaceManagedJavascriptSource}}) {
  need(page && prepared?.document_id === node?.document_id
    && prepared.workflow_ref?.workflow_id === node.workflow_id && node.node_id
    && Number.isSafeInteger(uiEpoch) && uiEpoch >= 0
    && Number.isSafeInteger(deadline) && deadline > Date.now()
    && typeof targetOrigin === 'string' && targetOrigin.length > 0
    && typeof execute === 'function' && typeof record === 'function'
    && typeof receiptOptions === 'function' && typeof channel === 'function'&&typeof requireErrorDetails==='boolean',
  'Managed JavaScript source adapter dependencies unavailable');
  need(Number.isSafeInteger(openingBudgetMs) && openingBudgetMs >= 1 && openingBudgetMs <= 180000,
    'Managed JavaScript opening budget unavailable');
  const expectedOwner = {document_id: node.document_id, workflow_id: node.workflow_id,
    node_id: node.node_id, ui_epoch: uiEpoch};
  let active = null, uncertain = false;
  const check = (owner, operationDeadline) => {
    need(!uncertain && owner && same(Object.keys(owner).sort(),
      ['document_id', 'node_id', 'operation_id', 'ui_epoch', 'workflow_id'])
      && same(Object.fromEntries(Object.entries(owner).filter(([key]) => key !== 'operation_id')),
      expectedOwner) && typeof owner.operation_id === 'string' && owner.operation_id.length > 0,
    'Managed JavaScript source owner changed');
    need(Number.isSafeInteger(operationDeadline) && operationDeadline === deadline && Date.now() < deadline,
      'Managed JavaScript source deadline changed');
  };
  const codePage = async task => {
    while (Date.now() < task.deadline) {
      const observed = await execute(driver.makeJavascriptManagedPageCode(task)).catch(error => {
        if (/^Managed JavaScript page not ready(?: \[[a-z_,]+\])?(?: fatal)?$/.test(error?.message ?? '')) return null;
        throw error;
      });
      if (observed?.ready === true) {
        need(observed.node_guid === node.node_id, 'Managed JavaScript Code page owner changed');
        if (observed.page?.tid === task.workflow_ref.prefix + ';WizrdMCF;JavaScriptCodeWizard') {
          need(observed.page.visible_editors === 1, 'Managed JavaScript Code editor unavailable');
          return;
        }
        need(observed.page?.tid === task.workflow_ref.prefix + ';WizrdMCF;JavaScriptColumnsWizard'
          && observed.page.index === (task.inputPage?1:0), 'Managed JavaScript Code page changed');
      }
      await wait(Math.min(100, Math.max(1, task.deadline - Date.now())));
    }
    throw Error('Managed JavaScript Code page original deadline expired');
  };
  const rejectDraft=async(handle,before,settled,error_stage)=>{
    const diagnostic=await driver.captureManagedJavascriptWizardError({task:handle.task,before,after:settled,
      expected_source_sha256:handle.draftSha256,execute,record,receiptOptions,wait,redactor,error_stage,require_details:requireErrorDetails});
    need(diagnostic?.dialog_closed===true&&diagnostic.native_owner_verified===true
      &&same(diagnostic.owner,handle.task.owner)&&diagnostic.source_sha256===handle.draftSha256,
    'Managed JavaScript native refusal unconfirmed');
    const closed=await driver.closeManagedJavascriptWizard({task:{...handle.task,
      error_stage,cleanup_deadline:Math.min(handle.task.deadline,Date.now()+60000)},execute,record,receiptOptions,wait});
    need(closed?.verified===true&&closed.closed===true&&closed.node_id===node.node_id
      &&(error_stage==='done'?closed.draft_discarded===null&&closed.settings_applied===null&&closed.execution_started===null
        :closed.draft_discarded===true&&closed.settings_applied===false&&closed.execution_started===false),
    'Managed JavaScript rejected draft discard unconfirmed');
    const {prepared:ignoredPrepared,allowDeactivation:ignoredDeactivation,inputPage:ignoredInputPage,...selectionTask}=handle.task;
    await execute(driver.makeJavascriptManagedSelectionReadCode({...selectionTask,mode:'dispose'}));
    await journalManagedJavascriptError({record,deadline:handle.task.deadline},{phase:error_stage==='done'?'javascript_managed_rejected_done_closed':'javascript_managed_rejected_draft_discarded',
      operation_id:handle.task.operation_id,owner:handle.task.owner,source_sha256:handle.draftSha256,
      closed,deadline:handle.task.deadline});
    active=null;uncertain=false;
    const error=Error('Loginom JavaScript wizard rejected source');
    error.javascriptWizardRefusal={diagnostic,closed};
    throw error;
  };
  const discardAdmission=async(task,page,error)=>{
    // Only an explicit refusal of returned settings reaches this path. Opening,
    // read, transition and Close transport failures keep their original lease.
    const closed=await driver.closeManagedJavascriptWizard({task:{...task,error_stage:'admission',
      admission_page:page,cleanup_deadline:Math.min(task.deadline,Date.now()+60000)},execute,record,receiptOptions,wait});
    need(closed?.verified===true&&closed.closed===true&&closed.node_id===node.node_id
      &&closed.draft_discarded===true&&closed.settings_applied===false&&closed.execution_started===false,
      'Managed JavaScript admission discard unconfirmed');
    const {prepared:ignoredPrepared,allowDeactivation:ignoredDeactivation,inputPage:ignoredInputPage,...selectionTask}=task;
    await execute(driver.makeJavascriptManagedSelectionReadCode({...selectionTask,mode:'dispose'}));
    await journalManagedJavascriptError({record,deadline:task.deadline},{phase:'javascript_managed_admission_discarded',
      operation_id:task.operation_id,owner:task.owner,closed,deadline:task.deadline});
    uncertain=false;
    throw error;
  };
  return {
    async open({owner, deadline: operationDeadline, schemaMode = 'preserve', columns, expectedSettings}) {
      check(owner, operationDeadline);
      need(['preserve', 'code', 'declared'].includes(schemaMode), 'Managed JavaScript schema mode unavailable');
      if(schemaMode==='declared')validateJavascriptDeclaredPrimitiveColumns(columns);
      if(schemaMode!=='declared')need(columns===undefined,'Managed JavaScript unexpected columns');
      need(active === null, 'Managed JavaScript source wizard already open');
      const type = await execute(driver.makeJavascriptExistingGraphTypeCode({document_id: prepared.document_id,
        workflow_ref: prepared.workflow_ref, node}));
      need(type?.verified === true && type.node_id === node.node_id
        && type.icon_class === 'bg-vendor-icon-javascript',
      'Managed JavaScript source node type unconfirmed');
      // An ambiguous opening is terminal: a second Setting could edit a draft.
      uncertain = true;
      const openingDeadline = Math.min(deadline, Date.now() + openingBudgetMs);
      let opened;
      try { opened = await driver.openManagedJavascriptExistingWizard({prepared, node, deadline: openingDeadline,
        targetOrigin, execute, record, receiptOptions, channel: channel(openingDeadline)}); }
      catch(error) {
        const refusal=error.nodePhaseRefusal;
        if(refusal?.phase==='open'&&refusal.status==='NOT_APPLIED'&&refusal.effect_possible===false
          &&refusal.cleanup_complete===true)uncertain=false;
        throw error;
      }
      const task = opened.task;
      need(same(task.owner, {document_id: node.document_id, workflow_id: node.workflow_id, node_id: node.node_id}),
        'Managed JavaScript opened another node');
      // A settled opening can still be rendering its first page (the empty input page of a
      // reopened node without input): wait for it within the opening task deadline.
      let firstPage=null,notReady=[];
      while(firstPage?.ready!==true){
        if(firstPage!==null||Date.now()>=task.deadline)need(Date.now()<task.deadline,'Managed JavaScript first page not ready before deadline'
          +(notReady.length?': '+notReady.join(','):''));
        firstPage=await execute(driver.makeJavascriptManagedPageCode(task)).catch(error=>{
          if(/^Managed JavaScript page not ready(?: \[[a-z_,]+\])?(?: fatal)?$/.test(error?.message??'')){notReady=/\[([a-z_,]+)\]/.exec(error.message)?.[1]?.split(',')??[];
            // A fatal readiness failure will not clear by waiting.
            need(!error.message.endsWith(' fatal'),'Managed JavaScript first page refused: '+notReady.join(','));
            return {ready:false};}
          throw error;
        });
        if(firstPage?.ready!==true)await wait(100);
      }
      if(firstPage.page?.tid===task.workflow_ref.prefix+';WizrdMCF;TuneDataSourceInputPortWizard'){
        need(firstPage.ready===true&&firstPage.page.index===0&&firstPage.page.indicator_count===5,
          'Managed JavaScript empty input page changed');
        task.inputPage=true;
        const input=await execute(driver.makeJavascriptSchemaContextCode(task.prepared));
        need(input?.node_context?.verified===true&&input.node_context.surface==='wizard'
          &&['document_id','workflow_id','node_id'].every(key=>input.node_context[key]===task.owner[key]),
          'Managed JavaScript source schema owner changed',()=>sourceSettingsDiagnostic(input,task.owner));
        try{
          need(input.verified===true&&Array.isArray(input.grids)&&input.grids.length===2
            &&['grdSourceColumns','grdTargetColumns'].every(name=>{
              const grids=input.grids.filter(grid=>grid.tid===firstPage.page.tid+';'+name+';tbl');
              return grids.length===1&&Array.isArray(grids[0].fields)&&grids[0].fields.length===0;
            }),'Managed JavaScript input settings are not complete and empty',()=>sourceSettingsDiagnostic(input));
        }catch(error){return discardAdmission(task,firstPage.page,error);}
        const next=await driver.dispatchManagedJavascriptNext({task,execute,record,receiptOptions,input:true});
        need(next?.status==='SUCCEEDED'&&next.output?.next_gesture_returned===true,
          'Managed JavaScript empty input Next refused');
        for(;;){
          const page=await execute(driver.makeJavascriptManagedPageCode(task)).catch(error=>{
            if(/^Managed JavaScript page not ready(?: \[[a-z_,]+\])?(?: fatal)?$/.test(error?.message??''))return null;
            throw error;
          });
          if(page?.page?.tid===task.workflow_ref.prefix+';WizrdMCF;JavaScriptColumnsWizard'
            &&page.page.index===1&&page.page.indicator_count===5){firstPage=page;break;}
          if(page)need(page.page?.tid===task.workflow_ref.prefix+';WizrdMCF;TuneDataSourceInputPortWizard'
            &&page.page.index===0&&page.page.indicator_count===5,'Managed JavaScript empty input Next page changed');
          need(Date.now()<task.deadline,'Managed JavaScript empty input Next deadline');
          await wait(100);
        }
      }
      const schema = await execute(driver.makeJavascriptSchemaContextCode(task.prepared));
      need(schema?.node_context?.verified === true
        && schema.node_context.surface === 'wizard'
        && ['document_id', 'workflow_id', 'node_id'].every(key => schema.node_context[key] === task.owner[key]),
      'Managed JavaScript source schema owner changed',()=>sourceSettingsDiagnostic(schema,task.owner));
      try{
        const settings=javascriptManagedSourceSettings(schema);
        if(expectedSettings!==undefined)need(isUnconfiguredJavascriptSchema(schema)
          &&javascriptSourceSettingsDigest(settings)===expectedSettings,'Managed JavaScript unconfigured settings changed');
      }
      catch(error){return discardAdmission(task,firstPage.page,error);}
      const generation = schemaMode === 'code'
        ? await driver.dispatchManagedJavascriptGeneration({task, execute, record, receiptOptions}) : null;
      if (generation) need(generation.status === 'SUCCEEDED'
        && generation.output?.generation_readback_verified === true
        && generation.output.schema?.generation?.checked === true,
      'Managed JavaScript generation transition unconfirmed');
      const declared=schemaMode==='declared'
        ?await driver.dispatchManagedJavascriptDeclared({task,columns,execute,record,receiptOptions}):null;
      if(declared)need(declared.verified===true&&declared.generation===false,
        'Managed JavaScript declared schema unconfirmed');
      const configuredSchema = declared?.schema??generation?.output.schema??schema;
      const settings = javascriptManagedSourceSettings(configuredSchema);
      // Private bounded metadata evidence identifies native normalization across
      // Done/reopening. It contains no script and never relaxes drift checks.
      const observed = {phase: 'javascript_managed_source_settings_observed',
        operation_id: owner.operation_id, owner: {...owner}, schema_mode: schemaMode,
        settings: structuredClone(settings), settings_sha256: javascriptSourceSettingsDigest(settings),
        effect_possible: false};
      const saved = await record(structuredClone(observed));
      need(same(Object.fromEntries(Object.keys(observed).map(key => [key, saved?.[key]])), observed),
        'Managed JavaScript source settings journal ACK differs');
      need(Date.now() < operationDeadline, 'Managed JavaScript source deadline changed');
      const next = await driver.dispatchManagedJavascriptNext({task, execute, record, receiptOptions});
      need(next?.status === 'SUCCEEDED' && next.output?.next_gesture_returned === true,
        'Managed JavaScript source Next refused');
      await codePage(task);
      active = {task, owner: {...owner}, settings, schema: structuredClone(configuredSchema),
        ...(declared?{declaredColumns:structuredClone(declared.columns)}:{})};
      uncertain = false;
      return active;
    },
    async read(handle, {owner, deadline: operationDeadline}) {
      check(owner, operationDeadline);
      need(active === handle && same(handle.owner, owner), 'Managed JavaScript source handle changed');
      const observed = await execute(driver.makeJavascriptManagedSourceCode(handle.task));
      need(observed?.verified === true && observed.node_context?.verified === true
        && observed.node_context.surface === 'wizard'
        && ['document_id', 'workflow_id', 'node_id'].every(key => observed.node_context[key] === handle.task.owner[key])
        && typeof observed.source === 'string', 'Managed JavaScript source owner changed');
      return {owner: {...owner}, source: observed.source, settings: structuredClone(handle.settings)};
    },
    async replace(handle, {owner, deadline: operationDeadline, expected_source_sha256, source_text}) {
      check(owner, operationDeadline);
      need(active === handle && same(handle.owner, owner) && handle.writeAttempted !== true,
        'Managed JavaScript source write handle changed or already used');
      handle.writeAttempted = true;
      const written = await driver.replaceManagedJavascriptSource({task: handle.task, handle, owner,
        deadline: operationDeadline, expected_source_sha256, source_text,
        read: (sourceHandle, request) => this.read(sourceHandle, request),
        execute, record, receiptOptions, markUncertain: value => { uncertain = value; }});
      need(written?.draft_exact === true && /^[a-f0-9]{64}$/.test(written.source_sha256),
        'Managed JavaScript source replacement digest unavailable');
      handle.draftSha256 = written.source_sha256;
      return written;
    },
    async commit(handle, {owner, deadline: operationDeadline}) {
      check(owner, operationDeadline);
      need(active === handle && same(handle.owner, owner) && handle.writeAttempted === true
        && /^[a-f0-9]{64}$/.test(handle.draftSha256) && handle.commitAttempted !== true,
        'Managed JavaScript commit handle unavailable or already used');
      handle.commitAttempted = true;
      const before=await execute(driver.makeJavascriptManagedStageCode(handle.task));
      need(before?.owner_verified===true&&before.native_owner_verified===true&&before.pending===false
        &&!before.preview_visible&&before.page_tid===handle.task.workflow_ref.prefix+';WizrdMCF;JavaScriptCodeWizard',
      'Managed JavaScript Code Next baseline unavailable');
      uncertain = true;
      const next = await driver.dispatchManagedJavascriptCodeNext({task: handle.task,
        expected_source_sha256: handle.draftSha256, execute, record, receiptOptions});
      need(next?.status === 'SUCCEEDED' && next.output?.next_gesture_returned === true
        && next.output.transition_verified === false, 'Managed JavaScript Code Next unconfirmed');
      await journalManagedJavascriptError({record,deadline:handle.task.deadline},{phase:'javascript_managed_code_next_returned',
        operation_id:handle.task.operation_id,owner:handle.task.owner,source_sha256:handle.draftSha256,
        receipt:next,deadline:handle.task.deadline});
      const settled=await driver.waitManagedJavascriptCodeSettlement({task:handle.task,before,execute,record,wait});
      if(settled.wizard_error_refusal===true)await rejectDraft(handle,before,settled,'code_next');
      const donePage=await execute(driver.makeJavascriptManagedPageCode(handle.task));
      need(donePage?.ready===true&&donePage.node_guid===node.node_id&&donePage.page?.indicator_count===(handle.task.inputPage?5:4)
        &&donePage.page.tid===handle.task.workflow_ref.prefix+';WizrdMCF;DoneWizard'
        &&donePage.page.index===(handle.task.inputPage?4:3)&&donePage.page.visible_editors===0&&Date.now()<handle.task.deadline,
      'Managed JavaScript Done page owner changed');
      const doneBefore=await execute(driver.makeJavascriptManagedStageCode(handle.task));
      need(doneBefore?.owner_verified===true&&doneBefore.native_owner_verified===true&&same(doneBefore.owner,handle.task.owner)
        &&doneBefore.pending===false&&!doneBefore.preview_visible&&doneBefore.boundary_refusal===null
        &&doneBefore.dialog_diagnostic?.foreign_count===0&&doneBefore.mask_diagnostic?.foreign_count===0
        &&doneBefore.page_tid===donePage.page.tid,
      'Managed JavaScript Done baseline unavailable');
      const done = await driver.dispatchManagedJavascriptDone({task: handle.task,
        expected_source_sha256: handle.draftSha256, execute, record, receiptOptions});
      need(done?.status === 'SUCCEEDED' && done.output?.done_gesture_returned === true
        && done.output.wizard_commit_verified === false && done.output.execution_started === null,
        'Managed JavaScript Done gesture unconfirmed');
      const doneSettled=await driver.waitManagedJavascriptDoneSettlement({task:handle.task,before:doneBefore,
        expected_source_sha256:handle.draftSha256,execute,record,wait});
      if(doneSettled.wizard_error_refusal===true)await rejectDraft(handle,doneBefore,doneSettled,'done');
      need(doneSettled.owned_done_settled===true&&doneSettled.graph_owner_verified===true,
        'Managed JavaScript Done graph owner unconfirmed');
      const graph=await channel(handle.task.deadline).observe({condition:'owned JavaScript graph after Done',
        ready:state=>state.prepared_node_context?.verified===true&&state.prepared_node_context.surface==='graph'
          &&state.wizard?.status==='absent'&&['document_id','workflow_id','node_id'].every(key=>state.prepared_node_context[key]===node[key])});
      need(graph?.prepared_node_context?.verified===true&&graph.prepared_node_context.surface==='graph'
        &&graph.wizard?.status==='absent'&&['document_id','workflow_id','node_id'].every(key=>graph.prepared_node_context[key]===node[key]),
      'Managed JavaScript Done graph owner unconfirmed');
      const {prepared: ignoredPrepared, allowDeactivation: ignoredDeactivation, inputPage:ignoredInputPage, ...selectionTask} = handle.task;
      await execute(driver.makeJavascriptManagedSelectionReadCode({...selectionTask, mode: 'dispose'}));
      active = null;
      uncertain = false;
      return {graph_owner_verified: true, owned_done_settled: true,
        done_gesture_returned: true, execution_started: null, explicit_execute_requested: false,
        source_sha256: handle.draftSha256};
    },
    async discard(handle, {owner, deadline: operationDeadline}) {
      check(owner, operationDeadline);
      need(active === handle && same(handle.owner, owner), 'Managed JavaScript source handle changed');
      // The reader calls discard once after its third full read. Never retry an
      // uncertain Close/Yes result, even if the caller repeats discard.
      uncertain = true;
      const cleanupDeadline = Math.min(deadline, Date.now() + 60000);
      const closed = await driver.closeManagedJavascriptWizard({task: {...handle.task, cleanup_deadline: cleanupDeadline},
        execute, record, receiptOptions});
      need(closed?.verified === true && closed.closed === true && closed.node_id === node.node_id,
        'Managed JavaScript source discard unconfirmed');
      const {prepared: ignoredPrepared, allowDeactivation: ignoredDeactivation, inputPage:ignoredInputPage, ...selectionTask} = handle.task;
      await execute(driver.makeJavascriptManagedSelectionReadCode({...selectionTask, mode: 'dispose'}));
      active = null;
      uncertain = false;
      return {closed: true, owner: {...owner},draft_discarded:closed.draft_discarded,
        settings_applied:closed.settings_applied,execution_started:closed.execution_started};
    },
    get uncertain() { return uncertain; },
    get active() { return active !== null; }
  };
}
