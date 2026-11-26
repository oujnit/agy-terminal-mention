'use strict';

const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const SELECTION_STATE_FILE = path.join(os.homedir(), '.agy-cursor-selection.json');

/**
 * 将路径统一转换为正斜杠格式。
 * @param {string} fsPath
 * @returns {string}
 */
function normalizePath(fsPath) {
  return fsPath.replace(/\\/g, '/');
}

/**
 * 计算相对于工作区根目录的路径；不在工作区内时返回绝对路径。
 * @param {string} fsPath
 * @param {string | undefined} workspaceRoot
 * @returns {string}
 */
function toRelativePath(fsPath, workspaceRoot) {
  const normalized = normalizePath(fsPath);
  if (!workspaceRoot) {
    return normalized;
  }
  const root = normalizePath(workspaceRoot).replace(/\/+$/, '');
  const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
  const targetCmp = caseInsensitive ? normalized.toLowerCase() : normalized;
  const rootCmp = caseInsensitive ? root.toLowerCase() : root;

  if (targetCmp === rootCmp || !targetCmp.startsWith(`${rootCmp}/`)) {
    return normalized;
  }
  return normalized.slice(root.length + 1);
}

/**
 * 计算选区对应的 1-based 行号范围，处理选整行时光标落在下一行第 0 列的情况。
 * @param {vscode.Selection} selection
 * @returns {{ startLine: number, endLine: number, lineCount: number }}
 */
function getSelectionLineRange(selection) {
  const startLine = selection.start.line + 1;
  let endLine = selection.end.line + 1;
  if (!selection.isEmpty && selection.end.character === 0 && selection.end.line > selection.start.line) {
    endLine = selection.end.line;
  }
  return { startLine, endLine, lineCount: Math.max(1, endLine - startLine + 1) };
}

/**
 * 生成 @相对路径#L起-止 引用字符串。
 * @param {vscode.Uri} uri
 * @param {vscode.Selection | undefined} selection
 * @returns {string}
 */
function buildMention(uri, selection) {
  const folder = vscode.workspace.getWorkspaceFolder(uri) || vscode.workspace.workspaceFolders?.[0];
  const relPath = toRelativePath(uri.fsPath, folder?.uri.fsPath);
  const quoted = /\s/.test(relPath) ? `@"${relPath}"` : `@${relPath}`;

  if (!selection || selection.isEmpty) {
    return quoted;
  }
  const { startLine, endLine } = getSelectionLineRange(selection);
  const range = startLine === endLine ? `#L${startLine}` : `#L${startLine}-${endLine}`;
  return `${quoted}${range}`;
}

/**
 * 原子写入选区状态 JSON，避免 agy 钩子读到半截内容。
 * @param {Record<string, unknown>} payload
 */
