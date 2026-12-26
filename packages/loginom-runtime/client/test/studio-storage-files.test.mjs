import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash, webcrypto} from 'node:crypto';
import {mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {crc32} from 'node:zlib';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const parent = '/operator/inputs';
const request = {operation_id: 'mkdir-test', path: parent + '/Новый  каталог'};
const existingDirectory = parent + '/Boxes';
const records = [
  {isModel: true, data: {Type: 2, FileName: '..', FilePath: '/operator/'}},
  {isModel: true, data: {Type: 1, FileName: 'Boxes', FilePath: existingDirectory + '/'}},
  {isModel: true, data: {Type: 0, FileName: 'kept.csv', FilePath: parent + '/kept.csv', Size: 1, Time: '2026-01-01', ReadOnly: false}},
];

function fixture({
  lostReply = false, occupied = false, filtered = false, wrongParent = false, race = false,
  noServerResult = false, foreignDialog = false, activeUpload = false, splitFolders = false, deleteOverlay,
  deleteCloseOverlay, deleteApplyDisabled = false, extraSelectedFile, unselectedFile,
  sourceInSubfolder = false, sourceSize = 1, destinationSize = 0, driftAfterCopy = false, mkdirDrift,
  folderDriftAfterTransfer, destinationDriftBeforeTransfer, firstFilesTab, initialTab = 'source', blockDestinationRefresh = false,
  artifactRoot, archive, archiveEventName = 'kept.zip', failArchiveClick = false,
  archiveItemOutsideMenu = false, archiveDelivery = 'owned', archiveBusy, changeArchiveReceipt, foreignArchive = archive,
  pageEvaluate,
} = {}) {
  const sourceSuffix = firstFilesTab === 'source' ? '' : '-1';
  const destinationSuffix = firstFilesTab === 'destination' ? '' : '-2';
  const tabPrefix = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb';
  const sourceForm = 'MF;TF' + sourceSuffix + ';FileStorageForm';
  const destinationForm = 'MF;TF' + destinationSuffix + ';FileStorageForm';
  const f = createStudioFixture({tabTid: tabPrefix + sourceSuffix});
  const binding = {
    origin: f.globals.location.origin, loginom_build: '7.4.2', session_id: 'sess-1',
    document_id: 'doc-1', loginom_account: 'analyst',
    directories: {inputs: parent, packages: '/operator/packages', exports: '/operator/exports'},
  };
  const directories = new Set([parent, existingDirectory]);
  if (occupied) directories.add(request.path);
  const sourceParent = sourceInSubfolder ? existingDirectory : parent;
  const destinationParent = sourceInSubfolder ? parent : existingDirectory;
  const files = new Set([sourceParent + '/kept.csv']);
  const destinationNeighbor = destinationParent + '/neighbor.txt';
  let byte = 42;
  let destinationNeighborByte = 42;
  let destinationNeighborSize = destinationSize;
  let pendingNeighbor = false;
  const sizeOf = path => path === destinationNeighbor ? destinationNeighborSize : sourceSize;
  if (destinationSize) files.add(destinationNeighbor);
  let loadCount = 1;
  const rows = sourceInSubfolder
    ? [
      {isModel: true, data: {Type: 2, FileName: '..', FilePath: parent + '/'}},
      {isModel: true, data: {...records[2].data, FilePath: sourceParent + '/kept.csv'}},
    ]
    : [...records];
  const destinationRows = sourceInSubfolder
    ? records.slice(0, 2)
    : [{isModel: true, data: {Type: 2, FileName: '..', FilePath: parent + '/'}}];
  const parentRows = sourceInSubfolder ? destinationRows : rows;
  const sibling = parent + '/Sibling';
  if (folderDriftAfterTransfer) {
    parentRows[1] = {isModel: true, data: {...parentRows[1].data, Size: null, Time: '2026-01-01', ReadOnly: false}};
    parentRows.push({isModel: true, data: {
      Type: 1, FileName: 'Sibling', FilePath: sibling + '/', Size: null, Time: '2026-01-01', ReadOnly: false,
    }});
    directories.add(sibling);
  }
  if (destinationSize) destinationRows.push({isModel: true, data: {
    Type: 0, FileName: 'neighbor.txt', FilePath: destinationNeighbor, Size: destinationSize, ReadOnly: false,
  }});
  const events = [];
  const root = f.addElement(f.document.body, 'div', {tid: sourceForm});
  let deleteLoading = false;
  const render = () => {
    const {complete, ...store} = f.makeStore(rows, {filtered, visibleRows: filtered ? rows.slice(0, 1) : rows});
    return {...store, getRange: () => store.getData().items, $className: 'bg.filedialog.FileStore', loadCount,
      isLoading: () => deleteLoading};
  };
  for (const name of [extraSelectedFile, unselectedFile].filter(Boolean)) {
    const path = sourceParent + '/' + name;
    files.add(path);
    rows.push({isModel: true, data: {...records[2].data, FileName: name, FilePath: path}});
  }
  const selected = rows.filter(row => row.data.Type === 0 && row.data.FileName !== unselectedFile);
  f.addElement(root, 'div', {tid: sourceForm + ';pnlFileStorage;tbl',
    ext: {getStore: render, getSelectionModel: () => ({getSelection: () => [...selected]})}});
  f.addElement(root, 'button', {tid: sourceForm + ';btnDelete',
    text: 'Удалить', ext: {isDisabled: () => false}}).click = () => {
    events.push('open-delete');
    root.classList.add('bg-mask-message');
    const showPrompt = () => {
      const backdrop = f.addElement(root, 'div', {className: 'x-mask'});
      const prompt = f.addElement(f.document.body, 'div', {className: 'x-window x-message-box',
        ext: {$className: 'Ext.window.MessageBox', modal: true}});
      const close = apply => {
        prompt.classList.add('x-hidden-offsets');
        deleteLoading = true;
        if (deleteCloseOverlay === 'mask') f.addElement(root, 'div', {className: 'x-mask-msg'});
        if (deleteCloseOverlay === 'dialog') f.showErrorDialog();
        setTimeout(() => {
          backdrop.remove();
          root.classList.remove('bg-mask-message');
        }, 90);
        setTimeout(() => {
          if (apply) {
            for (const row of selected) {
              files.delete(row.data.FilePath);
              rows.splice(rows.indexOf(row), 1);
            }
          }
          deleteLoading = false;
        }, 170);
      };
      if (deleteOverlay === 'mask') f.addElement(root, 'div', {className: 'x-mask-msg'});
      if (deleteOverlay === 'dialog') f.showErrorDialog();
      f.addElement(prompt, 'span', {tid: 'msgbox;p.h;p.t', text: 'Loginom 7.4.2'});
      f.addElement(prompt, 'div', {text: 'Вы действительно хотите удалить выделенное?'});
      f.addElement(prompt, 'button', {tid: 'msgbox;tlb;yes', text: 'Удалить',
        ext: {isDisabled: () => deleteApplyDisabled}}).click = () => {
        events.push('delete');
        close(true);
      };
      f.addElement(prompt, 'button', {tid: 'msgbox;tlb;no', text: 'Нет',
        ext: {isDisabled: () => false}}).click = () => {
        events.push('cancel-delete');
        close(false);
      };
    };
    queueMicrotask(showPrompt);
  };
  class FileStorageForm {}
  class FileSenderManager {
    FActiveLoadersCount = activeUpload ? 1 : 0;
  }
  f.controller.FController = Object.assign(new FileStorageForm(), {
    FView: {el: {dom: root}},
    FFileSenderManager: Object.assign(new FileSenderManager(), {CurrentDirectory: (wrongParent ? '/operator/other' : sourceParent) + '/'}),
  });
  const sender = f.controller.FController.FFileSenderManager;
  sender.FCurrentArchivingCount = archiveBusy === 'archive' ? 1 : 0;
  sender.FArchiveViewController = {FFileLoaders: archiveBusy === 'archive-loader' ? [{}] : []};
  sender.FDownloadViewController = {FFileLoaders: archiveBusy === 'download-loader' ? [{}] : []};
  const work = f.main.Items.Workspace;
  work.items = {items: [f.card]};
  const tabActivations = [];
  let otherSender;
  if (splitFolders) {
    const destinationRoot = f.addElement(f.document.body, 'div', {tid: destinationForm});
    const tab = f.addElement(f.document.body, 'button', {tid: tabPrefix + destinationSuffix});
    const destinationCard = {Controller: {FController: Object.assign(new FileStorageForm(), {
      FView: {el: {dom: destinationRoot}},
      FFileSenderManager: new FileSenderManager(),
    })}, tab: {el: {dom: tab}}};
    destinationCard.Controller.FController.FFileSenderManager.CurrentDirectory = destinationParent + '/';
    f.addElement(destinationRoot, 'div', {tid: destinationForm + ';pnlFileStorage;tbl', ext: {
      getStore: () => ({...f.makeStore(destinationRows), getRange: () => [...destinationRows], $className: 'bg.filedialog.FileStore', loadCount}),
    }});
    f.addElement(destinationRoot, 'button', {tid: destinationForm + ';btnRefresh',
      ext: {isDisabled: () => false}}).click = () => {
      loadCount++;
      if (blockDestinationRefresh) f.addElement(destinationRoot, 'div', {className: 'x-mask-msg'});
    };
    otherSender = destinationCard.Controller.FController.FFileSenderManager;
    otherSender.FCurrentArchivingCount = archiveBusy === 'other-archive' || archiveDelivery === 'closed-files-tab' ? 1 : 0;
    otherSender.FArchiveViewController = {FFileLoaders: archiveBusy === 'other-loader' ? [{}] : []};
    let active = f.card;
    if (archiveDelivery === 'closed-files-tab') {
      tab.remove();
      destinationRoot.remove();
    } else if (firstFilesTab === 'destination') {
      work.items.items.unshift(destinationCard);
    } else {
      work.items.items.push(destinationCard);
    }
    work.getActiveTab = () => active;
    tab.click = () => {
      tabActivations.push('destination');
      active = destinationCard;
      tab.classList.add('x-tab-active');
      f.tab.classList.remove('x-tab-active');
    };
    f.tab.click = () => {
      tabActivations.push('source');
      active = f.card;
      f.tab.classList.add('x-tab-active');
      tab.classList.remove('x-tab-active');
    };
    if (initialTab === 'destination') {
      active = destinationCard;
      tab.classList.add('x-tab-active');
    }
    if (initialTab === 'third') {
      const thirdTab = f.addElement(f.document.body, 'button', {tid: tabPrefix + '-3', className: 'x-tab-active'});
      active = {tab: {el: {dom: thirdTab}}};
      work.items.items.push(active);
    }
    if (initialTab !== 'source') f.tab.classList.remove('x-tab-active');
  }
  const create = f.addElement(root, 'button', {tid: sourceForm + ';btnCreateDirectory',
    text: 'Создать каталог', ext: {isDisabled: () => false}});
  create.click = () => {
    events.push('open');
    const prompt = f.addElement(f.document.body, 'div', {className: 'x-window x-message-box',
      ext: {$className: 'Ext.window.MessageBox', modal: true}});
    f.addElement(prompt, 'span', {tid: 'msgbox;p.h;p.t', text: 'Создание каталога'});
    const input = f.addElement(prompt, 'div', {tid: 'msgbox;cnt;cnt;txt',
      ext: {setValue: value => {field.value = value;}, isValid: () => true}});
    const field = f.addElement(input, 'input');
    field.value = '';
    f.addElement(prompt, 'button', {tid: 'msgbox;tlb;cancel', text: 'Отмена',
      ext: {isDisabled: () => false}}).click = () => {
      events.push('cancel');
      if (mkdirDrift === 'after-cancel') {
        files.add(parent + '/new-neighbor.txt');
        pendingNeighbor = true;
      }
      prompt.remove();
    };
    f.addElement(prompt, 'button', {tid: 'msgbox;tlb;ok', text: 'OK',
      ext: {isDisabled: () => false}}).click = () => {
      events.push('submit');
      if (mkdirDrift === 'after-submit') byte++;
      loadCount++;
      const path = parent + '/' + field.value;
      if (!noServerResult) directories.add(path);
      rows.push({isModel: true, data: {Type: 1, FileName: field.value, FilePath: path + '/'}});
      prompt.remove();
    };
    if (race) files.add(request.path);
    if (mkdirDrift === 'before-confirmation') byte++;
  };
  if (foreignDialog) f.showErrorDialog();
  f.addElement(root, 'button', {tid: sourceForm + ';btnRefresh',
    text: 'Обновить', ext: {isDisabled: () => false}}).click = () => {
    assert.equal(deleteLoading, false, 'Explicit refresh must wait for the delete reload');
    loadCount++;
    if (pendingNeighbor) {
      rows.push({isModel: true, data: {Type: 0, FileName: 'new-neighbor.txt', FilePath: parent + '/new-neighbor.txt'}});
      pendingNeighbor = false;
    }
  };
  f.globals.bg.TBGFileOpenMode = {fomRead: 0};
  f.globals.bg.TBGShareFileMode = {sfmShareDenyWrite: 2};
  f.globals.ReleaseObject = () => {};
  function updateFoldersAfterTransfer() {
    if (!folderDriftAfterTransfer) return;
    parentRows[1].data.Time = '2026-01-02';
    const neighbor = parentRows.find(row => row.data.FilePath === sibling + '/');
    if (folderDriftAfterTransfer === 'sibling-time') neighbor.data.Time = '2026-01-02';
    if (folderDriftAfterTransfer === 'sibling-replaced') {
      directories.delete(sibling);
      directories.add(sibling + '2');
      Object.assign(neighbor.data, {FileName: 'Sibling2', FilePath: sibling + '2/'});
    }
    if (folderDriftAfterTransfer === 'boxes-read-only') parentRows[1].data.ReadOnly = true;
    if (folderDriftAfterTransfer === 'neighbor-bytes') destinationNeighborByte++;
  }
  const nativeSession = f.prepReceipt.stepSession.nativeSession;
  nativeSession.get_FileStorage = async () => ({
    FileExists: async path => files.has(path),
    DirectoryExists: async path => directories.has(path),
    GetFileInfo: path => files.has(path) ? {Size: sizeOf(path), Time: new Date(7)} : null,
    OpenFile(path) {
      if (path === sourceParent + '/kept.csv') {
        if (destinationDriftBeforeTransfer === 'over-budget') destinationNeighborSize = 6 * 1024 * 1024;
        if (destinationDriftBeforeTransfer === 'neighbor-bytes') destinationNeighborByte = 43;
      }
      if (!files.has(path)) return null;
      return {ReadBuffer: bytes => bytes.fill(path === destinationNeighbor ? destinationNeighborByte : byte)};
    },
    CopyFile(from, to, overwrite) {
      assert.equal(overwrite, false);
      events.push('copy');
      files.add(to);
      const old = rows.find(row => row.data.FilePath === from);
      destinationRows.push({...old, data: {...old.data, FilePath: to}});
      updateFoldersAfterTransfer();
      if (driftAfterCopy) {
        const neighbor = existingDirectory + '/neighbor.txt';
        files.add(neighbor);
        destinationRows.push({isModel: true, data: {Type: 0, FileName: 'neighbor.txt', FilePath: neighbor}});
      }
      return true;
    },
    MoveFile(from, to, overwrite) {
      assert.equal(overwrite, false);
      events.push('move');
      files.delete(from);
      files.add(to);
      const old = rows.find(row => row.data.FilePath === from);
      const moved = {...old, data: {...old.data, FilePath: to, FileName: to.split('/').at(-1)}};
      if (splitFolders) {
        rows.splice(rows.indexOf(old), 1);
        destinationRows.push(moved);
      } else {
        rows[rows.indexOf(old)] = moved;
      }
      updateFoldersAfterTransfer();
      return true;
    },
  });
  f.globals.setTimeout = setTimeout;
  const downloads = new EventEmitter();
  const ownedUrl = 'blob:' + binding.origin + '/owned-zip';
  const foreignUrl = 'blob:' + binding.origin + '/foreign-zip';
  const downloadAccess = [];
  function setArchiveCount(count, loaders = count) {
    sender.FCurrentArchivingCount = count;
    sender.FActiveLoadersCount = loaders;
  }
  function download(url, foreign = false) {
    return {
      url: () => url,
      suggestedFilename: () => foreign ? 'kept.zip' : archiveEventName,
      createReadStream: async () => {
        downloadAccess.push('read');
        if (foreign) events.push('read-foreign-download');
        return Readable.from([foreign ? foreignArchive : archive]);
      },
      saveAs: path => {
        downloadAccess.push('save');
        if (foreign) events.push('save-foreign-download');
        if (archiveDelivery === 'delayed-event' || archiveDelivery === 'closed-files-tab') {
          setTimeout(() => setArchiveCount(0), 8);
        }
        return writeFile(path, foreign ? foreignArchive : archive);
      },
      failure: async () => null,
      delete: async () => {
        downloadAccess.push('delete');
        events.push(foreign ? 'delete-foreign-download' : 'delete-download');
      },
      cancel: async () => {
        downloadAccess.push('cancel');
        events.push(foreign ? 'cancel-foreign-download' : 'cancel-download');
      },
    };
  }
  const documentClicks = new Set();
  class DownloadAnchor {
    constructor(url) { this.href = url; }
    hasAttribute(name) { return name === 'download'; }
    get download() { return extraSelectedFile ? 'inputs.zip' : 'kept.zip'; }
  }
  f.globals.HTMLAnchorElement = DownloadAnchor;
  f.document.addEventListener = (_, handler) => documentClicks.add(handler);
  f.document.removeEventListener = (_, handler) => documentClicks.delete(handler);
  if (archive) {
    f.workspaceContext.studioWorkspace.metadata.artifacts = artifactRoot;
    f.globals.crypto = webcrypto;
    let menu;
    f.addElement(root, 'button', {tid: sourceForm + ';btnDownload', text: 'Скачать',
      ext: {$className: 'Ext.button.Split', isDisabled: () => false, showMenu() {
        menu = f.addElement(f.document.body, 'div', {tid: sourceForm + ';btnDownload;mn',
          className: 'x-menu', ext: {$className: 'Ext.menu.Menu'}});
        f.addElement(menu, 'button', {tid: sourceForm + ';mniDownload',
          text: 'Скачать', ext: {isDisabled: () => false}}).click = () => { events.push('download-file'); };
        if (archiveBusy === 'late') sender.FCurrentArchivingCount = 1;
        const itemParent = archiveItemOutsideMenu ? f.document.body : menu;
        f.addElement(itemParent, 'button', {tid: sourceForm + ';mniDownloadAsArchive',
          text: 'Скачать ZIP', ext: {isDisabled: () => false}}).click = () => {
          if (failArchiveClick) {
            downloads.emit('download', download(foreignUrl, true));
            throw Error('Menu activation failed');
          }
          events.push('download-zip');
          menu.remove();
          setArchiveCount(archiveDelivery === 'parallel' ? 2 : 1);
          if (archiveDelivery === 'second-loader') setArchiveCount(1, 2);
          if (archiveDelivery === 'loader-without-archive') setArchiveCount(0, 1);
          if (archiveDelivery === 'upload-paths') sender.FCurrentUploadFilePaths = {'upload.txt': true};
          if (archiveDelivery === 'early-event') downloads.emit('download', download(ownedUrl, true));
          setTimeout(() => {
            const transientLoader = ['second-loader', 'loader-without-archive', 'upload-paths'].includes(archiveDelivery);
            if (transientLoader) {
              setArchiveCount(1);
              sender.FCurrentUploadFilePaths = {};
            }
            if (archiveDelivery === 'other-manager') otherSender.FCurrentArchivingCount = 1;
            if (archiveDelivery === 'other-manager' || archiveDelivery === 'closed-files-tab') {
              for (const listener of documentClicks) listener({target: new DownloadAnchor(foreignUrl)});
              downloads.emit('download', download(foreignUrl, true));
              return;
            }
            if (archiveDelivery === 'no-transition') setArchiveCount(0);
            if (archiveDelivery === 'missing-link') {
              setArchiveCount(0);
              downloads.emit('download', download(ownedUrl));
              return;
            }
            if (archiveDelivery === 'sender-replaced') {
              f.controller.FController.FFileSenderManager = Object.assign(new FileSenderManager(), sender);
            }
            for (const listener of documentClicks) {
              listener({target: new DownloadAnchor(ownedUrl)});
              if (archiveDelivery === 'ambiguous-anchors') listener({target: new DownloadAnchor(foreignUrl)});
            }
            if (archiveDelivery === 'early-event') return;
            if (archiveDelivery === 'foreign-first' || archiveDelivery === 'foreign-only') {
              downloads.emit('download', download(foreignUrl, true));
            }
            if (archiveDelivery === 'foreign-only') return;
            const emitDownload = () => downloads.emit('download', download(ownedUrl));
            if (archiveDelivery === 'delayed-event' || archiveDelivery === 'other-manager-at-confirm'
              || archiveDelivery === 'sender-replaced-at-confirm') {
              setTimeout(() => {
                if (archiveDelivery === 'other-manager-at-confirm') otherSender.FCurrentArchivingCount = 1;
                if (archiveDelivery === 'sender-replaced-at-confirm') {
                  f.controller.FController.FFileSenderManager = Object.assign(new FileSenderManager(), sender);
                }
                emitDownload();
              }, 100);
            } else {
              emitDownload();
              if (archiveDelivery === 'owned' || transientLoader) setArchiveCount(0);
              if (archiveDelivery === 'ambiguous-events') downloads.emit('download', download(ownedUrl, true));
            }
          }, 5);
        };
      }, getMenu: () => f.components.get(menu?.id)}});
  }
  const page = {
    ...f.page,
    evaluateHandle: async expression => {
      const value = await runInNewContext(expression, {...f.globals});
      return {
        evaluate: async (fn, input) => structuredClone(await fn(value, input)),
        dispose: async () => {},
      };
    },
    on: downloads.on.bind(downloads),
    off: downloads.off.bind(downloads),
    waitForEvent: (event, {predicate = () => true} = {}) => new Promise((resolve, reject) => {
      const match = value => {
        if (!predicate(value)) return;
        clearTimeout(timeout);
        downloads.off(event, match);
        resolve(value);
      };
      const timeout = setTimeout(() => {
        downloads.off(event, match);
        reject(Error('No matching download'));
      }, 250);
      downloads.on(event, match);
    }),
    evaluate: pageEvaluate ?? (async (fn, input) => {
      const expression = typeof fn === 'string' ? fn : `(${fn.toString()})(input)`;
      return structuredClone(await runInNewContext(expression, {...f.globals, input}));
    }),
  };
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()},
    getStorageBinding: () => binding,
    ...f.workspaceContext,
    execute: async code => {
      const result = structuredClone(await runInNewContext(code)(page));
      if (code.includes('"receipt_read":true')) {
        if (result.output?.receipt?.phase === 'downloaded') changeArchiveReceipt?.(result.output.receipt);
      } else if (lostReply) {
        throw Error('Reply lost');
      }
      return result;
    },
  });
  return {downloadAccess, run: (args = request, tool = 'dock_storage_create_directory') => runtime.runStudioOp(findStudioOp(tool), args),
    runtime, events, directories, files, tabActivations, downloadListeners: () => documentClicks.size + downloads.listenerCount('download'),
    sourceActive: () => f.main.Items.Workspace.getActiveTab() === f.card};
}

