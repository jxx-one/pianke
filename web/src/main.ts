import './style.css';
import {
  api,
  ApiError,
  extraApi,
  type AppSettings,
  type Attachment,
  type Note,
  type NoteSummary,
  type SessionInfo,
  type SiteConfig,
  type VersionMeta,
} from './api';
import { icon } from './icons';
import { EMOJI_GROUPS, loadRecentEmoji, pushRecentEmoji } from './emojis';
import { PALETTE, colorStyleAttribute, colorVars, isHexColor } from './colors';
import { downloadText, noteToMarkdown, safeFileName } from './markdown-export';
import { buildShareUrl, parseSharePath } from './share-url';
import { openQrDialog } from './qr-dialog';
import { mountSharePage } from './share-view';
import {
  buildEmbedHtml,
  compressImage,
  escapeHtml,
  execFormat,
  buildTableHtml,
  insertBlock,
  isFormatActive,
  markdownTableToHtml,
  isEmptyContent,
  sanitizeHtml,
} from './richtext';
import { renderSettingsPage } from './settings-view';
import { renderSharesPage } from './shares-view';
import { cycleMode, currentMode, initTheme, modeActionLabel } from './theme';

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
type View = 'all' | 'archived';

const COLORS: Array<{ name: string; label: string }> = [
  { name: 'yellow', label: '黄色' },
  { name: 'green', label: '绿色' },
  { name: 'pink', label: '粉色' },
  { name: 'purple', label: '紫色' },
  { name: 'blue', label: '蓝色' },
  { name: 'gray', label: '灰色' },
];

/** 新建便笺使用的默认颜色（取设置里的 defaultNoteColor，非法值回落灰色） */
function defaultNoteColor(): string {
  const value = state.settings?.defaultNoteColor ?? 'gray';
  return isHexColor(value) || COLORS.some((entry) => entry.name === value) ? value : 'gray';
}

interface State {
  session: SessionInfo | null;
  config: SiteConfig | null;
  settings: AppSettings | null;
  notes: NoteSummary[];
  activeId: string | null;
  note: Note | null;
  view: View;
  page: 'note' | 'settings' | 'shares';
  query: string;
  dirty: boolean;
  saveState: SaveState;
  lastSavedAt: number;
  uploading: number;
  listLoading: boolean;
  expandedOnMobile: boolean;
}

const state: State = {
  session: null,
  config: null,
  settings: null,
  notes: [],
  activeId: null,
  note: null,
  view: 'all',
  page: 'note',
  query: '',
  dirty: false,
  saveState: 'saved',
  lastSavedAt: 0,
  uploading: 0,
  listLoading: false,
  expandedOnMobile: false,
};

const rootEl = document.querySelector<HTMLDivElement>('#app');
if (!rootEl) throw new Error('找不到 #app 挂载点');
const root: HTMLDivElement = rootEl;

let editorEl: HTMLElement | null = null;
let saveTimer: number | undefined;
let searchTimer: number | undefined;
let activePopover: HTMLElement | null = null;

/* --------------------------------- 工具函数 -------------------------------- */

