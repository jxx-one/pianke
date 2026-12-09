import type { Env } from './types';
import { createNote, deriveTitle, exportAllNotes, normalizeTags } from './db';
import { loadSettings } from './settings';
import { buildBackupPayload } from './backup';

/** 导出 / 导入（JSON），导入后自动生成版本快照 */
export interface ImportedNote {
  content?: unknown;
  title?: unknown;
  color?: unknown;
  tags?: unknown;
  pinned?: unknown;
  archived?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ImportResult {
  imported: number;
  skipped: number;
}

const COLORS = ['yellow', 'green', 'pink', 'purple', 'blue', 'gray'];

export async function exportPayload(env: Env): Promise<string> {
  const settings = await loadSettings(env);
  const notes = await exportAllNotes(env.DB);
  return buildBackupPayload(settings.siteName, notes);
}

export async function importNotes(
  env: Env,
  payload: unknown,
  mode: 'merge' | 'replace',
): Promise<ImportResult> {
  const root = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const items = Array.isArray(root.notes) ? (root.notes as ImportedNote[]) : Array.isArray(payload) ? (payload as ImportedNote[]) : null;
  if (!items) throw new Error('导入文件格式不正确：需要 { notes: [...] }');

  if (mode === 'replace') {
    await env.DB.prepare('DELETE FROM notes').run();
  }

  let imported = 0;
  let skipped = 0;
  for (const item of items) {
    const content = typeof item.content === 'string' ? item.content : '';
    if (!content && typeof item.title !== 'string') {
      skipped += 1;
      continue;
    }
    const color =
    typeof item.color === 'string' && (COLORS.includes(item.color) || /^#[0-9a-fA-F]{6}$/.test(item.color))
      ? item.color.toLowerCase()
      : 'gray';
    await createNote(env.DB, {
      content,
      title: typeof item.title === 'string' && item.title ? item.title : deriveTitle(content),
      color,
      tags: normalizeTags(item.tags),
      pinned: item.pinned === true,
      archived: item.archived === true,
    });
    imported += 1;
  }

  return { imported, skipped };
}