test('registered FileStore operations explicitly declare that they leave the package unmodified', () => {
  for (const [tool, action] of [
    ['dock_storage_create_directory', 'storage.create_directory'],
    ['dock_storage_copy_to', 'storage.copy_to'],
    ['dock_storage_move_file', 'storage.move_file'],
    ['dock_storage_rename_file', 'storage.rename_file'],
    ['dock_storage_delete_files', 'storage.delete_files'],
    ['dock_storage_download_zip', 'storage.download_zip'],
  ]) {
    const operation = findStudioOp(tool);
    assert.equal(operation?.action.action_key, action, tool);
    assert.equal(operation.mutates_package, false, action);
  }
});

test('STORAGE-66 creates exactly one directory in the bound Files folder', async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output, {path: request.path, parent, created: true, package_saved: false});
  assert.equal(result.effect_possible, true);
  assert.deepEqual(f.events, ['open', 'submit']);
  assert.deepEqual([...f.directories], [parent, existingDirectory, request.path]);
  assert.deepEqual(await f.run(), result);
  assert.deepEqual(f.events, ['open', 'submit']);
});

test('STORAGE-75 cancels the owned directory prompt and verifies the unchanged parent', async () => {
  const f = fixture();
  const result = await f.run({...request, mode: 'cancel'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.created, false);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.events, ['open', 'cancel']);
  assert.deepEqual([...f.directories], [parent, existingDirectory]);
});

