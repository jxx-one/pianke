import { extraApi, type AppSettings } from './api';
import { icon } from './icons';
import { downloadText, noteToMarkdown } from './markdown-export';
import { PALETTE, colorVars, isHexColor } from './colors';

/** 设置页：站点 / 编辑器 / 同步 / 版本历史 / 分享 / WebDAV 备份 / 数据 / 账号 */

export interface SettingsContext {
  settings: AppSettings;
  onBack: () => void;
  onSaved: (settings: AppSettings) => void;
  /** 全局应用颜色后同步内存里的便笺颜色（设置页不重建笔记 DOM，回到便笺页时会用到） */
  onColorsApplied: (color: string) => void;
  onPassword: () => void;
  onLogout: () => void;
  onOpenShares: () => void;
  toast: (message: string, kind?: 'info' | 'error') => void;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDateTime(timestamp: number): string {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 定时任务状态：心跳 + 下次预计，心跳过旧就提示去检查 Cron */
function cronStatusText(webdav: AppSettings['webdav']): string {
  if (!webdav.enabled || !webdav.url) return '定时备份未启用。';
  const now = Date.now();
  const heartbeat = webdav.lastCronAt;
  const stale = heartbeat === 0 || now - heartbeat > 45 * 60_000;
  const dueAt = webdav.lastRunAt > 0 ? webdav.lastRunAt + webdav.intervalHours * 3_600_000 - 5 * 60_000 : now;
  const nextText = dueAt <= now ? '下一轮 tick 就会执行' : formatDateTime(dueAt);
  const heartbeatText = heartbeat === 0 ? '从未收到' : formatDateTime(heartbeat);

  if (stale) {
    return `定时任务心跳：${heartbeatText} —— 超过 45 分钟没跳动，请在 Cloudflare → Workers → pianke → Settings → Trigger Events 确认 Cron 已注册（应为 */15 * * * *）。`;
  }
  return `定时任务心跳：${heartbeatText} · 下次预计：${nextText}`;
}

function formatTime(timestamp: number): string {
  return timestamp ? formatDateTime(timestamp) : '从未备份';
}

const FONT_SIZES = [14, 15, 16, 17, 18, 20];
const LINE_HEIGHTS = [1.6, 1.75, 1.85, 2.0, 2.2];

/** 默认便笺颜色的预设（与便笺色盘一致） */
const NOTE_COLORS: Array<{ name: string; label: string; hex: string }> = [
  { name: 'yellow', label: '黄色', hex: '#fdf6c9' },
  { name: 'green', label: '绿色', hex: '#e0efd5' },
  { name: 'pink', label: '粉色', hex: '#fbe1e7' },
  { name: 'purple', label: '紫色', hex: '#e9e2fb' },
  { name: 'blue', label: '蓝色', hex: '#dce9f9' },
  { name: 'gray', label: '灰色', hex: '#ededea' },
];

function colorLabel(value: string): string {
  const preset = NOTE_COLORS.find((entry) => entry.name === value);
  return preset ? `${preset.label}（${preset.name}）` : `自定义 ${value}`;
}

function seedHex(value: string): string {
  const preset = NOTE_COLORS.find((entry) => entry.name === value);
  if (preset) return preset.hex;
  return isHexColor(value) ? value : '#fdf6c9';
}

/** 默认颜色选择器：6 个预设 + 12 个常用色 + 系统色盘 */
function defaultColorPickerHtml(current: string): string {
  const custom = isHexColor(current);
  const presets = NOTE_COLORS.map(
    (entry) =>
      `<button type="button" class="color-swatch${!custom && entry.name === current ? ' is-active' : ''}" data-color-pick="${entry.name}" data-color="${entry.name}" aria-label="默认颜色：${entry.label}" title="${entry.label}"></button>`,
  ).join('');
  const palette = PALETTE.map(
    (hex) =>
      `<button type="button" class="color-swatch${current === hex ? ' is-active' : ''}" data-color-pick="${hex}" style="--paper: ${hex}" aria-label="默认颜色：${hex}" title="${hex}"></button>`,
  ).join('');

  return `<div class="color-row color-row--settings" data-default-color-row>${presets}${palette}</div>
    <div class="default-color-preview" data-default-color-preview>便笺预览 · 记下此刻，片刻成笺</div>
    <label class="color-picker-row color-picker-row--settings">
      <input type="color" class="color-input" data-default-color-input value="${seedHex(current)}" aria-label="自定义默认便笺颜色" />
      <span>色盘 · 自定义</span>
    </label>`;
}

/** 预览块跟着当前选择变色（预设走 data-color，自定义走内联变量） */
function paintDefaultPreview(element: HTMLElement | null, color: string): void {
  if (!element) return;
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

function option(value: string | number, label: string, current: string | number): string {
  const selected = String(value) === String(current) ? ' selected' : '';
  return `<option value="${value}"${selected}>${label}</option>`;
}

export function renderSettingsPage(container: HTMLElement, ctx: SettingsContext): void {
  const s = ctx.settings;

  container.innerHTML = `
    <div class="page">
      <header class="page-head">
        <button class="icon-btn" data-back aria-label="返回便笺" title="返回便笺">←</button>
        <h1 class="page-title">设置</h1>
        <span class="spacer"></span>
        <button class="btn btn-primary" data-save>保存设置</button>
      </header>
      <div class="page-scroll">
        <section class="card">
          <h2 class="card-title">站点</h2>
          <div class="field">
            <label for="set-site-name">系统名称</label>
            <input class="input" id="set-site-name" data-set="siteName" value="${escapeHtml(s.siteName)}" maxlength="60" />
          </div>
          <div class="field" style="margin-bottom:0">
            <label for="set-site-desc">站点描述</label>
            <input class="input" id="set-site-desc" data-set="siteDescription" value="${escapeHtml(s.siteDescription)}" maxlength="160" />
          </div>
        </section>

        <section class="card">
          <h2 class="card-title">编辑器</h2>
          <p class="card-desc">控制便笺正文的显示效果，保存后立即生效。</p>
          <div class="grid-3">
            <div class="field">
              <label for="set-font-size">字号（12–48 px）</label>
              <input class="input" id="set-font-size" type="number" min="12" max="48" step="1" data-set="editorFontSize" value="${s.editorFontSize}" />
            </div>
            <div class="field">
              <label for="set-line-height">行距（1.2–3.6）</label>
              <input class="input" id="set-line-height" type="number" min="1.2" max="3.6" step="0.05" data-set="editorLineHeight" value="${s.editorLineHeight}" />
            </div>
            <div class="field">
              <label for="set-font-family">字体</label>
              <select class="input" id="set-font-family" data-set="editorFontFamily">
                ${option('sans', '系统无衬线', s.editorFontFamily)}
                ${option('serif', '衬线（宋体感）', s.editorFontFamily)}
              </select>
            </div>
          </div>
          <div class="field" style="margin-bottom:0">
            <label for="set-autosave">自动保存延迟（毫秒）</label>
            <input class="input" id="set-autosave" type="number" min="200" max="5000" step="100" data-set="autosaveDelayMs" value="${s.autosaveDelayMs}" />
          </div>
        </section>

        <section class="card">
          <h2 class="card-title">便笺</h2>
          <p class="card-desc">新建便笺时使用的默认颜色；已有便笺不受影响。要统一换色，用下面的「应用到全部便笺」。单篇颜色仍可在便笺右上角的色盘里随时改。</p>
          <div class="field" style="margin-bottom:0">
            <label>默认便笺颜色 <span class="color-current" data-default-color-label>${escapeHtml(colorLabel(s.defaultNoteColor))}</span></label>
            <input type="hidden" data-set="defaultNoteColor" value="${escapeHtml(s.defaultNoteColor)}" />
            ${defaultColorPickerHtml(s.defaultNoteColor)}
            <div class="apply-color-row">
              <button class="btn btn-ghost" type="button" data-apply-color>应用到全部便笺</button>
              <label class="switch-row apply-color-default">
                <input type="checkbox" data-apply-color-default checked />
                <span>同时设为默认颜色</span>
              </label>
              <span class="apply-color-hint" data-apply-color-hint>把现有全部便笺（含归档）统一换成上面选中的颜色，之后仍可单篇改。</span>
            </div>
          </div>
        </section>

        <section class="card">
          <h2 class="card-title">同步</h2>
          <div class="field" style="margin-bottom:0">
            <label for="set-sync">多端刷新间隔（秒，0 = 关闭）</label>
            <input class="input" id="set-sync" type="number" min="0" max="900" step="5" data-set="syncIntervalSeconds" value="${s.syncIntervalSeconds}" />
          </div>
          <p class="hint" style="margin-top:var(--space-3)">多个设备同时打开时，按这个间隔拉取最新便笺列表。</p>
        </section>

        <section class="card">
          <h2 class="card-title">背景图</h2>
          <p class="card-desc">登录页与笔记页可各设一张背景图（PNG / JPEG / WebP / AVIF，≤6MB）。设了笔记页背景后，便笺会变成浮在背景上的纸片。</p>
          <div class="bg-grid">
            ${(['login', 'app'] as const)
              .map((target) => {
                const version = target === 'login' ? s.backgrounds.login : s.backgrounds.app;
                const label = target === 'login' ? '登录页背景' : '笔记页背景';
                return `<div class="bg-slot">
                  <div class="bg-preview" data-bg-preview="${target}">${
                    version
                      ? `<img src="/api/public/background/${target}?v=${version}" alt="${label}" />`
                      : '<span>未设置</span>'
                  }</div>
                  <div class="bg-actions">
                    <span class="bg-name">${label}</span>
                    <label class="btn btn-ghost file-btn">${version ? '更换' : '上传'}<input type="file" accept="image/png,image/jpeg,image/webp,image/avif" data-bg-input="${target}" hidden /></label>
                    <button class="btn btn-ghost" data-bg-remove="${target}" ${version ? '' : 'disabled'}>移除</button>
                  </div>
                </div>`;
              })
              .join('')}
          </div>
          <div class="field" style="margin-top:var(--space-4);margin-bottom:0">
            <label for="set-bg-overlay">背景蒙版浓度 <span data-overlay-value>${s.backgrounds.overlay}%</span></label>
            <input id="set-bg-overlay" type="range" min="0" max="90" step="5" data-set="backgrounds.overlay" value="${s.backgrounds.overlay}" />
          </div>
        </section>

        <section class="card">
          <h2 class="card-title">版本历史</h2>
          <div class="grid-2">
            <div class="field">
              <label for="set-history-interval">自动存档间隔（分钟，0 = 每次保存）</label>
              <input class="input" id="set-history-interval" type="number" min="0" max="1440" step="1" data-set="historyIntervalMinutes" value="${s.historyIntervalMinutes}" />
            </div>
            <div class="field">
              <label for="set-history-retention">每篇保留版本数</label>
              <input class="input" id="set-history-retention" type="number" min="1" max="200" step="1" data-set="historyRetention" value="${s.historyRetention}" />
            </div>
          </div>
          <p class="hint">每次保存内容时按间隔自动存档，可在便笺「⋯ → 版本历史」里查看与回滚。</p>
        </section>

        <section class="card">
          <h2 class="card-title">分享</h2>
          <div class="grid-3">
            <div class="field">
              <label for="set-share-expiry">默认有效期（天，0 = 永久）</label>
              <input class="input" id="set-share-expiry" type="number" min="0" max="365" step="1" data-set="shareDefaultExpiryDays" value="${s.shareDefaultExpiryDays}" />
            </div>
            <div class="field">
              <label for="set-share-length">短码长度（3–15）</label>
              <input class="input" id="set-share-length" type="number" min="3" max="15" step="1" data-set="shareTokenLength" value="${s.shareTokenLength}" />
            </div>
            <div class="field">
              <label for="set-share-prefix">链接前缀</label>
              <input class="input" id="set-share-prefix" data-set="sharePathPrefix" value="${s.sharePathPrefix}" placeholder="s" />
            </div>
          </div>
          <p class="hint" style="margin-bottom:var(--space-4)">链接形如 <code>/${s.sharePathPrefix}/${'x'.repeat(Math.min(15, Math.max(3, s.shareTokenLength)))}</code>；前缀只能小写字母、数字、连字符（改完立即生效，已发出的旧链接不受影响）。</p>
          <button class="btn btn-ghost" data-shares>${icon.file}管理分享链接</button>
        </section>

        <section class="card">
          <h2 class="card-title">WebDAV 备份</h2>
          <p class="card-desc">把全部便笺导出成 JSON，定时推送到你的 WebDAV 目录，并按保留份数自动清理旧文件。</p>
          <label class="switch-row">
            <input type="checkbox" data-set="webdav.enabled" ${s.webdav.enabled ? 'checked' : ''} />
            <span>启用定时备份</span>
          </label>
          <div class="field">
            <label for="set-dav-url">WebDAV 地址</label>
            <input class="input" id="set-dav-url" data-set="webdav.url" value="${escapeHtml(s.webdav.url)}" placeholder="https://dav.example.com/remote.php/dav/files/me/" />
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="set-dav-user">用户名</label>
              <input class="input" id="set-dav-user" data-set="webdav.username" value="${escapeHtml(s.webdav.username)}" autocomplete="off" />
            </div>
            <div class="field">
              <label for="set-dav-pass">密码</label>
              <input class="input" id="set-dav-pass" type="password" data-set="webdav.password" autocomplete="new-password" placeholder="${s.webdav.passwordSet ? '已设置，留空则不修改' : '未设置'}" />
            </div>
          </div>
          <div class="grid-3">
            <div class="field">
              <label for="set-dav-path">子目录</label>
              <input class="input" id="set-dav-path" data-set="webdav.path" value="${escapeHtml(s.webdav.path)}" placeholder="notes/" />
            </div>
            <div class="field">
              <label for="set-dav-interval">频率（小时）</label>
              <input class="input" id="set-dav-interval" type="number" min="1" max="720" step="1" data-set="webdav.intervalHours" value="${s.webdav.intervalHours}" />
            </div>
            <div class="field">
              <label for="set-dav-retention">保留份数</label>
              <input class="input" id="set-dav-retention" type="number" min="1" max="200" step="1" data-set="webdav.retention" value="${s.webdav.retention}" />
            </div>
          </div>
          <div class="row">
            <button class="btn btn-ghost" data-backup>立即备份</button>
            <button class="btn btn-ghost" data-cron-test title="模拟一次 Cron 触发，用来确认定时任务代码是否正常">测试定时任务</button>
            <span class="hint" data-backup-status>上次：${formatTime(s.webdav.lastRunAt)}${s.webdav.lastStatus ? ` · ${escapeHtml(s.webdav.lastStatus)}` : ''}</span>
          </div>
          <p class="hint" data-cron-status style="margin:var(--space-2) 0 0">${escapeHtml(cronStatusText(s.webdav))}</p>
        </section>

        <section class="card">
          <h2 class="card-title">数据</h2>
          <div class="row">
            <button class="btn btn-ghost" data-export>${icon.download}导出 JSON</button>
            <button class="btn btn-ghost" data-export-md>${icon.download}导出 Markdown</button>
            <label class="btn btn-ghost file-btn">导入 JSON<input type="file" accept="application/json,.json" data-import hidden /></label>
            <label class="switch-row" style="margin:0">
              <input type="checkbox" data-import-replace />
              <span>替换现有便笺</span>
            </label>
            <button class="btn btn-ghost" data-prune>清理未引用附件</button>
          </div>
          <p class="hint" style="margin-top:var(--space-3)">导入默认是合并模式；勾选「替换现有便笺」会先清空全部便笺，请先导出备份。</p>
        </section>

        <section class="card">
          <h2 class="card-title">账号与安全</h2>
          <div class="field">
            <label for="set-session-days">登录保持天数（1–365，默认 7）</label>
            <input class="input" id="set-session-days" type="number" min="1" max="365" step="1" data-set="sessionDays" value="${s.sessionDays}" />
          </div>
          <p class="hint" style="margin-bottom:var(--space-4)">登录后多少天内免重登。改小只影响之后新登录的会话，已登录的设备仍按原有效期。</p>
          <div class="row">
            <button class="btn btn-ghost" data-password>修改密码</button>
            <button class="btn btn-ghost" data-logout>退出登录</button>
          </div>
        </section>
      </div>
    </div>`;

  const statusEl = container.querySelector<HTMLElement>('[data-backup-status]');
  const saveButton = container.querySelector<HTMLButtonElement>('[data-save]');

  container.querySelector<HTMLElement>('[data-back]')?.addEventListener('click', () => ctx.onBack());
  container.querySelector<HTMLElement>('[data-shares]')?.addEventListener('click', () => ctx.onOpenShares());
  container.querySelector<HTMLElement>('[data-password]')?.addEventListener('click', () => ctx.onPassword());
  container.querySelector<HTMLElement>('[data-logout]')?.addEventListener('click', () => ctx.onLogout());
  container.querySelector<HTMLElement>('[data-export]')?.addEventListener('click', () => {
    window.location.assign('/api/export');
  });

  // 全部便笺导出成一份 Markdown
  container.querySelector<HTMLElement>('[data-export-md]')?.addEventListener('click', () => {
    void (async () => {
      try {
        const response = await fetch('/api/export', { credentials: 'same-origin' });
        if (!response.ok) throw new Error('导出失败：HTTP ' + response.status);
        const payload = (await response.json()) as { notes?: Array<{ title: string; content: string }> };
        const notes = payload.notes ?? [];
        if (notes.length === 0) {
          ctx.toast('还没有便笺可导出');
          return;
        }
        const stamp = new Date().toISOString().slice(0, 10);
        const blocks = notes.map((note) => noteToMarkdown(note).trim());
        const text = ['# 片刻便笺导出（' + stamp + '）', '共 ' + notes.length + ' 篇', '---', blocks.join('\n\n---\n\n')].join('\n\n') + '\n';
        downloadText('pianke-notes-' + stamp + '.md', text);
        ctx.toast('已导出 ' + notes.length + ' 篇 Markdown');
      } catch (error) {
        ctx.toast(error instanceof Error ? error.message : '导出失败', 'error');
      }
    })();
  });

  container.querySelector<HTMLElement>('[data-prune]')?.addEventListener('click', () => {
    void (async () => {
      try {
        const removed = await extraApi.pruneAttachments();
        ctx.toast(removed > 0 ? `已清理 ${removed} 个未引用附件` : '没有需要清理的附件');
      } catch (error) {
        ctx.toast(error instanceof Error ? error.message : '清理失败', 'error');
      }
    })();
  });

  container.querySelector<HTMLInputElement>('[data-import]')?.addEventListener('change', (event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const replace = container.querySelector<HTMLInputElement>('[data-import-replace]')?.checked === true;
    void (async () => {
      try {
        const text = await file.text();
        const payload = JSON.parse(text) as unknown;
        const result = await extraApi.importJson(payload, replace ? 'replace' : 'merge');
        ctx.toast(`导入完成：${result.imported} 篇${result.skipped ? `，跳过 ${result.skipped} 篇` : ''}`);
      } catch (error) {
        ctx.toast(error instanceof Error ? error.message : '导入失败', 'error');
      } finally {
        input.value = '';
      }
    })();
  });

  // 测试定时任务：直接走一遍 scheduled 代码路径（不依赖 Cloudflare Cron）
  container.querySelector<HTMLElement>('[data-cron-test]')?.addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    button.textContent = '测试中…';
    void (async () => {
      try {
        const result = await extraApi.selftestCron();
        const cronEl = container.querySelector<HTMLElement>('[data-cron-status]');
        if (cronEl) cronEl.textContent = cronStatusText(result.webdav);
        ctx.toast(result.webdav.lastCronAt ? '定时任务代码正常，心跳已更新' : '心跳未更新，请检查部署是否生效');
      } catch (error) {
        ctx.toast(error instanceof Error ? error.message : '测试失败', 'error');
      } finally {
        button.disabled = false;
        button.textContent = '测试定时任务';
      }
    })();
  });

  container.querySelector<HTMLElement>('[data-backup]')?.addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    button.textContent = '备份中…';
    void (async () => {
      try {
        const result = await extraApi.runBackup();
        ctx.toast(result.message, result.ok ? 'info' : 'error');
        if (statusEl) {
          statusEl.textContent = `上次：${formatTime(result.webdav.lastRunAt)} · ${result.webdav.lastStatus}`;
        }
      } catch (error) {
        ctx.toast(error instanceof Error ? error.message : '备份失败', 'error');
      } finally {
        button.disabled = false;
        button.textContent = '立即备份';
      }
    })();
  });

  // 背景图：上传 / 移除 / 蒙版实时预览
  const rerender = (settings: AppSettings): void => {
    renderSettingsPage(container, { ...ctx, settings });
  };

  container.querySelectorAll<HTMLInputElement>('[data-bg-input]').forEach((input) => {
    input.addEventListener('change', () => {
      const target = input.dataset.bgInput;
      const file = input.files?.[0];
      if (!target || !file) return;
      void (async () => {
        try {
          const result = await extraApi.uploadBackground(target === 'login' ? 'login' : 'app', file);
          ctx.onSaved(result.settings);
          ctx.toast('背景图已更新');
          rerender(result.settings);
        } catch (error) {
          ctx.toast(error instanceof Error ? error.message : '上传失败', 'error');
        } finally {
          input.value = '';
        }
      })();
    });
  });

  container.querySelectorAll<HTMLElement>('[data-bg-remove]').forEach((button) => {
    button.addEventListener('click', () => {
      const target = button.dataset.bgRemove;
      if (!target) return;
      void (async () => {
        try {
          const settings = await extraApi.deleteBackground(target === 'login' ? 'login' : 'app');
          ctx.onSaved(settings);
          ctx.toast('背景图已移除');
          rerender(settings);
        } catch (error) {
          ctx.toast(error instanceof Error ? error.message : '移除失败', 'error');
        }
      })();
    });
  });

  const overlayInput = container.querySelector<HTMLInputElement>('#set-bg-overlay');
  const overlayLabel = container.querySelector<HTMLElement>('[data-overlay-value]');
  overlayInput?.addEventListener('input', () => {
    const value = Number(overlayInput.value);
    if (overlayLabel) overlayLabel.textContent = `${value}%`;
    document.documentElement.style.setProperty('--bg-overlay-alpha', (value / 100).toFixed(2));
  });

  // 默认便笺颜色：点色块 / 拖色盘 → 写进隐藏字段，保存时随设置一起提交
  const colorRow = container.querySelector<HTMLElement>('[data-default-color-row]');
  const colorHidden = container.querySelector<HTMLInputElement>('input[data-set="defaultNoteColor"]');
  const colorLabelEl = container.querySelector<HTMLElement>('[data-default-color-label]');
  const colorCustomInput = container.querySelector<HTMLInputElement>('[data-default-color-input]');
  const colorPreview = container.querySelector<HTMLElement>('[data-default-color-preview]');

  // 「应用到全部便笺」：两段式按钮。第一下只进入确认态，第二下才真正写入，
  // 换颜色 / 保存设置 / 离开设置页都会撤回确认态，避免手滑把全部便笺刷成一个色。
  const applyButton = container.querySelector<HTMLButtonElement>('[data-apply-color]');
  const applyDefaultInput = container.querySelector<HTMLInputElement>('[data-apply-color-default]');
  const applyHint = container.querySelector<HTMLElement>('[data-apply-color-hint]');
  const APPLY_IDLE_TEXT = '应用到全部便笺';
  let armedColor: string | null = null;

  const disarmApply = (): void => {
    armedColor = null;
    if (!applyButton) return;
    applyButton.disabled = false;
    applyButton.textContent = APPLY_IDLE_TEXT;
    applyButton.classList.remove('is-armed');
    applyButton.removeAttribute('title');
  };

  const setDefaultColor = (value: string): void => {
    if (!value) return;
    if (armedColor && armedColor !== value) disarmApply();
    if (colorHidden) colorHidden.value = value;
    if (colorLabelEl) colorLabelEl.textContent = colorLabel(value);
    if (colorCustomInput && isHexColor(value)) colorCustomInput.value = value;
    colorRow?.querySelectorAll<HTMLElement>('[data-color-pick]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.colorPick === value);
    });
    paintDefaultPreview(colorPreview, value);
  };

  colorRow?.querySelectorAll<HTMLElement>('[data-color-pick]').forEach((button) => {
    button.addEventListener('click', () => {
      const value = button.dataset.colorPick;
      if (value) setDefaultColor(value);
    });
  });

  colorCustomInput?.addEventListener('input', () => setDefaultColor(colorCustomInput.value));
  colorCustomInput?.addEventListener('change', () => setDefaultColor(colorCustomInput.value));

  paintDefaultPreview(colorPreview, s.defaultNoteColor);

  applyButton?.addEventListener('click', () => {
    // 取当前选中的颜色（可能还没点「保存设置」，所以读隐藏字段而不是 s.defaultNoteColor）
    const color = colorHidden?.value || s.defaultNoteColor;

    if (armedColor !== color) {
      armedColor = color;
      applyButton.textContent = `再点一次确认（${colorLabel(color)}）`;
      applyButton.classList.add('is-armed');
      applyButton.title = `再点一次就把全部便笺换成${colorLabel(color)}`;
      applyHint?.setAttribute('data-apply-state', 'armed');
      return;
    }

    applyButton.disabled = true;
    applyButton.textContent = '应用中…';
    void (async () => {
      try {
        const result = await extraApi.applyColorToAllNotes(color);
        const makeDefault = applyDefaultInput?.checked === true;
        if (makeDefault) {
          const settings = await extraApi.saveSettings({ defaultNoteColor: color });
          setDefaultColor(settings.defaultNoteColor);
          ctx.onSaved(settings);
        }
        ctx.onColorsApplied(color);
        disarmApply();
        ctx.toast(
          result.updated > 0
            ? `已把 ${result.updated} 篇便笺换成${colorLabel(color)}${makeDefault ? '，并设为默认颜色' : ''}`
            : `所有便笺已经是${colorLabel(color)}${makeDefault ? '，默认颜色已更新' : ''}`,
        );
        if (applyHint) {
          applyHint.removeAttribute('data-apply-state');
          applyHint.textContent = `上次应用：${colorLabel(color)}${makeDefault ? ' · 已设为默认颜色' : ''}。单篇颜色仍可在便笺右上角的色盘里单独换。`;
        }
      } catch (error) {
        disarmApply();
        ctx.toast(error instanceof Error ? error.message : '应用颜色失败', 'error');
      }
    })();
  });

  saveButton?.addEventListener('click', () => {
    const patch: Record<string, unknown> = { webdav: {}, backgrounds: {} };
    container.querySelectorAll<HTMLElement>('[data-set]').forEach((element) => {
      const key = element.dataset.set;
      if (!key) return;
      let value: unknown;

      if (element instanceof HTMLInputElement) {
        if (element.type === 'checkbox') {
          value = element.checked;
        } else if (element.type === 'number' || element.type === 'range') {
          // 空值代表「不改」，避免把没填的输入框当成 0 提交
          if (element.value.trim() === '') return;
          value = Number(element.value);
        } else {
          value = element.value;
        }
        if (element.type === 'password' && element.value === '') return;
      } else if (element instanceof HTMLSelectElement) {
        value = element.dataset.numeric === 'true' ? Number(element.value) : element.value;
      } else {
        return;
      }

      if (key.startsWith('webdav.')) {
        (patch.webdav as Record<string, unknown>)[key.slice('webdav.'.length)] = value;
      } else if (key.startsWith('backgrounds.')) {
        (patch.backgrounds as Record<string, unknown>)[key.slice('backgrounds.'.length)] = value;
      } else {
        patch[key] = value;
      }
    });

    saveButton.disabled = true;
    saveButton.textContent = '保存中…';
    void (async () => {
      try {
        const settings = await extraApi.saveSettings(patch);
        ctx.onSaved(settings);
        ctx.toast('设置已保存');
      } catch (error) {
        ctx.toast(error instanceof Error ? error.message : '保存失败', 'error');
      } finally {
        saveButton.disabled = false;
        saveButton.textContent = '保存设置';
      }
    })();
  });
}



