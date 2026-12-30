import assert from 'node:assert/strict';

const avatarSelector = '[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]';
const accountSelector = '[data-tid="MF;AppMenuForm;p.h;p.t"]';
const logoutSelector = '[data-tid="MF;AppMenuForm;btnLogOut"]';

// Expose the same menu to both Playwright's actionability check and the browser guard.
export function installLogoutMenu(page, document, readAccount, onLogout) {
  let open = false;
  const account = {get innerText() { return readAccount(); }};
  const button = {
    visible: true,
    checkVisibility: () => open,
    closest: () => null,
    contains: element => element === button,
    getBoundingClientRect: () => ({x: 0, y: 0, width: 20, height: 20}),
    click() {
      assert.ok(open, 'Logout requires an open account menu');
      open = false;
      onLogout();
    },
  };
  const query = document.querySelectorAll.bind(document);
  const hitTest = document.elementFromPoint?.bind(document);
  document.querySelectorAll = selector => {
    if (selector === accountSelector) return open ? [account] : [];
    if (selector === logoutSelector) return open ? [button] : [];
    return query(selector);
  };
  document.elementFromPoint = (x, y) => open && x >= 0 && x < 20 && y >= 0 && y < 20
    ? button : hitTest?.(x, y) ?? null;

  const locate = page.locator.bind(page);
  page.locator = selector => {
    if (selector === accountSelector) return {async innerText() {
      assert.ok(open, 'Reading the account requires an open menu');
      return account.innerText;
    }};
    if (selector.startsWith(logoutSelector)) return {async click({trial} = {}) {
      assert.ok(open, 'Logout requires an open account menu');
      if (!trial) button.click();
    }};
    const locator = locate(selector);
    if (selector !== avatarSelector) return locator;
    return {...locator, async click(options) {
      await locator.click(options);
      open = true;
    }};
  };
}