test('STORAGE-71 preflights a conflict and cancels an owned prompt if a conflict appears during input', async () => {
  const occupied = fixture({occupied: true});
  assert.equal((await occupied.run()).status, 'NOT_APPLIED');
  assert.deepEqual(occupied.events, []);
  const race = fixture({race: true});
  const result = await race.run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(race.events, ['open', 'cancel']);
  assert.ok(race.files.has(request.path));
  assert.equal(race.directories.has(request.path), false);
});

test('STORAGE-66 requires the exact parent and a complete model with no unrelated dialog', async () => {
  for (const options of [{wrongParent: true}, {filtered: true}, {foreignDialog: true}, {activeUpload: true}]) {
    const f = fixture(options);
    const result = await f.run();
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.effect_possible, false);
    assert.deepEqual(f.events, []);
  }
  const f = fixture();
  for (const path of ['/elsewhere/new', parent, parent + '/..', parent + '/bad:name', parent + '/.hidden']) {
    await assert.rejects(() => f.run({...request, path}));
  }
  assert.deepEqual(f.events, []);
});

test('STORAGE-66 stops on unconfirmed server readback and recovers a lost reply without another submission', async () => {
  const uncertain = fixture({noServerResult: true});
  const result = await uncertain.run();
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  await assert.rejects(() => uncertain.run({...request, operation_id: 'mkdir-new'}), /pending/);
  assert.deepEqual(await uncertain.run(), result);
  assert.deepEqual(uncertain.events, ['open', 'submit']);

  const lost = fixture({lostReply: true});
  assert.equal((await lost.run()).status, 'AMBIGUOUS');
  const inspected = await lost.runtime.inspect({operationId: request.operation_id});
  assert.equal(inspected.output.outcome.status, 'SUCCEEDED');
  assert.equal(inspected.output.outcome.output.path, request.path);
  assert.deepEqual(lost.events, ['open', 'submit']);
});

