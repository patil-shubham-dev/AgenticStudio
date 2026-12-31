# Windows 版（x64，安装包 + 便携 zip）

在 `app/` 下运行 `npm run package:win`，产出两个文件：

| 文件 | 用途 |
|---|---|
| `releases/OpenClaude-Desktop-<版本>-win32-x64-setup.exe` | 安装包（推荐） |
| `releases/OpenClaude-Desktop-<版本>-win32-x64.zip` | 便携版：解压后运行 `OpenClaude Desktop.exe` |

安装包按**当前用户**安装，不需要管理员权限，默认目录是
`%LOCALAPPDATA%\Programs\OpenClaude Desktop`（目录页可以改）。它会创建开始菜单快捷方式、
可选的桌面快捷方式，安装完可以勾选直接启动，在「设置 › 应用 › 已安装的应用」里写入
`OpenClaude Desktop` 项，并带一个同图标的卸载程序。

用户数据放在 `%APPDATA%\OpenClaude Desktop`，和安装目录分开：

- 覆盖安装（升级）只替换程序文件，对话、设置、登录凭据都保留；
- 卸载时会单独询问是否删除这些数据，默认「否」；静默卸载（`/S`）一律保留；
- OpenCode 自己的登录数据（`~/.local/share/opencode`）由 OpenCode 管理，安装包和卸载程序都不会碰。

升级或卸载前请先退出正在运行的 OpenClaude Desktop，否则 Windows 会锁定正在使用的 exe/dll。

## 构建前置条件

