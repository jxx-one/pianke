#!/usr/bin/env node
/**
 * 把 GitHub Secret 里的 D1 database_id 写进 wrangler.jsonc。
 * 仓库里只保留占位 UUID，真实 ID 只在 CI 运行时注入，避免硬编码。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PLACEHOLDER = '00000000-0000-0000-0000-000000000000';
const CONFIG_PATH = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url));

const raw = process.env.D1_DATABASE_ID?.trim();

if (!raw) {
  console.error('缺少环境变量 D1_DATABASE_ID（应在 GitHub Secrets 中配置）');
  process.exit(1);
}

if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
  console.error(`D1_DATABASE_ID 格式不正确：${raw}`);
  process.exit(1);
}

const source = readFileSync(CONFIG_PATH, 'utf8');
const updated = source.replace(/"database_id"\s*:\s*"[^"]*"/, `"database_id": "${raw}"`);

if (updated === source && !source.includes(raw)) {
  console.error('未在 wrangler.jsonc 中找到 database_id 字段');
  process.exit(1);
}

writeFileSync(CONFIG_PATH, updated);
console.log(`已注入 D1 database_id: ${raw.slice(0, 8)}…${raw.slice(-4)}`);
