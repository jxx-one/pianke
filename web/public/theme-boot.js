/* 首帧前同步决定主题（放在 <head>，parser-blocking），避免深色模式闪白。
   与 src/theme.ts 的规则保持一致：URL 调试参数 > localStorage > 浅色。 */
(function () {
  try {
    var params = new URLSearchParams(location.search);
    var override = params.get('theme');
    var stored = localStorage.getItem('ui-theme');
    var mode =
      override === 'light' || override === 'dark' || override === 'auto'
        ? override
        : stored === 'light' || stored === 'dark' || stored === 'auto'
          ? stored
          : 'light';
    var dark = mode === 'dark' || (mode === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    var root = document.documentElement;
    root.dataset.theme = dark ? 'dark' : 'light';
    root.dataset.themeMode = mode;
  } catch (error) {
    document.documentElement.dataset.theme = 'light';
  }
})();