- Node.js 22.19+（本机为 Node 26）；
- [NSIS](https://nsis.sourceforge.io/) 3.x：`winget install --id NSIS.NSIS -e`。
  构建脚本依次查找 `MAKENSIS` 环境变量、`%ProgramFiles(x86)%\NSIS\makensis.exe`、
  `%ProgramFiles%\NSIS\makensis.exe` 和 `PATH`；找不到时给出安装提示并失败，不会悄悄只打 zip；
- 首次构建 Windows 内核依赖时会执行一次 `npm ci --os=win32 --cpu=x64`，缓存在
  `releases/harness-win32-x64`，需要网络。

## 构建

```sh
cd app
npm run package:win
```

`package:win` = `npm run build` + `scripts/package-win.mjs`：

1. 用 `build/icon.iconset` 生成 `build/icon.ico`（PNG 压缩的 ICO 条目，Vista 及以后直接读取）；
2. `@electron/packager` 打 win32/x64（exe 的图标和版本信息由 resedit 写入，不需要 Wine）；node-pty 只带
   `win32-x64` 预编译（ConPTY）。产物先放在短的临时目录（`%TEMP%\ocwin-<pid>\app`），因为 NSIS 读写不了
   260 字符以上的路径，而内核的 `node_modules` 很深；安装包编译完后再把成品移到 `releases/`；
3. DeepSeek 内核放进 `resources/harness`：以本仓库 `harness/node_modules`（Mac 上实测的那份）为底，把平台包
   换成 `npm ci --os=win32 --cpu=x64` 装出的 win32-x64 版；所有软链接都复制成实体文件，因为资源管理器解压
   zip 不保留软链接；
4. 打包前检查主进程沿 import 链用到的 `src/` 文件都在白名单里；node-pty 的 `prebuilds` 解包到
   `app.asar.unpacked`；本机 `.env` 不会打进发布包；
5. 用 `scripts/win-installer.mjs` 生成 NSIS 脚本并编译安装包。安装包的目录页会拒绝过长的安装路径（内核最深
   的文件需要预留约 180 个字符，默认目录足够），开始菜单、卸载项、卸载程序都在这一步写入；
6. 把成品移到 `releases/OpenClaude Desktop-win32-x64`，再用 Windows 自带的 `tar.exe` 打便携 zip。

只打便携 zip、跳过安装包：

```sh
cd app
$env:OPENCLAUDE_SKIP_INSTALLER = "1"
npm run package:win
```

## 安装 / 卸载命令

```powershell
# 交互安装（默认目录，当前用户）
.\releases\OpenClaude-Desktop-0.2.187-win32-x64-setup.exe

# 静默安装到指定目录：/D= 必须放在最后，路径不能加引号
.\releases\OpenClaude-Desktop-0.2.187-win32-x64-setup.exe /S /D=C:\OpenClaude

# 静默卸载（保留对话、设置和凭据）
& "$env:LOCALAPPDATA\Programs\OpenClaude Desktop\Uninstall.exe" /S
```

安装包、程序、快捷方式和卸载程序都使用同一个产品名 `OpenClaude Desktop`、发布者
`OpenClaude`、exe 名 `OpenClaude Desktop.exe` 和 Windows 应用 ID `OpenClaude.Desktop`；
版本来自 `app/package.json`。这些常量集中在 `app/electron/app-identity.cjs`。

选择 NSIS 而不是 electron-builder / Inno Setup：它不需要额外的 npm 依赖，一条脚本就能写当前用户安装、
快捷方式、应用和功能条目和带图标的卸载程序，配置可以直接放在仓库里
（`app/scripts/win-installer.mjs`，编译时在安装包旁边生成同名 `.nsi` 便于检查）。

## 一次性安装/卸载冒烟测试

```powershell
cd app
$env:OPENCLAUDE_SMOKE_ALLOW_EXISTING_DATA = "1"      # 机器上已有用户数据时必填（测试从不删除它）
$env:OPENCLAUDE_SMOKE_ALLOW_RUNNING_APP = "1"        # 应用正在运行时选填（见下）
npm run test:install:win
```

`scripts/win-install-smoke.mjs` 在临时目录里静默安装、静默卸载（约 10–12 分钟，两轮 933 MB 的安装/卸载）：

1. 静默安装后确认 exe、卸载程序和两个安装标记（`.openclaude-desktop`、`.openclaude-desktop.install`）都在，
   并逐项核对「应用和功能」条目（名称、发布者、版本、安装位置、`DisplayIcon`、`UninstallString`、
   `QuietUninstallString`）、应用注册项（`ApplicationId`、`Version`）、开始菜单的两个快捷方式、
   静默安装不会创建可选桌面快捷方式，以及 exe 的 `FileDescription` / `ProductName` / `CompanyName`；
2. 静默卸载并等待安装目录真正消失，同时确认卸载项、应用注册项和开始菜单目录都被删掉——NSIS 卸载器会把自己
   复制到 `%TEMP%` 再执行，启动进程几秒就退出，不能用「启动进程退出」当「卸载完成」；
3. 第二轮装完删掉主标记再卸载，验证只靠备份标记也能识别并删干净（模拟第一轮清理被锁文件打断的情形）；
4. 最后对比 `%APPDATA%\OpenClaude Desktop` 快照：有文件消失或体积变化即失败；应用正在运行时它自己会改写
   GPU 缓存和 SQLite `-wal` 文件，这类变化只报告不算失败，所以默认在应用运行时直接拒绝测试，
   `OPENCLAUDE_SMOKE_ALLOW_RUNNING_APP=1` 表示接受「只查删除」的弱化判定。要完整严格判定，先退出应用再跑。

脚本会用 `SetThreadExecutionState` 在运行期间阻止系统睡眠（不改电源设置，结束自动恢复）；安装进度停止
3 分钟会自动终止并报错，不会永远挂起。

若实时杀毒软件反复让解包卡住（进度停在几十个文件且数分钟不动，报错里会带卡住时的文件数），可在
Windows 安全中心 › 病毒和威胁防护设置 › 排除项，把 `%TEMP%\openclaude-smoke` 加入文件夹排除后重跑；
该目录只在冒烟测试期间存在。

## 签名与应用控制（发布前置条件）

构建脚本已经带签名钩子，但这次构建没有配置证书，所以 `releases/` 里的产物是未签名文件
（`Get-AuthenticodeSignature` 为 `NotSigned`）。在启用了 **Smart App Control / Windows Defender
Application Control** 的机器上，未签名安装包可能被 `VerifiedAndReputableDesktop` 策略直接拦截：
PowerShell 报「An Application Control policy has blocked this file」，Node 报 `spawn UNKNOWN`，
代码完整性事件 3033/3077 会记录被拦的文件。这不是安装包内容的问题，也不会被重试或换目录绕过。

签名用 `scripts/sign-windows.mjs`：把 `WINDOWS_SIGN_CERT` 指向 `.pfx`（密码放 `WINDOWS_SIGN_PASSWORD`），
或用 `WINDOWS_SIGN_CERT_SHA1` 指定证书库里的 40 位指纹；`signtool.exe` 从 Windows SDK 或 `WINDOWS_SIGNTOOL`
查找，时间戳用 `WINDOWS_SIGN_TIMESTAMP_URL`。然后运行：

```powershell
cd app
npm run package:win:signed     # 没有证书时直接失败，不会悄悄产出未签名包
```

发布前必须用受信任的代码签名证书签名安装包（以及 exe、卸载程序）。签名后在干净机器上重跑一次
`npm run test:install:win` 和交互安装，才算完成真机验证。

**不要**为了安装成功去关闭 Smart App Control / WDAC、加全局排除项或改策略——这会降低整台机器的安全性，
也不代表用户拿到的安装包可用。没有证书时，只能在未启用应用控制的机器上验证，或明确把这项列为未验证。

## 便携版注意

**解压到短路径**（如 `C:\OpenClaude`）：包里 DeepSeek 内核的 node_modules 很深，解压到「下载」里默认的
「zip 同名文件夹」会有约 100 个文件超过 Windows 的 260 字符路径上限，资源管理器会报错或漏文件。安装包会
在目录页挡住过长的安装路径，便携版没有安装程序，只能靠这条约定。

## 和 macOS 版的差异

| 项 | Windows 上 |
|---|---|
| 窗口 | 隐藏标题栏 + 右上角原生「最小化 / 最大化 / 关闭」（Window Controls Overlay，40px 高，跟随明暗主题）。贴到右上角的那个标题栏（会话工具栏或侧边面板标题栏）自动在右侧让出按钮宽度；没有红绿灯占位 |
| Node | 依次找 `CODE_DESKTOP_NODE`、`Program Files\nodejs`、`%LOCALAPPDATA%\Programs\nodejs`、nvm-windows、Volta、Scoop、PATH。都没有（或版本 < 22.19）时，内核直接跑在 App 自带的 Node（Electron 44 内置 Node 24，`ELECTRON_RUN_AS_NODE=1`），所以解压即可用。首次设置里「安装 Node」会下载官方 `.msi` |
| Git | 找 `Program Files\Git\cmd\git.exe`、用户安装目录和 PATH；「安装 Git」打开 git-scm.com 的 Windows 下载页 |
| 终端 | PowerShell 7（pwsh）> Windows PowerShell > `%ComSpec%`（cmd）。没有 `/usr/bin/script` 回退；ConPTY 起不来时直接报错。ConPTY 读不到前台进程，「是否有命令在跑」记为未知：关标签不提示，自动清理也不会停掉它 |
| PATH | 内核、终端、gh、预览服务的 PATH 用 `;` 拼接，并去掉 Mac 专用的 `/opt/homebrew/bin` 等目录（`electron/host-path.cjs`） |
| 用编辑器打开 | VS Code、VS Code Insiders、Cursor、Windsurf、Zed、Sublime Text（按 exe 位置检测）。JetBrains 系列暂未支持 |
| 不可用 | Computer Use（Swift 原生模块，仅 macOS）、Cowork 虚拟机（Apple Virtualization，仅 Apple Silicon）、操作录制 |

## 发布前仍需在真机上确认

打包脚本和安装包配置已经在 Windows x64 上跑通（NSIS 编译、安装/卸载逻辑的单元测试、脚本语法检查），
冒烟测试也已经扩展为校验「应用和功能」条目、快捷方式和 exe 品牌信息。但当前 304 MB 的安装包未签名，
在这台机器上被应用控制策略拦截，**完整的静默安装/卸载还没有在新构建上跑通**；签名或换到未启用应用控制的
机器后需要重跑。完整安装包还要逐项确认：

- 安装后的 exe 能启动，窗口按钮可用，拖动标题栏能移动窗口，任务栏图标和通知归组正确；
- 开始菜单、可选桌面快捷方式、安装完启动和「应用和功能」里的卸载项都指向正确位置；
- DeepSeek / OpenCode 内核能连上（设置里填 API Key 后发一条消息）；
- 终端面板能打开 PowerShell，并且有输出（ConPTY 的输出经 node-pty 的 worker 线程读取，该脚本在
  app.asar 里）；
- Agent 执行命令：DeepSeek Harness 带有 `dsh-pwsh-local`（PowerShell 执行器）和
  `dsh-sandbox-windows-acl`，但本仓库的 profile 是否在 Windows 上选用它们、bash 工具在没有 Git Bash
  时的表现，都还要实测。