test('STORAGE-92 renames one regular file, verifies the bytes and leaves its neighbor directory', async () => {
  const f = fixture();
  const path = parent + '/kept.csv';
  const destination = parent + '/renamed.csv';
  const args = {operation_id: 'rename-one', path, new_name: 'renamed.csv'};
  const result = await f.run(args, 'dock_storage_rename_file');
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output, {paths: [path], destination, applied: true, package_saved: false});
  assert.equal(result.effect_possible, true);
  assert.deepEqual([...f.files], [destination]);
  assert.deepEqual([...f.directories], [parent, existingDirectory]);
  assert.deepEqual(await f.run(args, 'dock_storage_rename_file'), result);
  assert.deepEqual(f.events, ['move']);
});

test('STORAGE-187 and 195 cancel through the owned masked delete prompt', async () => {
  const path = parent + '/kept.csv';
  const neighbor = parent + '/neighbor.txt';
  const f = fixture({unselectedFile: 'neighbor.txt'});
  const tool = 'dock_storage_delete_files';
  const paths = [path];
  const args = {operation_id: 'delete-selection', paths, mode: 'cancel'};
  const result = await f.run(args, tool);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(result.output, {paths, destination: null, applied: false, package_saved: false});
  assert.deepEqual([...f.files], [path, neighbor]);
  assert.deepEqual([...f.directories], [parent, existingDirectory]);
  assert.deepEqual(await f.run(args, tool), result);
  assert.deepEqual(f.events, ['open-delete', 'cancel-delete']);
});

test('STORAGE-187 and 195 refuse deletion before opening a prompt', async t => {
  const path = parent + '/kept.csv';
  const neighbor = parent + '/neighbor.txt';
  const cases = [
    {label: 'apply single', options: {mode: 'apply'}},
    {label: 'apply group', options: {mode: 'apply'}, extraSelectedFile: 'second.txt'},
    {label: 'default mode', options: {}},
  ];
  for (const {label, options, extraSelectedFile} of cases) {
    await t.test(label, async () => {
      const f = fixture({extraSelectedFile, unselectedFile: 'neighbor.txt'});
      const tool = 'dock_storage_delete_files';
      const paths = extraSelectedFile ? [path, parent + '/' + extraSelectedFile] : [path];
      const args = {operation_id: 'delete-selection', paths, ...options};
      const result = await f.run(args, tool);
      assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
      assert.equal(result.error?.code, 'STORAGE_FILE_CHANGE_REFUSED');
      assert.equal(result.cleanup_complete, true);
      assert.equal(result.effect_possible, false);
      assert.deepEqual(f.events, []);
      assert.deepEqual([...f.files], [...paths, neighbor]);
      assert.deepEqual([...f.directories], [parent, existingDirectory]);
      assert.deepEqual(await f.run(args, tool), result);
      assert.deepEqual(f.events, []);
    });
  }
});

test('STORAGE-195 refuses deletion before evaluating a navigating page', async t => {
  const tool = 'dock_storage_delete_files';
  const args = {operation_id: 'delete-during-navigation', paths: [parent + '/kept.csv']};
  for (const [label, request] of [['default mode', args], ['apply mode', {...args, mode: 'apply'}]]) {
    await t.test(label, async t => {
      const pageEvaluate = t.mock.fn(async () => {
        throw Error('Execution context was destroyed, most likely because of a navigation');
      });
      const f = fixture({pageEvaluate});
      const result = await f.run(request, tool);
      assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
      assert.equal(result.error?.code, 'STORAGE_FILE_CHANGE_REFUSED');
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
      assert.equal(pageEvaluate.mock.callCount(), 0);
    });
  }
});

