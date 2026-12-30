export async function runGraphCheck(page, task, runtime, poll, evaluate, surface, makeReceipt, compareLabels) {
  const driver = {toString: () => `(rt,args)=> (${surface})(rt,args,${poll})`};
  const result = await evaluate(page, task, runtime, driver, task);
  if (result.status === 'SUCCEEDED') {
    result.output.comparison = compareLabels(result.output.labels, task.parameters.expected_labels);
  }
  return makeReceipt(task, {actionKey: task.actionKey, ...result});
}

export async function graphCheckInStudio(rt, task, poll) {
  const menuTid = 'MF;MainMenuForm';
  const formTid = task.workflowRef.prefix + ';ModelForm';
  const canvasTid = formTid + ';cmpDiagram';
  const tid = element => element.getAttribute('data-tid');
  const shown = el => rt.visible(el) && !el.closest('.x-hidden-offsets');
  const pressed = (el, component) => component?.pressed === true || el?.classList.contains('x-btn-pressed') === true;
  const menu = () => rt.one(rt.exact(menuTid).filter(shown), 'Studio package menu');
  const refuse = (code, message) => {
    throw Object.assign(Error(message), {graphCheckCode: 'COLLABORATION_GRAPH_' + code});
  };
  const page = {waitForTimeout: ms => new Promise(resolve => setTimeout(resolve, ms))};
  const wait = async (probe, code, message) => {
    try {
      return await poll(page, Math.min(task.deadline, Date.now() + 2500), probe, {label: code});
    } catch (error) {
      if (error.message !== 'Timed out waiting for ' + code) throw error;
      refuse(code, message);
    }
  };
  const session = () => {
    try {
      return rt.requireSession({writable: false});
    } catch (error) {
      if (error.message === 'The active Studio workflow changed') {
        refuse('TARGET_CHANGED', 'The active Studio workflow changed. Select and prepare the intended workflow again.');
      }
      if (error.message === 'The original Studio session is unavailable') {
        refuse('TARGET_CHANGED', 'The original Studio session is unavailable. Check the Studio connection and active tab, then prepare the intended scenario again.');
      }
      throw error;
    }
  };
  const menuBackdrop = component => {
    const manager = component?.zIndexManager ?? globalThis.Ext?.WindowManager;
    const active = manager?.getActive?.() ?? manager?.front;
    return component && active === component ? manager.mask?.dom : null;
  };
  const clear = (s, root = null) => {
    const overlays = rt.classifyOverlays({prep: s.prep});
    const backdrop = menuBackdrop(rt.native(root));
    if (overlays.foreignDialogs.some(shown)
      || overlays.menus.some(el => shown(el) && el !== root && !el.contains(root))) {
      refuse('UI_BLOCKED', 'A Studio dialog or another menu is open. Resolve it in Studio and retry with a new operation ID.');
    }
    return overlays.blockingMasks.every(mask => {
      if (!shown(mask) || (mask === backdrop && !rt.text(mask))) return true;
      if (root?.contains(mask) && !rt.text(mask) && mask.matches('.x-mask:not(.x-mask-msg)')
        && mask.parentElement?.getAttribute('data-tid') === menuTid + ';pnlSaveClosePackage'
        && mask.parentElement.matches('.x-item-disabled')) return true;
      return (tid(mask) === s.prefix || tid(mask) === formTid)
        && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')
        && !mask.classList.contains('x-masked') && rt.native(mask)?.isMasked?.() !== true;
    });
  };
  const canvasOf = s => {
    const graph = s.model?.FDiagram?.FmxGraph;
    const canvas = rt.one(rt.exact(canvasTid).filter(shown), 'active Studio canvas');
    return canvas && graph?.container === canvas && s.model.FView?.el?.dom?.contains(canvas) ? canvas : null;
  };

  let cleanupComplete = true;
  try {
    const {original, canvas} = await wait(() => {
      const current = session();
      const element = canvasOf(current);
      return clear(current) && element && {original: current, canvas: element};
    }, 'CANVAS_UNAVAILABLE', 'The prepared graph did not become visible. Open its canvas, wait for loading to finish and retry.');
    const diagram = original.model.FDiagram;
    const graph = diagram.FmxGraph;
    const readOnly = original.pkg?.ReadOnly;
    const target = () => {
      const current = session();
      if (current.prepare !== original.prepare || current.card !== original.card || current.pkg !== original.pkg
        || current.model !== original.model || current.model.FDiagram !== diagram
        || diagram.FmxGraph !== graph || graph.container !== canvas || !canvas.isConnected
        || current.pkg.ReadOnly !== readOnly || typeof readOnly !== 'boolean') {
        refuse('TARGET_CHANGED', 'The Studio package, mode or canvas changed. Select and prepare the intended scenario again.');
      }
      return current;
    };
    if (menu() || !clear(target())) {
      refuse('UI_BLOCKED', 'The Studio package menu or a loading overlay is already open. Close the menu or wait for loading and retry.');
    }

    const trigger = rt.one(rt.exact('MF;cntMain;tlbMainToolbar;btnPackagesMenu'), 'Studio package menu button');
    const triggerComponent = rt.native(trigger);
    if (pressed(trigger, triggerComponent)) {
      refuse('UI_BLOCKED', 'The Packages button is already pressed. Release the Packages button in Studio and retry with a new operation ID.');
    }
    if (!triggerComponent || triggerComponent.isDisabled?.() === true || !rt.hitPoint(trigger)) {
      refuse('MENU_UNAVAILABLE', 'The Studio Packages button is unavailable. Make it visible and retry.');
    }
    let root;
    let menuComponent;
    let backdrop;
    let targetFailure;
    let saveEnabled;
    let saveAsEnabled;
    const watchTarget = () => {
      if (targetFailure) return;
      try {
        target();
      } catch (error) {
        targetFailure = error;
      }
    };
    cleanupComplete = false;
    try {
      trigger.click();
      root = await wait(() => {
        watchTarget();
        return menu();
      }, 'MENU_UNAVAILABLE', 'The Packages button did not open its menu. Check Studio and retry.');
      menuComponent = rt.native(root);
      backdrop = menuBackdrop(menuComponent);
      if (targetFailure) throw targetFailure;
      const readDisabled = name => rt.native(rt.inside(root, menuTid + ';' + name))?.isDisabled?.();
      [saveEnabled, saveAsEnabled] = await wait(() => {
        const current = target();
        if (menu() !== root) {
          refuse('MENU_CHANGED', 'The Packages menu opened by the check changed. Close any open Studio menus and retry.');
        }
        if (!clear(current, root)) return null;
        const saveDisabled = readDisabled('btnSavePackage');
        const saveAsDisabled = readDisabled('btnSaveAsPackage');
        return typeof saveDisabled === 'boolean' && typeof saveAsDisabled === 'boolean'
          ? [!saveDisabled, !saveAsDisabled] : null;
      }, 'CONTROLS_UNAVAILABLE', 'Studio did not expose both Save controls. Open the scenario fully and retry.');
    } finally {
      if (shown(root) && menu() === root && menuComponent && rt.native(root) === menuComponent) {
        backdrop ??= menuBackdrop(menuComponent);
        const sameTrigger = rt.native(trigger) === triggerComponent;
        if (sameTrigger && triggerComponent.pressed === true && rt.hitPoint(trigger)) {
          trigger.click();
        } else {
          if (sameTrigger && pressed(trigger, triggerComponent)) triggerComponent.toggle?.(false);
          if (shown(root) && !pressed(trigger, triggerComponent)) menuComponent.hide?.();
        }
      }
      await wait(() => {
        watchTarget();
        return !shown(root) && !shown(backdrop) && !pressed(trigger, triggerComponent);
      }, 'MENU_NOT_CLOSED', 'The Packages menu, its backdrop or its button did not reset. Close the menu and release the Packages button in Studio before retrying.');
      cleanupComplete = Boolean(root) || (!targetFailure && !menu() && clear(target()));
    }

    if (targetFailure) throw targetFailure;
    let previousSample;
    const labels = await wait(() => {
      const current = target();
      const nodes = diagram.FNodes?.FCollection;
      if (menu() || !clear(current) || canvasOf(current) !== canvas
        || canvas.closest('.x-masked') || graph.model?.updateLevel > 0
        || current.model.FSynchronizeCount > 0 || !Array.isArray(nodes)
        || typeof graph.view?.getState !== 'function') {
        previousSample = undefined;
        return null;
      }
      // A loaded native label can exist before its SVG text has been painted.
      const pendingLabel = nodes.some(({FLabel: label}) => {
        if (!label?.FRawValue?.trim() || label.FCell?.visible === false) return false;
        const drawing = label.FCell && graph.view.getState(label.FCell)?.text?.node;
        return !drawing || !canvas.contains(drawing) || !drawing.textContent.trim();
      });
      if (pendingLabel) {
        previousSample = undefined;
        return null;
      }
      const observed = rt.all('[data-tid]', canvas)
        .filter(el => shown(el) && tid(el).endsWith(';Label;Label'))
        .map(el => {
          // SVG groups lack innerText, but their rendered HTML preserves line breaks.
          const html = el.namespaceURI === 'http://www.w3.org/2000/svg' && el.matches('g')
            ? rt.all('foreignObject', el).flatMap(object => [...object.children])
              .find(child => shown(child) && typeof child.innerText === 'string')
            : null;
          return (html?.innerText ?? el.innerText ?? el.textContent).trim();
        });
      const sample = JSON.stringify(observed);
      if (sample === previousSample) return observed;
      previousSample = sample;
      return null;
    }, 'CANVAS_NOT_READY', 'The graph did not finish drawing its labels. Wait for the active canvas to settle and retry.');
    const current = target();
    if (menu() || !clear(current) || canvasOf(current) !== canvas) {
      refuse('UI_BLOCKED', 'The Studio canvas became blocked. Close open menus or wait for loading to finish and retry.');
    }
    return {status: 'SUCCEEDED', output: {
      document_id: task.parameters.document_id,
      workflow_id: task.parameters.workflow_id,
      active_tab_tid: tid(original.tab),
      canvas_tid: canvasTid,
      package_ref: {path: current.path, persisted: current.path !== null, read_only: readOnly},
      save_enabled: saveEnabled,
      save_as_enabled: saveAsEnabled,
      labels,
      label_count: labels.length,
      read_only_warning: visibleReadOnlyWarning(current.path),
    }};
  } catch (error) {
    return {status: 'NOT_APPLIED', cleanupComplete,
      code: error.graphCheckCode ?? 'COLLABORATION_GRAPH_UNAVAILABLE',
      message: error.graphCheckCode ? error.message
        : 'Studio could not verify the graph or its Packages menu. Close any open Packages menu, then reopen and prepare the intended scenario before retrying.'};
  }

  function visibleReadOnlyWarning(path) {
    if (path === null) return null;
    const messages = [
      `Пакет "${path}" открыт только на чтение, потому что он уже открыт другим пользователем, либо к файлу есть доступ только на чтение. Сохранение возможно только под другим именем.`,
      `Package "${path}" was opened as read-only because it is already open by another user or the file is read-only. Saving is only possible under a different name.`,
    ];
    for (const root of rt.all('[data-tid].bg-notify-msg-color-warning')) {
      if (!shown(root) || !/^toast(?:-\d+)?$/.test(tid(root)) || !rt.isInfoToast(root)) continue;
      const message = (root.innerText ?? root.textContent).trim().replace(/^(?:Предупреждение|Warning)\s+/, '');
      if (messages.includes(message)) return message;
    }
    return null;
  }
}