function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayMs = 86_400_000;
  if (timestamp >= startOfToday) return `今天 ${formatClock(timestamp)}`;
  if (timestamp >= startOfToday - dayMs) return `昨天 ${formatClock(timestamp)}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return '操作失败，请稍后重试';
}

function toast(message: string, kind: 'info' | 'error' = 'info'): void {
  let stack = document.querySelector<HTMLElement>('.toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'toast-stack';
    document.body.appendChild(stack);
  }
  const el = document.createElement('div');
  el.className = `toast${kind === 'error' ? ' is-error' : ''}`;
  el.textContent = message;
  stack.appendChild(el);
  window.setTimeout(() => el.remove(), 3400);
}

function handleError(error: unknown): void {
  if (error instanceof ApiError && error.status === 401) {
    state.session = null;
    state.notes = [];
    state.note = null;
    state.activeId = null;
    renderAuth('login');
    return;
  }
  toast(messageOf(error), 'error');
}

function q<T extends Element>(selector: string): T | null {
  return root.querySelector<T>(selector);
}

/* ----------------------------------- 启动 ---------------------------------- */

// 注意：启动调用必须放在文件末尾——侧栏宽度等常量在后面才初始化，
// 在模块顶部就调用 initSidebarWidth() 会撞上 TDZ 直接白屏。

async function boot(): Promise<void> {
  // 自定义分享前缀（如 /p/<token>）会落到 SPA，这里直接渲染分享页
  const shareRoute = parseSharePath(location.pathname);
  if (shareRoute) {
    mountSharePage(root, shareRoute.token);
    return;
  }

  try {
    const [session, config] = await Promise.all([api.session(), extraApi.config().catch(() => null)]);
    state.session = session;
    state.config = config;
    document.title = config?.siteName || '片刻';
    applyBackgrounds();
    if (session.setupRequired) {
      renderAuth('setup');
      return;
    }
    if (!session.authenticated) {
      renderAuth('login');
      return;
    }
    await renderApp(session);
  } catch (error) {
    renderFatal(error);
  }
}

/** 把设置里的显示项落到 CSS 变量与页面标题上 */
function applySettings(): void {
  const settings = state.settings;
  const rootStyle = document.documentElement.style;
  if (settings) {
    rootStyle.setProperty('--editor-font-size', `${settings.editorFontSize}px`);
    rootStyle.setProperty('--editor-line-height', String(settings.editorLineHeight));
    rootStyle.setProperty(
      '--editor-font-family',
      settings.editorFontFamily === 'serif'
        ? 'Georgia, "Songti SC", "SimSun", ui-serif, serif'
        : 'var(--font-sans)',
    );
  }
  const siteName = settings?.siteName || state.config?.siteName || '片刻';
  document.title = siteName;
  const titleEl = root.querySelector<HTMLElement>('[data-site-name]');
  if (titleEl) titleEl.textContent = siteName;
  applyBackgrounds();
  // 设置加载/保存后，空白便笺页也换成新的默认颜色
  if (state.page === 'note' && !state.note) {
    const workspace = root.querySelector<HTMLElement>('.workspace');
    if (workspace && workspace.dataset.empty !== 'false') paintNoteColor(workspace, defaultNoteColor());
  }
}

/** 登录页 / 笔记页背景图 + 蒙版浓度 */
function applyBackgrounds(): void {
  const backgrounds = state.settings?.backgrounds ?? state.config?.backgrounds;
  const overlay = backgrounds?.overlay ?? 55;
  const loginVersion = backgrounds?.login ?? 0;
  const appVersion = backgrounds?.app ?? 0;

  const rootStyle = document.documentElement.style;
  rootStyle.setProperty(
    '--login-bg',
    loginVersion ? `url("${extraApi.backgroundUrl('login', loginVersion)}")` : 'none',
  );
  rootStyle.setProperty(
    '--app-bg',
    appVersion ? `url("${extraApi.backgroundUrl('app', appVersion)}")` : 'none',
  );
  rootStyle.setProperty('--bg-overlay-alpha', (overlay / 100).toFixed(2));

  const workspace = root.querySelector<HTMLElement>('.workspace');
  if (workspace) workspace.classList.toggle('has-bg', Boolean(appVersion));
}

let syncTimer: number | undefined;

/** 多端同步：按设置间隔轮询列表（编辑中或页面不可见时跳过） */
function startSync(): void {
  window.clearInterval(syncTimer);
  const seconds = state.settings?.syncIntervalSeconds ?? 0;
  if (!seconds) return;
  syncTimer = window.setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (state.page !== 'note' || state.dirty) return;
    void refreshNotes({ silent: true });
  }, seconds * 1000);
}

/* ---------------------------------- 登录页 --------------------------------- */

function renderAuth(mode: 'login' | 'setup'): void {
  const isSetup = mode === 'setup';
  const siteName = state.config?.siteName || '片刻';
  root.innerHTML = `
    <main class="auth">
      <div class="auth-card">
        <div class="auth-brand">
          <span class="brand-mark">${icon.note}</span>
          <span class="brand-word">${escapeHtml(siteName)}</span>
        </div>
        <h1 class="auth-title">${isSetup ? '创建你的账号' : `登录${escapeHtml(siteName)}`}</h1>
        <p class="auth-sub">${isSetup ? '第一次使用：设置账号与密码，之后在任何设备都能登录。' : escapeHtml(state.config?.siteDescription || '这是你的私人空间，登录后才会加载便笺内容。')}</p>
        <form data-auth-form novalidate>
          <div class="field">
            <label for="auth-username">账号</label>
            <input class="input" id="auth-username" name="username" autocomplete="username" spellcheck="false" required />
          </div>
          <div class="field">
            <label for="auth-password">密码</label>
            <input class="input" id="auth-password" name="password" type="password" autocomplete="${isSetup ? 'new-password' : 'current-password'}" required />
          </div>
          ${
            isSetup
              ? `<div class="field">
                   <label for="auth-confirm">确认密码</label>
                   <input class="input" id="auth-confirm" name="confirm" type="password" autocomplete="new-password" required />
                 </div>`
              : ''
          }
          <p class="form-error" data-auth-error hidden>${icon.warning}<span data-auth-error-text></span></p>
          <button class="btn btn-primary btn-block" type="submit">${isSetup ? '创建并进入' : '登录'}</button>
        </form>
        ${isSetup ? '<p class="auth-foot">账号支持中英文、数字与 _ . - @；密码至少 8 位。</p>' : ''}
      </div>
    </main>`;

  const form = q<HTMLFormElement>('[data-auth-form]');
  const usernameInput = q<HTMLInputElement>('#auth-username');
  const passwordInput = q<HTMLInputElement>('#auth-password');
  const confirmInput = q<HTMLInputElement>('#auth-confirm');
  const errorBox = q<HTMLElement>('[data-auth-error]');
  const errorText = q<HTMLElement>('[data-auth-error-text]');
  const submit = q<HTMLButtonElement>('[data-auth-form] button[type="submit"]');

  const showError = (message: string): void => {
    if (!errorBox || !errorText) return;
    errorBox.hidden = false;
    errorText.textContent = message;
  };

  usernameInput?.focus();

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!usernameInput || !passwordInput || !submit) return;

    const username = usernameInput.value.trim();
    const password = passwordInput.value ?? '';

    if (!username) {
      showError('请输入账号');
      usernameInput.focus();
      return;
    }
    if (password.length < 8) {
      showError('密码至少 8 位');
      passwordInput.focus();
      return;
    }
    if (isSetup && confirmInput && confirmInput.value !== password) {
      showError('两次输入的密码不一致');
      confirmInput.focus();
      return;
    }

    if (errorBox) errorBox.hidden = true;
    submit.disabled = true;
    submit.textContent = isSetup ? '创建中…' : '登录中…';

    const action = isSetup ? api.setup(username, password) : api.login(username, password);
    action
      .then(async () => {
        const session = await api.session();
        state.session = session;
        await renderApp(session);
      })
      .catch((error: unknown) => {
        submit.disabled = false;
        submit.textContent = isSetup ? '创建并进入' : '登录';
        showError(messageOf(error));
        passwordInput.select();
      });
  });
}

function renderFatal(error: unknown): void {
  root.innerHTML = `
    <main class="auth">
      <div class="auth-card">
        <div class="auth-brand"><span class="brand-mark">${icon.warning}</span><span class="brand-word">片刻</span></div>
        <h1 class="auth-title">应用暂时不可用</h1>
        <p class="auth-sub">${escapeHtml(messageOf(error))}</p>
        <button class="btn btn-primary btn-block" data-action="reload">重新加载</button>
      </div>
    </main>`;
  q<HTMLElement>('[data-action="reload"]')?.addEventListener('click', () => location.reload());
}

/* ---------------------------------- 应用壳 --------------------------------- */

async function renderApp(session: SessionInfo): Promise<void> {
  const themeMode = currentMode();
  root.innerHTML = `
    <div class="app-shell">
      <div class="sidebar-scrim" data-action="close-sidebar"></div>
      <aside class="sidebar" aria-label="便笺列表">
        <div class="sidebar-head">
          <button class="icon-btn" data-action="new" aria-label="新建便笺" title="新建便笺 (Alt+N)">${icon.plus}</button>
        </div>
        <h1 class="sidebar-title"><span class="brand-mark brand-mark--sm">${icon.note}</span><span data-site-name>片刻</span></h1>
        <div class="search">
          ${icon.search}
          <input type="search" placeholder="搜索便笺" aria-label="搜索便笺" autocomplete="off" />
        </div>
        <div class="board-tabs" role="tablist">
          <button class="tab is-active" data-view="all" role="tab" aria-selected="true">全部</button>
          <button class="tab" data-view="archived" role="tab" aria-selected="false">归档</button>
        </div>
        <div class="note-list" role="list" aria-live="polite"></div>
        <footer class="sidebar-foot">
          <span class="note-count">0 条便笺</span>
          <span class="spacer"></span>
          <button class="icon-btn" data-action="theme" aria-label="${modeActionLabel(themeMode)}" title="${modeActionLabel(themeMode)}"></button>
          <button class="icon-btn" data-action="account" aria-label="账号与设置" title="账号与设置">${icon.user}</button>
        </footer>
      </aside>

      <div class="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label="拖动调整便笺列表宽度（双击恢复默认）" title="拖动调整比例，双击恢复"></div>

      ${noteWorkspaceHtml()}
    </div>`;

  editorEl = q<HTMLElement>('.note-editor');
  updateThemeButton();
  bindShell();
  bindEditorEvents();
  showEmptyWorkspace();
  try {
    state.settings = await extraApi.getSettings();
  } catch {
    /* 设置加载失败不影响便笺使用 */
  }
  applySettings();
  await refreshNotes({ silent: false });
  startSync();
  applyRouteFromHash();
}

/** 支持 #settings / #shares 直达，方便收藏与截图 */
function applyRouteFromHash(): void {
  if (location.hash === '#settings') openSettingsPage();
  else if (location.hash === '#shares') openSharesPage();
}

function bindShell(): void {
  const shell = q<HTMLElement>('.app-shell');
  shell?.addEventListener('click', onShellClick);

  const search = q<HTMLInputElement>('.search input');
  search?.addEventListener('input', () => {
    state.query = search.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => void refreshNotes({ silent: true }), 220);
  });

  setupResizer();
  q<HTMLElement>('.note-list')?.addEventListener('contextmenu', onNoteContextMenu);

  document.addEventListener('selectionchange', updateFormatState);
  document.addEventListener('keydown', onGlobalKeydown);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.dirty) void saveNow();
  });
  window.addEventListener('beforeunload', (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });
}

/** 便笺编辑区（应用页与「设置/分享」页切换时复用同一段结构） */
function noteWorkspaceHtml(): string {
  return `<main class="workspace" data-color="${defaultNoteColor()}" data-empty="true" aria-label="便笺编辑区">
      <div class="note-paper">
        <header class="note-head">
          <button class="icon-btn mobile-menu-btn" data-action="open-sidebar" aria-label="打开便笺列表">${icon.menu}</button>
          <button class="icon-btn" data-action="new" aria-label="新建便笺" title="新建便笺 (Alt+N)">${icon.plus}</button>
          <span class="save-state" data-save-state>已保存</span>
          <button class="icon-btn" data-action="more" aria-label="更多操作" title="更多操作">${icon.more}</button>
        </header>

        <div class="note-scroll" hidden>
          <div class="note-scroll-inner">
            <div class="note-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="便笺内容" data-placeholder="记笔记…" spellcheck="false"></div>
          </div>
        </div>

        <div class="empty-workspace">
          <div>
            <svg class="empty-illustration" viewBox="0 0 132 96" fill="none" aria-hidden="true">
              <rect x="16" y="12" width="66" height="62" rx="9" fill="currentColor" opacity=".07" />
              <rect x="29" y="20" width="66" height="62" rx="9" fill="currentColor" opacity=".12" />
              <rect x="42" y="28" width="66" height="62" rx="9" fill="currentColor" opacity=".2" />
              <path d="M56 48h34M56 60h24M56 72h28" stroke="currentColor" stroke-width="3" stroke-linecap="round" opacity=".38" />
            </svg>
            <h2>还没有打开便笺</h2>
            <p>在左侧选择一篇，或者新建一篇开始记录。</p>
            <button class="btn btn-ghost" data-action="new">新建便笺</button>
          </div>
        </div>

        <footer class="note-bar" hidden>
          <button class="fmt-btn glyph-b" data-cmd="bold" aria-label="粗体" title="粗体">B</button>
          <button class="fmt-btn glyph-i" data-cmd="italic" aria-label="斜体" title="斜体">I</button>
          <button class="fmt-btn glyph-u" data-cmd="underline" aria-label="下划线" title="下划线">U</button>
          <button class="fmt-btn glyph-s" data-cmd="strikeThrough" aria-label="删除线" title="删除线">S</button>
          <span class="fmt-sep"></span>
          <button class="fmt-btn" data-cmd="insertUnorderedList" aria-label="项目符号列表" title="列表">${icon.list}</button>
          <span class="fmt-sep"></span>
          <button class="fmt-btn" data-cmd="justifyLeft" aria-label="左对齐" title="左对齐">${icon.alignLeft}</button>
          <button class="fmt-btn" data-cmd="justifyCenter" aria-label="居中对齐" title="居中">${icon.alignCenter}</button>
          <button class="fmt-btn" data-cmd="justifyRight" aria-label="右对齐" title="右对齐">${icon.alignRight}</button>
          <span class="fmt-sep"></span>
          <button class="fmt-btn" data-emoji aria-label="插入表情" title="表情">${icon.smile}</button>
          <button class="fmt-btn" data-table aria-label="表格" title="表格">${icon.table}</button>
          <button class="fmt-btn" data-pick="image" aria-label="插入图片" title="插入图片">${icon.image}</button>
          <button class="fmt-btn" data-pick="video" aria-label="插入视频" title="插入视频">${icon.video}</button>
          <button class="fmt-btn" data-pick="file" aria-label="插入文件" title="插入文件">${icon.file}</button>
          <span class="spacer"></span>
          <span class="upload-pill" data-upload hidden></span>
          <span class="bar-meta" data-char-count>0 字</span>
        </footer>
        <input type="file" data-file-input hidden />
      </div>
    </main>`;
}

/** 编辑器事件（重新渲染便笺区后需要重新绑定） */
function bindEditorEvents(): void {
  if (!editorEl) return;
  editorEl.addEventListener('input', () => {
    syncEditorState();
    scheduleSave();
  });
  editorEl.addEventListener('paste', onEditorPaste);
  editorEl.addEventListener('dragover', (event) => event.preventDefault());
  editorEl.addEventListener('drop', onEditorDrop);
  editorEl.addEventListener('keyup', updateFormatState);
  editorEl.addEventListener('mouseup', updateFormatState);
  // 编辑态里浏览器会吞掉链接点击，这里自己接管（附件卡片 → 下载，外链 → 新标签）
  editorEl.addEventListener('click', onEditorLinkClick);
  // 表格：拖边框调列宽 / 行高
  editorEl.addEventListener('pointerdown', onTablePointerDown, true);
  editorEl.addEventListener('pointermove', onTablePointerMove);
  editorEl.addEventListener('pointerup', onTablePointerUp);
  editorEl.addEventListener('pointercancel', onTablePointerUp);

  const fileInput = q<HTMLInputElement>('[data-file-input]');
  fileInput?.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) void uploadFiles(Array.from(fileInput.files));
  });
}

/** 触发浏览器下载（同源 + download 属性，文件名由服务端 Content-Disposition 决定） */
function downloadFromUrl(href: string): void {
  const link = document.createElement('a');
  link.href = href;
  link.download = '';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function onEditorLinkClick(event: MouseEvent): void {
  const anchor = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[href]');
  if (!anchor) return;

  const href = anchor.getAttribute('href') ?? '';
  if (!href) return;

  // 编辑区里的普通点击一律不让浏览器处理（否则只会移动光标）
  event.preventDefault();

  if (href.startsWith('/api/attachments/')) {
    downloadFromUrl(href);
    const name = (anchor.textContent ?? '').split(' · ')[0]?.trim();
    toast(name ? `开始下载：${name}` : '开始下载…');
    return;
  }
  window.open(href, '_blank', 'noopener');
}

/* --------------------------------- 侧栏交互 -------------------------------- */

function onShellClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  if (!target) return;

  const actionEl = target.closest<HTMLElement>('[data-action]');
  const viewEl = target.closest<HTMLElement>('[data-view]');
  const itemEl = target.closest<HTMLElement>('.note-item[data-id]');
  const cmdEl = target.closest<HTMLElement>('[data-cmd]');
  const pickEl = target.closest<HTMLElement>('[data-pick]');
  const emojiEl = target.closest<HTMLElement>('[data-emoji]');
  const tableEl = target.closest<HTMLElement>('[data-table]');

  if (cmdEl?.dataset.cmd) {
    handleFormatCommand(cmdEl.dataset.cmd);
    return;
  }
  if (pickEl?.dataset.pick) {
    pickFiles(pickEl.dataset.pick as 'image' | 'video' | 'file');
    return;
  }
  if (emojiEl) {
    openEmojiPicker(emojiEl);
    return;
  }
  if (tableEl) {
    openTableMenu(tableEl);
    return;
  }
  if (viewEl?.dataset.view) {
    switchView(viewEl.dataset.view === 'archived' ? 'archived' : 'all');
    return;
  }
  if (itemEl?.dataset.id) {
    void openNote(itemEl.dataset.id);
    return;
  }
  if (!actionEl?.dataset.action) return;

  switch (actionEl.dataset.action) {
    case 'new':
      void createNote();
      break;
    case 'more':
      openNoteMenu(actionEl);
      break;
    case 'account':
      openAccountMenu(actionEl);
      break;
    case 'theme':
      cycleMode();
      updateThemeButton();
      break;
    case 'open-sidebar':
      q<HTMLElement>('.app-shell')?.classList.add('sidebar-open');
      break;
    case 'close-sidebar':
      q<HTMLElement>('.app-shell')?.classList.remove('sidebar-open');
      break;
    case 'save':
      if (state.dirty) void saveNow();
      break;
    default:
      break;
  }
}

function switchView(view: View): void {
  if (state.view === view) return;
  setViewUi(view);
  void refreshNotes({ silent: false });
}

function setViewUi(view: View): void {
  state.view = view;
  root.querySelectorAll<HTMLElement>('[data-view]').forEach((el) => {
    const active = el.dataset.view === view;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-selected', String(active));
  });
}

/* --------------------------------- 列表渲染 -------------------------------- */

async function refreshNotes({ silent }: { silent: boolean }): Promise<void> {
  state.listLoading = true;
  if (!silent) renderNoteList();
  try {
    state.notes = await api.listNotes(state.query, state.view === 'archived');
  } catch (error) {
    state.listLoading = false;
    handleError(error);
    return;
  }
  state.listLoading = false;
  renderNoteList();

  if (!state.activeId && state.notes.length > 0) {
    const first = state.notes[0];
    if (first) await openNote(first.id);
  }
}

function renderNoteList(): void {
  const list = q<HTMLElement>('.note-list');
  const count = q<HTMLElement>('.note-count');
  if (count) count.textContent = `${state.notes.length} 条便笺`;
  if (!list) return;

  if (state.listLoading && state.notes.length === 0) {
    list.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
    return;
  }

  if (state.notes.length === 0) {
    const hint = state.query
      ? '没有匹配的便笺'
      : state.view === 'archived'
        ? '归档是空的'
        : '还没有便笺';
    list.innerHTML = `<div class="list-empty"><p>${hint}</p>${
      state.query || state.view === 'archived'
        ? ''
        : '<button class="btn btn-ghost" data-action="new">新建第一篇</button>'
    }</div>`;
    return;
  }

  list.innerHTML = state.notes.map(renderNoteItem).join('');
}

function renderNoteItem(note: NoteSummary): string {
  const title = note.title.trim() || '无标题便笺';
  const excerpt = note.excerpt.trim();
  const active = note.id === state.activeId;
  const custom = isHexColor(note.color);
  const colorAttrs = custom
    ? colorStyleAttribute(note.color).replace(' style="', ' style="')
    : ` data-color="${note.color}"`;
  return `<button class="note-item${active ? ' is-active' : ''}" data-id="${note.id}"${colorAttrs} role="listitem" aria-current="${active}">
    <span class="note-item-title">${note.pinned ? icon.pin : ''}<span>${highlightText(title, state.query)}</span></span>
    ${excerpt ? `<span class="note-item-excerpt">${highlightText(excerpt, state.query)}</span>` : ''}
    <span class="note-item-meta">${formatTime(note.updatedAt)}</span>
  </button>`;
}

function updateListItem(note: Note): void {
  const index = state.notes.findIndex((item) => item.id === note.id);
  if (index === -1) {
    state.notes.unshift({
      id: note.id,
      title: note.title,
      excerpt: '',
      tags: note.tags,
      color: note.color,
      titleMode: note.titleMode,
      pinned: note.pinned,
      archived: note.archived,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    });
    renderNoteList();
    return;
  }
  const previous = state.notes[index];
  if (!previous) return;
  state.notes[index] = {
    ...previous,
    title: note.title,
    excerpt: '',
    color: note.color,
    titleMode: note.titleMode,
    pinned: note.pinned,
    archived: note.archived,
    updatedAt: note.updatedAt,
  };
  renderNoteList();
}

/* --------------------------------- 便笺操作 -------------------------------- */

async function createNote(): Promise<void> {
  try {
    ensureNotePage();
    if (state.view !== 'all') setViewUi('all');
    const note = await api.createNote(defaultNoteColor());
    state.notes.unshift({
      id: note.id,
      title: '',
      excerpt: '',
      tags: [],
      color: note.color,
      titleMode: note.titleMode,
      pinned: note.pinned,
      archived: note.archived,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    });
    renderNoteList();
    await openNote(note.id);
    editorEl?.focus();
  } catch (error) {
    handleError(error);
  }
}

async function openNote(id: string): Promise<void> {
  try {
    const note = await api.getNote(id);
    ensureNotePage();
    state.note = note;
    state.activeId = id;
    state.saveState = 'saved';
    state.lastSavedAt = note.updatedAt;
    renderWorkspace(note);
    renderNoteList();
    q<HTMLElement>('.app-shell')?.classList.remove('sidebar-open');
  } catch (error) {
    handleError(error);
  }
}

function renderWorkspace(note: Note): void {
  const workspace = q<HTMLElement>('.workspace');
  if (workspace) {
    paintNoteColor(workspace, note.color);
    workspace.dataset.empty = 'false';
  }
  const scroll = q<HTMLElement>('.note-scroll');
  const empty = q<HTMLElement>('.empty-workspace');
  const bar = q<HTMLElement>('.note-bar');
  if (scroll) scroll.hidden = false;
  if (empty) empty.hidden = true;
  if (bar) bar.hidden = false;

  if (editorEl) {
    editorEl.innerHTML = sanitizeHtml(note.content);
    syncEditorState();
  }
  updateSaveLabel();
}

function showEmptyWorkspace(): void {
  state.note = null;
  state.activeId = null;
  const workspace = q<HTMLElement>('.workspace');
  if (workspace) {
    paintNoteColor(workspace, defaultNoteColor());
    workspace.dataset.empty = 'true';
  }
  const scroll = q<HTMLElement>('.note-scroll');
  const empty = q<HTMLElement>('.empty-workspace');
  const bar = q<HTMLElement>('.note-bar');
  if (scroll) scroll.hidden = true;
  if (empty) empty.hidden = false;
  if (bar) bar.hidden = true;
  updateSaveLabel();
}

async function togglePin(): Promise<void> {
  if (!state.note) return;
  try {
    const updated = await api.updateNote(state.note.id, { pinned: !state.note.pinned });
    state.note = updated;
    await refreshNotes({ silent: true });
    toast(updated.pinned ? '已置顶' : '已取消置顶');
  } catch (error) {
    handleError(error);
  }
}

async function applyColor(color: string): Promise<void> {
  if (!state.note) return;
  try {
    const updated = await api.updateNote(state.note.id, { color });
    state.note = updated;
    const workspace = q<HTMLElement>('.workspace');
    if (workspace) paintNoteColor(workspace, color);
    renderNoteList();
  } catch (error) {
    handleError(error);
  }
}

async function toggleArchive(): Promise<void> {
  if (!state.note) return;
  const note = state.note;
  try {
    const updated = await api.updateNote(note.id, { archived: !note.archived });
    toast(updated.archived ? '已移到归档' : '已移出归档');
    state.activeId = null;
    state.note = null;
    showEmptyWorkspace();
    await refreshNotes({ silent: false });
  } catch (error) {
    handleError(error);
  }
}

function confirmDelete(): void {
  const note = state.note;
  if (!note) return;
  const title = note.title.trim() || '无标题便笺';
  openModal(
    `<h2>删除这篇便笺？</h2>
     <p>「${escapeHtml(title)}」以及其中的图片、视频、附件都会被永久删除，无法恢复。</p>
     <div class="modal-actions">
       <button class="btn btn-ghost" data-close>取消</button>
       <button class="btn btn-danger" data-confirm>删除便笺</button>
     </div>`,
    (modal, close) => {
      modal.querySelector<HTMLElement>('[data-confirm]')?.addEventListener('click', () => {
        close();
        void (async () => {
          try {
            await api.deleteNote(note.id);
            state.activeId = null;
            state.note = null;
            showEmptyWorkspace();
            await refreshNotes({ silent: false });
            toast('便笺已删除');
          } catch (error) {
            handleError(error);
          }
        })();
      });
    },
  );
}

/* --------------------------------- 保存逻辑 -------------------------------- */

function scheduleSave(): void {
  state.dirty = true;
  state.saveState = 'dirty';
  updateSaveLabel();
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveNow(), saveDelayMs());
}

/** 保存防抖间隔来自设置（默认 700ms） */
function saveDelayMs(): number {
  return Math.min(Math.max(state.settings?.autosaveDelayMs ?? 700, 200), 5000);
}

async function saveNow(): Promise<void> {
  if (!state.note || !editorEl || !state.dirty) return;
  window.clearTimeout(saveTimer);

  const noteId = state.note.id;
  const html = isEmptyContent(editorEl.innerHTML) ? '' : sanitizeHtml(editorEl.innerHTML);
  state.dirty = false;

  try {
    const updated = await api.updateNote(noteId, { content: html });
    if (state.note && state.note.id === updated.id) state.note = updated;
    state.saveState = 'saved';
    state.lastSavedAt = Date.now();
    updateSaveLabel();
    updateListItem(updated);
    updateCharCount();
  } catch (error) {
    state.dirty = true;
    state.saveState = 'error';
    updateSaveLabel();
    toast(messageOf(error), 'error');
  }
}

function updateSaveLabel(): void {
  const el = q<HTMLElement>('[data-save-state]');
  if (!el) return;
  el.classList.toggle('is-error', state.saveState === 'error');
  el.dataset.action = state.saveState === 'error' ? 'save' : '';
  if (state.saveState === 'saving') el.textContent = '保存中…';
  else if (state.saveState === 'error') el.textContent = '保存失败，点击重试';
  else if (state.saveState === 'dirty') el.textContent = '未保存';
  else el.textContent = state.lastSavedAt ? `已保存 ${formatClock(state.lastSavedAt)}` : '已保存';
}

/* --------------------------------- 编辑器 --------------------------------- */

function syncEditorState(): void {
  if (!editorEl) return;
  const empty = isEmptyContent(editorEl.innerHTML);
  editorEl.dataset.empty = String(empty);
  updateCharCount();
}

function updateCharCount(): void {
  const el = q<HTMLElement>('[data-char-count]');
  if (!el) return;
  const text = editorEl ? (editorEl.textContent ?? '').replace(/\s+/g, '') : '';
  const media = editorEl ? editorEl.querySelectorAll('img, video, audio').length : 0;
  el.textContent = media > 0 ? `${text.length} 字 · ${media} 个附件` : `${text.length} 字`;
}

function handleFormatCommand(command: string): void {
  if (!editorEl) return;
  editorEl.focus();
  execFormat(command);
  syncEditorState();
  updateFormatState();
  scheduleSave();
}

function updateFormatState(): void {
  if (!editorEl) return;
  document.querySelectorAll<HTMLElement>('[data-cmd]').forEach((button) => {
    const command = button.dataset.cmd;
    if (!command) return;
    const active = isFormatActive(command);
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function onEditorPaste(event: ClipboardEvent): void {
  const data = event.clipboardData;
  if (!data) return;

  const files = Array.from(data.files ?? []);
  if (files.length > 0) {
    event.preventDefault();
    void uploadFiles(files);
    return;
  }

  const html = data.getData('text/html');
  if (html) {
    event.preventDefault();
    const clean = sanitizeHtml(html);
    document.execCommand('insertHTML', false, clean);
    syncEditorState();
    scheduleSave();
    return;
  }

  const text = data.getData('text/plain');
  if (text) {
    event.preventDefault();
    const tableHtml = markdownTableToHtml(text);
    if (tableHtml) {
      insertBlock(tableHtml);
      focusFirstTableCell();
      toast('已识别为 Markdown 表格并转换');
    } else {
      document.execCommand('insertText', false, text);
    }
    syncEditorState();
    scheduleSave();
  }
}

function onEditorDrop(event: DragEvent): void {
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length === 0) return;
  event.preventDefault();

  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const range = doc.caretRangeFromPoint?.(event.clientX, event.clientY);
  if (range) {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  void uploadFiles(files);
}

/* --------------------------------- 附件上传 -------------------------------- */

function pickFiles(kind: 'image' | 'video' | 'file'): void {
  const input = q<HTMLInputElement>('[data-file-input]');
  if (!input) return;
  input.value = '';
  input.accept =
    kind === 'image'
      ? 'image/png,image/jpeg,image/webp,image/gif,image/avif'
      : kind === 'video'
        ? 'video/mp4,video/webm,video/quicktime'
        : '';
  input.click();
}

async function uploadFiles(files: File[]): Promise<void> {
  const note = state.note;
  if (!note) {
    toast('请先打开一篇便笺', 'error');
    return;
  }
  const limit = state.session?.maxUploadBytes ?? 2 * 1024 * 1024;

  for (const file of files) {
    if (file.size > limit) {
      toast(`「${file.name}」超过 ${formatBytes(limit)} 上限`, 'error');
      continue;
    }
    state.uploading += 1;
    updateUploadPill(0);
    try {
      const prepared = await compressImage(file);
      const attachment: Attachment = await api.uploadAttachment(prepared, note.id, (ratio) =>
        updateUploadPill(ratio),
      );
      editorEl?.focus();
      insertBlock(buildEmbedHtml(attachment));
      syncEditorState();
      scheduleSave();
    } catch (error) {
      handleError(error);
    } finally {
      state.uploading = Math.max(0, state.uploading - 1);
      updateUploadPill(0);
    }
  }
}

function updateUploadPill(ratio: number): void {
  const pill = q<HTMLElement>('[data-upload]');
  if (!pill) return;
  if (state.uploading === 0) {
    pill.hidden = true;
    pill.textContent = '';
    return;
  }
  const percent = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
  pill.hidden = false;
  pill.textContent = `上传中 ${percent}%`;
}

/* ---------------------------------- 弹层 ---------------------------------- */

function closePopover(): void {
  if (!activePopover) return;
  activePopover.remove();
  activePopover = null;
  document.removeEventListener('pointerdown', onDocumentPointerDown, true);
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!activePopover) return;
  if (activePopover.contains(event.target as Node)) return;
  closePopover();
}

function openPopover(anchor: HTMLElement, inner: string, onMount?: (el: HTMLElement) => void): void {
  closePopover();
  const popover = document.createElement('div');
  popover.className = 'popover';
  popover.setAttribute('role', 'menu');
  popover.innerHTML = inner;
  document.body.appendChild(popover);

  const rect = anchor.getBoundingClientRect();
  const place = (): void => {
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width));
    const top = Math.min(window.innerHeight - height - 16, Math.max(8, rect.bottom + 6));
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  };

  place();
  activePopover = popover;
  onMount?.(popover);
  // 内容（表情网格等）填进去后高度会变，再量一次，避免超出视口
  requestAnimationFrame(() => {
    if (activePopover === popover) place();
  });
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
}

/** 在鼠标位置弹出（右键菜单用），会做边界翻转 */
function openPopoverAt(x: number, y: number, inner: string, onMount?: (el: HTMLElement) => void): void {
  closePopover();
  const popover = document.createElement('div');
  popover.className = 'popover';
  popover.setAttribute('role', 'menu');
  popover.innerHTML = inner;
  document.body.appendChild(popover);

  const place = (): void => {
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - width - 8));
    const top = y + height > window.innerHeight - 8 ? Math.max(8, y - height) : y;
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  };

  place();
  activePopover = popover;
  onMount?.(popover);
  requestAnimationFrame(() => {
    if (activePopover === popover) place();
  });
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
}

function openNoteMenu(anchor: HTMLElement): void {
  const note = state.note;
  if (!note) {
    toast('先打开或新建一篇便笺');
    return;
  }
  openPopover(
    anchor,
    `<button class="menu-item" data-menu="pin">${icon.pin}${note.pinned ? '取消置顶' : '置顶便笺'}</button>
     <div class="menu-sep"></div>
     ${colorPickerHtml(note.color)}
     <div class="menu-sep"></div>
     <button class="menu-item" data-menu="share">${icon.file}分享这篇便笺</button>
     <button class="menu-item" data-menu="history">${icon.archive}版本历史</button>
     <button class="menu-item" data-menu="export-markdown">${icon.download}导出 Markdown</button>
     <div class="menu-sep"></div>
     <button class="menu-item" data-menu="archive">${icon.archive}${note.archived ? '移出归档' : '归档便笺'}</button>
     <button class="menu-item danger" data-menu="delete">${icon.trash}删除便笺</button>`,
    (popover) => {
      bindColorPicker(popover, (color) => void applyColor(color));

      popover.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        const action = target.closest<HTMLElement>('[data-menu]')?.dataset.menu;
        if (!action) return;
        closePopover();
        if (action === 'pin') void togglePin();
        else if (action === 'archive') void toggleArchive();
        else if (action === 'delete') confirmDelete();
        else if (action === 'history') void openVersionDialog();
        else if (action === 'share') void openShareDialog();
        else if (action === 'export-markdown') void exportNoteMarkdown(note.id);
      });
    },
  );
}

function openAccountMenu(anchor: HTMLElement): void {
  const username = state.session?.username ?? '已登录';
  const storage = state.session?.mediaStorage === 'r2' ? 'R2' : 'D1（≤2MB）';
  openPopover(
    anchor,
    `<div class="menu-account">已登录：<b>${escapeHtml(username)}</b></div>
     <div class="menu-label">附件存储：${storage}</div>
     <div class="menu-sep"></div>
     <button class="menu-item" data-menu="settings">${icon.settings}设置</button>
     <button class="menu-item" data-menu="shares">${icon.file}分享链接</button>
     <button class="menu-item" data-menu="password">${icon.user}修改密码</button>
     <button class="menu-item" data-menu="export">${icon.download}导出全部便笺</button>
     <div class="menu-sep"></div>
     <button class="menu-item danger" data-menu="logout">${icon.logout}退出登录</button>`,
    (popover) => {
      popover.addEventListener('click', (event) => {
        const action = (event.target as HTMLElement).closest<HTMLElement>('[data-menu]')?.dataset.menu;
        if (!action) return;
        closePopover();
        if (action === 'settings') openSettingsPage();
        else if (action === 'shares') openSharesPage();
        else if (action === 'password') openPasswordDialog();
        else if (action === 'export') window.location.assign(api.exportUrl());
        else if (action === 'logout') void logout();
      });
    },
  );
}

function openModal(inner: string, onMount: (modal: HTMLElement, close: () => void) => void): void {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${inner}</div>`;
  document.body.appendChild(backdrop);

  const modal = backdrop.querySelector<HTMLElement>('.modal');
  if (!modal) return;

  const close = (): void => {
    backdrop.remove();
    document.removeEventListener('keydown', onKeydown);
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') close();
  };

  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop || (event.target as HTMLElement).closest('[data-close]')) close();
  });
  document.addEventListener('keydown', onKeydown);
  onMount(modal, close);
  modal.querySelector<HTMLInputElement>('input')?.focus();
}