test('STORAGE-195 refuses a foreign mask or dialog alongside the owned delete prompt', async () => {
  const path = parent + '/kept.csv';
  for (const deleteOverlay of ['mask', 'dialog']) {
    const f = fixture({deleteOverlay});
    const result = await f.run({operation_id: 'delete-blocked', paths: [path], mode: 'cancel'}, 'dock_storage_delete_files');
    assert.equal(result.status, 'NOT_APPLIED', deleteOverlay);
    assert.match(result.error?.message, /unrelated Studio overlay/);
    assert.equal(result.cleanup_complete, false);
    assert.deepEqual([...f.files], [path]);
    assert.deepEqual(f.events, ['open-delete']);
  }
});

test('STORAGE-195 refuses foreign overlays while the owned delete prompt settles', async t => {
  const path = parent + '/kept.csv';
  for (const deleteCloseOverlay of ['mask', 'dialog']) {
    await t.test(deleteCloseOverlay, async () => {
      const f = fixture({deleteCloseOverlay});
      const result = await f.run({operation_id: 'delete-close-blocked', paths: [path], mode: 'cancel'}, 'dock_storage_delete_files');
      assert.equal(result.status, 'NOT_APPLIED');
      assert.match(result.error?.message, /unrelated Studio overlay/);
      assert.equal(result.cleanup_complete, false);
      assert.deepEqual([...f.files], [path]);
      assert.deepEqual(f.events, ['open-delete', 'cancel-delete']);
    });
  }
});

test('STORAGE-195 waits for the owned delete prompt and store when rolling back', {
  skip: 'Restore this check when server protection allows delete apply.',
}, async () => {
  const path = parent + '/kept.csv';
  const f = fixture({deleteApplyDisabled: true});
  const result = await f.run({operation_id: 'delete-rollback', paths: [path], mode: 'apply'}, 'dock_storage_delete_files');
  assert.equal(result.status, 'NOT_APPLIED');
  assert.match(result.error?.message, /owned deletion control is unavailable/);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual([...f.files], [path]);
  assert.deepEqual(f.events, ['open-delete', 'cancel-delete']);
});

test('STORAGE-169 moves one regular file between two exact folders with verified inventories', async () => {
  const f = fixture({splitFolders: true});
  const path = parent + '/kept.csv';
  const destination = existingDirectory + '/kept.csv';
  const result = await f.run({operation_id: 'move-one', path, directory: existingDirectory}, 'dock_storage_move_file');
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output, {paths: [path], destination, applied: true, package_saved: false});
  assert.equal(result.effect_possible, true);
  assert.deepEqual([...f.files], [destination]);
  assert.deepEqual(f.events, ['move']);
  assert.ok(f.sourceActive());
});

test('STORAGE-164 and 169 accept either exact Files tab as the starting tab for copy and move', async t => {
  const path = parent + '/kept.csv';
  const args = {operation_id: 'transfer-from-destination', path, directory: existingDirectory};
  for (const [tool, method] of [['dock_storage_copy_to', 'copy'], ['dock_storage_move_file', 'move']]) {
    await t.test(method, async () => {
      const f = fixture({splitFolders: true, initialTab: 'destination', destinationSize: 1});
      const result = await f.run(args, tool);
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.equal(result.effect_possible, true);
      assert.equal(f.files.has(path), method === 'copy');
      assert.ok(f.files.has(existingDirectory + '/kept.csv'));
      assert.ok(f.files.has(existingDirectory + '/neighbor.txt'));
      assert.deepEqual(f.events, [method]);
      assert.equal(f.tabActivations[0], 'source');
      assert.ok(f.tabActivations.includes('destination'));
      assert.ok(f.sourceActive());
    });
  }
});

test('STORAGE-164 and 169 refuse to switch tabs or mutate files when a third tab is active', async () => {
  const path = parent + '/kept.csv';
  for (const tool of ['dock_storage_copy_to', 'dock_storage_move_file']) {
    const f = fixture({splitFolders: true, initialTab: 'third'});
    const result = await f.run({operation_id: 'transfer-from-third', path, directory: existingDirectory}, tool);
    assert.equal(result.status, 'NOT_APPLIED', tool);
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual([...f.files], [path]);
    assert.deepEqual(f.tabActivations, []);
    assert.deepEqual(f.events, []);
  }
});

test('STORAGE-164 and 169 keep cleanup pending when a destination refresh blocks the return to source', async t => {
  const path = parent + '/kept.csv';
  const args = {operation_id: 'blocked-return', path, directory: existingDirectory};
  for (const tool of ['dock_storage_copy_to', 'dock_storage_move_file']) {
    await t.test(tool, async () => {
      const f = fixture({splitFolders: true, blockDestinationRefresh: true});
      const result = await f.run(args, tool);
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.effect_possible, false);
      assert.match(result.error?.message, /unrelated Studio overlay/);
      assert.deepEqual(f.tabActivations, ['destination']);
      assert.deepEqual([...f.files], [path]);
      assert.deepEqual(f.events, []);
      assert.equal(result.cleanup_complete, false);
      await assert.rejects(f.run({...args, operation_id: 'new-transfer'}, tool), /pending Dock operation/);
    });
  }
});

test('STORAGE-164 and 169 confirm cleanup when blocked on the destination tab before switching', async () => {
  const path = parent + '/kept.csv';
  for (const tool of ['dock_storage_copy_to', 'dock_storage_move_file']) {
    const f = fixture({splitFolders: true, initialTab: 'destination', foreignDialog: true});
    const result = await f.run({operation_id: 'blocked-start', path, directory: existingDirectory}, tool);
    assert.equal(result.status, 'NOT_APPLIED', tool);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(f.tabActivations, []);
    assert.deepEqual(f.events, []);
    assert.deepEqual([...f.files], [path]);
  }
});

function singleFileZip(name, content) {
  return storedZip([[name, content]]);
}

function storedZip(entries) {
  const files = [];
  const directory = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const local = Buffer.alloc(30);
    const central = Buffer.alloc(46);
    const filename = Buffer.from(name);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(content), 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    files.push(local, filename, content);
    directory.push(central, filename);
    offset += local.length + filename.length + content.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.reduce((size, chunk) => size + chunk.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, end]);
}

test('STORAGE-134 publishes only the intact ZIP when Studio finishes archiving just after the anchor click', async t => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-test-'));
  t.after(() => rm(artifactRoot, {recursive: true, force: true}));
  const archive = singleFileZip('kept.csv', Buffer.of(42));
  const f = fixture({artifactRoot, archive});
  const args = {operation_id: 'download-zip', paths: [parent + '/kept.csv']};
  const result = await f.run(args, 'dock_storage_download_zip');
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.relative_path, 'storage-zips/kept.zip');
  assert.equal(result.effect_possible, true);
  assert.deepEqual(await readFile(join(artifactRoot, result.output.relative_path)), archive);
  assert.deepEqual(f.events, ['download-zip']);
  assert.deepEqual(await f.run(args, 'dock_storage_download_zip'), result);
});

