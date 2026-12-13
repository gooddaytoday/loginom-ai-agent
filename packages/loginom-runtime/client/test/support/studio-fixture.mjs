import { runInNewContext } from 'node:vm';

class FakeElement {
  constructor(document, tag, attrs = {}) {
    this.ownerDocument = document;
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.textContent = '';
    this.disabled = false;
    this.style = {};
    this.rect = { x: 20, y: 20, width: 120, height: 28 };
    this.listeners = new Map();
  }

  get id() {
    return this.attrs.id ?? '';
  }

  set id(value) {
    this.attrs.id = value;
  }

  get className() {
    return this.attrs.class ?? '';
  }

  set className(value) {
    this.attrs.class = value;
  }

  get classList() {
    const tokens = () => (this.attrs.class ?? '').split(/\s+/).filter(Boolean);
    return {
      contains: (name) => tokens().includes(name),
      add: (...names) => {
        const next = new Set(tokens());
        for (const name of names) next.add(name);
        this.attrs.class = [...next].join(' ');
      },
      remove: (...names) => {
        const drop = new Set(names);
        this.attrs.class = tokens()
          .filter((name) => !drop.has(name))
          .join(' ');
      },
    };
  }

  get isConnected() {
    let node = this;
    while (node) {
      if (node === this.ownerDocument.body) return true;
      node = node.parentElement;
    }
    return false;
  }

  appendChild(child) {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) {
      this.children.splice(index, 1);
      child.parentElement = null;
    }
    return child;
  }

  remove() {
    this.parentElement?.removeChild(this);
  }

  getAttribute(name) {
    return Object.hasOwn(this.attrs, name) ? String(this.attrs[name]) : null;
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }

  contains(target) {
    let node = target;
    while (node) {
      if (node === this) return true;
      node = node.parentElement;
    }
    return false;
  }

  getBoundingClientRect() {
    return { ...this.rect };
  }

  checkVisibility() {
    if (!this.isConnected) return false;
    if (this.style.display === 'none' || this.style.visibility === 'hidden') return false;
    return this.rect.width > 0 && this.rect.height > 0;
  }

  matches(selector) {
    return selector
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .some((part) => matchCompound(this, part));
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

function matchSingleToken(el, token) {
  if (token.startsWith('.')) {
    const classes = (el.attrs.class ?? '').split(/\s+/).filter(Boolean);
    return classes.includes(token.slice(1));
  }
  const attrMatch = /^\[([^=\]]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]$/.exec(token);
  if (attrMatch) {
    const name = attrMatch[1];
    const expected = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4];
    const actual = el.getAttribute(name);
    if (expected === undefined) return actual !== null;
    return actual === expected;
  }
  return el.tagName.toLowerCase() === token.toLowerCase();
}

function matchCompound(el, part) {
  const notMatches = [...part.matchAll(/:not\(([^)]+)\)/g)].map((m) => m[1]);
  const stripped = part.replace(/:not\([^)]+\)/g, '');
  const tokens = stripped.match(/(?:\.[A-Za-z0-9_-]+|\[[^\]]+\]|[A-Za-z0-9_-]+)/g) ?? [];
  if (!tokens.every((token) => matchSingleToken(el, token))) return false;
  return notMatches.every((inner) => !el.matches(inner));
}