function openPasswordDialog(): void {
  openModal(
    `<h2>修改密码</h2>
     <p>修改后其它设备上的登录状态仍会保留，直到 30 天过期。</p>
     <div class="field">
       <label for="pwd-current">当前密码</label>
       <input class="input" id="pwd-current" type="password" autocomplete="current-password" />
     </div>
     <div class="field">
       <label for="pwd-next">新密码</label>
       <input class="input" id="pwd-next" type="password" autocomplete="new-password" />
     </div>
     <p class="form-error" data-modal-error hidden>${icon.warning}<span></span></p>
     <div class="modal-actions">
       <button class="btn btn-ghost" data-close>取消</button>
       <button class="btn btn-primary" data-save>保存</button>
     </div>`,
    (modal, close) => {
      const current = modal.querySelector<HTMLInputElement>('#pwd-current');
      const next = modal.querySelector<HTMLInputElement>('#pwd-next');
      const errorBox = modal.querySelector<HTMLElement>('[data-modal-error]');
      const errorText = errorBox?.querySelector('span');
      const saveButton = modal.querySelector<HTMLButtonElement>('[data-save]');

      const showError = (message: string): void => {
        if (!errorBox || !errorText) return;
        errorBox.hidden = false;
        errorText.textContent = message;
      };

      const submit = (): void => {
        const currentPassword = current?.value ?? '';
        const password = next?.value ?? '';
        if (password.length < 8) {
          showError('新密码至少 8 位');
          return;
        }
        if (saveButton) saveButton.disabled = true;
        api
          .changePassword(currentPassword, password)
          .then(() => {
            close();
            toast('密码已更新');
          })
          .catch((error: unknown) => {
            if (saveButton) saveButton.disabled = false;
            showError(messageOf(error));
          });
      };

      saveButton?.addEventListener('click', submit);
      modal.querySelectorAll('input').forEach((input) => {
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') submit();
        });
      });
    },
  );
}

