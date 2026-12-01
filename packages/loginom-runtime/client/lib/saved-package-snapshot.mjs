const maxBytes = 2 * 1024 * 1024;

async function inSavedFileTab(page, options) {
  const owner = await page.evaluateHandle(options => {
    const app = globalThis.bg?.app, prep = globalThis.__loginomDockPreparationV1;
    const form = app?.Application?.FInstance?.FMainForm, workspace = form?.Items?.Workspace;
    const card = workspace?.getActiveTab(), connection = form?.FMapTree?.FServerConnection;
    let pack = card?.Controller?.Node?.data?.node;
    for (let depth = 0; pack && !(pack instanceof app.PackageTreeNode) && depth < 32; depth++) pack = pack.ParentNode;
    const session = connection?.Session;
    const ownsWorkflow = receipt => ['verified', 'superseded'].includes(receipt?.phase)
      && receipt.packageNode === pack && JSON.parse(receipt.request).session === options.sessionId
      && (receipt.stepSession?.connection ?? receipt.openConnection) === connection
      && (receipt.stepSession?.nativeSession ?? receipt.openServerSession) === session;
    const activeTab = [...(prep?.receipts?.values() ?? [])]
      .find(receipt => ownsWorkflow(receipt) && receipt.tab?.classList.contains('x-tab-active'))?.tab;
    const tabTid = activeTab?.getAttribute('data-tid');
    const targetOwns = () => {
      const current = prep.receipts.get(options.target.preparationId);
      return ownsWorkflow(current) && !!tabTid
        && [...prep.receipts.values()].some(receipt => receipt.tab === activeTab && ownsWorkflow(receipt))
        && [...prep.receipts.values()].some(receipt => receipt.workflowId === options.target.workflowId && ownsWorkflow(receipt));
    };
    const verify = () => {
      if (location.origin !== options.origin || app?.Version !== options.build || app.Version !== '7.4.2'
        || globalThis.__loginomDockPreparationV1 !== prep || prep?.document !== document || prep.id !== options.documentId
        || !targetOwns()
        || form.FReconnecting === true || form.FMapTree.FServerConnection !== connection
        || connection?.Connected !== true || connection.UserName !== options.account || connection.Session !== session
        || !(pack instanceof app.PackageTreeNode) || pack.HasRunningNodes() !== false
        || '/' + pack.PackageFileName.replaceAll('\\', '/').replace(/^\/+/, '') !== options.path
        || !Array.from({length: form.FMapTree.PackageNodes.Count}, (_, index) => form.FMapTree.PackageNodes.Items(index)).includes(pack))
        throw Error('Saved package owner changed');
    };
    const readModified = async () => {
      verify();
      const proxy = pack.Package;
      if (!proxy) return null;
      let timer;
      try {
        const modified = await Promise.race([
          session.IsPackageModified(proxy),
          new Promise(resolve => { timer = setTimeout(resolve, 3000, null); }),
        ]);
        verify();
        return pack.Package === proxy ? modified : null;
      } finally {
        clearTimeout(timer);
      }
    };
    verify();
    return {verify, readModified, workspace, card, activeTab, tabTid, path: options.path, limit: options.limit};
  }, options);
  let tab, files, entered = false;
  try {
    tab = page.locator('[data-tid='+JSON.stringify(await owner.evaluate(owner => owner.tabTid))+']');
    const modified = await owner.evaluate(owner => owner.readModified());
    if (modified === true) return {saveRequired:true};
    if (modified !== false) throw Error('Saved package modified state unavailable');
    if (await page.locator('[role="dialog"]:visible,.x-window:visible,.bg-dialog:visible').count())
      throw Error('Saved package window is blocked');
    if (await tab.count() !== 1 || !await tab.evaluate((element, owner) => {
      owner.verify();
      return owner.workspace.getActiveTab() === owner.card && element.classList.contains('x-tab-active')
        && element === owner.activeTab;
    }, owner))
      throw Error('Save workflow tab is not active');
    await page.locator('[data-tid="MF;cntMain;tlbMainToolbar;btnFilestorage"]').click({timeout: 1500});
    entered = true;
    files = await page.waitForFunction(owner => {
      owner.verify();
      const card = owner.workspace.getActiveTab(), controller = card?.Controller?.FController;
      return controller?.constructor?.name === 'FileStorageForm' && controller.FFileStorage ? card : null;
    }, owner, {timeout: 2500});
    return await page.evaluate(async ({owner, files}) => {
      const verify = () => {
        owner.verify();
        if (owner.workspace.getActiveTab() !== files) throw Error('Saved package Files tab changed');
      };
      verify();
      const name = owner.path.split('/').at(-1), dir = owner.path.slice(0, -name.length);
      if (bg.TBGFileOpenMode.fomRead !== 0) throw Error('Native read-only mode changed');
      const downloader = new bg.filestorage.FileDownloader(name, dir, files.Controller.FController.FFileStorage);
      try {
        if (downloader.FullFilename !== owner.path) throw Error('Native saved path differs');
        const size = await downloader.GetFileSize();
        if (!Number.isSafeInteger(size) || size < 1 || size > owner.limit) throw Error('Saved package size outside bound');
        verify();
        const stream = await downloader.GetFileStream();
        if (downloader.FShareDenyNone) throw Error('Saved package does not have an exclusive read');
        const bytes = new Uint8Array(size);
        for (let offset = 0; offset < size; offset += 16384) {
          verify();
          const chunk = new Uint8Array(Math.min(16384, size-offset));
          await stream.ReadBuffer(chunk);
          bytes.set(chunk, offset);
        }
        verify();
        const modified = await owner.readModified();
        verify();
        if (modified === true) return {saveRequired:true};
        if (modified !== false) throw Error('Saved package modified state unavailable');
        return {base64:bytes.toBase64()};
      } finally {
        await downloader.Dispose();
        if (!downloader.IsStreamReleased() || !downloader.IsDisposed) throw Error('Saved package stream did not close');
      }
    }, {owner, files});
  } finally {
    try {
      if (entered && await tab.count() === 1 && await tab.evaluate((element, {owner, files}) => {
        if (element !== owner.activeTab) return false;
        const current = owner.workspace.getActiveTab();
        return files ? current === files : current?.Controller?.FController?.constructor?.name === 'FileStorageForm';
      }, {owner, files})) {
        await tab.click({timeout: 1500});
        await page.waitForFunction(owner => owner.workspace.getActiveTab() === owner.card, owner, {timeout: 1500});
      }
    } finally {
      await files?.dispose();
      await owner.dispose();
    }
  }
}

export function makeSavedPackageSnapshotCode(options) {
  return `async page=>(${inSavedFileTab.toString()})(page,${JSON.stringify({...options, limit:maxBytes})})`;
}

export function parseSavedPackageBytes(response) {
  if (!response?.isError) for (const block of response?.content ?? []) {
    if (block.type !== 'text') continue;
    const text = block.text.match(/^### Result\n([\s\S]*?)(?:\n### |$)/)?.[1] ?? block.text;
    if (text.length > Math.ceil(maxBytes / 3) * 4 + 64) continue;
    let result;
    try { result = JSON.parse(text); }
    catch { continue; }
    if (result?.saveRequired === true) throw Object.assign(Error('Save the package first'), {code:'PACKAGE_SCHEMA_SAVE_REQUIRED'});
    if (typeof result?.base64 !== 'string') continue;
    const bytes = Buffer.from(result.base64, 'base64');
    if (bytes.length && bytes.length <= maxBytes && bytes.toString('base64') === result.base64) return bytes;
  }
  throw Error('Saved package read unavailable');
}
