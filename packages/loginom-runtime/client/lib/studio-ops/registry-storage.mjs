import {storageCopyOp} from './storage-copy.mjs';
import {storageBrowseOp} from './storage-browse.mjs';
import {storageFilesZipOp} from './storage-files-zip.mjs';
import {storageFilesRenameOp, storageFilesMoveOp, storageFilesDeleteOp} from './storage-files-mutate.mjs';
import {storageFilesCreateDirectoryOp} from './storage-files.mjs';
import {storageFilesCopyToOp} from './storage-files-copy.mjs';

export const STORAGE_STUDIO_OPS = Object.freeze([
  storageCopyOp,
  storageBrowseOp,
  storageFilesZipOp,
  storageFilesRenameOp,
  storageFilesMoveOp,
  storageFilesDeleteOp,
  storageFilesCreateDirectoryOp,
  storageFilesCopyToOp,
]);
