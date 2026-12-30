# Studio Operations: Storage

Operations for server storage browsing, favorites, file copying, folders, rename/move/delete, and ZIP archives.

| Area | Reference |
| --- | --- |
| Storage copy | [Copy a file](storage.md) |
| Browse Files | [Browse Files](storage-browse.md) |
| Favorites | [Favorites](storage-browse-favorites.md) |
| Folders and copy | [Manage folders and copy](storage-files.md) |
| Rename, move, delete, ZIP | [Rename, move, delete, ZIP](storage-files-mutate.md) |

## File Delivery

After preparation:

- For a local file, first call `loginom_file_admit` with the exact `path`, then pass the returned `artifact_id` to `loginom_dock_artifact_deliver`.
- For a prepared inline attachment, pass its `artifact_id` directly to `loginom_dock_artifact_deliver`.

Call `loginom_dock_artifact_deliver` once with a stable `operation_id`. Poll `loginom_dock_artifact_delivery_status` at most once every 5 seconds until `upload_status:ready`. Reuse the delivery `operation_id` for status and recovery.
