#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const projectDir = __dirname;
const pkg = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8'));
const extId = `${pkg.publisher}.${pkg.name}`;
const folderName = `${extId}-${pkg.version}`;

const args = process.argv.slice(2);
const targetArgIdx = args.indexOf('--target');
const targetArg = targetArgIdx >= 0 ? args[targetArgIdx + 1] : '';
const skipHook = args.includes('--skip-hook');

const copyItems = ['package.json', 'extension.js', 'README.md', 'LICENSE', 'hooks'];

function getExtensionRoots() {
  const home = os.homedir();
  const candidates = [];
  if (!targetArg || targetArg === 'cursor') {
    candidates.push({ name: 'Cursor', dir: path.join(home, '.cursor', 'extensions') });
  }
  if (!targetArg || targetArg === 'vscode') {
    candidates.push({ name: 'VS Code', dir: path.join(home, '.vscode', 'extensions') });
  }
  return candidates.filter((item) => fs.existsSync(item.dir));
}

function installToRoot(root) {
  const targetDir = path.join(root.dir, folderName);

  // 清理同扩展旧版本目录
  for (const entry of fs.readdirSync(root.dir)) {
    if (entry.startsWith(`${extId}-`)) {
      fs.rmSync(path.join(root.dir, entry), { recursive: true, force: true });
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });
  for (const item of copyItems) {
    const src = path.join(projectDir, item);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(targetDir, item), { recursive: true });
    }
  }

  const hookPath = path.join(targetDir, 'hooks', 'cursor-selection-hook.js');
  if (fs.existsSync(hookPath) && process.platform !== 'win32') {
    fs.chmodSync(hookPath, 0o755);
  }

  const registryPath = path.join(root.dir, 'extensions.json');
  let list = [];
  if (fs.existsSync(registryPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      if (Array.isArray(parsed)) {
        list = parsed;
      }
    } catch {
      list = [];
    }
  }

  const filtered = list.filter((item) => !(item && item.identifier && item.identifier.id === extId));
  filtered.push({
    identifier: { id: extId },
    version: pkg.version,
    location: {
      $mid: 1,
      path: targetDir,
      scheme: 'file'
    },
    relativeLocation: folderName,
    metadata: {
      installedTimestamp: Date.now(),
      pinned: true,
      source: 'vsix'
    }
  });

  fs.writeFileSync(registryPath, JSON.stringify(filtered), 'utf8');
  console.log(`[OK] 已安装到 ${root.name}: ${targetDir}`);
  return hookPath;
}

function registerAgyHook(hookScriptPath) {
  const configDir = path.join(os.homedir(), '.gemini', 'config');
  const hooksJsonPath = path.join(configDir, 'hooks.json');
  fs.mkdirSync(configDir, { recursive: true });

  let config = {};
  if (fs.existsSync(hooksJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(hooksJsonPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        config = parsed;
      }
    } catch {
      config = {};
    }
  }

  const quotedPath = /\s/.test(hookScriptPath) ? `"${hookScriptPath}"` : hookScriptPath;
  config['cursor-selection-sync'] = {
    PreInvocation: [
      {
        type: 'command',
        command: `node ${quotedPath}`,
        timeout: 5
      }
    ]
  };

  fs.writeFileSync(hooksJsonPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  console.log(`[OK] 已注册 agy 全局钩子: ${hooksJsonPath}`);
}

function main() {
  const roots = getExtensionRoots();
  if (roots.length === 0) {
    console.error('[ERROR] 未找到 Cursor 或 VS Code 扩展目录，请先确认已安装对应编辑器。');
    process.exit(1);
  }

  let installedHookPath = '';
  for (const root of roots) {
    const hookPath = installToRoot(root);
    if (!installedHookPath || root.name === 'Cursor') {
      installedHookPath = hookPath;
    }
  }

  if (!skipHook && installedHookPath) {
    registerAgyHook(installedHookPath);
  }

  console.log('\n安装完成！请执行以下两步使其生效：');
  console.log('1. 在 Cursor / VS Code 中按 Cmd+Shift+P 执行 Developer: Reload Window');
  console.log('2. 重新启动终端中的 agy 会话');
}

main();
