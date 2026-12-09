export type ThemeMode = 'light' | 'dark' | 'auto';

const STORAGE_KEY = 'ui-theme';

/** 当前选择：URL 调试参数 > localStorage > 默认浅色 */
export function currentMode(): ThemeMode {
  const param = new URLSearchParams(location.search).get('theme');
  if (param === 'light' || param === 'dark' || param === 'auto') return param;
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === 'light' || stored === 'dark' || stored === 'auto' ? stored : 'light';
}

export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'auto') {
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return mode;
}

export function applyMode(mode: ThemeMode): void {
  const root = document.documentElement;
  root.dataset.theme = resolveTheme(mode);
  root.dataset.themeMode = mode;
}

export function setMode(mode: ThemeMode): void {
  localStorage.setItem(STORAGE_KEY, mode);
  applyMode(mode);
}

export function nextMode(mode: ThemeMode): ThemeMode {
  if (mode === 'light') return 'dark';
  if (mode === 'dark') return 'auto';
  return 'light';
}

export function cycleMode(): ThemeMode {
  const mode = nextMode(currentMode());
  setMode(mode);
  return mode;
}

export function modeLabel(mode: ThemeMode): string {
  if (mode === 'dark') return '深色';
  if (mode === 'auto') return '跟随系统';
  return '浅色';
}

export function modeActionLabel(mode: ThemeMode): string {
  return `当前${modeLabel(mode)}，点击切换为${modeLabel(nextMode(mode))}`;
}

/** 启动时同步一次（head 里的 theme-boot.js 已先跑过），并监听系统外观 */
export function initTheme(): ThemeMode {
  const mode = currentMode();
  applyMode(mode);

  const query = matchMedia('(prefers-color-scheme: dark)');
  query.addEventListener('change', () => {
    if (currentMode() === 'auto') applyMode('auto');
  });

  // 首帧不要过渡动画，避免加载时闪一下
  requestAnimationFrame(() => {
    requestAnimationFrame(() => document.documentElement.classList.remove('no-transition'));
  });

  return mode;
}