// Reusable realistic Studio 7.4.2 ExtJS/DOM fixture for studio-ops unit tests.
export function createStudioFixture({
  origin = 'https://studio.example.invalid',
  pathname = '/app/',
  account = 'analyst',
  build = '7.4.2',
  documentId = 'doc-1',
  workflowId = 'wf-1',
  sessionId = 'sess-1',
  sourceOperation = 'prep-1',
  packagePath = null,
  readOnly = false,
  prefix = 'MF;TF-1',
  tabTid = 'MF;Workspace;t.br;tb-1',
} = {}) {
  const components = new Map();
  let seq = 1;

  const document = {
    body: null,
    querySelectorAll(selector) {
      return this.body.querySelectorAll(selector);
    },
    elementFromPoint(x, y) {
      const hits = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (child.checkVisibility()) {
            const r = child.getBoundingClientRect();
            if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) {
              hits.push(child);
            }
            visit(child);
          }
        }
      };
      visit(this.body);
      return hits.at(-1) ?? this.body;
    },
  };

  document.body = new FakeElement(document, 'body', { 'data-tid': 'MF' });
  document.body.rect = { x: 0, y: 0, width: 1280, height: 800 };

  const addElement = (parent, tag, { tid = null, text = '', className = '', attrs = {}, ext = null } = {}) => {
    const el = new FakeElement(document, tag, {
      ...attrs,
      ...(tid ? { 'data-tid': tid } : {}),
      ...(className ? { class: className } : {}),
    });
    el.textContent = text;
    if (ext) {
      const id = ext.id ?? `ext-cmp-${seq++}`;
      el.id = id;
      components.set(id, { ...ext, id, el: { dom: el } });
    }
    parent.appendChild(el);
    return el;
  };

  const tab = addElement(document.body, 'div', {
    tid: tabTid,
    text: 'Scenario 1',
    className: 'x-tab x-tab-active',
  });

  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelForm {}
  class WizardTreeNode {}

  const pkg = Object.assign(new PackageTreeNode(), {
    ReadOnly: readOnly,
    PackageFileName: packagePath,
  });
  const workflow = Object.assign(new WorkFlowTreeNode(), { ParentNode: pkg });
  const model = Object.assign(new ModelForm(), { FView: { el: { dom: document.body } } });
  const controller = { Node: { data: { node: workflow } }, FController: model };
  const card = { Controller: controller, tab: { el: { dom: tab } } };
  const nativeSession = { id: 'native-session' };
  const remoteSession = { id: 'remote-session' };
  const localSession = { id: 'local-session' };
  const conn = {
    Connected: true,
    UserName: account,
    Session: nativeSession,
    FRemoteSession: remoteSession,
    FSession: localSession,
  };
  const main = {
    FReconnecting: false,
    Items: { Workspace: { getActiveTab: () => card } },
    FMapTree: { FServerConnection: conn },
  };

  const WindowManager = {
    front: null,
    mask: null,
    getActive() {
      return this.front;
    },
  };

  const Ext = {
    getCmp: (id) => components.get(id) ?? null,
    WindowManager,
  };

  const prepReceipt = {
    phase: 'verified',
    workflowId,
    tab,
    packageNode: pkg,
    nodeTargetWorkflowNode: workflow,
    stepSession: {
      account,
      connection: conn,
      nativeSession,
      remote: remoteSession,
      local: localSession,
    },
    request: JSON.stringify({ session: sessionId }),
  };

  const prep = {
    id: documentId,
    document,
    stepActivation: false,
    connectionGuard: new Map(),
    receipts: new Map([[sourceOperation, prepReceipt]]),
  };

  const globals = {
    document,
    location: { origin, pathname },
    Ext,
    bg: {
      app: {
        Version: build,
        Application: { FInstance: { FMainForm: main } },
        PackageTreeNode,
        WorkFlowTreeNode,
        ModelForm,
        WizardTreeNode,
      },
    },
    __loginomDockPreparationV1: prep,
    getComputedStyle: (el) => ({
      display: el.style.display ?? 'block',
      visibility: el.style.visibility ?? 'visible',
    }),
  };

  const workspaceContext = {
    studioWorkspace: {
      loginomUrl: `${origin}${pathname}`,
      metadata: {
        workspaceReady: true,
        browserWindowMode: 'headless',
        sessionId,
        workflowRef: { workflow_id: workflowId, prefix, tab_tid: tabTid },
        workspacePreparation: {
          operation_id: sourceOperation,
          state: {
            status: 'READY',
            document_id: documentId,
            workflow_ref: { workflow_id: workflowId, prefix, tab_tid: tabTid },
            loginom_account: account,
            target: { loginom_build: build },
            package_ref: { read_only: readOnly, path: packagePath },
          },
        },
      },
    },
  };

  const addWizard = (tid = `${prefix};WizrdMCF`) =>
    addElement(document.body, 'div', {
      tid,
      ext: { $className: 'bg.wizards.view.WizardForm', disabled: false },
    });

  const showCloseConfirm = (wizard, { dualMask = true, message = 'Вы действительно хотите закрыть мастер настройки?' } = {}) => {
    if (dualMask && wizard) {
      wizard.className = `${wizard.className} bg-mask-message`.trim();
    }
    const mask = addElement(document.body, 'div', { className: 'x-mask' });
    const dialog = addElement(document.body, 'div', {
      className: 'x-window x-message-box',
      attrs: { role: 'dialog', 'aria-modal': 'true' },
      ext: { $className: 'Ext.window.MessageBox', xtype: 'messagebox', modal: true, hidden: false, zIndexManager: WindowManager },
    });
    WindowManager.front = components.get(dialog.id);
    WindowManager.mask = { dom: mask };
    addElement(dialog, 'div', { tid: 'msgbox;cnt;cnt', text: message });
    const yesButton = addElement(dialog, 'button', {
      tid: 'msgbox;tlb;yes',
      text: 'Да',
      ext: { disabled: false },
    });
    return { mask, dialog, yesButton };
  };

  const showInfoToast = (bodyText = 'Скопировано переменных: 3') => {
    const toast = addElement(document.body, 'div', {
      tid: 'toast',
      className: 'x-window bg-notify-msg-color-info',
      ext: { $className: 'Ext.window.Toast', modal: false },
    });
    addElement(toast, 'div', { tid: 'toast;p.h;p.t', text: 'Информация' });
    addElement(toast, 'div', { tid: 'toast;cnt;cnt;cmp', className: 'bg-notify-msg-text', text: bodyText });
    return toast;
  };

  const showErrorDialog = (bodyText = 'Ошибка выполнения') => {
    const dialog = addElement(document.body, 'div', {
      className: 'x-window x-message-box bg-notify-msg-color-error',
      attrs: { role: 'alertdialog', 'aria-modal': 'true' },
      ext: { $className: 'Ext.window.MessageBox', modal: true },
    });
    addElement(dialog, 'div', { tid: 'msgbox;cnt;cnt;cmp', text: bodyText });
    return dialog;
  };

  const makeStore = (
    allRows,
    {
      visibleRows = allRows,
      filtered = false,
      remoteFilter = false,
      loading = false,
      loaded = true,
      loadCount = loaded ? 1 : 0,
      buffered = false,
      enablePaging = false,
      totalCount = visibleRows.length,
    } = {},
  ) => {
    const source = { items: [...allRows], getSource: () => null };
    const collection = { items: [...visibleRows], getSource: () => source };
    return {
      complete: loaded,
      loadCount,
      isBufferedStore: buffered,
      isLoading: () => loading,
      isLoaded: () => loaded,
      getRemoteFilter: () => remoteFilter,
      getProxy: () => ({ enablePaging }),
      isFiltered: () => filtered,
      getCount: () => visibleRows.length,
      getTotalCount: () => totalCount,
      getData: () => collection,
    };
  };

  const page = {
    async evaluate(fnOrExpr, arg) {
      const code =
        typeof fnOrExpr === 'string'
          ? fnOrExpr
          : `(${fnOrExpr.toString()})(${JSON.stringify(arg)})`;
      return structuredClone(runInNewContext(code, globals));
    },
    async waitForTimeout() {},
  };

  return {
    document,
    globals,
    components,
    WindowManager,
    prep,
    prepReceipt,
    pkg,
    workflow,
    controller,
    card,
    tab,
    main,
    workspaceContext,
    page,
    addElement,
    addWizard,
    showCloseConfirm,
    showInfoToast,
    showErrorDialog,
    makeStore,
  };
}
