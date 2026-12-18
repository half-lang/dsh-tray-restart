# dsh-tray-restart

一个给 DeepSeek Harness 系统托盘菜单加上 **重启** 选项的 bundle。

DSH 的托盘菜单只有「打开」和「退出」。本 bundle 在两者之间插入一行「重启」，
一次右键就能完整重启。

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

## 安装

在 **设置 → 插件** 里安装，或用命令行：

```sh
dsh plugin install dsh-tray-restart
```

然后在任意会话里执行：

```
/tray-restart apply
```

完全退出 DeepSeek Harness，重新启动，右键托盘图标即可。bundle 还会在
**设置 → 托盘重启** 增加一页，说明补丁机制并列出同样的命令。

## 支持的 DSH 版本

`engines.dsh` 为 `^0.2.2-rc.5 || ^0.3.0-rc.2`，即两版已核对过托盘代码的外壳结构：
补丁的两个锚点在两版中都恰好匹配一次。其它版本 DSH 会以 `incompatible-version`
拒绝加载，而不是去应用一个没验证过的补丁。若某个新版本的托盘代码仍然匹配，重新
核对锚点后放宽这个范围即可。

## 自动执行

每次 DSH 升级都会替换 `app.asar`，补丁随之消失。与其每次记着手动补，不如打开一次：

```
/tray-restart auto on
```

之后本插件会在启动几秒后检查归档，发现补丁缺失就自动补上，包括升级后的第一次启动。
它**默认关闭**，因为这等于在未经逐次确认的情况下改动安装目录里的文件。
`/tray-restart auto off` 可关闭，`/tray-restart status` 会报告当前设置。

有两点让「在运行中的安装上写入」是安全的：

- **写入是追加式的。** 打过补丁的 `lib/main.js` 被复制到归档末尾，只改它自己那一条的
  偏移。其它每一条的文件位置都不动，所以运行中的 DSH 进程（启动时缓存了归档头部）
  按已有偏移读取任何其它文件仍然正确。
- **备份绑定到具体版本。** 归档哈希会记录在备份旁边。升级后旧备份不再匹配，因此会被
  丢弃重建，而不是拿去覆盖新版本。

它做不到的是让菜单立刻出现。托盘菜单在启动时只建一次，所以无论哪种方式，新行都要
**下一次启动**才在。

## 为什么 bundle 要改外壳

托盘图标由 **Electron 主进程**创建（`@deepseek-ai/dsh-desktop` 的
`lib/main.js`）。DSH 插件运行在 Host 的 Node 进程或浏览器渲染进程里，两者都碰不到
`Tray`、`Menu` 和 `app.relaunch()`；宿主也没有提供重启的 IPC 通道。

所以那一行菜单**无法**由任何插件在运行时创建。本 bundle 做的是管理一次小而可校验的
`resources/app.asar` 补丁：

- 只改归档里的 **一个文件**（`lib/main.js`）；
- 只做 **插入**，并复用外壳自带的 `restartApplication` 文案（八种语言都有），
  不修改任何语言表；
- 动手前先留一份 **校验过的备份**；
- `restore` 能把安装恢复成 **逐字节一致** 的原样。

Host 半侧执行补丁，Client 半侧在设置页里说明它。这个分工是对机制的老实交代：
插件无法像普通开关那样切换托盘菜单项，所以它不假装可以。

## 命令

任意会话里可用 `/tray-restart`；应用起不来时用命令行。

| 命令 | 作用 |
| --- | --- |
| `status` | 显示安装位置、归档大小、补丁状态和备份。只读。命令行版本还会显示外壳版本。 |
| `apply` | 备份 `app.asar`，插入托盘选项，重新读取归档进行校验。 |
| `restore` | 把备份复制回去并校验哈希。 |
| `verify` | 仅命令行。重新读取归档，确认补丁存在且可回滚。 |

命令行用法：

```powershell
node bin/dsh-tray-restart.js status  --app "C:\Program Files\DeepSeek Harness\resources"
node bin/dsh-tray-restart.js apply   --app "C:\Program Files\DeepSeek Harness\resources"
node bin/dsh-tray-restart.js restore --app "C:\Program Files\DeepSeek Harness\resources"
```

`--app` 指向包含 `app.asar` 的目录。省略时会依次搜索当前目录、`DSH_INSTALL_DIR`、
可执行文件目录及其上级目录；找到多个安装会报错要求指定，不会瞎猜。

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
- 需要重启一次才生效。补丁无法在已经运行的进程里生效，因为该进程早已读过 `app.asar`。
- DSH 升级会替换 `app.asar`，补丁随之消失。升级后重新执行 `/tray-restart apply`，
  工具能识别出这是新归档。
- 补丁绑定外壳当前的代码结构。如果某次发版重写了托盘相关代码，`apply` 会安全失败
  而不是把应用改坏。
- 卸载 bundle 不会删除备份目录；想清掉请自行删除
  `<resources>/dsh-tray-restart-backups`。

## 开发

```sh
npm test          # 单元测试；设置 DSH_APP_DIR 时额外跑真实归档测试
npm run check     # 对所有源文件做语法检查
DSH_APP_DIR="C:\Program Files\DeepSeek Harness\resources" npm test
```

测试覆盖：合成归档上的读写器、bundle 清单契约（`dsh.bundle`、patch 行、exports、
locale、图标、详情文档）、Host 命令注册，以及把真实安装的 `app.asar` 复制到临时
目录后的往返测试。它不会改动真实安装。

### 目录结构

| 路径 | 作用 |
| --- | --- |
| `index.js` | Host 半侧：注册 `/tray-restart`。 |
| `client.js` | 浏览器半侧：设置 → 托盘重启页面。 |
| `lib/asar.js` | ASAR 读写：解析头部、替换条目、重算完整性。 |
| `lib/patch.js` | 两处改动、它们的锚点以及反向操作。 |
| `lib/locate.js` | 定位 `resources/app.asar`。 |
| `bin/dsh-tray-restart.js` | 命令行：`status`、`apply`、`restore`、`verify`。 |
| `test/asar.test.js` | 归档读写器与真实归档往返。 |
| `test/bundle.test.js` | bundle 契约与 Host 命令注册。 |

## 许可

MIT，详见 [LICENSE](LICENSE)。
