// Check the Playwright download before staging it, while the Cube can still be restored.
export async function downloadDetailRecords(page, task, ui, view, downloadCube, maxSize) {
  let oversized = false;
  const checkedPage = {
    async waitForEvent(event, options) {
      const download = await page.waitForEvent(event, options);
      return {
        async saveAs(path) {
          let size = 0;
          const stream = await download.createReadStream();
          for await (const chunk of stream) {
            size += chunk.length;
            if (size > maxSize) {
              oversized = true;
              return;
            }
          }
          await download.saveAs(path);
        },
        failure: () => download.failure(),
        delete: () => download.delete(),
      };
    },
  };
  const result = await downloadCube(checkedPage, task, ui, view);
  return oversized ? { refusal: 'CUBE_EXPORT_INVALID_SIGNATURE', oversized } : result;
}
