import { extraApi, type NoteSummary, type ShareInfo } from './api';
import { icon } from './icons';
import { buildShareUrl } from './share-url';
import { openQrDialog } from './qr-dialog';

/** 分享链接管理：新建（口令 + 有效期）、复制、撤销、删除 */

export interface SharesContext {
  notes: NoteSummary[];
  defaultExpiryDays: number;
  pathPrefix: string;
  onBack: () => void;
  toast: (message: string, kind?: 'info' | 'error') => void;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDate(timestamp: number | null): string {
  if (!timestamp) return '永久';
  const date = new Date(timestamp);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function shareUrl(token: string, prefix: string): string {
  return buildShareUrl(token, prefix);
}

async function copyText(text: string, ctx: SharesContext): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    ctx.toast('链接已复制');
  } catch {
    ctx.toast(text);
  }
}

function shareStatus(share: ShareInfo): { label: string; className: string } {
  if (share.revoked) return { label: '已撤销', className: 'badge is-off' };
  if (share.expiresAt && share.expiresAt <= Date.now()) return { label: '已过期', className: 'badge is-off' };
  return { label: '有效', className: 'badge is-live' };
}

function renderTable(shares: ShareInfo[], prefix: string): string {
  if (shares.length === 0) {
    return '<p class="hint">还没有分享链接。打开右上角「新建分享」生成一条。</p>';
  }
  return `<table class="table">
    <thead>
      <tr><th>便笺</th><th>链接</th><th>状态</th><th>到期</th><th>浏览</th><th>操作</th></tr>
    </thead>
    <tbody>
      ${shares
        .map((share) => {
          const status = shareStatus(share);
          return `<tr data-share="${share.id}">
            <td>${escapeHtml(share.noteTitle || '（便笺已删除）')}</td>
            <td class="mono"><a href="/s/${share.token}" target="_blank" rel="noopener">/s/${share.token}</a></td>
            <td><span class="${status.className}">${status.label}</span>${share.hasPassword ? ' <span class="badge">口令</span>' : ''}</td>
            <td>${formatDate(share.expiresAt)}</td>
            <td style="font-variant-numeric:tabular-nums">${share.views}</td>
            <td>
              <button class="link-btn" data-copy="${share.token}">复制</button>
              <button class="link-btn" data-qr="${share.token}">二维码</button>
              ${share.revoked ? '' : `<button class="link-btn danger" data-revoke="${share.id}">撤销</button>`}
              <button class="link-btn danger" data-delete="${share.id}">删除</button>
            </td>
          </tr>`;
        })
        .join('')}
    </tbody>
  </table>`;
}

export async function renderSharesPage(container: HTMLElement, ctx: SharesContext): Promise<void> {
  const noteOptions = ctx.notes
    .map((note) => `<option value="${note.id}">${escapeHtml(note.title.trim() || '无标题便笺')}</option>`)
    .join('');

  container.innerHTML = `
    <div class="page">
      <header class="page-head">
        <button class="icon-btn" data-back aria-label="返回便笺" title="返回便笺">←</button>
        <h1 class="page-title">分享链接</h1>
        <span class="spacer"></span>
        <button class="btn btn-primary" data-toggle>${icon.plus}新建分享</button>
      </header>
      <div class="page-scroll">
        <section class="card" data-form hidden>
          <h2 class="card-title">新建分享</h2>
          <div class="grid-3">
            <div class="field">
              <label for="share-note">便笺</label>
              <select class="input" id="share-note">${noteOptions || '<option value="">（暂无便笺）</option>'}</select>
            </div>
            <div class="field">
              <label for="share-pass">访问口令（可选）</label>
              <input class="input" id="share-pass" type="password" autocomplete="new-password" placeholder="留空则无需口令" />
            </div>
            <div class="field">
              <label for="share-days">有效期（天，0 = 永久）</label>
              <input class="input" id="share-days" type="number" min="0" max="365" step="1" value="${ctx.defaultExpiryDays}" />
            </div>
          </div>
          <div class="row">
            <button class="btn btn-primary" data-create>生成链接</button>
            <span class="hint" data-create-result></span>
          </div>
        </section>

        <section class="card">
          <h2 class="card-title">已有链接</h2>
          <div data-list><p class="hint">加载中…</p></div>
        </section>
      </div>
    </div>`;

  const prefix = ctx.pathPrefix || 's';
  const listEl = container.querySelector<HTMLElement>('[data-list]');
  const formEl = container.querySelector<HTMLElement>('[data-form]');
  const resultEl = container.querySelector<HTMLElement>('[data-create-result]');

  const load = async (): Promise<void> => {
    if (!listEl) return;
    try {
      const shares = await extraApi.listShares();
      listEl.innerHTML = renderTable(shares, prefix);
    } catch (error) {
      listEl.innerHTML = `<p class="hint">${escapeHtml(error instanceof Error ? error.message : '加载失败')}</p>`;
    }
  };

  container.querySelector<HTMLElement>('[data-back]')?.addEventListener('click', () => ctx.onBack());

  container.querySelector<HTMLElement>('[data-toggle]')?.addEventListener('click', () => {
    if (!formEl) return;
    formEl.hidden = !formEl.hidden;
  });

  container.querySelector<HTMLElement>('[data-create]')?.addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const noteId = container.querySelector<HTMLSelectElement>('#share-note')?.value ?? '';
    const password = container.querySelector<HTMLInputElement>('#share-pass')?.value ?? '';
    const days = Number(container.querySelector<HTMLInputElement>('#share-days')?.value ?? '0');

    if (!noteId) {
      ctx.toast('请先选择一篇便笺', 'error');
      return;
    }
    button.disabled = true;
    void (async () => {
      try {
        const share = await extraApi.createShare({
          noteId,
          password: password || undefined,
          expiresInDays: Number.isFinite(days) ? days : 0,
        });
        const url = shareUrl(share.token, prefix);
        if (resultEl) {
          resultEl.innerHTML = `已生成：<a href="${url}" target="_blank" rel="noopener">${escapeHtml(url)}</a>`;
        }
        await copyText(url, ctx);
        await load();
      } catch (error) {
        ctx.toast(error instanceof Error ? error.message : '创建失败', 'error');
      } finally {
        button.disabled = false;
      }
    })();
  });

  listEl?.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const copyToken = target.closest<HTMLElement>('[data-copy]')?.dataset.copy;
    const qrToken = target.closest<HTMLElement>('[data-qr]')?.dataset.qr;
    const revokeId = target.closest<HTMLElement>('[data-revoke]')?.dataset.revoke;
    const deleteId = target.closest<HTMLElement>('[data-delete]')?.dataset.delete;

    if (copyToken) {
      void copyText(shareUrl(copyToken, prefix), ctx);
      return;
    }

    if (qrToken) {
      openQrDialog({ url: shareUrl(qrToken, prefix), title: '分享二维码' });
      return;
    }
    if (revokeId) {
      void (async () => {
        try {
          await extraApi.revokeShare(revokeId);
          ctx.toast('链接已撤销');
          await load();
        } catch (error) {
          ctx.toast(error instanceof Error ? error.message : '撤销失败', 'error');
        }
      })();
      return;
    }
    if (deleteId) {
      void (async () => {
        try {
          await extraApi.deleteShare(deleteId);
          ctx.toast('链接已删除');
          await load();
        } catch (error) {
          ctx.toast(error instanceof Error ? error.message : '删除失败', 'error');
        }
      })();
    }
  });

  await load();
}