function writeSelectionState(payload) {
  try {
    const tmpPath = `${SELECTION_STATE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, SELECTION_STATE_FILE);
  } catch {
    // 忽略偶发磁盘冲突，不影响编辑器正常使用
  }
}

/**
 * 清空已同步的选区状态。
 */
function clearSelectionState() {
  writeSelectionState({
    version: 1,
    isEmpty: true,
    updatedAt: Date.now()
  });
}

/**
 * 读取当前系统进程表，用于判断终端的进程树中是否正在运行 agy。
 * @returns {Promise<Array<{ pid: number, ppid: number, comm: string, args: string }>>}
 */
function listProcesses() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      resolve([]);
      return;
    }
    execFile('ps', ['-eo', 'pid=,ppid=,comm=,args='], { timeout: 1000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) {
        resolve([]);
        return;
      }
      const rows = [];
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const match = trimmed.match(/^(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/);
        if (!match) continue;
        rows.push({
          pid: Number(match[1]),
          ppid: Number(match[2]),
          comm: match[3],
          args: match[4] || ''
        });
      }
      resolve(rows);
    });
  });
}

/**
 * 判断以 rootPid 为根的进程树中是否包含 agy 进程。
 * @param {number} rootPid
 * @param {Array<{ pid: number, ppid: number, comm: string, args: string }>} processes
 * @returns {boolean}
 */
function hasAgyInProcessTree(rootPid, processes) {
  const childrenMap = new Map();
  const procMap = new Map();
  for (const p of processes) {
    procMap.set(p.pid, p);
    if (!childrenMap.has(p.ppid)) {
      childrenMap.set(p.ppid, []);
    }
    childrenMap.get(p.ppid).push(p.pid);
  }

  const queue = [rootPid];
  const visited = new Set();
  while (queue.length > 0) {
    const pid = queue.shift();
    if (visited.has(pid)) continue;
    visited.add(pid);

    const proc = procMap.get(pid);
    if (proc) {
      const base = proc.comm.split('/').pop().toLowerCase();
      if (base === 'agy' || /(^|[\s/])agy(\s|$)/.test(proc.args)) {
        return true;
      }
    }
    const children = childrenMap.get(pid);
    if (children) {
      for (const c of children) {
        queue.push(c);
      }
    }
  }
  return false;
}

/**
 * 查找正在运行 agy 的终端；优先匹配当前活跃终端，其次按进程树和终端名称匹配。
 * @returns {Promise<{ terminal: vscode.Terminal | undefined, matchedByAgy: boolean }>}
 */
async function findAgyTerminal() {
  const terminals = vscode.window.terminals;
  if (!terminals || terminals.length === 0) {
    return { terminal: undefined, matchedByAgy: false };
  }

  const active = vscode.window.activeTerminal;
  const ordered = active
    ? [active, ...terminals.filter((t) => t !== active)]
    : [...terminals];

  const processes = await listProcesses();
  if (processes.length > 0) {
    for (const t of ordered) {
      const pid = await t.processId;
      if (pid && hasAgyInProcessTree(pid, processes)) {
        return { terminal: t, matchedByAgy: true };
      }
    }
  }

  for (const t of ordered) {
    if (/\bagy\b/i.test(t.name)) {
      return { terminal: t, matchedByAgy: true };
    }
  }

  return { terminal: active || terminals[terminals.length - 1], matchedByAgy: false };
}

/**
 * 向终端发送文本而不自动回车；多行内容使用 bracketed paste 包裹以避免误触发提交。
 * @param {vscode.Terminal} terminal
 * @param {string} text
 * @param {boolean} focusTerminal
 */
function sendToTerminal(terminal, text, focusTerminal) {
  terminal.show(!focusTerminal);
  if (text.includes('\n')) {
    terminal.sendText(`\x1b[200~${text}\x1b[201~`, false);
  } else {
    terminal.sendText(text, false);
  }
}

/**
 * 在 Cursor 中打开一个新的 agy 终端。
 * @returns {vscode.Terminal}
 */
function openAgyTerminal() {
  const config = vscode.workspace.getConfiguration('agyTerminalMention');
  const command = (config.get('command', 'agy') || 'agy').trim();
  const locationSetting = config.get('terminalLocation', 'editor');

  const location = locationSetting === 'panel'
    ? vscode.TerminalLocation.Panel
    : { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false };

  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const terminal = vscode.window.createTerminal({
    name: 'agy',
    cwd,
    location
  });
  terminal.show(false);
  terminal.sendText(command, true);
  return terminal;
}

/**
 * 执行手动引用发送逻辑。
 * @param {vscode.Uri | undefined} resourceUri
 * @param {boolean} includeText
 */
async function handleInsertMention(resourceUri, includeText) {
  const editor = vscode.window.activeTextEditor;
  let targetUri = resourceUri instanceof vscode.Uri ? resourceUri : undefined;
  let selection;
  let selectedText = '';

  if (!targetUri) {
    if (!editor) {
      void vscode.window.showInformationMessage('请先打开一个文件再引用到 agy 终端。');
      return;
    }
    targetUri = editor.document.uri;
    selection = editor.selection;
    if (includeText && !selection.isEmpty) {
      selectedText = editor.document.getText(selection);
    }
  }

  const config = vscode.workspace.getConfiguration('agyTerminalMention');
  const trailingSpace = config.get('trailingSpace', true);
  const focusTerminal = config.get('focusTerminal', true);

  const mention = buildMention(targetUri, selection);
  let payload = mention;
  if (includeText && selectedText) {
    payload = `${mention}\n${selectedText}\n`;
  } else if (trailingSpace) {
    payload = `${mention} `;
  }

  const { terminal } = await findAgyTerminal();
  if (!terminal) {
    await vscode.env.clipboard.writeText(payload);
    void vscode.window.showInformationMessage(`未找到运行中的终端，已复制到剪贴板：${mention}`);
    return;
  }

  sendToTerminal(terminal, payload, focusTerminal);
}

/**
 * 创建选区自动同步管理器与状态栏指示器。
 * @param {vscode.ExtensionContext} context
 */
function setupSelectionSync(context) {
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = 'agy-terminal-mention.toggleAutoSync';
  context.subscriptions.push(statusBar);

  let debounceTimer;
  let lastSyncedFilePath = '';

  function isAutoSyncEnabled() {
    return vscode.workspace.getConfiguration('agyTerminalMention').get('autoSyncSelection', true);
  }

  function updateStatusBar(info) {
    if (!isAutoSyncEnabled()) {
      statusBar.text = '$(circle-slash) agy 同步已暂停';
      statusBar.tooltip = '点击开启 Cursor 选区自动同步给 agy';
      statusBar.show();
      return;
    }
    if (!info || info.isEmpty) {
      statusBar.hide();
      return;
    }
    const rangeLabel = info.startLine === info.endLine
      ? `L${info.startLine}`
      : `L${info.startLine}-${info.endLine}`;
    statusBar.text = `$(link) agy 选区: ${info.lineCount} 行`;
    statusBar.tooltip = `已同步给 agy 终端：${info.relativePath}#${rangeLabel}，点击可暂停自动同步`;
    statusBar.show();
  }

  function syncEditor(editor) {
    if (!isAutoSyncEnabled()) {
      clearSelectionState();
      updateStatusBar(null);
      return;
    }
    if (!editor || editor.document.uri.scheme !== 'file') {
      return;
    }
    const selection = editor.selection;
    if (!selection || selection.isEmpty) {
      lastSyncedFilePath = '';
      clearSelectionState();
      updateStatusBar({ isEmpty: true });
      return;
    }

    const uri = editor.document.uri;
    const folder = vscode.workspace.getWorkspaceFolder(uri) || vscode.workspace.workspaceFolders?.[0];
    const workspaceRoot = folder?.uri.fsPath || '';
    const filePath = normalizePath(uri.fsPath);
    const relativePath = toRelativePath(uri.fsPath, workspaceRoot);
    const { startLine, endLine, lineCount } = getSelectionLineRange(selection);

    const maxChars = Math.max(
      500,
      Number(vscode.workspace.getConfiguration('agyTerminalMention').get('maxSyncedChars', 20000)) || 20000
    );
    const rawText = editor.document.getText(selection);
    const truncated = rawText.length > maxChars;
    const selectedText = truncated ? rawText.slice(0, maxChars) : rawText;

    const hash = crypto
      .createHash('sha1')
      .update(`${filePath}:${startLine}-${endLine}:${rawText.length}:${selectedText.slice(0, 200)}:${selectedText.slice(-200)}`)
      .digest('hex')
      .slice(0, 12);

    const payload = {
      version: 1,
      isEmpty: false,
      filePath,
      relativePath,
      workspaceRoot: workspaceRoot ? normalizePath(workspaceRoot) : '',
      languageId: editor.document.languageId || '',
      startLine,
      endLine,
      lineCount,
      charCount: rawText.length,
      truncated,
      selectedText,
      selectionId: hash,
      updatedAt: Date.now()
    };

    lastSyncedFilePath = filePath;
    writeSelectionState(payload);
    updateStatusBar(payload);
  }

  function scheduleSync(editor) {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      syncEditor(editor);
    }, 150);
  }

  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection((event) => {
      scheduleSync(event.textEditor);
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      // 切换焦点到终端面板时 editor 可能为 undefined，此时保留原选区不清空
      if (editor && editor.document.uri.scheme === 'file') {
        scheduleSync(editor);
      }
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === 'file' && normalizePath(doc.uri.fsPath) === lastSyncedFilePath) {
        lastSyncedFilePath = '';
        clearSelectionState();
        updateStatusBar({ isEmpty: true });
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('agyTerminalMention.autoSyncSelection')) {
        syncEditor(vscode.window.activeTextEditor);
      }
    }),
    vscode.commands.registerCommand('agy-terminal-mention.toggleAutoSync', async () => {
      const config = vscode.workspace.getConfiguration('agyTerminalMention');
      const next = !config.get('autoSyncSelection', true);
      await config.update('autoSyncSelection', next, vscode.ConfigurationTarget.Global);
      syncEditor(vscode.window.activeTextEditor);
      void vscode.window.showInformationMessage(
        next ? '已开启 Cursor 选区自动同步给 agy。' : '已暂停 Cursor 选区自动同步给 agy。'
      );
    }),
    new vscode.Disposable(() => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
    })
  );

  // 启动时同步一次当前已选中的内容
  syncEditor(vscode.window.activeTextEditor);
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('agy-terminal-mention.insertMention', (uri) =>
      handleInsertMention(uri, false)
    ),
    vscode.commands.registerCommand('agy-terminal-mention.insertMentionWithText', (uri) =>
      handleInsertMention(uri, true)
    ),
    vscode.commands.registerCommand('agy-terminal-mention.openTerminal', () => {
      openAgyTerminal();
    })
  );

  setupSelectionSync(context);
}

function deactivate() {
  clearSelectionState();
}

module.exports = {
  activate,
  deactivate,
  buildMention,
  toRelativePath,
  getSelectionLineRange,
  SELECTION_STATE_FILE
};
