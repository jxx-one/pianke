#!/usr/bin/env node
/**
 * 把一个 GitHub 仓库变量（R2_BUCKET_NAME）变成 wrangler 的 R2 绑定。
 *
 * - 变量有值：把 `// __R2_BINDING__` 标记替换成 r2_buckets，并给上一段配置补逗号
 * - 变量为空：标记留成注释，不绑定 R2（附件自动降级存 D1，≤2MB）
 *
 * 只改 CI 里的检出副本；仓库里的 wrangler.jsonc 保持干净。
 * 本地试： R2_BUCKET_NAME=notes-media node scripts/enable-r2.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CONFIG_PATH = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url));
const MARKER = '__R2_BINDING__';
const BINDING = 'MEDIA'; // 代码固定读 env.MEDIA，不要改
const BUCKET_PATTERN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** 去掉行注释与块注释（尊重字符串），用于写前自校验 */
function stripJsonc(text) {
  let out = '';
  let inString = false;
  let inLine = false;
  let inBlock = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];

    if (inLine) {
      if (char === '\n') {
        inLine = false;
        out += char;
      }
      continue;
    }
    if (inBlock) {
      if (char === '*' && next === '/') {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      out += char;
      if (char === '\\') {
        out += next;
        i += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === '/' && next === '/') {
      inLine = true;
      i += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      inBlock = true;
      i += 1;
      continue;
    }
    out += char;
  }
  return out;
}

const bucket = (process.env.R2_BUCKET_NAME ?? '').trim();
const raw = readFileSync(CONFIG_PATH, 'utf8');
const eol = raw.includes('\r\n') ? '\r\n' : '\n';
const lines = raw.split(/\r?\n/);
const index = lines.findIndex((line) => line.includes(MARKER));

if (index === -1) {
  console.error(`wrangler.jsonc 里找不到标记 ${MARKER}`);
  process.exit(1);
}
if (!bucket) {
  lines[index] = '  // 未设置 R2_BUCKET_NAME：不绑定 R2，附件降级存 D1（单文件 ≤2MB）';
  writeFileSync(CONFIG_PATH, lines.join(eol));
  console.log('未设置 R2_BUCKET_NAME，跳过 R2 绑定（附件走 D1）');
  process.exit(0);
}
if (!BUCKET_PATTERN.test(bucket)) {
  console.error(`R2_BUCKET_NAME 不合法：${bucket}（小写字母/数字/连字符，3–63 位）`);
  process.exit(1);
}

// 往上找最近一条「非空、非注释」的行，即上一个配置块的收尾 `}`，补逗号
const isSkippable = (line) => /^\s*(\/\/.*)?$/.test(line);
let cursor = index - 1;
while (cursor >= 0 && isSkippable(lines[cursor])) cursor -= 1;
if (cursor < 0 || !/\}\s*$/.test(lines[cursor])) {
  console.error(`无法在标记前定位到上一个配置块的结尾，请检查 wrangler.jsonc：${lines[cursor] ?? ''}`);
  process.exit(1);
}
lines[cursor] = `${lines[cursor].replace(/\s*$/, '')},`;
lines[index] = `  "r2_buckets": [\n    { "binding": "${BINDING}", "bucket_name": "${bucket}" }\n  ]`;

const next = lines.join(eol);

// 写前自校验：去掉注释后必须是合法 JSON，且绑定确实写进去了
try {
  const parsed = JSON.parse(stripJsonc(next));
  const binding = parsed.r2_buckets?.[0];
  if (binding?.binding !== BINDING || binding?.bucket_name !== bucket) {
    throw new Error('写入后的 r2_buckets 不符合预期');
  }
} catch (error) {
  console.error(`注入失败，wrangler.jsonc 未修改：${error.message}`);
  process.exit(1);
}

writeFileSync(CONFIG_PATH, next);
console.log(`已注入 R2 绑定：env.${BINDING} → ${bucket}`);
