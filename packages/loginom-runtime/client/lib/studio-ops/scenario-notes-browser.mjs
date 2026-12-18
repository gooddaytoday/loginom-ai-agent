export async function runScenarioNotes(page, task, runtime, poll, evaluate, surface, budgetOutput, styles, budget, makeReceipt, grid, createEditor, createGeometry, createMarkdown) {
  const receipt = patch => makeReceipt(task, {actionKey: 'scenario.notes', ...patch});
  if (task.refusal) return receipt({status: 'NOT_APPLIED', code: task.refusal});
  const driver = {toString: () => `(rt,args)=>(
    ${surface})(rt,args,${poll},${grid},${createEditor},${createGeometry},${createMarkdown})`};
  const step = (command, extra = {}) => evaluate(page, task, runtime, driver, {
    command, operationId: task.operationId, p: task.parameters, sourceOperation: task.sourceOperation, styles, deadline: task.deadline, ...extra,
  });
  const result = await (async () => {
    if (task.verifyOnly) return step('verify');
    let next = await step('start');
    while (!next.done) {
      const {x, y, dx, dy, clickCount, button, kind} = next.value;
      let failed = false;
      try {
        if (kind === 'hover') await page.mouse.move(x, y);
        if (kind === 'click') {
          if (clickCount === 2) await page.mouse.dblclick(x, y, {button});
          else await page.mouse.click(x, y, {button});
        }
        if (kind === 'drag') {
          await page.mouse.move(x, y);
          await page.mouse.down();
          try { await page.mouse.move(x + dx, y + dy, {steps: 12}); }
          finally { await page.mouse.up(); }
        }
      } catch {
        failed = true;
      }
      next = await step('next', {failed});
    }
    return next.value;
  })();
  if (result.status !== 'SUCCEEDED') return receipt(result);
  try {
    return receipt({...result, output: budgetOutput(result.output, budget - 2048)});
  } catch {
    return receipt({status: result.effectPossible ? 'AMBIGUOUS' : 'NOT_APPLIED',
      effectPossible: result.effectPossible,
      code: result.effectPossible ? 'NOTES_RESULT_UNCONFIRMED' : 'NOTES_PREFLIGHT'});
  }
}

