/**
 * 便笺纸自定义颜色：把 #rrggbb 变成一组 CSS 变量
 * （--paper 纸色、--paper-ink 墨色、--paper-accent 列表色条）
 */

export function normalizeHex(value: string): string | null {
  const raw = value.trim();
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    const c = raw.slice(1);
    return `#${c[0]}${c[0]}${c[1]}${c[1]}${c[2]}${c[2]}`.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toLowerCase();
  return null;
}

export function isHexColor(value: string): boolean {
  return normalizeHex(value) !== null;
}

function toRgb(hex: string): [number, number, number] {
  const normalized = normalizeHex(hex) ?? '#000000';
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/** 相对亮度（0–1），用于决定墨色取深还是浅 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 纸色 → 正文墨色 */
export function inkFor(hex: string): string {
  return relativeLuminance(hex) > 0.42 ? '#23262b' : '#f3f5f9';
}

/** 纸色 → 列表色条（加深一档，浅色纸上也看得见） */
export function accentFor(hex: string): string {
  const [r, g, b] = toRgb(hex);
  return toHex(r * 0.72, g * 0.72, b * 0.72);
}

export interface ColorVars {
  paper: string;
  ink: string;
  accent: string;
}

export function colorVars(value: string): ColorVars | null {
  const hex = normalizeHex(value);
  if (!hex) return null;
  return { paper: hex, ink: inkFor(hex), accent: accentFor(hex) };
}

/** 生成内联 style（列表项、便笺纸都用它） */
export function colorStyleAttribute(value: string): string {
  const vars = colorVars(value);
  if (!vars) return '';
  return ` style="--paper: ${vars.paper}; --paper-ink: ${vars.ink}; --paper-accent: ${vars.accent}"`;
}

/** 预设色盘（点一下就换） */
export const PALETTE = [
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#84cc16',
  '#10b981',
  '#06b6d4',
  '#3b82f6',
  '#6366f1',
  '#8b5cf6',
  '#d946ef',
  '#ec4899',
  '#78716c',
];
