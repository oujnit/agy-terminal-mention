# agy Terminal Mention

让 Cursor 或 VS Code 终端中运行的 `agy` CLI 拥有接近原生 IDE 集成的选区引用体验，无论是写代码还是写小说段落都同样顺手。

## 核心特性

1. **选中即自动识别，无需手动填路径**
   - 在编辑器中选中任意代码或文本段落，扩展会将文件路径、起止行号与实时选区内容同步到本地状态文件，并在右下角状态栏显示 `agy 选区: N 行`。
   - 切到终端直接对 `agy` 提问并回车，内置的 `PreInvocation` 钩子会自动把当前选区注入本轮上下文，并在终端里显示一行 `已自动识别 Cursor 选区` 提示。
   - 同一轮对话内自动去重，不会在多次工具调用间重复注入；取消选中或关闭文件时自动清空。

2. **一键快捷键插入引用**
   - 选中内容后按 `Cmd+Alt+A`，或在编辑器与文件树右键菜单选择 **agy: 引用选区到 agy 终端**，自动把 `@相对路径#L起-止 ` 写入运行中的 `agy` 终端输入框，不自动回车。
   - 按 `Cmd+Alt+Shift+A` 或右键选择 **agy: 引用选区及原文到 agy 终端**，通过终端安全粘贴模式把路径行号与选中原文一并送入输入框。

3. **智能识别 `agy` 终端与一键打开**
   - 自动扫描终端进程树，哪怕是你自己在底部终端手动输入的 `agy`，也能精准定位到对应终端。
   - 点击编辑器右上角终端图标或在命令面板执行 **agy: 打开 agy 终端**，可在右侧分屏或底部面板快速启动 `agy`。

## 快速安装

环境要求：Node.js 18 及以上、已安装 `agy` CLI 与 Cursor 或 VS Code。

```bash
git clone https://github.com/oujnit/agy-terminal-mention.git
cd agy-terminal-mention
node install.js
```

安装脚本会自动完成以下工作：
- 将扩展安装到本机的 Cursor 与 VS Code 本地扩展目录并写入注册表
- 自动合并注册 `cursor-selection-sync` 钩子到 `~/.gemini/config/hooks.json`，保留你原有的其他钩子配置

如只想安装到 Cursor，可运行 `node install.js --target cursor`；如不需要自动识别钩子，可加 `--skip-hook` 参数。

安装完成后：
1. 在 Cursor 中按 `Cmd+Shift+P` 执行 **Developer: Reload Window**
2. 重启终端里的 `agy` 会话即可生效

## 快捷键与命令

| 功能 | macOS 快捷键 | Windows / Linux 快捷键 |
| :--- | :--- | :--- |
| 引用选区到 `agy` 终端 | `Cmd+Alt+A` | `Ctrl+Alt+A` |
| 引用选区及原文到 `agy` 终端 | `Cmd+Alt+Shift+A` | `Ctrl+Alt+Shift+A` |
| 切换选区自动同步 | 点击右下角状态栏图标或命令面板 | 点击右下角状态栏图标或命令面板 |
| 打开 `agy` 终端 | 编辑器右上角图标或命令面板 | 编辑器右上角图标或命令面板 |

## 可选配置

在 Cursor 设置中搜索 `agyTerminalMention` 即可调整：

- `agyTerminalMention.autoSyncSelection`：是否开启选区自动同步给 `agy` 钩子，默认开启
- `agyTerminalMention.maxSyncedChars`：自动同步的最大字符数，默认 `20000`
- `agyTerminalMention.command`：打开终端时的启动命令，默认 `agy`
- `agyTerminalMention.terminalLocation`：打开终端的位置，可选 `editor` 右侧分屏或 `panel` 底部面板
- `agyTerminalMention.trailingSpace`：手动插入 `@路径` 后是否追加空格，默认开启
- `agyTerminalMention.focusTerminal`：手动发送引用后是否聚焦到终端，默认开启

## 许可证

MIT