test('STORAGE-134 publishes a verified group ZIP after the archive loader settles', async t => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-group-'));
  t.after(() => rm(artifactRoot, {recursive: true, force: true}));
  const names = ['kept.csv', 'second.txt'];
  const archive = storedZip(names.map(name => [name, Buffer.of(42)]));
  const f = fixture({artifactRoot, archive, extraSelectedFile: names[1], archiveEventName: 'inputs.zip',
    archiveDelivery: 'delayed-event'});
  const paths = names.map(name => parent + '/' + name);
  const result = await f.run({operation_id: 'download-zip-group', paths}, 'dock_storage_download_zip');
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output, {paths, relative_path: 'storage-zips/inputs.zip', bytes: archive.length,
    sha256: createHash('sha256').update(archive).digest('hex'), package_saved: false});
  assert.deepEqual(await readFile(join(artifactRoot, result.output.relative_path)), archive);
  assert.deepEqual(f.downloadAccess, ['read', 'save']);
});

test('ZIP refuses an extra loader, an unpaired loader, or upload paths during download capture', async t => {
  for (const archiveDelivery of ['second-loader', 'loader-without-archive', 'upload-paths']) {
    await t.test(archiveDelivery, async t => {
      const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-extra-loader-'));
      t.after(() => rm(artifactRoot, {recursive: true, force: true}));
      const archive = singleFileZip('kept.csv', Buffer.of(42));
      const f = fixture({artifactRoot, archive, archiveDelivery});
      const result = await f.run({operation_id: 'zip-extra-loader', paths: [parent + '/kept.csv']}, 'dock_storage_download_zip');
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.cleanup_complete, false);
      assert.deepEqual(f.events, ['download-zip']);
      assert.deepEqual(f.downloadAccess, []);
      assert.equal(f.downloadListeners(), 0);
      assert.deepEqual(await readdir(join(artifactRoot, 'storage-zips')), []);
    });
  }
});

test('ZIP reports the completed download when the artifact name is already occupied', async t => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-occupied-'));
  t.after(() => rm(artifactRoot, {recursive: true, force: true}));
  const archive = singleFileZip('kept.csv', Buffer.of(42));
  const occupied = fixture({artifactRoot, archive});
  const exportDir = join(artifactRoot, 'storage-zips');
  const destination = join(exportDir, 'kept.zip');
  await mkdir(exportDir);
  const existing = singleFileZip('another.csv', Buffer.of(43));
  await writeFile(destination, existing);

  const args = {operation_id: 'zip-exists', paths: [parent + '/kept.csv']};
  const result = await occupied.run(args, 'dock_storage_download_zip');
  assert.equal(result.status, 'FAILED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(await occupied.run(args, 'dock_storage_download_zip'), result);
  assert.deepEqual(occupied.events, ['download-zip']);
  assert.deepEqual(occupied.downloadAccess, ['read', 'save']);
  assert.deepEqual(await readFile(destination), existing);
  assert.deepEqual(await readdir(exportDir), ['kept.zip']);
});

test('ZIP refuses to publish a selected file with the wrong bytes', async t => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-wrong-bytes-'));
  t.after(() => rm(artifactRoot, {recursive: true, force: true}));
  const archive = singleFileZip('kept.csv', Buffer.of(43));
  const f = fixture({artifactRoot, archive});
  const result = await f.run({operation_id: 'wrong-bytes', paths: [parent + '/kept.csv']}, 'dock_storage_download_zip');
  assert.equal(result.status, 'FAILED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(await readdir(join(artifactRoot, 'storage-zips')), []);
});

test('STORAGE-164 requires both authoritative inventories for copy and refuses missing destinations without writing', async () => {
  const args = {operation_id: 'strict-copy', path: parent + '/kept.csv', directory: existingDirectory};
  const sourceOnly = fixture();
  const refused = await sourceOnly.run(args, 'dock_storage_copy_to');
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.deepEqual(sourceOnly.events, []);

  const f = fixture({splitFolders: true});
  const result = await f.run(args, 'dock_storage_copy_to');
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  const destination = existingDirectory + '/kept.csv';
  assert.deepEqual(result.output, {source: args.path, destination, bytes: 1, bytes_verified: true});
  assert.equal(result.effect_possible, true);
  assert.deepEqual([...f.files], [args.path, destination]);
  assert.ok(f.sourceActive());
  const collision = await f.run({...args, operation_id: 'strict-copy-conflict'}, 'dock_storage_copy_to');
  assert.equal(collision.status, 'NOT_APPLIED');
  assert.equal(collision.error.code, 'STORAGE_COPY_DESTINATION_EXISTS');
  assert.deepEqual([...f.files], [args.path, destination]);
  assert.deepEqual(f.events, ['copy']);

  const drift = fixture({splitFolders: true, driftAfterCopy: true});
  const ambiguous = await drift.run(args, 'dock_storage_copy_to');
  assert.equal(ambiguous.status, 'AMBIGUOUS');
  assert.equal(ambiguous.effect_possible, true);
  assert.equal(ambiguous.cleanup_complete, false);
  assert.deepEqual(await drift.run(args, 'dock_storage_copy_to'), ambiguous);
  assert.deepEqual(drift.events, ['copy']);
});

test('copy and move accept the first Workspace tab for either Files folder', async t => {
  const path = parent + '/kept.csv';
  const destination = existingDirectory + '/kept.csv';
  for (const [tool, method] of [['dock_storage_copy_to', 'copy'], ['dock_storage_move_file', 'move']]) {
    for (const firstFilesTab of ['source', 'destination']) {
      await t.test(method + ' with first tab as ' + firstFilesTab, async () => {
        const f = fixture({splitFolders: true, firstFilesTab});
        const result = await f.run({operation_id: 'first-files-tab', path, directory: existingDirectory}, tool);
        assert.equal(result.status, 'SUCCEEDED', result.error?.message);
        assert.equal(result.output.destination, destination);
        assert.deepEqual([...f.files], method === 'copy' ? [path, destination] : [destination]);
        assert.deepEqual(f.events, [method]);
        assert.ok(f.sourceActive());
      });
    }
  }
});

test('copies and moves a file from a subfolder into the assigned inputs root only', async () => {
  const path = existingDirectory + '/kept.csv';
  for (const [tool, method] of [['dock_storage_copy_to', 'copy'], ['dock_storage_move_file', 'move']]) {
    const f = fixture({splitFolders: true, sourceInSubfolder: true});
    await assert.rejects(() => f.run({operation_id: method + '-outside', path, directory: '/elsewhere'}, tool));
    const file = await f.run({operation_id: method + '-not-a-folder', path, directory: path}, tool);
    assert.equal(file.status, 'NOT_APPLIED');
    assert.equal(file.effect_possible, false);
    assert.deepEqual(f.events, []);

    const result = await f.run({operation_id: method + '-to-root', path, directory: parent}, tool);
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(result.output.destination, parent + '/kept.csv');
    assert.equal(f.files.has(path), method === 'copy');
    assert.deepEqual(f.events, [method]);
    assert.ok(f.sourceActive());
  }
});

test('confirms copy and move when only the modified subfolder Time changes in its parent', async () => {
  for (const [sourceInSubfolder, method] of [[false, 'copy'], [false, 'move'], [true, 'move']]) {
    const f = fixture({splitFolders: true, sourceInSubfolder, folderDriftAfterTransfer: 'boxes-time'});
    const path = (sourceInSubfolder ? existingDirectory : parent) + '/kept.csv';
    const directory = sourceInSubfolder ? parent : existingDirectory;
    const tool = method === 'copy' ? 'dock_storage_copy_to' : 'dock_storage_move_file';
    const args = {operation_id: 'changed-folder-time', path, directory};
    const result = await f.run(args, tool);
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(result.effect_possible, true);
    assert.equal(result.output.destination, directory + '/kept.csv');
    assert.equal(f.files.has(path), method === 'copy');
    assert.equal(f.files.has(result.output.destination), true);
    assert.deepEqual(await f.run(args, tool), result);
    assert.deepEqual(f.events, [method]);
  }
});

