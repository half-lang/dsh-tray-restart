# dsh-tray-restart

给 DeepSeek Harness 的系统托盘菜单加一个 **重启** 选项。

DSH 的托盘菜单现在只有「打开」和「退出」。这个工具在两者之间插入一行「重启」，
一次右键就能完整重启，不用先退出再手动启动。

```
托盘图标 → 右键
┌──────────────────┐
│ 打开 DeepSeek…   │
├──────────────────┤
│ 重启             │  ← 新增
├──────────────────┤
│ 退出 DeepSeek…   │
└──────────────────┘
```

## 为什么不是插件

托盘图标属于 **Electron 主进程**（`@deepseek-ai/dsh-desktop` 的 `lib/main.js`）。
DSH 插件只能运行在 Host 的 Node 进程或浏览器渲染进程里，两者都碰不到 `Tray`、
`Menu` 和 `app.relaunch()`；宿主也没有提供重启的 IPC 通道。所以任何 Web 插件都
做不到这件事。

因此本工具直接修改打包后的外壳，做法刻意保守：

- 只改 `resources/app.asar` 里的 **一个文件**（`lib/main.js`）；
- 只做 **插入**，并复用外壳自带的 `restartApplication` 文案（八种语言都有），
  不修改任何语言表；
- 动手前先留一份 **校验过的备份**；
- `restore` 能把安装恢复成 **逐字节一致** 的原样。

## 环境要求

- Windows 上的 DeepSeek Harness **桌面版**（托盘只在 Windows 创建）。
- Node.js 20 或更高版本。
- 执行 `apply` 时应用必须 **完全关闭**。

已针对 `@deepseek-ai/dsh-desktop` 0.2.2-rc.5 验证。

## 用法

```powershell
# 1. 先看状态，不做任何修改
node bin/dsh-tray-restart.js status --app "C:\Program Files\DeepSeek Harness\resources"

# 2. 完全退出 DeepSeek Harness（顺便看一眼托盘里有没有残留图标）

# 3. 打补丁
node bin/dsh-tray-restart.js apply --app "C:\Program Files\DeepSeek Harness\resources"

# 4. 启动 DeepSeek Harness，右键托盘图标
```

`--app` 指向包含 `app.asar` 的目录。省略时工具会依次搜索当前目录、可执行文件目录
及其上级目录；如果找到多个安装，它会报错要求你用 `--app` 指定，不会瞎猜。

### 命令

| 命令 | 作用 |
| --- | --- |
| `status` | 显示安装位置、外壳版本、补丁状态和备份。只读。 |
| `apply` | 备份 `app.asar`，插入托盘选项，重新读取归档进行校验。 |
| `restore` | 把备份复制回去并校验哈希。 |
| `verify` | 重新读取归档，确认补丁存在且可回滚。 |

退出码：`0` 成功，`1` 失败，`2` 表示 `verify` 发现补丁缺失。

## 补丁改了什么

`lib/main.js` 里两处插入：

```js
// 1. 托盘右键菜单：在「退出」上方加一行「重启」
{
  label: messages.restartApplication,
  click: () => {
    this.options.restart();
  }
},

// 2. DesktopTray 的选项：它调用的回调
restart: () => {
  app.relaunch();
  quitWithoutConfirmation();
}
```

`quitWithoutConfirmation()` 是外壳自带的辅助函数，语义就是「调用方已经决定必须
停下」。它设置的跳过标记和外壳崩溃恢复时的重启是同一个，所以点「重启」不会再弹
退出确认框，有任务在跑时也不会弹两次。

两处锚点都必须 **恰好匹配一次**。如果某个 DSH 版本改动了这段代码，`apply` 会以
`anchor for "…" not found` 中止并保持归档原样，而不是靠猜去改。

## 安全性

- **备份**：`apply` 先把 `app.asar` 复制到
  `<resources>/dsh-tray-restart-backups/app.asar.orig`，并在改动前校验副本的
  SHA-256。
- **校验**：写入后重新读取归档确认补丁在位；这一步失败会自动把备份恢复回去。
- **可逆**：补丁只做插入，所以 `restore` 能得到完全相同的原文件；测试用真实归档
  断言了这一点。
- **完整性记录**：Electron 读取 asar 条目时会校验每条的 SHA-256。`apply` 会为重写
  的条目重算 `integrity`，并把其后所有条目的 `offset` 整体平移，其它条目不受影响。
- **就地写入**：归档通过已有文件句柄就地写入，而不是先改名替换，这样即使还有进程
  占着这个文件也能正常工作。

## 限制

- 仅 Windows。托盘图标只在 `process.platform === "win32"` 下创建。
- DSH 升级会替换 `app.asar`，补丁随之消失。升级后重新执行 `apply` 即可，工具能
  识别出这是新归档并重新打补丁。
- 补丁绑定外壳当前的代码结构。如果某次发版重写了托盘相关代码，`apply` 会安全失败
  而不是把应用改坏。
- 卸载 DeepSeek Harness 不会删除备份目录；想清掉请自行删除
  `<resources>/dsh-tray-restart-backups`。

## 开发

```sh
npm test          # 单元测试；设置 DSH_APP_DIR 时额外跑真实归档测试
npm run check     # 对所有源文件做语法检查
DSH_APP_DIR="C:\Program Files\DeepSeek Harness\resources" npm test
```

真实归档测试会把安装目录的 `app.asar` 复制到临时目录，在副本上打补丁，然后验证
撤销补丁能得到原始字节。它不会改动真实安装。

### 目录结构

| 路径 | 作用 |
| --- | --- |
| `bin/dsh-tray-restart.js` | 命令行入口：`status`、`apply`、`restore`、`verify`。 |
| `src/asar.js` | ASAR 读写：解析头部、替换条目、重算完整性。 |
| `src/patch.js` | 两处改动、它们的锚点以及反向操作。 |
| `src/locate.js` | 定位 `resources/app.asar`。 |
| `test/asar.test.js` | 合成归档测试与真实归档往返测试。 |

## 许可

MIT，详见 [LICENSE](LICENSE)。
