export function bindOracleTest(ui, dialog, locator, wizardTid, modalOwner) {
  const promptTid = 'DBLoginPromptForm';
  const errorBox = () => globalThis.bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  let submission;

  return async (command, value) => {
    const ownedWizard = await dialog('ownedWizard');
    const onList = !ownedWizard && await dialog('at', 'list');
    const root = ownedWizard && ui.inside(document, wizardTid);
    if (!root && !onList) return null;
    if (command === 'oracleTestArm') {
      if (ui.classifyOverlays({ ownedWizard: root, expectedModal: root || null }).hasBlockingOverlay) return null;
      submission = { ...value, root, normal: globalThis.Ext?.Msg?.cfg, error: errorBox()?.cfg };
      return true;
    }
    if (!submission || submission.root !== root) return null;
    const { dialogs } = ui.classifyOverlays({ ownedWizard: root });
    if (dialogs.length !== 1) return null;
    const [modal] = dialogs;
    const overlay = ui.classifyOverlays({ ownedWizard: root, expectedModal: modal });
    if (overlay.foreignDialogs.length || overlay.menus.length || overlay.blockingMasks.some(mask =>
      !modalOwner().includes(mask) || !mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))) return null;
    const box = ui.native(modal);
    if (box?.$className === 'bg.app.view.DBLoginPromptForm' && modal.getAttribute('data-tid') === promptTid) {
      const field = name => ui.native(ui.inside(modal, promptTid + ';' + name));
      const button = name => ui.inside(modal, promptTid + ';' + name);
      const address = field('edtDatabasePath'), tag = field('edtDatabaseTag');
      const login = field('edtLogin'), password = field('edtPassword');
      const loginInput = login?.inputEl?.dom, passwordInput = password?.inputEl?.dom;
      if (address?.readOnly !== true || tag?.readOnly !== true || address.getValue?.() !== submission.address
        || (submission.login !== undefined && !submission.promptSeen && login?.getValue?.() !== submission.login)
        || !ui.visible(loginInput) || !ui.visible(passwordInput) || passwordInput.type !== 'password') return null;
      if (submission.prompt && submission.prompt !== modal) return null;
      submission.prompt = modal;
      submission.promptSeen = true;
      const loginValue = login?.getValue?.();
      const loginPresent = typeof loginValue === 'string' && Boolean(loginValue.trim());
      if (command === 'oracleTestCancel') return ui.text(button('btnCancel')) === 'Отмена' && locator(button('btnCancel'));
      if (command === 'oracleTestState') return { prompt: true, focus: document.activeElement === loginInput ? 'login'
        : document.activeElement === passwordInput ? 'password' : 'other', loginPresent };
      if (!submission.synthetic && !submission.live) return null;
      if (command === 'oracleTestInput') return value === 'login' ? locator(loginInput, login) : locator(passwordInput, password);
      if (command === 'oracleTestSubmit' && (!submission.live || (loginPresent
        && (submission.live.login === undefined || loginValue === submission.live.login)))) {
        return ui.text(button('btnApply')) === 'Подключиться' && locator(button('btnApply'));
      }
      return null;
    }
    const error = box && box === errorBox() && box.cfg !== submission.error;
    const normal = box && box === globalThis.Ext?.Msg && box.cfg !== submission.normal;
    const ending = suffix => ui.one(ui.all('[data-tid]', modal).filter(el => el.getAttribute('data-tid').endsWith(';' + suffix)));
    const detailControl = name => {
      const pattern = new RegExp('(?:^|;)DetailPanel(?:-\\d+)?;' + name + '$');
      return ui.one(ui.all('[data-tid]', modal).filter(el => pattern.test(el.getAttribute('data-tid'))));
    };
    const title = box?.cfg?.title ?? box?.title ?? ui.text(ending('p.h;p.t'));
    const message = ui.text(box?.msg?.el?.dom ?? modal);
    const detail = detailControl('cmpDetailText');
    const diagnostics = [message, ui.text(ending('MessagesView')), ui.text(detail)].join(' ');
    const testTitle = title === 'Тестирование соединения';
    const testBanner = /^(?:Тестирование соединения|Ошибка проверки подключения|Ошибка тестирования соединения)(?:[.!: ]|$)/i.test(message);
    const passed = normal && message.includes('Тестирование соединения прошло успешно');
    if (command === 'oracleTestDetails' && submission.importActivation) {
      return (normal || error) && !passed && !detail && !detailControl('pnlDetail')
        ? locator(detailControl('btnDetais')) : null;
    }
    const empty = !submission.address?.trim() && diagnostics.includes('Не указана строка подключения');
    const cancelled = submission.promptSeen && diagnostics.includes('Подключение прервано');
    const expired = submission.promptSeen && /время ожидания ввода логина (?:и|или) пароля/i.test(diagnostics);
    const authFailed = /ORA-01017|invalid username\/password|logon denied|неверн.{0,30}парол/i.test(diagnostics);
    const importError = submission.importActivation && (normal || error) && (authFailed
      || /\bORA-\d{5}\b|ошибка.{0,40}(?:подключ|баз[аы] данн)|connection (?:refused|failed)|cannot (?:connect|load OCI)/i.test(diagnostics));
    if ((!normal && !error) || (!testTitle && !testBanner && !empty && !cancelled && !expired
      && !importError && !(submission.live && submission.promptSeen && authFailed))) return null;
    const result = passed ? 'passed' : empty ? 'empty_address' : cancelled ? 'prompt_cancelled'
      : expired ? 'prompt_timeout' : authFailed ? 'auth_failed'
      : /libclntsh\.so|Cannot load OCI/i.test(diagnostics) ? 'oci_unavailable'
      : /connection refused|отказано в соединении/i.test(diagnostics) ? 'connection_refused' : 'other';
    if (command === 'oracleTestState') return { result };
    if (command === 'oracleTestDetails' && result === 'other' && !detail) return locator(detailControl('btnDetais'));
    const ok = ending('tlb;ok');
    if (command === 'oracleTestOK' && /^msgbox(?:-\d+)?;tlb;ok$/.test(ok?.getAttribute('data-tid') ?? '')) return locator(ok);
    return null;
  };
}
