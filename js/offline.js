import { h } from './ui.js';
import { tx } from './i18n.js';
import { downloadPack, missingAssets } from './packs.js';

export function offlineButton(id) {
  if (!('caches' in window) || !('serviceWorker' in navigator)) return null;
  const button = h('button', { type: 'button', class: 'btn btn--ghost btn--small' });
  const status = h('span', { class: 'small muted', role: 'status' });
  const box = h('div', { class: 'offline-pack', hidden: true }, button, status);
  async function refresh() {
    const missing = await missingAssets(id);
    const mb = (missing.reduce((sum, a) => sum + a.bytes, 0) / 1e6).toFixed(1);
    button.textContent = missing.length ? tx`Скачать для офлайна · ${mb} МБ` : tx('Доступно офлайн');
    button.disabled = !missing.length;
    status.textContent = tx('Видео — онлайн');
    box.hidden = false;
  }
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = tx('Скачивание…');
    try { await downloadPack(id); await refresh(); }
    catch { button.disabled = false; status.textContent = tx('Загрузка прервалась. Нажмите, чтобы продолжить.'); }
  });
  navigator.serviceWorker.ready.then(refresh).catch(() => {});
  return box;
}