async function logout(): Promise<void> {
  try {
    await api.logout();
  } catch {
    /* 忽略：本地状态照样清掉 */
  }
  state.session = null;
  state.notes = [];
  state.note = null;
  state.activeId = null;
  renderAuth('login');
}

/* -------------------------------- 侧栏拖拽 -------------------------------- */

const SIDEBAR_WIDTH_KEY = 'ui-sidebar-width';
const SIDEBAR_DEFAULT = 296;
const SIDEBAR_MIN = 240;

function applySidebarWidth(width: number): void {
  document.documentElement.style.setProperty('--sidebar-width', `${width}px`);
}

function initSidebarWidth(): void {
  const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
  if (Number.isFinite(saved) && saved >= SIDEBAR_MIN && saved <= 640) applySidebarWidth(saved);
}

function setupResizer(): void {
  const resizer = q<HTMLElement>('.sidebar-resizer');
  const sidebar = q<HTMLElement>('.sidebar');
  if (!resizer || !sidebar) return;

  let dragging = false;
  let startX = 0;
  let startWidth = 0;

  const onMove = (event: PointerEvent): void => {
    if (!dragging) return;
    const max = Math.min(640, window.innerWidth - 360);
    const next = Math.min(
      Math.max(startWidth + (event.clientX - startX), SIDEBAR_MIN),
      Math.max(SIDEBAR_MIN, max),
    );
    applySidebarWidth(next);
  };

  const stop = (): void => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('is-dragging');
    document.body.classList.remove('is-resizing');
    const width = Math.round(sidebar.getBoundingClientRect().width);
    if (width >= SIDEBAR_MIN) localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
  };

  resizer.addEventListener('pointerdown', (event) => {
    dragging = true;
    startX = event.clientX;
    startWidth = sidebar.getBoundingClientRect().width;
    resizer.classList.add('is-dragging');
    document.body.classList.add('is-resizing');
    try {
      resizer.setPointerCapture(event.pointerId);
    } catch {
      /* 某些环境不支持指针捕获，不影响拖拽 */
    }
    event.preventDefault();
  });
  resizer.addEventListener('pointermove', onMove);
  resizer.addEventListener('pointerup', stop);
  resizer.addEventListener('pointercancel', stop);
  resizer.addEventListener('dblclick', () => {
    applySidebarWidth(SIDEBAR_DEFAULT);
    localStorage.removeItem(SIDEBAR_WIDTH_KEY);
  });
}

