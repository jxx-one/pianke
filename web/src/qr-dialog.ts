import { escapeHtml } from './richtext';
import { qrSvg } from './qr';

/** 分享二维码弹窗：上面二维码，下面链接 */
export function openQrDialog(options: { url: string; title?: string; hint?: string }): void {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `<div class="modal qr-modal" role="dialog" aria-modal="true">
    <h2>${escapeHtml(options.title ?? '分享二维码')}</h2>
    <div class="qr-wrap">${qrSvg(options.url)}</div>
    <div class="qr-link">
      <input class="input" readonly value="${escapeHtml(options.url)}" aria-label="分享链接" />
    </div>
    <p class="hint">${escapeHtml(options.hint ?? '手机扫码即可打开；链接可直接复制发给别人')}</p>
    <div class="modal-actions">
      <button class="btn btn-ghost" data-close>关闭</button>
      <button class="btn btn-primary" data-copy>复制链接</button>
    </div>
  </div>`;
  document.body.appendChild(backdrop);

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') close();
  };
  const close = (): void => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
  };

  backdrop.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (target === backdrop || target.closest('[data-close]')) {
      close();
      return;
    }
    const copyButton = target.closest<HTMLElement>('[data-copy]');
    if (copyButton) {
      void navigator.clipboard
        .writeText(options.url)
        .then(() => {
          copyButton.textContent = '已复制';
          window.setTimeout(() => {
            copyButton.textContent = '复制链接';
          }, 1600);
        })
        .catch(() => {
          backdrop.querySelector<HTMLInputElement>('input')?.select();
        });
    }
  });

  document.addEventListener('keydown', onKey);
  backdrop.querySelector<HTMLInputElement>('input')?.select();
}
