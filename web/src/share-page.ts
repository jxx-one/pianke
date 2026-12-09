import './style.css';
import { icon } from './icons';
import { sanitizeHtml } from './richtext';
import { initTheme } from './theme';
import { colorStyleAttribute, isHexColor } from './colors';

/** 公开分享页：只读渲染便笺，可选口令，失效/过期有明确提示 */

interface ShareNote {
  title: string;
  content: string;
  updatedAt: number;
  color: string;
}

interface ShareResponse {
  status: string;
  siteName?: string;
  note?: ShareNote;
  message?: string;
}

const rootEl = document.querySelector<HTMLDivElement>('#share');
if (!rootEl) throw new Error('找不到 #share 挂载点');
const root: HTMLDivElement = rootEl;

initTheme();

const token = decodeURIComponent(location.pathname.replace(/^\/s\/+/, '').replace(/\/+$/, ''));

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function shell(siteName: string, inner: string): string {
  return `<main class="share-page">
    <div class="share-shell">
      <div class="share-brand">
        <span class="brand-mark">${icon.note}</span>
        <span class="share-site">${escapeHtml(siteName || '片刻')}</span>
      </div>
      ${inner}
    </div>
  </main>`;
}

function renderNotice(siteName: string, title: string, message: string): void {
  root.innerHTML = shell(
    siteName,
    `<section class="share-card share-card--notice">
      <h1 class="share-title">${escapeHtml(title)}</h1>
      <p class="share-notice">${escapeHtml(message)}</p>
      <p class="share-foot">分享链接可能已过期、被撤销，或口令不正确。</p>
    </section>`,
  );
}

/** 正文第一行就是标题时，分享页不再重复显示一次 */
function stripDuplicateTitle(html: string, title: string): string {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const first = holder.firstElementChild as HTMLElement | null;
  if (!first || holder.children.length < 2) return html;
  const tag = first.tagName.toUpperCase();
  if (tag === 'IMG' || tag === 'VIDEO' || tag === 'AUDIO' || tag === 'UL' || tag === 'OL') return html;
  const text = (first.textContent ?? '').trim();
  const wanted = title.trim();
  if (wanted && text === wanted) {
    first.remove();
    return holder.innerHTML;
  }
  return html;
}

/** 把正文里的 /api/attachments/<id> 换成本分享的公开附件地址（匿名访客也能看/下载） */
function rewriteAttachmentUrls(scope: HTMLElement, shareToken: string): void {
  const prefix = '/api/attachments/';
  const base = `/api/public/shares/${encodeURIComponent(shareToken)}/attachments/`;

  scope.querySelectorAll<HTMLElement>('[href^="/api/attachments/"], [src^="/api/attachments/"]').forEach((element) => {
    for (const attr of ['href', 'src']) {
      const value = element.getAttribute(attr);
      if (!value || !value.startsWith(prefix)) continue;
      const id = value.slice(prefix.length).split(/[?#]/)[0];
      if (id) element.setAttribute(attr, base + id);
    }
  });
}

function renderNote(siteName: string, note: ShareNote): void {
  const body = stripDuplicateTitle(sanitizeHtml(note.content), note.title);
  root.innerHTML = shell(
    siteName,
    `<article class="share-card" data-color="${escapeHtml(isHexColor(note.color) ? 'gray' : note.color || 'gray')}"${isHexColor(note.color) ? colorStyleAttribute(note.color) : ''}>
      <header class="share-head">
        <span class="share-label">分享的便笺</span>
        <time class="share-time">${formatTime(note.updatedAt)}</time>
      </header>
      <h1 class="share-title">${escapeHtml(note.title || '无标题便笺')}</h1>
      <div class="note-editor share-body">${body}</div>
      <p class="share-foot">只读分享 · 由「${escapeHtml(siteName || '片刻')}」生成</p>
    </article>`,
  );

  const bodyEl = root.querySelector<HTMLElement>('.share-body');
  if (bodyEl) rewriteAttachmentUrls(bodyEl, token);
}

function renderPasswordGate(siteName: string, title: string, message = ''): void {
  root.innerHTML = shell(
    siteName,
    `<section class="share-card share-card--gate">
      <h1 class="share-title">${escapeHtml(title || '这篇便笺需要口令')}</h1>
      <p class="share-notice">输入访问口令后查看内容。</p>
      <form class="share-form" data-gate>
        <div class="field">
          <label for="share-password">访问口令</label>
          <input class="input" id="share-password" type="password" autocomplete="off" required />
        </div>
        <p class="form-error" data-gate-error hidden>${icon.warning}<span></span></p>
        <button class="btn btn-primary btn-block" type="submit">查看便笺</button>
      </form>
    </section>`,
  );

  const form = root.querySelector<HTMLFormElement>('[data-gate]');
  const input = root.querySelector<HTMLInputElement>('#share-password');
  const errorBox = root.querySelector<HTMLElement>('[data-gate-error]');
  const errorText = errorBox?.querySelector('span');
  input?.focus();

  if (message && errorBox && errorText) {
    errorBox.hidden = false;
    errorText.textContent = message;
  }

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const password = input?.value ?? '';
    if (!password) return;
    void unlock(password);
  });
}

async function unlock(password: string): Promise<void> {
  try {
    const response = await fetch(`/api/public/shares/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ password }),
    });
    const data = (await response.json()) as ShareResponse;
    if (response.ok && data.status === 'ok' && data.note) {
      renderNote(data.siteName ?? '', data.note);
      return;
    }
    if (data.status === 'invalid_password') {
      renderPasswordGate(data.siteName ?? '', '', '访问口令不正确，请重试');
      return;
    }
    renderNotice(data.siteName ?? '', '无法查看这篇便笺', data.message ?? '分享链接已失效');
  } catch {
    renderNotice('', '网络异常', '请稍后重试');
  }
}

async function boot(): Promise<void> {
  if (!token) {
    renderNotice('', '链接不完整', '缺少分享标识');
    return;
  }
  try {
    const response = await fetch(`/api/public/shares/${encodeURIComponent(token)}`, {
      credentials: 'same-origin',
    });
    const data = (await response.json()) as ShareResponse;
    const siteName = data.siteName ?? '';

    if (data.status === 'password_required') {
      renderPasswordGate(siteName, data.note?.title ?? '');
      return;
    }
    if (data.status === 'ok' && data.note) {
      renderNote(siteName, data.note);
      return;
    }
    if (data.status === 'expired') {
      renderNotice(siteName, '链接已过期', '这条分享链接已经超过有效期');
      return;
    }
    if (data.status === 'revoked') {
      renderNotice(siteName, '链接已撤销', '分享者已经撤销了这条链接');
      return;
    }
    renderNotice(siteName, '找不到这篇便笺', '便笺可能已被删除');
  } catch {
    renderNotice('', '加载失败', '网络异常，请稍后重试');
  }
}

void boot();