/* ------------------------------ 列表右键菜单 ------------------------------ */

function onNoteContextMenu(event: MouseEvent): void {
  const item = (event.target as HTMLElement | null)?.closest<HTMLElement>('.note-item[data-id]');
  const noteId = item?.dataset.id;
  if (!noteId) return;
  event.preventDefault();
  openNoteContextMenu(event.clientX, event.clientY, noteId);
}

function openNoteContextMenu(x: number, y: number, noteId: string): void {
  const summary = state.notes.find((item) => item.id === noteId);
  if (!summary) return;

  const note = state.note?.id === noteId ? state.note : null;
  const pinned = note?.pinned ?? summary.pinned;
  const archived = note?.archived ?? summary.archived;
  const color = note?.color ?? summary.color;

  openPopoverAt(
    x,
    y,
    `<button class="menu-item" data-menu="open">${icon.note}打开便笺</button>
     <button class="menu-item" data-menu="rename">${icon.pencil}重命名标题</button>
     <button class="menu-item" data-menu="pin">${icon.pin}${pinned ? '取消置顶' : '置顶便笺'}</button>
     <div class="menu-sep"></div>
     ${colorPickerHtml(color)}
     <div class="menu-sep"></div>
     <button class="menu-item" data-menu="share">${icon.file}分享这篇便笺</button>
     <button class="menu-item" data-menu="history">${icon.archive}版本历史</button>
     <div class="menu-sep"></div>
     <button class="menu-item" data-menu="copy-text">${icon.copy}复制正文</button>
     <button class="menu-item" data-menu="copy-title">${icon.copy}复制标题</button>
     <button class="menu-item" data-menu="export-note">${icon.download}导出这篇（JSON）</button>
     <button class="menu-item" data-menu="export-markdown">${icon.download}导出 Markdown</button>
     <div class="menu-sep"></div>
     <button class="menu-item" data-menu="archive">${icon.archive}${archived ? '移出归档' : '归档便笺'}</button>
     <button class="menu-item danger" data-menu="delete">${icon.trash}删除便笺</button>`,
    (popover) => {
      bindColorPicker(popover, (nextColor) => void withNote(noteId, () => applyColor(nextColor)));

      popover.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        const action = target.closest<HTMLElement>('[data-menu]')?.dataset.menu;
        if (!action) return;
        closePopover();
        void runNoteMenuAction(action, noteId);
      });
    },
  );
}

async function runNoteMenuAction(action: string, noteId: string): Promise<void> {
  switch (action) {
    case 'open':
      await withNote(noteId, () => undefined);
      break;
    case 'rename':
      openRenameDialog(noteId);
      break;
    case 'pin':
      await withNote(noteId, () => togglePin());
      break;
    case 'share':
      await withNote(noteId, () => openShareDialog());
      break;
    case 'history':
      await withNote(noteId, () => openVersionDialog());
      break;
    case 'archive':
      await withNote(noteId, () => toggleArchive());
      break;
    case 'delete':
      await withNote(noteId, () => confirmDelete());
      break;
    case 'copy-text':
      await copyNoteText(noteId);
      break;
    case 'copy-title':
      await copyNoteTitle(noteId);
      break;
    case 'export-note':
      await exportSingleNote(noteId);
      break;
    case 'export-markdown':
      await exportNoteMarkdown(noteId);
      break;
    default:
      break;
  }
}

/** 右键操作统一入口：需要状态的操作先确保这篇便笺是当前打开的那篇 */
async function withNote(noteId: string, action: () => void | Promise<void>): Promise<void> {
  try {
    if (state.note?.id !== noteId) await openNote(noteId);
    await action();
  } catch (error) {
    handleError(error);
  }
}

function firstTextLine(text: string): string {
  return (
    (text || '')
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean)
      ?.slice(0, 120) ?? ''
  );
}

async function resolveNote(noteId: string): Promise<Note> {
  const note = state.note?.id === noteId ? state.note : await api.getNote(noteId);
  // 正在编辑的那篇：以编辑器里的实时内容为准，避免刚输入就导出/复制拿到旧内容
  if (state.note?.id === noteId && editorEl) {
    const content = isEmptyContent(editorEl.innerHTML) ? '' : sanitizeHtml(editorEl.innerHTML);
    const liveText = (editorEl as HTMLElement & { innerText?: string }).innerText ?? editorEl.textContent ?? '';
    const title = note.titleMode === 'custom' ? note.title : firstTextLine(liveText) || note.title;
    return { ...note, content, title };
  }
  return note;
}

