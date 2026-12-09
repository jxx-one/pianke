import './style.css';
import { initTheme } from './theme';
import { parseSharePath } from './share-url';
import { mountSharePage } from './share-view';

/** 分享页入口：/s/<token> 或自定义前缀（如 /p/<token>）都走这里 */
const rootEl = document.querySelector<HTMLDivElement>('#share');
if (!rootEl) throw new Error('找不到 #share 挂载点');

initTheme();

const parsed = parseSharePath(location.pathname);
const fallback = decodeURIComponent(location.pathname.replace(/^\/+/, '').replace(/\/+$/, ''));
mountSharePage(rootEl, parsed?.token ?? fallback);
