/** 统一线性图标（18px 视觉尺寸，currentColor 跟随文字色），不用 emoji */
const wrap = (body: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

export const icon = {
  plus: wrap('<path d="M12 5.5v13M5.5 12h13" />'),
  search: wrap('<circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" />'),
  more: wrap(
    '<circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none" />',
  ),
  list: wrap(
    '<path d="M9 6.5h12M9 12h12M9 17.5h12" /><circle cx="4.5" cy="6.5" r="1.1" fill="currentColor" stroke="none" /><circle cx="4.5" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="4.5" cy="17.5" r="1.1" fill="currentColor" stroke="none" />',
  ),
  table: wrap('<rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M3 9.5h18M3 14.5h18M9.5 9.5v10M15 9.5v10" />'),
  alignLeft: wrap('<path d="M4 6h16M4 12h10M4 18h13" />'),
  alignCenter: wrap('<path d="M4 6h16M7 12h10M5.5 18h13" />'),
  alignRight: wrap('<path d="M4 6h16M10 12h10M7 18h13" />'),
  smile: wrap('<circle cx="12" cy="12" r="8.5" /><path d="M8.8 14.2a4.2 4.2 0 006.4 0" /><circle cx="9.4" cy="10" r=".9" fill="currentColor" stroke="none" /><circle cx="14.6" cy="10" r=".9" fill="currentColor" stroke="none" />'),
  image: wrap(
    '<rect x="3" y="4.5" width="18" height="15" rx="2.5" /><circle cx="8.5" cy="10" r="1.6" /><path d="M4 17l4.6-4.6a2 2 0 012.8 0L16 17" /><path d="M14.5 15.2l1.9-1.9a2 2 0 012.8 0L20 14" />',
  ),
  video: wrap('<rect x="3" y="5.5" width="12.5" height="13" rx="2.5" /><path d="M15.5 10.5l5-2.8v8.6l-5-2.8z" />'),
  file: wrap(
    '<path d="M20.4 11.6l-8.2 8.2a5 5 0 01-7.1-7.1l8.2-8.2a3.4 3.4 0 014.8 4.8l-8.2 8.2a1.7 1.7 0 01-2.4-2.4l7.5-7.5" />',
  ),
  pin: wrap('<path d="M9.5 3.5h5v5.2l3 3V14h-11v-2.3l3-3V3.5z" /><path d="M12 14v6.5" />'),
  pencil: wrap('<path d="M4 20h4L20 8a2.8 2.8 0 10-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" />'),
  copy: wrap('<rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 5.5v-1a2 2 0 00-2-2h-9a2 2 0 00-2 2v9a2 2 0 002 2h1" />'),
  palette: wrap(
    '<path d="M12 3.5a8.5 8.5 0 100 17c1.3 0 2-.9 2-2 0-1.4-1.2-1.6-1.2-2.8 0-1 .8-1.7 1.9-1.7h1.6a3.2 3.2 0 003.2-3.2c0-4-3.7-7.3-7.5-7.3z" /><circle cx="8" cy="10" r="1.1" fill="currentColor" stroke="none" /><circle cx="12" cy="7.5" r="1.1" fill="currentColor" stroke="none" /><circle cx="15.8" cy="9.5" r="1.1" fill="currentColor" stroke="none" />',
  ),
  archive: wrap('<rect x="3" y="4.5" width="18" height="4" rx="1.2" /><path d="M5 8.5V19a1.5 1.5 0 001.5 1.5h11A1.5 1.5 0 0019 19V8.5" /><path d="M10 12.5h4" />'),
  trash: wrap('<path d="M4.5 7h15" /><path d="M9.5 7V4.8h5V7" /><path d="M6.5 7l.8 12.3a1.5 1.5 0 001.5 1.4h6.4a1.5 1.5 0 001.5-1.4L17.5 7" />'),
  sun: wrap(
    '<circle cx="12" cy="12" r="4" /><path d="M12 2.8v2M12 19.2v2M4.7 4.7l1.4 1.4M17.9 17.9l1.4 1.4M2.8 12h2M19.2 12h2M4.7 19.3l1.4-1.4M17.9 6.1l1.4-1.4" />',
  ),
  moon: wrap('<path d="M20 14.5A8.2 8.2 0 019.5 4 8.5 8.5 0 1020 14.5z" />'),
  monitor: wrap('<rect x="3" y="4.5" width="18" height="12" rx="2" /><path d="M9 20.5h6M12 16.5v4" />'),
  logout: wrap('<path d="M14 8V5.5A1.5 1.5 0 0012.5 4H6a1.5 1.5 0 00-1.5 1.5v13A1.5 1.5 0 006 20h6.5a1.5 1.5 0 001.5-1.5V16" /><path d="M9.5 12H21" /><path d="M17.5 8.5L21 12l-3.5 3.5" />'),
  download: wrap('<path d="M12 4v10.5" /><path d="M7.5 10.5L12 15l4.5-4.5" /><path d="M4.5 19.5h15" />'),
  warning: wrap('<circle cx="12" cy="12" r="8.5" /><path d="M12 8v5" /><circle cx="12" cy="16.2" r="1" fill="currentColor" stroke="none" />'),
  note: wrap('<path d="M5 4.5h14v10L14.5 19H5z" /><path d="M14.5 19v-4.5H19" /><path d="M8.5 8.5h7M8.5 11.5h4" />'),
  close: wrap('<path d="M6 6l12 12M18 6L6 18" />'),
  menu: wrap('<path d="M4 7h16M4 12h16M4 17h16" />'),
  settings: wrap(
    '<circle cx="12" cy="12" r="3" /><path d="M19.4 14.5a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-1.8-.3 1.6 1.6 0 00-1 1.5v.2a2 2 0 11-4 0v-.1a1.6 1.6 0 00-1-1.5 1.6 1.6 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.6 1.6 0 00.3-1.8 1.6 1.6 0 00-1.5-1H3a2 2 0 110-4h.1a1.6 1.6 0 001.5-1 1.6 1.6 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.6 1.6 0 001.8.3H9a1.6 1.6 0 001-1.5V3a2 2 0 114 0v.1a1.6 1.6 0 001 1.5 1.6 1.6 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.6 1.6 0 00-.3 1.8V9a1.6 1.6 0 001.5 1h.2a2 2 0 110 4h-.1a1.6 1.6 0 00-1.5 1z" />',
  ),
  check: wrap('<path d="M5 12.5l4.5 4.5L19 7.5" />'),
  user: wrap('<circle cx="12" cy="8.5" r="3.6" /><path d="M4.5 20a7.5 7.5 0 0115 0" />'),
} as const;

export type IconName = keyof typeof icon;