async function copyToClipboard(text: string, successMessage: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(successMessage);
  } catch {
    toast('复制失败，请手动选择复制', 'error');
  }
}

async function copyNoteText(noteId: string): Promise<void> {
  try {
    const note = await resolveNote(noteId);
    const holder = document.createElement('div');
    holder.innerHTML = sanitizeHtml(note.content);
    const text = (holder.textContent ?? '').replace(/\u00a0/g, ' ').trim() || '（空便笺）';
    await copyToClipboard(text, '正文已复制');
  } catch (error) {
    handleError(error);
  }
}

async function copyNoteTitle(noteId: string): Promise<void> {
  try {
    const note = await resolveNote(noteId);
    await copyToClipboard(note.title.trim() || '无标题便笺', '标题已复制');
  } catch (error) {
    handleError(error);
  }
}

async function exportSingleNote(noteId: string): Promise<void> {
  try {
    const note = await resolveNote(noteId);
    const payload = JSON.stringify({ exportedAt: new Date().toISOString(), count: 1, notes: [note] }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${(note.title || 'note').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'note'}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    toast('已导出这篇便笺');
  } catch (error) {
    handleError(error);
  }
}

/** 重命名：写 title 并把 title_mode 切成 custom；留空回到「正文第一行」 */
function openRenameDialog(noteId: string): void {
  const summary = state.notes.find((item) => item.id === noteId);
  const initial = state.note?.id === noteId ? state.note.title : (summary?.title ?? '');

  openModal(
    `<h2>重命名便笺</h2>
     <p>标题会显示在左侧列表。留空则恢复成「正文第一行」。</p>
     <div class="field">
       <label for="rename-title">标题</label>
       <input class="input" id="rename-title" maxlength="300" value="${escapeHtml(initial)}" />
     </div>
     <p class="form-error" data-rename-error hidden>${icon.warning}<span></span></p>
     <div class="modal-actions">
       <button class="btn btn-ghost" data-close>取消</button>
       <button class="btn btn-primary" data-save>保存标题</button>
     </div>`,
    (modal, close) => {
      const input = modal.querySelector<HTMLInputElement>('#rename-title');
      const saveButton = modal.querySelector<HTMLButtonElement>('[data-save]');
      input?.select();

      const submit = (): void => {
        const title = input?.value.trim() ?? '';
        if (saveButton) saveButton.disabled = true;
        void (async () => {
          try {
            const updated = await api.updateNote(noteId, { title });
            if (state.note?.id === noteId) state.note = updated;
            if (state.notes.some((item) => item.id === noteId)) updateListItem(updated);
            else await refreshNotes({ silent: true });
            close();
            toast(title ? '标题已更新' : '已恢复自动标题');
          } catch (error) {
            handleError(error);
            if (saveButton) saveButton.disabled = false;
          }
        })();
      };

      saveButton?.addEventListener('click', submit);
      input?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') submit();
      });
    },
  );
}

/* --------------------------------- 表情包 --------------------------------- */

function openEmojiPicker(anchor: HTMLElement): void {
  const recent = loadRecentEmoji();
  const groups = recent.length > 0 ? [{ name: '最近', emojis: recent }, ...EMOJI_GROUPS] : EMOJI_GROUPS;

  const tabs = groups
    .map(
      (group, index) =>
        `<button class="emoji-tab${index === 0 ? ' is-active' : ''}" type="button" data-emoji-tab="${index}">${group.name}</button>`,
    )
    .join('');

  openPopover(
    anchor,
    `<div class="emoji-picker">
      <div class="emoji-tabs">${tabs}</div>
      <div class="emoji-grid" data-emoji-grid></div>
    </div>`,
    (popover) => {
      const grid = popover.querySelector<HTMLElement>('[data-emoji-grid]');

      const renderGrid = (index: number): void => {
        const group = groups[index];
        if (!grid || !group) return;
        grid.innerHTML = group.emojis
          .map(
            (emoji) =>
              `<button class="emoji-btn" type="button" data-emoji-value="${emoji}" aria-label="${emoji}">${emoji}</button>`,
          )
          .join('');
      };
      renderGrid(0);

      popover.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;

        const tab = target.closest<HTMLElement>('[data-emoji-tab]');
        if (tab?.dataset.emojiTab) {
          const index = Number(tab.dataset.emojiTab);
          popover.querySelectorAll<HTMLElement>('[data-emoji-tab]').forEach((element) => {
            element.classList.toggle('is-active', element === tab);
          });
          renderGrid(index);
          return;
        }

        const emoji = target.closest<HTMLElement>('[data-emoji-value]')?.dataset.emojiValue;
        if (emoji) insertEmoji(emoji);
      });
    },
  );
}

function insertEmoji(emoji: string): void {
  if (!editorEl) {
    toast('请先打开一篇便笺再插入表情');
    return;
  }
  editorEl.focus();
  document.execCommand('insertText', false, emoji);
  syncEditorState();
  scheduleSave();
  pushRecentEmoji(emoji);
}

/* --------------------------------- 页面切换 -------------------------------- */

const FALLBACK_SETTINGS: AppSettings = {
  siteName: '片刻',
  siteDescription: '',
  defaultNoteColor: 'gray',
  editorFontSize: 16,
  editorLineHeight: 1.85,
  editorFontFamily: 'sans',
  autosaveDelayMs: 700,
  syncIntervalSeconds: 30,
  historyIntervalMinutes: 10,
  historyRetention: 50,
  shareDefaultExpiryDays: 7,
  shareTokenLength: 6,
  sharePathPrefix: 's',
  sessionDays: 7,
  backgrounds: { login: 0, app: 0, overlay: 55 },
  webdav: {
    enabled: false,
    url: '',
    username: '',
    path: 'notes/',
    intervalHours: 24,
    retention: 14,
    passwordSet: false,
    lastRunAt: 0,
    lastCronAt: 0,
    lastStatus: '',
  },
};

function openSettingsPage(): void {
  const workspace = q<HTMLElement>('.workspace');
  if (!workspace) return;
  state.page = 'settings';
  if (location.hash !== '#settings') history.replaceState(null, '', '#settings');
  editorEl = null;
  renderSettingsPage(workspace, {
    settings: state.settings ?? FALLBACK_SETTINGS,
    onBack: backToNotes,
    onSaved: (settings) => {
      state.settings = settings;
      applySettings();
      startSync();
    },
    // 设置页里「应用到全部便笺」成功后：把内存里的颜色同步过来，回到便笺页就能看到新颜色
    onColorsApplied: (color) => {
      if (state.note) state.note = { ...state.note, color };
      state.notes = state.notes.map((note) => ({ ...note, color }));
    },
    onPassword: openPasswordDialog,
    onLogout: () => void logout(),
    onOpenShares: openSharesPage,
    toast,
  });
}

function openSharesPage(): void {
  const workspace = q<HTMLElement>('.workspace');
  if (!workspace) return;
  state.page = 'shares';
  if (location.hash !== '#shares') history.replaceState(null, '', '#shares');
  editorEl = null;
  void renderSharesPage(workspace, {
    notes: state.notes,
    defaultExpiryDays: state.settings?.shareDefaultExpiryDays ?? 7,
    pathPrefix: state.settings?.sharePathPrefix ?? 's',
    onBack: backToNotes,
    toast,
  });
}

function backToNotes(): void {
  ensureNotePage();
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  if (state.note) renderWorkspace(state.note);
  else showEmptyWorkspace();
  renderNoteList();
}

/** 从设置/分享页回到便笺视图（重建编辑区 DOM 与事件） */
function ensureNotePage(): void {
  if (state.page === 'note') return;
  const workspace = q<HTMLElement>('.workspace');
  if (!workspace) return;
  state.page = 'note';
  workspace.outerHTML = noteWorkspaceHtml();
  editorEl = q<HTMLElement>('.note-editor');
  bindEditorEvents();
  applyBackgrounds();
}

/* -------------------------------- 版本历史 -------------------------------- */

async function openVersionDialog(): Promise<void> {
  const note = state.note;
  if (!note) return;

  let versions: VersionMeta[] = [];
  try {
    versions = await extraApi.listVersions(note.id);
  } catch (error) {
    handleError(error);
    return;
  }

  openModal(
    `<h2>版本历史</h2>
     <p>每次保存正文时自动存档，按设置保留最近若干份；恢复前会先把当前内容存一份。</p>
     <div class="history-list" data-history></div>
     <div class="modal-actions">
       <button class="btn btn-ghost" data-snapshot>立即存档</button>
       <button class="btn btn-ghost" data-close>关闭</button>
     </div>`,
    (modal, close) => {
      const listEl = modal.querySelector<HTMLElement>('[data-history]');

      const render = (items: VersionMeta[]): void => {
        if (!listEl) return;
        if (items.length === 0) {
          listEl.innerHTML = '<p class="hint">还没有历史版本。点「立即存档」保存当前内容作为第一份。</p>';
          return;
        }
        listEl.innerHTML = items
          .map(
            (version) => `<div class="history-item" data-version="${version.id}">
              <time>${formatTime(version.createdAt)}${version.reason === 'manual' ? ' · 手动' : version.reason === 'before-restore' ? ' · 恢复前' : ' · 自动'}</time>
              <div class="history-preview">${escapeHtml(version.preview || '（空便笺）')}</div>
              <div class="history-actions">
                <button class="link-btn" data-restore="${version.id}">恢复此版本</button>
                <button class="link-btn danger" data-drop="${version.id}">删除</button>
              </div>
            </div>`,
          )
          .join('');
      };

      render(versions);

      listEl?.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        const restoreId = target.closest<HTMLElement>('[data-restore]')?.dataset.restore;
        const dropId = target.closest<HTMLElement>('[data-drop]')?.dataset.drop;

        if (restoreId) {
          const confirmed = window.confirm('恢复这个版本？当前内容会先自动存档一份。');
          if (!confirmed) return;
          void (async () => {
            try {
              const restored = await extraApi.restoreVersion(note.id, restoreId);
              state.note = restored;
              renderWorkspace(restored);
              if (editorEl) editorEl.innerHTML = sanitizeHtml(restored.content);
              syncEditorState();
              versions = await extraApi.listVersions(note.id);
              render(versions);
              renderNoteList();
              toast('已恢复到所选版本');
            } catch (error) {
              handleError(error);
            }
          })();
          return;
        }

        if (dropId) {
          void (async () => {
            try {
              await extraApi.deleteVersion(note.id, dropId);
              versions = await extraApi.listVersions(note.id);
              render(versions);
            } catch (error) {
              handleError(error);
            }
          })();
        }
      });

      modal.querySelector<HTMLElement>('[data-snapshot]')?.addEventListener('click', () => {
        void (async () => {
          try {
            await extraApi.createVersion(note.id);
            versions = await extraApi.listVersions(note.id);
            render(versions);
            toast('已存档当前版本');
          } catch (error) {
            handleError(error);
          }
        })();
      });

      void close;
    },
  );
}

