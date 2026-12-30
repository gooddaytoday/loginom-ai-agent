export async function runUserProfile(page, task, runtime, poll, evaluate, receipt, surface, driver, runMainMenu) {
  const reasons = {
    MAIN_MENU_SESSION_CHANGED: [
      'SESSION_CHANGED',
      'The prepared Studio session changed. Verify the current workspace preparation before continuing.',
    ],
    MAIN_MENU_ACTIVE_TAB_UNVERIFIED: [
      'TAB_UNVERIFIED',
      'The active tab or operation ID could not be verified. Check the current tab and inspect the original operation ID.',
    ],
    MAIN_MENU_BLOCKED: [
      'BLOCKED',
      'A Studio overlay or session form blocks the profile surface. Resolve it in Studio before continuing.',
    ],
    MAIN_MENU_PROFILE_REQUIRED: [
      'MENU_REQUIRED',
      'The current profile menu is closed. Open it with the app panel command.',
    ],
    MAIN_MENU_PROFILE_UNVERIFIED: [
      'MENU_UNVERIFIED',
      'The visible panel could not be verified as the current profile menu. Inspect the Studio sidebar.',
    ],
    MAIN_MENU_PROFILE_FOCUS_REQUIRED: [
      'FOCUS_REQUIRED',
      'Focus is outside the profile menu and its avatar. Focus the open menu before requesting an Escape probe.',
    ],
    MAIN_MENU_PROFILE_FOCUS_TRANSFER_UNVERIFIED: [
      'FOCUS_TRANSFER_UNVERIFIED',
      'Focus on Home in the open profile menu could not be verified. Check the active tab and focus the menu before requesting an Escape probe.',
    ],
    MAIN_MENU_KEY_UNCONFIRMED: [
      'ESCAPE_UNCONFIRMED',
      'Escape dispatch or focus could not be confirmed. Observe the current menu before another gesture.',
    ],
    MAIN_MENU_PROFILE_ESCAPE_CHANGED_MENU: [
      'ESCAPE_CHANGED_MENU',
      'The original profile menu did not remain visible after Escape. Inspect the current menu state.',
    ],
    MAIN_MENU_PROFILE_ABOUT_REQUIRED: [
      'ABOUT_REQUIRED',
      'Installation details require an unobstructed About form. Activate About through the section command.',
    ],
    MAIN_MENU_PROFILE_ABOUT_CHANGED: [
      'ABOUT_CHANGED',
      'The active About form changed during observation. Check the active workspace tab.',
    ],
    MAIN_MENU_PROFILE_INSTALLATION_UNVERIFIED: [
      'INSTALLATION_UNVERIFIED',
      'The active About form did not expose complete installation fields. Inspect the visible About form.',
    ],
    MAIN_MENU_PROFILE_TOOLBAR_UNVERIFIED: [
      'TOOLBAR_UNVERIFIED',
      'The sidebar width or toggle state could not be verified. Inspect the visible Studio sidebar.',
    ],
  };
  return runMainMenu(page, task, runtime, poll, evaluate, (task, result) => {
    if (!result.code) return receipt(task, result);
    const [code, message] = reasons[result.code] ?? [
      'UNCONFIRMED', 'The requested Studio observation could not be confirmed. Inspect the active Studio tab and original operation ID.',
    ];
    return receipt(task, {...result, code: 'USER_PROFILE_' + code, message});
  }, surface, driver);
}