test('does not confirm a copy when Time changes in the source subfolder', async () => {
  const f = fixture({splitFolders: true, sourceInSubfolder: true, folderDriftAfterTransfer: 'boxes-time'});
  const result = await f.run({operation_id: 'source-time-change', path: existingDirectory + '/kept.csv',
    directory: parent}, 'dock_storage_copy_to');
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.deepEqual(f.events, ['copy']);
});

test('refuses to confirm a move if another entry or non-Time metadata changes', async () => {
  for (const folderDriftAfterTransfer of ['sibling-time', 'sibling-replaced', 'boxes-read-only', 'neighbor-bytes']) {
    const f = fixture({splitFolders: true, sourceInSubfolder: true, destinationSize: 1, folderDriftAfterTransfer});
    const args = {operation_id: 'neighbor-changed', path: existingDirectory + '/kept.csv', directory: parent};
    const result = await f.run(args, 'dock_storage_move_file');
    assert.equal(result.status, 'AMBIGUOUS', folderDriftAfterTransfer);
    assert.equal(result.effect_possible, true);
    assert.deepEqual(await f.run(args, 'dock_storage_move_file'), result);
    assert.deepEqual(f.events, ['move']);
  }
});

test('refuses copy and move before writing if the expected destination exceeds the readback budget', async () => {
  const MiB = 1024 * 1024;
  for (const [tool, method] of [['dock_storage_copy_to', 'copy'], ['dock_storage_move_file', 'move']]) {
    const f = fixture({splitFolders: true, sourceSize: 3 * MiB, destinationSize: 6 * MiB});
    const args = {operation_id: method + '-budget', path: parent + '/kept.csv', directory: existingDirectory};
    const refused = await f.run(args, tool);
    assert.equal(refused.status, 'NOT_APPLIED', refused.error?.message);
    assert.equal(refused.effect_possible, false);
    assert.equal(refused.cleanup_complete, true);
    assert.deepEqual(f.events, []);
    assert.ok(f.sourceActive());
    assert.equal((await f.run({...args, operation_id: method + '-budget-next'}, tool)).status, 'NOT_APPLIED');

    const within = fixture({splitFolders: true, sourceSize: 3 * MiB, destinationSize: 5 * MiB});
    const result = await within.run(args, tool);
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(within.events, [method]);
  }
});

test('refuses copy and move if a destination neighbor changes during source verification', async t => {
  const MiB = 1024 * 1024;
  for (const [tool, method] of [['dock_storage_copy_to', 'copy'], ['dock_storage_move_file', 'move']]) {
    for (const destinationDriftBeforeTransfer of ['neighbor-bytes', 'over-budget']) {
      await t.test(method + ' with ' + destinationDriftBeforeTransfer, async () => {
        const f = fixture({splitFolders: true, sourceSize: 3 * MiB, destinationSize: 5 * MiB, destinationDriftBeforeTransfer});
        const path = parent + '/kept.csv';
        const args = {operation_id: 'changed-destination', path, directory: existingDirectory};
        const result = await f.run(args, tool);
        assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
        assert.equal(result.effect_possible, false);
        assert.equal(result.cleanup_complete, true);
        assert.equal(f.files.has(path), true);
        assert.equal(f.files.has(existingDirectory + '/kept.csv'), false);
        assert.deepEqual(await f.run(args, tool), result);
        assert.deepEqual(f.events, []);
        assert.ok(f.sourceActive());
      });
    }
  }
});

test('directory creation and cancellation verify fresh server neighbors and never repeat submission', async () => {
  for (const [mkdirDrift, mode, status, events] of [
    ['after-cancel', 'cancel', 'NOT_APPLIED', ['open', 'cancel']],
    ['before-confirmation', 'create', 'NOT_APPLIED', ['open', 'cancel']],
    ['after-submit', 'create', 'AMBIGUOUS', ['open', 'submit']],
  ]) {
    const f = fixture({mkdirDrift});
    const args = {...request, mode};
    const result = await f.run(args);
    assert.equal(result.status, status, mkdirDrift);
    assert.equal(result.effect_possible, mkdirDrift === 'after-submit');
    assert.equal(result.cleanup_complete, false);
    assert.deepEqual(await f.run(args), result);
    assert.deepEqual(f.events, events);
  }
});

test('ZIP inspect recovers only the original staged archive without a second download or delivery', async t => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-receipt-'));
  t.after(() => rm(artifactRoot, {recursive: true, force: true}));
  const archive = singleFileZip('kept.csv', Buffer.of(42));
  const args = {operation_id: 'lost-zip', paths: [parent + '/kept.csv']};
  const exportDir = join(artifactRoot, 'storage-zips');
  let alterReceipt;
  const f = fixture({artifactRoot, archive, lostReply: true, changeArchiveReceipt: receipt => alterReceipt?.(receipt)});
  const first = await f.run(args, 'dock_storage_download_zip');
  assert.equal(first.status, 'AMBIGUOUS');
  assert.equal(first.effect_possible, true);
  assert.equal(first.cleanup_complete, false);
  const [staging] = await readdir(exportDir);
  assert.match(staging ?? '', /^\.tmp-/);
  assert.deepEqual(await readFile(join(exportDir, staging, 'download.zip')), archive);
  for (const change of [
    receipt => { receipt.output.downloadBinding = 'a'.repeat(64); },
    receipt => { receipt.output.entries[0].name = 'foreign.csv'; },
    receipt => { receipt.output.entries[0].size = -1; },
  ]) {
    alterReceipt = change;
    const rejected = await f.runtime.inspect({operationId: args.operation_id});
    assert.equal(rejected.output.outcome?.error?.code, 'RECONCILIATION_FAILED');
    assert.deepEqual(await readdir(exportDir), [staging]);
  }
  alterReceipt = null;
  const recovered = await f.runtime.inspect({operationId: args.operation_id});
  const result = recovered.output.outcome;
  assert.equal(result?.status, 'SUCCEEDED', result?.error?.message);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(await readdir(exportDir), ['kept.zip']);
  const delivered = join(artifactRoot, result.output.relative_path);
  assert.deepEqual(await readFile(delivered), archive);
  await writeFile(delivered, 'user-kept');
  assert.deepEqual(await f.run(args, 'dock_storage_download_zip'), result);
  await f.runtime.inspect({operationId: args.operation_id});
  assert.equal(await readFile(delivered, 'utf8'), 'user-kept');
  assert.deepEqual(f.events, ['download-zip']);
});

test('ZIP inspect refuses a damaged staged archive and cleans its own staging directory', async t => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-damaged-'));
  t.after(() => rm(artifactRoot, {recursive: true, force: true}));
  const archive = singleFileZip('kept.csv', Buffer.of(42));
  const args = {operation_id: 'damaged-zip', paths: [parent + '/kept.csv']};
  const exportDir = join(artifactRoot, 'storage-zips');
  const f = fixture({artifactRoot, archive, lostReply: true});
  assert.equal((await f.run(args, 'dock_storage_download_zip')).status, 'AMBIGUOUS');
  const [staging] = await readdir(exportDir);
  assert.match(staging ?? '', /^\.tmp-/);
  await writeFile(join(exportDir, staging, 'download.zip'), archive.subarray(0, -1));
  await writeFile(join(exportDir, 'unrelated.zip'), 'unrelated');
  const inspected = await f.runtime.inspect({operationId: args.operation_id});
  assert.equal(inspected.output.outcome?.status, 'FAILED');
  assert.equal(inspected.output.outcome.effect_possible, true);
  assert.equal(inspected.output.outcome.cleanup_complete, true);
  assert.deepEqual(await f.run(args, 'dock_storage_download_zip'), inspected.output.outcome);
  assert.deepEqual(await readdir(exportDir), ['unrelated.zip']);
  assert.deepEqual(f.events, ['download-zip']);
});