/* --------------------------------- 分享便笺 -------------------------------- */

async function openShareDialog(): Promise<void> {
  const note = state.note;
  if (!note) return;
  const defaultDays = state.settings?.shareDefaultExpiryDays ?? 7;

  openModal(
    `<h2>分享这篇便笺</h2>
     <p>生成一个公开只读链接。可以设置访问口令与有效期，随时在「分享链接」里撤销。</p>
     <div class="field">
       <label for="share-dialog-pw">访问口令（可选）</label>
       <input class="input" id="share-dialog-pw" type="password" autocomplete="new-password" placeholder="留空则任何人可看" />
     </div>
     <div class="field">
       <label for="share-dialog-days">有效期（天，0 = 永久）</label>
       <input class="input" id="share-dialog-days" type="number" min="0" max="365" value="${defaultDays}" />
     </div>
     <p class="form-error" data-share-error hidden>${icon.warning}<span></span></p>
     <div class="modal-actions">
       <button class="btn btn-ghost" data-close>关闭</button>
       <button class="btn btn-primary" data-create>生成链接</button>
     </div>`,
    (modal, close) => {
      const passwordInput = modal.querySelector<HTMLInputElement>('#share-dialog-pw');
      const daysInput = modal.querySelector<HTMLInputElement>('#share-dialog-days');
      const errorBox = modal.querySelector<HTMLElement>('[data-share-error]');
      const errorText = errorBox?.querySelector('span');
      const createButton = modal.querySelector<HTMLButtonElement>('[data-create]');

      createButton?.addEventListener('click', () => {
        const password = passwordInput?.value ?? '';
        const days = Number(daysInput?.value ?? '0');
        if (errorBox) errorBox.hidden = true;
        createButton.disabled = true;
        createButton.textContent = '生成中…';
        void (async () => {
          try {
            const share = await extraApi.createShare({
              noteId: note.id,
              password: password || undefined,
              expiresInDays: Number.isFinite(days) ? days : 0,
            });
            const url = buildShareUrl(share.token, state.settings?.sharePathPrefix);
            close();
            openQrDialog({
              url,
              title: '分享链接已创建',
              hint: [
                share.hasPassword ? '已设置访问口令' : '无需口令',
                share.expiresAt ? `有效期至 ${new Date(share.expiresAt).toLocaleDateString('zh-CN')}` : '永久有效',
              ].join(' · '),
            });
            try {
              await navigator.clipboard.writeText(url);
            } catch {
              /* 剪贴板不可用时，弹窗里还能手动复制 */
            }
          } catch (error) {
            if (errorBox && errorText) {
              errorBox.hidden = false;
              errorText.textContent = messageOf(error);
            }
          } finally {
            createButton.disabled = false;
            createButton.textContent = '生成链接';
          }
        })();
      });
    },
  );
}

/* --------------------------------- 搜索高亮 -------------------------------- */

function highlightText(text: string, query: string): string {
  const escaped = escapeHtml(text);
  const needle = query.trim();
  if (!needle) return escaped;
  const pattern = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return escaped.replace(new RegExp(pattern, 'gi'), (match) => `<mark>${match}</mark>`);
  } catch {
    return escaped;
  }
}

/* --------------------------------- 主题按钮 -------------------------------- */

function updateThemeButton(): void {
  const mode = currentMode();
  const button = q<HTMLElement>('[data-action="theme"]');
  if (!button) return;
  const glyph = mode === 'dark' ? icon.moon : mode === 'auto' ? icon.monitor : icon.sun;
  button.innerHTML = glyph;
  button.setAttribute('aria-label', modeActionLabel(mode));
  button.setAttribute('title', modeActionLabel(mode));
  button.dataset.mode = mode;
}

/* --------------------------------- 快捷键 --------------------------------- */

function onGlobalKeydown(event: KeyboardEvent): void {
  const meta = event.metaKey || event.ctrlKey;

  if (event.altKey && !meta && event.key.toLowerCase() === 'n') {
    event.preventDefault();
    void createNote();
    return;
  }
  if (meta && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    q<HTMLInputElement>('.search input')?.focus();
    return;
  }
  if (meta && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (state.note) {
      state.dirty = true;
      void saveNow();
    }
    return;
  }
  if (event.key === 'Escape') {
    closePopover();
    q<HTMLElement>('.app-shell')?.classList.remove('sidebar-open');
  }
}










/* --------------------------------- 表格 --------------------------------- */

function currentTableElement(): HTMLTableElement | null {
  const selection = window.getSelection();
  const node = selection?.anchorNode ?? null;
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  return (element?.closest('table') as HTMLTableElement | null) ?? null;
}

interface TableContext {
  table: HTMLTableElement;
  row: HTMLTableRowElement;
  cell: HTMLTableCellElement;
}

function currentTableContext(): TableContext | null {
  const table = currentTableElement();
  if (!table) return null;
  const selection = window.getSelection();
  const node = selection?.anchorNode ?? null;
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  const cell = element?.closest('td,th') as HTMLTableCellElement | null;
  if (!cell) return null;
  const row = cell.parentElement as HTMLTableRowElement | null;
  if (!row) return null;
  return { table, row, cell };
}

function focusFirstTableCell(): void {
  const tables = editorEl?.querySelectorAll('table');
  const table = tables && tables.length > 0 ? tables[tables.length - 1] : null;
  const cell = table?.querySelector<HTMLElement>('th, td');
  if (!cell) return;
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  editorEl?.focus();
}

function insertTable(rows: number, cols: number): void {
  if (!editorEl) return;
  editorEl.focus();
  insertBlock(buildTableHtml(rows, cols));
  focusFirstTableCell();
  syncEditorState();
  scheduleSave();
  toast(`已插入 ${rows} × ${cols} 表格`);
}

function convertSelectionToTable(): boolean {
  const selection = window.getSelection();
  const text = selection?.toString() ?? '';
  const html = markdownTableToHtml(text);
  if (!html || !editorEl) return false;
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  if (range) {
    range.deleteContents();
    range.insertNode(range.createContextualFragment(html));
  } else {
    editorEl.focus();
    insertBlock(html);
  }
  focusFirstTableCell();
  syncEditorState();
  scheduleSave();
  toast('已把选中的 Markdown 表格转成表格');
  return true;
}

function tableAddRow(position: 'above' | 'below'): void {
  const context = currentTableContext();
  if (!context) return;
  const row = document.createElement('tr');
  const cols = context.row.cells.length;
  for (let i = 0; i < cols; i += 1) {
    const cell = document.createElement('td');
    cell.innerHTML = '<br>';
    row.appendChild(cell);
  }
  context.row.insertAdjacentElement(position === 'above' ? 'beforebegin' : 'afterend', row);
  scheduleSave();
}

function tableAddColumn(position: 'left' | 'right'): void {
  const context = currentTableContext();
  if (!context) return;
  const index = context.cell.cellIndex;
  const isHeaderRow = context.row.cells[index]?.tagName === 'TH';

  for (const row of Array.from(context.table.rows) as HTMLTableRowElement[]) {
    const reference = row.cells[index] ?? null;
    const header = reference ? reference.tagName === 'TH' : isHeaderRow;
    const cell = document.createElement(header ? 'th' : 'td');
    cell.innerHTML = header ? '新列' : '<br>';
    if (reference) {
      reference.insertAdjacentElement(position === 'left' ? 'beforebegin' : 'afterend', cell);
    } else {
      row.appendChild(cell);
    }
  }
  scheduleSave();
}

function tableDeleteRow(): void {
  const context = currentTableContext();
  if (!context) return;
  if (context.table.rows.length <= 1) context.table.remove();
  else context.row.remove();
  syncEditorState();
  scheduleSave();
}

function tableDeleteColumn(): void {
  const context = currentTableContext();
  if (!context) return;
  const index = context.cell.cellIndex;
  const firstRow = context.table.rows[0];
  const colCount = firstRow ? firstRow.cells.length : 0;
  if (colCount <= 1) {
    context.table.remove();
  } else {
    for (const row of Array.from(context.table.rows)) {
      row.cells[index]?.remove();
    }
  }
  syncEditorState();
  scheduleSave();
}

function tableRemove(): void {
  currentTableElement()?.remove();
  syncEditorState();
  scheduleSave();
}

