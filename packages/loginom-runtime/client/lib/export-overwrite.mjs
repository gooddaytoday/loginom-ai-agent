export function readExportOverwriteQuestion({ destination, build }) {
  const windows = [...document.querySelectorAll('.x-window')].filter(e => e.checkVisibility({ checkVisibilityCSS: true }));
  if (!windows.length) return { present: false };
  if (windows.length !== 1 || build !== undefined && globalThis.bg?.app?.Version !== build)
    return { present: true, exact: false };
  const window = windows[0];
  const question = window.querySelector('[data-tid="msgbox;cnt;cnt;cmp"]');
  const title = window.querySelector('[data-tid="msgbox;p.h;p.t"]');
  return { present: true, exact: title?.textContent.trim() === 'Loginom ' + (build ?? '7.4.2')
    && question?.textContent.trim() === 'Файл с именем ' + destination + ' существует. Записать поверх?' };
}
