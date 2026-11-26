#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const SELECTION_FILE = path.join(os.homedir(), '.agy-cursor-selection.json');
const DEDUP_FILE = path.join(os.tmpdir(), 'agy-cursor-selection-hook-dedup.json');

// 同工作区选区有效期 2 小时，跨目录外部文件有效期 20 分钟
const SAME_WORKSPACE_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const EXTERNAL_FILE_MAX_AGE_MS = 20 * 60 * 1000;

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonSafe(filePath, data) {
  try {
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {
    // 忽略临时状态写入失败
  }
}

function normalizePath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
}

function isFileInsideAnyRoot(filePath, roots) {
  const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32';
  const target = caseInsensitive ? normalizePath(filePath).toLowerCase() : normalizePath(filePath);
  for (const r of roots) {
    if (!r) continue;
    const root = caseInsensitive ? normalizePath(r).toLowerCase() : normalizePath(r);
    if (target === root || target.startsWith(`${root}/`)) {
      return true;
    }
  }
  return false;
}

function readStdin() {
  return new Promise((resolve) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
    });
    process.stdin.on('end', () => resolve(buf));
    process.stdin.on('error', () => resolve(''));
  });
}

async function main() {
  const rawInput = await readStdin();
  let hookInput = {};
  try {
    hookInput = rawInput ? JSON.parse(rawInput) : {};
  } catch {
    hookInput = {};
  }

  const selection = readJsonSafe(SELECTION_FILE);
  if (!selection || selection.isEmpty || !selection.filePath || !selection.selectedText) {
    process.stdout.write('{}');
    return;
  }

  const now = Date.now();
  const ageMs = now - Number(selection.updatedAt || 0);
  const roots = [
    ...(Array.isArray(hookInput.workspacePaths) ? hookInput.workspacePaths : []),
    hookInput.cwd
  ].filter(Boolean);

  const inWorkspace = roots.length > 0 && isFileInsideAnyRoot(selection.filePath, roots);
  const maxAge = inWorkspace ? SAME_WORKSPACE_MAX_AGE_MS : EXTERNAL_FILE_MAX_AGE_MS;
  if (ageMs < 0 || ageMs > maxAge) {
    process.stdout.write('{}');
    return;
  }

  // 按会话与用户最新输入去重：确保同一轮工具循环中只在第一次模型调用前注入一次
  const conversationId = String(hookInput.conversationId || 'default');
  const lastUserInput = String(hookInput.lastUserInput || '');
  const turnKey = `${lastUserInput}::${selection.selectionId || selection.updatedAt}`;

  const dedupMap = readJsonSafe(DEDUP_FILE) || {};
  if (dedupMap[conversationId] === turnKey) {
    process.stdout.write('{}');
    return;
  }

  // 清理过大的去重记录表
  const keys = Object.keys(dedupMap);
  if (keys.length > 100) {
    for (const k of keys.slice(0, keys.length - 50)) {
      delete dedupMap[k];
    }
  }
  dedupMap[conversationId] = turnKey;
  writeJsonSafe(DEDUP_FILE, dedupMap);

  const displayPath = inWorkspace && selection.relativePath
    ? selection.relativePath
    : selection.filePath;
  const lineRange = selection.startLine === selection.endLine
    ? `L${selection.startLine}`
    : `L${selection.startLine}-${selection.endLine}`;
  const lang = selection.languageId || '';
  const truncateNote = selection.truncated
    ? '\n提示：该选区内容较长已做截断，如需完整全文请直接按路径和行号读取文件。'
    : '';

  const systemMessage = [
    '以下是用户当前在 Cursor 编辑器中选中的内容，由本地扩展自动同步：',
    `文件：${displayPath}`,
    `绝对路径：${selection.filePath}`,
    `行号：${lineRange}，共 ${selection.lineCount || 1} 行`,
    '',
    `\`\`\`${lang}`,
    selection.selectedText,
    '```',
    truncateNote,
    '当用户的提问指代这段内容、此处、选中部分或当前段落时，请直接结合以上选区作答；如果提问与该选区明显无关，请忽略此选区。'
  ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n');

  const userMarkdown = `> 已自动识别 Cursor 选区：\`${displayPath}#${lineRange}\` 共 ${selection.lineCount || 1} 行`;

  const response = {
    injectSteps: [
      {
        systemMessage: {
          systemMessage,
          metadata: {
            user_markdown: userMarkdown
          }
        }
      }
    ]
  };

  process.stdout.write(JSON.stringify(response));
}

main().catch(() => {
  process.stdout.write('{}');
});