test('ZIP retains uncertainty when it cannot confirm removal of the private staged copy', async t => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-unconfirmed-cleanup-'));
  t.after(() => rm(artifactRoot, {recursive: true, force: true}));
  const archive = singleFileZip('kept.csv', Buffer.of(42));
  const f = fixture({artifactRoot, archive, lostReply: true});
  const args = {operation_id: 'unclean-zip', paths: [parent + '/kept.csv']};
  assert.equal((await f.run(args, 'dock_storage_download_zip')).status, 'AMBIGUOUS');
  const exportDir = join(artifactRoot, 'storage-zips');
  await rename(exportDir, join(artifactRoot, 'relocated'));
  await mkdir(exportDir);

  const {output: {outcome}} = await f.runtime.inspect({operationId: args.operation_id});
  assert.equal(outcome.status, 'AMBIGUOUS');
  assert.equal(outcome.effect_possible, true);
  assert.equal(outcome.cleanup_complete, false);
  assert.deepEqual(await f.run(args, 'dock_storage_download_zip'), outcome);
  assert.deepEqual(f.downloadAccess, ['read', 'save']);
  assert.deepEqual(await readdir(exportDir), []);
});

test('ZIP leaves downloads untouched after a failed click or a filename mismatch', async t => {
  for (const options of [{failArchiveClick: true}, {archiveEventName: 'other.zip'}]) {
    const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-unmatched-'));
    t.after(() => rm(artifactRoot, {recursive: true, force: true}));
    const archive = singleFileZip('kept.csv', Buffer.of(42));
    const f = fixture({artifactRoot, archive, ...options});
    const result = await f.run({operation_id: 'unmatched-zip', paths: [parent + '/kept.csv']}, 'dock_storage_download_zip');
    assert.equal(result.status, 'AMBIGUOUS');
    assert.deepEqual(f.events, options.failArchiveClick ? [] : ['download-zip']);
    assert.deepEqual(await readdir(join(artifactRoot, 'storage-zips')), []);
  }
});

test('ZIP uses the Studio 7.4.2 item inside the owned split button menu', async t => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-menu-'));
  t.after(() => rm(artifactRoot, {recursive: true, force: true}));
  const archive = singleFileZip('kept.csv', Buffer.of(42));
  const args = {operation_id: 'zip-menu-owner', paths: [parent + '/kept.csv']};
  const foreign = fixture({artifactRoot, archive, archiveItemOutsideMenu: true});
  const refused = await foreign.run(args, 'dock_storage_download_zip');
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.effect_possible, false);
  assert.deepEqual(foreign.events, []);
  assert.deepEqual(await readdir(join(artifactRoot, 'storage-zips')), []);

  const owned = fixture({artifactRoot, archive});
  const result = await owned.run(args, 'dock_storage_download_zip');
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(owned.events, ['download-zip']);
});

test('ZIP handles only the unique download bound to its menu click, even with an identical foreign filename', async t => {
  for (const archiveDelivery of [
    'owned', 'delayed-event', 'foreign-only', 'ambiguous-anchors', 'ambiguous-events',
    'foreign-first', 'parallel', 'no-transition', 'missing-link', 'early-event', 'sender-replaced',
  ]) {
    const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-attribution-'));
    t.after(() => rm(artifactRoot, {recursive: true, force: true}));
    const archive = singleFileZip('kept.csv', Buffer.of(42));
    const f = fixture({artifactRoot, archive, archiveDelivery, splitFolders: true});
    const result = await f.run({operation_id: 'bound-zip', paths: [parent + '/kept.csv']}, 'dock_storage_download_zip');
    const owned = ['owned', 'delayed-event'].includes(archiveDelivery);
    assert.equal(result.status, owned ? 'SUCCEEDED' : 'AMBIGUOUS', archiveDelivery);
    assert.deepEqual(f.events, ['download-zip'], archiveDelivery);
    assert.deepEqual(await readdir(join(artifactRoot, 'storage-zips')), owned ? ['kept.zip'] : []);
    assert.deepEqual(f.downloadAccess, owned ? ['read', 'save'] : [], archiveDelivery);
    assert.equal(f.downloadListeners(), 0);
  }
});

test('ZIP checks the other open Files tab before dispatch and through download confirmation', async t => {
  for (const scenario of ['other-archive', 'other-loader', 'other-manager', 'other-manager-at-confirm', 'sender-replaced-at-confirm']) {
    await t.test(scenario, async t => {
      const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-concurrent-'));
      t.after(() => rm(artifactRoot, {recursive: true, force: true}));
      const archive = singleFileZip('kept.csv', Buffer.of(42));
      const busyBeforeClick = scenario === 'other-archive' || scenario === 'other-loader';
      const f = fixture({artifactRoot, archive, splitFolders: true,
        ...(busyBeforeClick ? {archiveBusy: scenario} : {archiveDelivery: scenario})});
      const args = {operation_id: 'zip-concurrent', paths: [parent + '/kept.csv']};
      const result = await f.run(args, 'dock_storage_download_zip');
      assert.equal(result.status, busyBeforeClick ? 'NOT_APPLIED' : 'AMBIGUOUS');
      assert.equal(result.effect_possible, !busyBeforeClick);
      assert.deepEqual(await f.run(args, 'dock_storage_download_zip'), result);
      assert.deepEqual(f.downloadAccess, []);
      assert.deepEqual(f.events, busyBeforeClick ? [] : ['download-zip']);
      assert.deepEqual(await readdir(join(artifactRoot, 'storage-zips')), []);
    });
  }
});

test('ZIP verifies the private staged copy of the first matching delivery after another tab closed', async t => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-closed-tab-'));
  t.after(() => rm(artifactRoot, {recursive: true, force: true}));
  const archive = singleFileZip('kept.csv', Buffer.of(42));
  const foreignArchive = singleFileZip('other.csv', Buffer.of(42));
  const f = fixture({artifactRoot, archive, foreignArchive, archiveDelivery: 'closed-files-tab', splitFolders: true});
  const args = {operation_id: 'zip-closed-tab', paths: [parent + '/kept.csv']};
  const result = await f.run(args, 'dock_storage_download_zip');
  assert.equal(result.status, 'FAILED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(await f.run(args, 'dock_storage_download_zip'), result);
  assert.deepEqual(f.downloadAccess, ['read', 'save']);
  assert.deepEqual(f.events, ['download-zip', 'read-foreign-download', 'save-foreign-download']);
  assert.deepEqual(await readdir(join(artifactRoot, 'storage-zips')), []);
});

test('ZIP refuses an active archive or file loader before clicking the menu item', async t => {
  for (const archiveBusy of ['archive', 'archive-loader', 'download-loader', 'file-loader', 'late']) {
    const artifactRoot = await mkdtemp(join(tmpdir(), 'storage-zip-busy-'));
    t.after(() => rm(artifactRoot, {recursive: true, force: true}));
    const archive = singleFileZip('kept.csv', Buffer.of(42));
    const f = fixture({artifactRoot, archive, archiveBusy, activeUpload: archiveBusy === 'file-loader'});
    const result = await f.run({operation_id: 'busy-zip', paths: [parent + '/kept.csv']}, 'dock_storage_download_zip');
    assert.equal(result.status, 'NOT_APPLIED', archiveBusy);
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, archiveBusy !== 'late');
    assert.deepEqual(f.events, []);
    assert.deepEqual(f.downloadAccess, []);
    assert.equal(f.downloadListeners(), 0);
  }
});