/** 表格按钮：插入（网格选择）+ 选中文本转换 + 表格结构操作 */
function openTableMenu(anchor: HTMLElement): void {
  const inTable = currentTableContext() !== null;
  const selectionText = window.getSelection()?.toString() ?? '';
  const canConvert = markdownTableToHtml(selectionText) !== null;

  const picks = Array.from({ length: 64 }, (_, index) => {
    const rows = Math.floor(index / 8) + 1;
    const cols = (index % 8) + 1;
    return `<button type="button" class="table-pick" data-rows="${rows}" data-cols="${cols}" aria-label="插入 ${rows} 行 ${cols} 列表格"></button>`;
  }).join('');

  openPopover(
    anchor,
    `<div class="table-menu">
      <div class="menu-label">插入表格 <b data-table-size>1 × 1</b></div>
      <div class="table-picker" data-table-picker>${picks}</div>
      ${
        canConvert
          ? '<div class="menu-sep"></div><button class="menu-item" data-table-action="convert">把选中的文本转成表格</button>'
          : ''
      }
      ${
        inTable
          ? `<div class="menu-sep"></div>
             <div class="menu-label">当前表格</div>
             <button class="menu-item" data-table-action="row-above">上方插入行</button>
             <button class="menu-item" data-table-action="row-below">下方插入行</button>
             <button class="menu-item" data-table-action="col-left">左侧插入列</button>
             <button class="menu-item" data-table-action="col-right">右侧插入列</button>
             <button class="menu-item" data-table-action="row-delete">删除本行</button>
             <button class="menu-item" data-table-action="col-delete">删除本列</button>
             <button class="menu-item danger" data-table-action="remove">删除整个表格</button>`
          : ''
      }
    </div>`,
    (popover) => {
      const grid = popover.querySelector<HTMLElement>('[data-table-picker]');
      const sizeLabel = popover.querySelector<HTMLElement>('[data-table-size]');

      grid?.addEventListener('pointerover', (event) => {
        const target = (event.target as HTMLElement).closest<HTMLElement>('[data-rows]');
        if (!target || !grid) return;
        const rows = Number(target.dataset.rows);
        const cols = Number(target.dataset.cols);
        grid.querySelectorAll<HTMLElement>('[data-rows]').forEach((cell) => {
          const active = Number(cell.dataset.rows) <= rows && Number(cell.dataset.cols) <= cols;
          cell.classList.toggle('is-on', active);
        });
        if (sizeLabel) sizeLabel.textContent = `${rows} × ${cols}`;
      });

      popover.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;

        const pick = target.closest<HTMLElement>('[data-rows]');
        if (pick) {
          closePopover();
          insertTable(Number(pick.dataset.rows), Number(pick.dataset.cols));
          return;
        }

        const action = target.closest<HTMLElement>('[data-table-action]')?.dataset.tableAction;
        if (!action) return;
        closePopover();
        switch (action) {
          case 'convert':
            convertSelectionToTable();
            break;
          case 'row-above':
            tableAddRow('above');
            break;
          case 'row-below':
            tableAddRow('below');
            break;
          case 'col-left':
            tableAddColumn('left');
            break;
          case 'col-right':
            tableAddColumn('right');
            break;
          case 'row-delete':
            tableDeleteRow();
            break;
          case 'col-delete':
            tableDeleteColumn();
            break;
          case 'remove':
            tableRemove();
            break;
          default:
            break;
        }
      });
    },
  );
}


/* ---------------------------- 表格拖拽改宽高 ---------------------------- */

interface TableResizeSession {
  mode: 'col' | 'row';
  table: HTMLTableElement;
  index: number;
  startPos: number;
  startSize: number;
  widths: number[];
}

let tableResize: TableResizeSession | null = null;
const TABLE_MIN_COL = 40;
const TABLE_MIN_ROW = 28;
const TABLE_BORDER_HIT = 6;

function columnWidths(table: HTMLTableElement): number[] {
  const firstRow = table.rows[0];
  if (!firstRow) return [];
  return Array.from(firstRow.cells).map((cell) => Math.round(cell.getBoundingClientRect().width));
}

function applyColumnWidths(table: HTMLTableElement, widths: number[]): void {
  table.style.tableLayout = 'fixed';
  for (const row of Array.from(table.rows) as HTMLTableRowElement[]) {
    (Array.from(row.cells) as HTMLTableCellElement[]).forEach((cell, index) => {
      const width = widths[index];
      if (typeof width === 'number') cell.style.width = `${Math.round(width)}px`;
    });
  }
}

/** 命中单元格右边缘（列）或下边缘（行） */
function hitTableBorder(
  event: PointerEvent,
): { table: HTMLTableElement; mode: 'col' | 'row'; index: number } | null {
  const target = event.target as HTMLElement | null;
  const cell = target?.closest('td, th') as HTMLTableCellElement | null;
  if (!cell) return null;
  const table = cell.closest('table') as HTMLTableElement | null;
  if (!table) return null;
  const row = cell.parentElement as HTMLTableRowElement | null;
  if (!row) return null;

  const rect = cell.getBoundingClientRect();
  if (rect.right - event.clientX <= TABLE_BORDER_HIT) return { table, mode: 'col', index: cell.cellIndex };
  if (rect.bottom - event.clientY <= TABLE_BORDER_HIT) return { table, mode: 'row', index: row.rowIndex };
  return null;
}

function onTablePointerDown(event: PointerEvent): void {
  const hit = hitTableBorder(event);
  if (!hit) return;

  event.preventDefault();
  event.stopPropagation();

  if (hit.mode === 'col') {
    const widths = columnWidths(hit.table);
    applyColumnWidths(hit.table, widths);
    tableResize = {
      mode: 'col',
      table: hit.table,
      index: hit.index,
      startPos: event.clientX,
      startSize: widths[hit.index] ?? 120,
      widths,
    };
    document.body.classList.add('is-resizing-col');
  } else {
    const row = hit.table.rows[hit.index] ?? null;
    tableResize = {
      mode: 'row',
      table: hit.table,
      index: hit.index,
      startPos: event.clientY,
      startSize: row ? Math.round(row.getBoundingClientRect().height) : 40,
      widths: [],
    };
    document.body.classList.add('is-resizing-row');
  }

  try {
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
  } catch {
    /* 部分环境不支持指针捕获，不影响拖拽 */
  }
}

function onTablePointerMove(event: PointerEvent): void {
  if (tableResize) {
    if (tableResize.mode === 'col') {
      const delta = event.clientX - tableResize.startPos;
      const width = Math.max(TABLE_MIN_COL, tableResize.startSize + delta);
      const widths = [...tableResize.widths];
      widths[tableResize.index] = width;
      applyColumnWidths(tableResize.table, widths);
    } else {
      const delta = event.clientY - tableResize.startPos;
      const height = Math.max(TABLE_MIN_ROW, tableResize.startSize + delta);
      const row = tableResize.table.rows[tableResize.index];
      if (row) {
        for (const cell of Array.from(row.cells)) {
          (cell as HTMLTableCellElement).style.height = `${Math.round(height)}px`;
        }
      }
    }
    return;
  }

  const hit = hitTableBorder(event);
  if (editorEl) editorEl.dataset.resize = hit ? hit.mode : '';
}

function onTablePointerUp(): void {
  if (editorEl) editorEl.dataset.resize = '';
  document.body.classList.remove('is-resizing-col', 'is-resizing-row');
  if (!tableResize) return;
  tableResize = null;
  syncEditorState();
  scheduleSave();
}



/** 预设色名 → CSS 变量组；自定义 #rrggbb → 内联变量（纸色/墨色/色条按亮度算） */
function paintNoteColor(element: HTMLElement, color: string): void {
  const vars = colorVars(color);
  if (vars) {
    element.removeAttribute('data-color');
    element.style.setProperty('--paper', vars.paper);
    element.style.setProperty('--paper-ink', vars.ink);
    element.style.setProperty('--paper-accent', vars.accent);
    return;
  }
  element.style.removeProperty('--paper');
  element.style.removeProperty('--paper-ink');
  element.style.removeProperty('--paper-accent');
  element.setAttribute('data-color', color);
}

/** 颜色选择区：6 个预设 + 12 个常用色 + 系统色盘 */
function colorPickerHtml(current: string): string {
  const custom = isHexColor(current);
  const presets = COLORS.map(
    (entry) =>
      `<button class="color-swatch${!custom && entry.name === current ? ' is-active' : ''}" data-color-pick="${entry.name}" data-color="${entry.name}" aria-label="${entry.label}" title="${entry.label}"></button>`,
  ).join('');
  const palette = PALETTE.map(
    (hex) =>
      `<button class="color-swatch${current === hex ? ' is-active' : ''}" data-color-pick="${hex}" style="--paper: ${hex}" aria-label="${hex}" title="${hex}"></button>`,
  ).join('');
  const seeded = custom ? current : '#ffd666';

  return `<div class="menu-label">便笺颜色</div>
    <div class="color-row">${presets}</div>
    <div class="color-row color-row--palette">${palette}</div>
    <label class="color-picker-row">
      <input type="color" class="color-input" data-color-input value="${seeded}" aria-label="自定义颜色" />
      <span>色盘 · 自定义</span>
    </label>`;
}

function bindColorPicker(
  scope: HTMLElement,
  onPick: (color: string) => void,
  onPreview?: (color: string) => void,
): void {
  scope.querySelectorAll<HTMLElement>('[data-color-pick]').forEach((button) => {
    button.addEventListener('click', () => {
      const color = button.dataset.colorPick;
      if (!color) return;
      closePopover();
      onPick(color);
    });
  });

  const input = scope.querySelector<HTMLInputElement>('[data-color-input]');
  input?.addEventListener('input', () => onPreview?.(input.value));
  input?.addEventListener('change', () => {
    const value = input.value;
    closePopover();
    onPick(value);
  });
}

/* --------------------------- 导出 Markdown --------------------------- */

async function exportNoteMarkdown(noteId: string): Promise<void> {
  try {
    const note = await resolveNote(noteId);
    downloadText(`${safeFileName(note.title, 'note')}.md`, noteToMarkdown(note));
    toast('已导出 Markdown');
  } catch (error) {
    handleError(error);
  }
}

/* ----------------------------------- 启动 ---------------------------------- */

initTheme();
initSidebarWidth();
void boot();