export async function notesSurface(rt, {command, operationId, p, sourceOperation, styles, deadline, failed},
  poll, grid, createEditor, createGeometry, createMarkdown) {
  const {action, document_id, workflow_id} = p;
  const writable = action !== 'read';
  const prep = globalThis.__loginomDockPreparationV1;
  const session = () => rt.requireSession({writable, allowNested: true});
  if (command === 'next') {
    const current = prep?.scenarioNotes;
    if (current?.id !== operationId || !current.flow) throw Error('Notes gesture lost its owner');
    return failed ? current.flow.throw(Error('NOTES_PREFLIGHT')) : current.flow.next();
  }
  if (command === 'verify') {
    const current = prep?.scenarioNotes;
    return current?.id === operationId && current.proof?.(session)
      || {status: 'AMBIGUOUS', effectPossible: writable, cleanupComplete: false, code: 'NOTES_RESULT_UNCONFIRMED'};
  }

  let s;
  try { s = session(); }
  catch {
    return {done: true, value: {status: 'NOT_APPLIED', code: 'NOTES_SCENARIO_REQUIRED'}};
  }
  const state = {id: operationId, flow: run()};
  prep.scenarioNotes = state;
  return state.flow.next();

  async function* run() {
    const {app, pkg, active, controller, model, prefix, card, conn} = s;
    const diagram = model?.FDiagram, graph = diagram?.FmxGraph, canvas = graph?.container;
    const form = model?.FView?.el?.dom;
    const modelTid = prefix + ';ModelForm;';
    const windowTid = modelTid + 'ModalWindow_MarkdownEditor';
    const editorTid = windowTid + ';MarkdownEditor;';
    const annotations = () => diagram.FAnnotation.FCollection;
    const nodes = () => diagram.FNodes.FCollection;
    const clipboard = app.ModelNodesClipboard;
    const pastable = () => clipboard?.IsPastable?.() === true;
    const peekBuffer = () => {
      if (typeof clipboard?.GetBuffer !== 'function' || typeof clipboard?.SetBuffer !== 'function' || !pastable()) {
        return null;
      }
      const buffer = clipboard.GetBuffer();
      // Studio clears a pending cut on GetBuffer, so put it back before yielding.
      if (buffer?.Cut) clipboard.SetBuffer(buffer);
      return buffer;
    };
    const annotationBuffer = () => {
      const buffer = peekBuffer();
      if (!buffer || buffer.Nodes?.some(Boolean) || buffer.Links?.some(Boolean)) return null;
      return buffer;
    };
    const notesClipboard = () => {
      const current = prep.scenarioNotesClipboard;
      const buffer = current && annotationBuffer();
      if (buffer && buffer.WorkFlow === current.workflow && Boolean(buffer.Cut) === current.cut &&
        buffer.Annotations === current.annotationsRef) {
        const annotations = (buffer.Annotations ?? []).filter(Boolean);
        if (annotations.length === current.count && annotations.every((item, i) => item === current.annotations[i])) {
          return current;
        }
      }
      delete prep.scenarioNotesClipboard;
      return null;
    };
    const guard = (condition, code = 'NOTES_PREFLIGHT') => rt.need(condition, code);
    const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
    const normal = id => id.replace(/[{}]/g, '').toLowerCase();
    const annotationById = id => annotations().find(ann => normal(ann.FGuid) === normal(id));
    const nodeById = id => nodes().find(node => node.FGuid === id);
    const note = node => node.Comment?.GetNote?.();
    const drawing = item => item?.FCell && graph.view.getState(item.FCell)?.shape?.node;
    const tid = item => drawing(item)?.getAttribute('data-tid') ?? '';
    const rendered = (item, suffix) => tid(item) ? rt.inside(canvas, tid(item) + suffix) : null;
    const noteDrawing = node => rendered(node, ';Note');
    const joinCount = () => rt.exact(prefix + ';Graph;CommentJoin', canvas).length;
    const source = item => {
      guard(typeof item?.FRawValue === 'string');
      return item.FRawValue;
    };
    const geometry = (item, commentOwner = null) => {
      const g = item?.FCell?.geometry;
      if (commentOwner && g?.relative) {
        const owner = commentOwner.FCell?.geometry;
        const offset = g.offset;
        guard(owner && offset && [owner.x, owner.y, offset.x, offset.y, g.width, g.height].every(Number.isFinite));
        return {
          position: {x: owner.x + offset.x, y: owner.y + offset.y},
          size: {width: g.width, height: g.height},
        };
      }
      guard(g && [g.x, g.y, g.width, g.height].every(Number.isFinite));
      return {position: {x: g.x, y: g.y}, size: {width: g.width, height: g.height}};
    };
    const label = node => node.FLabel?.FRawValue ?? tid(node).split(';Graph;').at(-1);
    const annotationRow = ann => ({
      annotation_id: ann.FGuid, tid: tid(ann), text: source(ann), style_num: ann.FStyleNum,
      fill: styles[ann.FStyleNum].fill, stroke: styles[ann.FStyleNum].stroke,
      dashed: styles[ann.FStyleNum].dashed, ...geometry(ann),
    });
    const commentRow = node => {
      const item = note(node);
      const g = geometry(item, node);
      const expanded = typeof item.FIsExpanded === 'boolean' ? item.FIsExpanded : g.size.height > 40;
      return {node_id: node.FGuid, node_label: label(node), text: source(item),
        visible: rt.visible(noteDrawing(node)), expanded, ...g};
    };
    const blockers = expectedModal => rt.classifyOverlays({prep, ownedWizard: form, expectedModal}).hasBlockingOverlay;
    const quiet = () => !blockers() && !canvas?.closest('.x-masked') &&
      !graph?.isMouseDown && !(model?.FSynchronizeCount > 0) && !(graph?.model?.updateLevel > 0);
    const sameCanvas = () => {
      const now = session();
      guard(now.active === active && now.model === model, 'NOTES_SCENARIO_REQUIRED');
    };
    const timeout = Math.min(deadline - 750, Date.now() + 55_000);
    const timer = {waitForTimeout: ms => new Promise(resolve => setTimeout(resolve, ms))};
    const wait = (probe, {navigation = false, cleanup = false} = {}) => poll(timer, cleanup ? deadline : timeout, () => {
      if (!navigation) sameCanvas();
      return probe();
    }, {label: 'notes state'});

    let effect = false;
    let cleanup = null;
    const mutate = () => { effect = true; };
    const button = name => {
      const item = model.Items?.[name];
      guard(item && item.disabled !== true && typeof item.handler === 'function');
      return () => item.handler.call(item.scope ?? model, item);
    };
    const select = (wantedNodes, wantedAnnotations) => {
      diagram.SelectItems(wantedNodes, wantedAnnotations);
      const exact = (actual, wanted) => actual.length === wanted.length && wanted.every(item => actual.includes(item));
      guard(exact(diagram.GetSelectedNodes(), wantedNodes) && exact(diagram.GetSelectedAnnotations(), wantedAnnotations));
      guard(graph.getSelectionCells().length === wantedNodes.length + wantedAnnotations.length);
    };
    const dialog = () => rt.one(rt.exact(windowTid), 'notes editor');
    const plain = () => rt.one(rt.all('textarea.mxCellEditor[maxlength="100000"]', canvas), 'notes editor');
    const clickControl = (root, control) => {
      const el = rt.control(root, control);
      el.click();
    };
    const setCleanup = fn => { cleanup = fn; };
    const edit = createEditor({rt, pkg, graph, guard, drawing, rendered, windowTid, editorTid, dialog, plain,
      wait, blockers, sameCanvas, clickControl, mutate, quiet, setCleanup});
    const {move, resize} = createGeometry({rt, graph, canvas, guard, drawing, noteDrawing, rendered,
      select, mutate, wait, quiet, geometry, grid, equal});

    const checkNode = node => {
      guard(node, 'NOTES_NODE_NOT_FOUND');
      guard(node !== diagram.GenericInputNode && node !== diagram.GenericOutputNode &&
        node.FIconCls !== 'bg-vendor-icon-modelvariables' && !globalThis.mx?.Graph?.IsSideNode?.(node),
      'NOTES_SYSTEM_NODE');
      guard(node.FLocked !== true && node.Locked !== true, 'NOTES_NODE_LOCKED');
      guard(node.FRunning !== true && node.IsRunning?.() !== true, 'NOTES_NODE_RUNNING');
    };
    const commentCommand = async function* (node, name) {
      select([node], []);
      const point = rt.hitPoint(drawing(node));
      guard(point);
      yield {kind: 'click', button: 'right', ...point};
      const item = await wait(() => rt.one(rt.exact('mn;' + name)));
      const menu = item.closest('.x-menu,[role="menu"]');
      const overlays = rt.classifyOverlays({prep});
      const target = rt.hitPoint(item);
      guard(menu && overlays.menus.length === 1 && overlays.menus[0] === menu && !overlays.dialogs.length &&
        !overlays.blockingMasks.length && target);
      checkNode(node);
      mutate();
      yield {kind: 'click', ...target};
    };
    const toggleComment = async function* (node, key, value) {
      if (commentRow(node)[key] === value) return;
      if (key === 'visible') {
        const point = rt.hitPoint(drawing(node));
        if (point) yield {kind: 'hover', ...point};
      }
      checkNode(node);
      const point = rt.hitPoint(rendered(node, key === 'visible' ? ';CommentButton' : ';Note;BottomLine'));
      guard(point && quiet());
      const joins = key === 'visible' ? joinCount() + (value ? 1 : -1) : null;
      mutate();
      yield {kind: 'click', ...point};
      await wait(() => quiet() && commentRow(node)[key] === value && (joins === null || joinCount() === joins));
    };

    const setMarkdown = createMarkdown({rt, prep, main: s.main, ownerReceipt: s.prepare, owner: s.owner,
      sourceOperation, active, controller, pkg, card, conn, guard, blockers, wait, clickControl, prefix, mutate, setCleanup});

    try {
      guard(model instanceof app.ModelForm && rt.inside(form, modelTid + 'cmpDiagram') === canvas && rt.visible(canvas),
        'NOTES_SCENARIO_REQUIRED');
      guard(Array.isArray(annotations()) && Array.isArray(nodes()) && typeof pkg.MarkdownEnabled === 'boolean');
      guard(quiet() && !graph.cellEditor?.editingCell && !plain());
      const nodeStamp = () => JSON.stringify(nodes().map(node =>
        [node.FGuid, label(node), node.FCell?.geometry?.x, node.FCell?.geometry?.y]));
      const notesStamp = omitted => JSON.stringify(annotations().filter(item => !omitted.has(item.FGuid)).map(annotationRow));
      const beforeNodes = nodeStamp();
      const before = annotations().map(annotationRow);
      const oldIds = new Set(before.map(row => row.annotation_id));
      const removed = new Set();
      const edited = new Set();
      const added = () => annotations().filter(item => !oldIds.has(item.FGuid));
      const output = {document_id, workflow_id, action};
      const targets = (p.annotation_ids ?? (p.annotation_id ? [p.annotation_id] : [])).map(annotationById);
      guard(targets.every(Boolean), 'NOTES_ANNOTATION_NOT_FOUND');
      const node = p.node_id && nodeById(p.node_id);
      if (p.node_id) guard(node, 'NOTES_NODE_NOT_FOUND');

      switch (action) {
        case 'read': {
          if (p.include_preview && pkg.MarkdownEnabled) {
            const item = node ? note(node) : targets[0];
            guard(item, 'NOTES_COMMENT_NOT_FOUND');
            output.preview = yield* edit(item, undefined, {preview: true});
          }
          output.annotations = annotations().map(annotationRow);
          output.comments = nodes().filter(note).map(commentRow);
          output.clipboard_has_annotations = Boolean(notesClipboard());
          break;
        }
        case 'annotation_create':
        case 'annotation_update': {
          const creating = action === 'annotation_create';
          if (creating) {
            const create = button('btnAddAnnotation');
            mutate();
            create();
            targets.push(await wait(() => {
              const matches = added();
              if (!quiet() || matches.length !== 1) return null;
              const label = rendered(matches[0], ';Label');
              return label && label.getBoundingClientRect().width > 0 && matches[0];
            }));
            if (dialog() || plain()) yield* edit(targets[0], p.text ?? '', {alreadyOpen: true});
          }
          for (const ann of targets) {
            guard(!ann.FLocked);
            edited.add(ann.FGuid);
          }
          guard(p.expected_text === undefined || source(targets[0]) === p.expected_text, 'NOTES_TEXT_MISMATCH');
          if (p.text !== undefined && source(targets[0]) !== p.text) {
            yield* edit(targets[0], p.text);
            await wait(() => quiet() && source(annotationById(targets[0].FGuid)) === p.text);
          }
          const style = p.style ?? (creating ? 6 : undefined);
          if (style !== undefined) {
            if (targets.some(ann => ann.FStyleNum !== style)) {
              select([], targets);
              const changeStyle = button('btnStyle' + style);
              mutate();
              changeStyle();
            }
            const palette = styles[style];
            await wait(() => quiet() && targets.every(ann => {
              const current = annotationById(ann.FGuid);
              const cellStyle = graph.getCellStyle(current.FCell);
              return current.FStyleNum === style && (cellStyle.fillColor ?? 'none') === palette.fill &&
                (cellStyle.strokeColor ?? 'none') === palette.stroke && Boolean(Number(cellStyle.dashed)) === palette.dashed;
            }));
          }
          const current = targets.map(ann => annotationById(ann.FGuid));
          yield* move(current, p.position, p.delta);
          yield* resize(current[0], p.size);
          if (creating) output.annotation = annotationRow(annotationById(current[0].FGuid));
          else output.annotations = current.map(ann => annotationRow(annotationById(ann.FGuid)));
          break;
        }
        case 'annotation_delete': {
          guard(targets.every(item => !item.FLocked));
          select([], targets);
          const remove = button('btnRemoveSelected');
          remove();
          const prompt = await wait(() => {
            const overlays = rt.classifyOverlays({prep});
            return overlays.dialogs.length === 1 && rt.inside(overlays.dialogs[0], 'msgbox;tlb;yes') && overlays.dialogs[0];
          });
          const body = rt.inside(prompt, 'msgbox;cnt;cnt;cmp') ?? rt.inside(prompt, 'msgbox;cnt;cnt') ?? prompt;
          const message = (body.innerText ?? rt.text(body)).replace(/\s+/g, ' ').trim();
          const single = targets.length === 1 && /^Удалить выделенную заметку\?$/.test(message);
          const group = new RegExp('^Удалить выделенные объекты\\? ?[•\\-]? ?Заметки: ?' + targets.length + '$').test(message);
          cleanup = async () => {
            sameCanvas();
            if (rt.visible(prompt) && !blockers(prompt) && /Удалить выделен/.test(message))
              clickControl(prompt, 'msgbox;tlb;no');
            await wait(quiet, {cleanup: true});
          };
          guard(!blockers(prompt) && (single || group), 'NOTES_DELETE_SAFETY_REFUSED');
          const selected = diagram.GetSelectedAnnotations();
          guard(diagram.GetSelectedNodes().length === 0 && selected.length === targets.length &&
            targets.every(item => selected.includes(item)) && graph.getSelectionCells().length === targets.length,
          'NOTES_DELETE_SAFETY_REFUSED');
          const confirm = rt.control(prompt, 'msgbox;tlb;yes', 'Удалить');
          mutate();
          confirm.click();
          await wait(() => quiet() && targets.every(ann => !annotationById(ann.FGuid)));
          cleanup = null;
          output.deleted_ids = targets.map(ann => ann.FGuid);
          output.deleted_ids.forEach(id => removed.add(id));
          break;
        }
        case 'annotation_clipboard': {
          const kind = p.clipboard_action;
          output.clipboard_action = kind;
          if (kind !== 'paste') {
            const cut = kind === 'cut';
            if (cut) guard(targets.every(ann => !ann.FLocked));
            select([], targets);
            const send = button(cut ? 'btnCut' : 'btnCopy');
            delete prep.scenarioNotesClipboard;
            mutate();
            send();
            prep.scenarioNotesClipboard = await wait(() => {
              if (!quiet() || model.Items?.btnPaste?.disabled !== false) return null;
              const buffer = annotationBuffer();
              if (!buffer || buffer.WorkFlow !== model.FWorkFlow || Boolean(buffer.Cut) !== cut) return null;
              const annotations = (buffer.Annotations ?? []).filter(Boolean);
              if (annotations.length !== targets.length) return null;
              return {workflow: buffer.WorkFlow, cut, count: targets.length, annotationsRef: buffer.Annotations, annotations};
            });
          } else {
            const clip = notesClipboard();
            guard(clip && model.Items?.btnPaste?.disabled !== true, 'NOTES_CLIPBOARD_EMPTY');
            const paste = button('btnPaste');
            const {cut, count, workflow} = clip;
            const movingHere = cut && workflow === model.FWorkFlow;
            mutate();
            const settled = paste();
            if (settled?.then) await settled;
            const pasted = await wait(() => {
              if (!quiet()) return null;
              const selected = diagram.GetSelectedAnnotations();
              if (selected.length !== count || diagram.GetSelectedNodes().length) return null;
              if (cut && pastable() && model.Items.btnPaste.disabled !== true) return null;
              if (movingHere) return selected;
              return selected.every(ann => !oldIds.has(ann.FGuid)) ? selected : null;
            });
            if (cut) delete prep.scenarioNotesClipboard;
            if (movingHere) {
              const removedRows = before.filter(row => !annotationById(row.annotation_id));
              const created = pasted.filter(ann => !oldIds.has(ann.FGuid));
              guard(removedRows.length === created.length);
              removedRows.forEach(row => removed.add(row.annotation_id));
              pasted.forEach(ann => edited.add(ann.FGuid));
            }
            if (p.position) {
              const origin = geometry(pasted[0]).position;
              yield* move(pasted, undefined, {dx: grid(p.position.x) - origin.x, dy: grid(p.position.y) - origin.y});
            }
            output.pasted_annotation_ids = pasted.map(ann => ann.FGuid);
          }
          output.clipboard_has_annotations = Boolean(notesClipboard());
          break;
        }
        case 'comment_set':
        case 'comment_delete': {
          checkNode(node);
          const present = Boolean(note(node));
          if (action === 'comment_delete') {
            guard(present, 'NOTES_COMMENT_NOT_FOUND');
            const joins = joinCount() - Number(Boolean(noteDrawing(node)));
            yield* commentCommand(node, 'mniRemoveComment');
            await wait(() => quiet() && !note(node) && !noteDrawing(node) && !rendered(node, ';CommentButton') &&
              joinCount() === joins);
            output.node_id = p.node_id;
            break;
          }

          if (!present) {
            guard(p.text !== undefined, 'NOTES_EMPTY_COMMENT');
            yield* commentCommand(node, 'mniAddComment');
            yield* edit(null, p.text, {alreadyOpen: true});
            await wait(() => quiet() && note(node) && source(note(node)) === p.text);
          }
          const initial = commentRow(node);
          const needsText = p.text !== undefined && p.text !== initial.text;
          const needsSurface = needsText || p.expanded !== undefined || p.position || p.offset || p.size;
          if (needsSurface) {
            yield* toggleComment(node, 'visible', true);
            if (p.size || needsText) yield* toggleComment(node, 'expanded', true);
            if (needsText) {
              const point = rt.hitPoint(rendered(node, ';Note;Label'), {double: true});
              guard(point);
              yield {kind: 'click', ...point};
              yield* edit(null, p.text, {alreadyOpen: true});
              await wait(() => quiet() && source(note(node)) === p.text);
            }
            yield* move([note(node)], p.position, p.offset, node);
            yield* resize(note(node), p.size, node);
            yield* toggleComment(node, 'expanded', p.expanded ?? initial.expanded);
          }
          yield* toggleComment(node, 'visible', p.visible ?? initial.visible);
          output.comment = commentRow(node);
          break;
        }
        case 'set_markdown':
          output.changed = await setMarkdown(p.markdown_enabled);
          break;
      }

      const live = session();
      guard(live.active === active);
      if (action !== 'set_markdown' || !output.changed) {
        guard(quiet() && nodeStamp() === beforeNodes);
        const excluded = new Set([...removed, ...edited]);
        const beforeUntouched = before.filter(row => !excluded.has(row.annotation_id));
        const afterUntouched = notesStamp(new Set([...excluded, ...added().map(ann => ann.FGuid)]));
        guard(afterUntouched === JSON.stringify(beforeUntouched));
        guard(added().length === (output.annotation ? 1 :
          output.pasted_annotation_ids?.filter(id => !oldIds.has(id)).length ?? 0));
      }
      output.markdown_enabled = pkg.MarkdownEnabled;
      if (action === 'annotation_update' || action === 'comment_set') effect = true;
      const result = {status: 'SUCCEEDED', output, effectPossible: effect};
      const stamp = action !== 'set_markdown' ? JSON.stringify([
        nodeStamp(), annotations().map(annotationRow), nodes().filter(note).map(commentRow),
      ]) : null;
      const clip = action === 'annotation_clipboard' ? notesClipboard() : null;
      state.proof = requireSession => {
        const now = requireSession();
        if (now.active !== active || now.pkg.MarkdownEnabled !== output.markdown_enabled || blockers()) return null;
        if (action === 'set_markdown') return now.model?.GetMarkdownEnabled?.() === output.markdown_enabled && result;
        if (now.model !== model || !quiet() || plain() || (action === 'annotation_clipboard' && notesClipboard() !== clip)) return null;
        return stamp === JSON.stringify([
          nodeStamp(), annotations().map(annotationRow), nodes().filter(note).map(commentRow),
        ]) && result;
      };
      return result;
    } catch (error) {
      let cleanupComplete = true;
      try {
        if (cleanup) await cleanup();
        const invalid = rt.classifyOverlays({prep}).dialogs.find(el => rt.text(el).includes('Неверное значение комментария'));
        if (effect && action === 'comment_set' && invalid && !blockers(invalid)) {
          sameCanvas();
          clickControl(invalid, 'msgbox;tlb;ok');
          await wait(() => !rt.visible(invalid), {cleanup: true});
        }
        if (rt.classifyOverlays({prep}).hasBlockingOverlay || (canvas && plain())) cleanupComplete = false;
      } catch {
        cleanupComplete = false;
      }
      const code = /^NOTES_[A-Z_]+$/.test(error.message) ? error.message : 'NOTES_PREFLIGHT';
      return {status: effect ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: effect, cleanupComplete,
        code: effect ? 'NOTES_RESULT_UNCONFIRMED' : code};
    } finally {
      state.flow = null;
    }
  }
}