export async function userProfileDriver(ctx) {
  const {ui, input, task, before, sameView, unchanged, expanded, active, tid, disabled, pressKey, pick,
    state, prepared, app} = ctx;
  const {all, one, native, inside, need, text} = ui;
  const menuTid = 'MF;AppMenuForm';
  function menuState(panel) {
    const header = inside(panel, menuTid + ';p.h');
    const title = inside(header, menuTid + ';p.h;p.t')?.textContent?.trim();
    const commands = Object.fromEntries(Object.keys(task.menuCommands).map(name => {
      const element = one([...panel.querySelectorAll(`[data-tid="${menuTid};${name}"]`)], name);
      return [name, !element ? 'missing' : !active(element) ? 'hidden' : disabled(element) ? 'disabled' : 'enabled'];
    }));
    const unexpected = all('[data-tid],.x-btn,[role="button"],button', panel).some(element => {
      const id = tid(element);
      return active(element) && (native(element)?.getXType?.() === 'button'
        || element.matches('.x-btn,[role="button"],button'))
        && !(id?.startsWith(menuTid + ';') && Object.hasOwn(task.menuCommands, id.slice(menuTid.length + 1)));
    });
    return {
      title_status: !title ? 'missing' : title === task.account ? 'matches' : 'differs',
      commands,
      commands_match: !unexpected && Object.entries(task.menuCommands).every(([name, expected]) => commands[name] === expected),
    };
  }

  const cardForm = (current, name) => inside(current.card.el?.dom, current.prefix + ';' + name);
  const aboutForm = current => {
    const form = pick(current.prefix + ';About');
    return active(form) && form.classList.contains('bg-about') ? form : null;
  };
  const about = input.command === 'about_state' ? aboutForm(before) : null;
  if (input.command === 'about_state') need(about && !before.panel, 'MAIN_MENU_PROFILE_ABOUT_REQUIRED');
  const updateDeadline = Math.min(Date.now() + 5000, task.deadline - 500);

  function readAbout(current) {
    need(aboutForm(current) === about && !current.panel, 'MAIN_MENU_PROFILE_ABOUT_CHANGED');
    const formTid = tid(about);
    const field = name => {
      const element = inside(about, formTid + ';' + name);
      return active(element) ? element : null;
    };
    const edition = text(field('lblPlatformEditionValue'));
    const version = text(field('lblVersionValue'));
    const copyright = text(field('lblLegalCopyright'));
    if (!edition || edition.length > 256 || !/^\d+(?:\.\d+){1,3}$/.test(version)
      || !copyright || copyright.length > 256) {
      need(Date.now() < updateDeadline, 'MAIN_MENU_PROFILE_INSTALLATION_UNVERIFIED');
      return null;
    }
    const announcement = text(field('btnGoToNewVersion'));
    const terminal = [
      announcement && 'new_version',
      text(field('lblActualVersion')) && 'up_to_date',
      text(field('lblUnknownVersion')) && 'unavailable',
    ].filter(Boolean);
    const checking = field('cmpLoader') || text(field('lblCheckingVersion'));
    const status = terminal.length === 1 ? terminal[0] : checking ? 'checking' : 'unobserved';
    if (terminal.length !== 1 && Date.now() < updateDeadline) return null;
    return {
      form_tid: formTid, edition, version, copyright, update_status: status,
      latest_version: status === 'new_version'
        ? /(?:^|\s)(\d+(?:\.\d+){1,3})$/.exec(announcement)?.[1] ?? null : null,
    };
  }

  const panelFor = current => current.panel === 'app' ? current.panelRoot : null;
  const panel = panelFor(before);
  const ownPanel = element => native(element)?.$className === 'bg.app.view.AppMenuForm';
  function profileClear(current) {
    if (!unchanged(current) || pick('LoginForm') || pick('LockForm')) return false;
    // The main-menu guard already checks the app backdrop and local disabled column masks.
    return !current.panel || current.panel === 'app' || !ui.classifyOverlays().blockingMasks.some(active);
  }

  need(profileClear(before), 'MAIN_MENU_BLOCKED');
  const probeEscape = input.command === 'probe_escape';
  if (probeEscape) {
    need(panel && ownPanel(panel), 'MAIN_MENU_PROFILE_REQUIRED');
    const focused = document.activeElement;
    const sameMenu = current => current && profileClear(current) && panelFor(current) === panel && ownPanel(panel);
    const ownsFocus = current => sameMenu(current) && active(focused)
      && (panel.contains(focused) || current.toolbarButton('btnAvatar')?.contains(focused));
    if (ownsFocus(before)) {
      await pressKey(focused, 'Escape', ownsFocus);
    } else {
      const workflow = prepared.nodeTargetWorkflowNode ?? prepared.stepWorkflowNode;
      const model = before.card.Controller?.FController;
      const inPreparedMenu = current => sameMenu(current) && current.tab === prepared.tab
        && current.tabTid === task.workflowRef.tab_tid && workflow && current.node === workflow
        && current.card.Controller?.FController === model;
      const ownsCanvas = inPreparedMenu(before) && model instanceof app.ModelForm && focused?.tagName === 'DIV'
        && !focused.isContentEditable && active(focused)
        && focused === inside(model.FView?.el?.dom, before.prefix + ';ModelForm;cmpDiagram');
      need(ownsCanvas, 'MAIN_MENU_PROFILE_FOCUS_REQUIRED');

      const home = before.panelButton('btnHomePage');
      const homeAvailable = current => inPreparedMenu(current) && current.panelButton('btnHomePage') === home
        && active(home) && native(home) && !disabled(home);
      const transferError = 'MAIN_MENU_PROFILE_FOCUS_TRANSFER_UNVERIFIED';
      need(homeAvailable(before) && typeof home.focus === 'function' && ui.hitPoint(home), transferError);
      home.focus({preventScroll: true});
      need(homeAvailable(state()) && document.activeElement === home, transferError);
      await pressKey(home, 'Escape', homeAvailable);
    }
  }

  const escapeSettlesAt = probeEscape ? Date.now() + 250 : 0;
  return current => {
    need(sameView(current), input.command === 'about_state'
      ? 'MAIN_MENU_PROFILE_ABOUT_CHANGED' : 'MAIN_MENU_ACTIVE_TAB_UNVERIFIED');
    need(profileClear(current), 'MAIN_MENU_BLOCKED');
    const width = Math.round(current.toolbar.getBoundingClientRect().width);
    const isExpanded = expanded(current);
    need(width > 0 && isExpanded !== null, 'MAIN_MENU_PROFILE_TOOLBAR_UNVERIFIED');
    const avatar = current.toolbarButton('btnAvatar');
    const caption = avatar && one(all('.x-btn-inner', avatar), 'avatar caption');
    const currentPanel = panelFor(current);
    need(!currentPanel || ownPanel(currentPanel), 'MAIN_MENU_PROFILE_UNVERIFIED');
    if (probeEscape) {
      need(currentPanel === panel, 'MAIN_MENU_PROFILE_ESCAPE_CHANGED_MENU');
      if (Date.now() < escapeSettlesAt) return false;
    }
    const installation = about && readAbout(current);
    if (about && !installation) return false;
    const home = active(cardForm(current, 'HomePage')) ? {
      title_matches: document.title === 'Начало · Loginom',
      retained_about_form_tids: [...document.querySelectorAll('.bg-about[data-tid]')].map(tid)
        .filter(id => /^MF;TF(?:-\d+)?;About$/.test(id)),
    } : null;
    return {
      command: input.command, document_id: task.documentId, tab_tid: current.tabTid,
      toolbar: {width, expanded: isExpanded, avatar_visible: Boolean(native(avatar)),
        caption_visible: avatar ? Boolean(text(caption) && caption.getBoundingClientRect().width > 0) : null},
      menu_open: Boolean(currentPanel),
      floating_processes_visible: current.consoleMode === 'floating'
        && active(inside(pick('ConsoleForm'), 'ConsoleForm;ProgressForm')),
      ...(currentPanel ? {menu: menuState(currentPanel)} : {}),
      ...(installation ? {about: installation} : {}),
      ...(home ? {home} : {}),
      ...(probeEscape ? {escape_kept_menu_open: true} : {}),
    };
  };
}
