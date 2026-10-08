# 本地账本

一个离线使用的个人收支账本：中文界面、人民币、单账本。包含快捷记账、流水筛选、收支统计、分类管理、CSV 导出及备份恢复。

## 在新 Windows 电脑上安装、运行和迁移

私人仓库：[Measheep/local-ledger](https://github.com/Measheep/local-ledger)。源码保存在仓库中，可直接运行的 Windows ZIP 在 [Releases](https://github.com/Measheep/local-ledger/releases/latest) 中；需要登录有访问权限的 GitHub 账号才能下载。

### 需要安装什么

| 项目 | 下载便携版（推荐） | 从源码运行 |
|---|---|---|
| Windows | 本次发布包面向 Windows 11 x64（Intel / AMD 64 位） | 使用与系统架构对应的 Node.js |
| 浏览器 | Microsoft Edge 或 Chrome，已有 Edge 即可 | 同左 |
| Node.js / npm | 无需安装，已内置 Node.js 24.16.0 x64 | 安装 Node.js 24.16.0 或更新的 24.x，安装程序包含 npm |
| Git | 无需安装 | 可选；下载源码 ZIP 也能运行 |
| 数据库、中文字体 | 无需安装，SQLite 和字体已内置 | 无需单独安装 |
| 网络 | 下载时需要，解压后可完全离线使用 | 首次安装依赖时需要，之后可离线运行 |

ARM64 电脑请使用源码方式并安装 ARM64 版 Node.js。本项目不支持 32 位 Windows。Node.js 的系统要求见[官方平台说明](https://github.com/nodejs/node/blob/v24.16.0/BUILDING.md#platform-list)；项目运行不需要安装 Visual Studio、Python 或数据库服务。

### 下载并启动便携版

1. 登录 GitHub，打开本仓库的 [Releases](https://github.com/Measheep/local-ledger/releases/latest)。
2. 在 **Assets** 下载 `LocalLedger-Windows-x64-v1.0.0.zip`。`Source code (zip)` 是源码，需要自行安装运行环境和依赖。
3. 右键 ZIP，选择“全部解压”，将里面的 `LocalLedger-Windows` 文件夹放到有写入权限的位置，例如 `D:\Apps\LocalLedger-Windows` 或个人文档目录。不要放进 `Program Files`，也不要直接在压缩包里运行。
4. 打开文件夹，双击 **Start.cmd**。浏览器自动打开 `http://127.0.0.1:17653`；没有自动打开时，可手动在浏览器输入该地址。
5. 使用完毕点击页面上的“退出程序”。关闭浏览器标签页只会关闭页面，后台服务仍在运行。

包内包含 `runtime/`、`node_modules/`、`public/` 和字体许可证，请保留整个文件夹。本地自行打包时，默认输出目录是 `dist/LocalLedger-Windows`。还可使用 Release 附带的 `SHA256SUMS.txt` 与 PowerShell 命令 `Get-FileHash .\LocalLedger-Windows-x64-v1.0.0.zip -Algorithm SHA256` 核对下载文件。

### 把原电脑的账本带过来

GitHub 仓库和 Release 只保存程序，不包含个人流水、账本文件、备份或日志，也不会自动同步记账数据。

- **完整搬家：**先在旧电脑点击“退出程序”，找到“数据管理”显示的账本目录，将包含 `Start.cmd`、`ledger.sqlite`、`backups/`、`logs/` 的整个程序文件夹复制到新电脑，再双击其中的 `Start.cmd`。使用源码版时也要安装 Node.js，或将数据复制到已解压的便携版中。
- **通过备份迁移：**在旧电脑的“数据管理”点击“创建并下载备份”，将 `.sqlite` 文件单独传到新电脑；启动新电脑上的程序，选择“恢复账本”，选中备份并确认覆盖。这样恢复流水和分类；历史备份和日志需另外复制。

迁移完成后，在“数据管理”核对账本位置，并检查流水和总额。完整账本迁移使用 `.sqlite` 备份，CSV 仅用于导出查看。

### 后续更新程序

先备份并退出程序，将新版 ZIP 解压到临时目录，再把其中的程序文件及 `public/`、`scripts/`、`runtime/`、`node_modules/` 覆盖到原目录。保留原有的 `ledger.sqlite`、`backups/` 和 `logs/`，随后重新双击 `Start.cmd`。

### 需要修改代码时

安装 [Node.js 24.16.0](https://nodejs.org/download/release/v24.16.0/) 或更新的 24.x 版本，重新打开 PowerShell。登录 GitHub，在仓库页面选择 **Code → Download ZIP** 并解压；也可安装 Git 后执行 `git clone https://github.com/Measheep/local-ledger.git`。

进入包含 `package.json` 的源码目录后执行：

```powershell
node --version
npm.cmd --version
npm.cmd ci --cache .cache/npm
.\Start.cmd
```

`node --version` 应显示 `v24.16.0` 或更新的 `v24.x`。首次 `npm.cmd ci` 需要联网；安装完成后，后续直接双击 `Start.cmd`。验证和重新打包方法见下方“从源码运行”章节。

### 启动和退出说明

启动时命令窗口会短暂出现，随后自动关闭；记账服务在后台运行。

浏览器地址为 `http://127.0.0.1:17653`，仅本机可访问。重复启动仅复用同一路径的账本；如果端口上运行的是旧版本或其他目录的账本，会提示先退出原实例。关闭标签页不会停止程序，需要退出时使用左侧导航底部的“退出程序”（手机布局在导航顶部）。

首次启动会迁移旧版 AppData 账本；没有旧账本时才创建空账本。测试用的示例记录不会写入你的账本。界面截图位于源码项目的 `test-results`，其中为测试数据。

## 账本与备份

- 源码版与便携版均将 `ledger.sqlite`、`backups/`、`logs/` 保存在实际使用的 `Start.cmd` 同目录，不受启动时工作目录影响。数据管理页面显示完整账本位置。
- 从旧版升级时，先通过旧页面的“退出程序”停止服务，再启动新版。目标目录没有账本时，程序从 `%LOCALAPPDATA%\LocalLedger` 生成一致性副本、校验全部分类和流水、复制并校验历史备份；保留旧目录原件。目标已有账本时直接使用，不覆盖或合并。
- 目录不可写、旧账本损坏或备份冲突会停止启动并显示错误；不会回退到 AppData，也不会用空账本掩盖迁移失败。详细日志位于 `logs/error.log`。请将程序放在有写入权限的文件夹。
- 覆盖升级前先退出程序，仅覆盖程序文件及 `public/`、`scripts/`、`runtime/`、`node_modules/`，保留 `ledger.sqlite`、`backups/`、`logs/`，不要删除原文件夹。打包脚本同样保留这些数据，不将源码目录的账本打入分发目录。移动或换电脑时，退出服务后复制整个文件夹，账本和历史备份会一起带走。
- 程序不设置登录密码，也不加密数据库；保护依赖当前 Windows 用户账户及文件权限。
- 每天第一次修改前创建一次完整日备份，保留最近 30 份；手动备份和恢复前备份不会随日备份轮换删除。
- 点击“创建并下载备份”可保存完整 `.sqlite` 文件。换电脑时，在新电脑启动账本并选择这个备份恢复即可。
- 恢复会覆盖全部分类与流水。程序先校验文件、版本和记录，再备份当前账本，最后用事务替换内容；无效文件不会覆盖数据。支持的备份大小上限是 20 MB。
- CSV 只导出当前筛选结果，用于查看和分析；完整迁移请使用 `.sqlite` 备份。CSV 中可能被表格软件解释为公式的文本会添加单引号。
- 本机日备份用于撤销误操作；需要防止电脑或磁盘损坏时，可把手动下载的备份另存到移动硬盘。

## 使用与统计规则

“保存并继续”保留日期和分类，清空金额和备注。支持编辑、删除、按日期/方向/分类/备注筛选，流水合计包含所有分页。

金额按整数分保存，支持 `0.01` 至 `999,999,999.99` 元，最多两位小数。收入和支出通过分类方向区分。停用分类不影响历史记录，也仍可修改保留该分类的历史流水；新流水不能选择停用分类。

统计范围包括起止日期。日均按范围中的所有自然日计算，包括无记录日期；本月快捷范围是整个月，所以包含本月尚未到来的日期。需要查看“截至今天”的日均时，可将结束日期改为今天。

收入与支出分别统计，占比仅在同一收支方向、同一筛选范围内计算。选择单个分类时隐藏分类占比与排行。折线图无记录日期补零，点击日期或分类可查看对应流水。

日期使用本机日历日期，支持 1900 年及以后，单次查询范围最多 100 年。显示平均金额时四舍五入到分；所有总额均使用整数分计算。

## 从源码运行

需要 Node.js 24.16.0 或更新的 24.x 版本。依赖版本已锁定。

```powershell
npm.cmd ci --cache .cache/npm
npm.cmd start
```

也可以直接双击源码目录的 `Start.cmd`（需已安装依赖和 Node.js）。

验证与打包：

```powershell
npm.cmd test
npm.cmd run test:ui
npm.cmd run package
npm.cmd run test:portable
```

浏览器测试使用本机 Edge 或 Chrome；其他安装位置可设置 `LEDGER_BROWSER` 为浏览器程序完整路径。测试仅写入项目 `.cache` 下的临时账本；浏览器测试会拦截所有非本机网络请求并生成截图。

打包脚本复制当前 Node.js 运行环境、生产依赖及相应许可证，输出 Windows 文件夹版本。首次安装依赖需要联网，打包从 npm 缓存离线安装生产依赖。文件夹版本适用于与打包机器相同的 Windows CPU 架构。仓库已包含 Node.js 24.16.0 的许可证；换用其他 24.x 版本打包时，需要将对应官方许可证放入 `licenses/node-v版本号-LICENSE.txt`。

可选环境变量：`LEDGER_PORT` 修改本机端口。直接运行 `node server.js` 或 `node scripts/launch.js` 时，可用 `LEDGER_DATA_DIR` 指定独立数据目录（相对路径按调用时工作目录解析）；默认使用源码目录。`Start.cmd` 总是使用自身目录。开发和测试请使用独立目录和端口；自动化测试使用隔离的旧版目录，不读取日常账本。

## 代码结构

- `db.js`：SQLite、输入校验、统一筛选与统计、备份恢复。
- `server.js`：Express 本地接口、来源与写入令牌校验、静态资源。
- `storage.js`：启动目录、同账本实例识别、旧版账本及备份迁移。
- `public/`：原生网页和 ECharts 图表。
- `scripts/`：Windows 启动与打包；`test/`：数据/API 与真实浏览器测试。

没有云服务、遥测或外部 CDN。Express 和 ECharts 的许可证随依赖保留，Node.js 许可证随便携版运行环境提供。

界面内置思源黑体 CN 可变字体（正文及图表）与 Bebas Neue Regular（突出金额），离线加载，无需安装到系统。字体和许可证位于 `public/fonts/`，随便携版打包；思源黑体来自 Adobe 官方 2.005R 版本，Bebas Neue 来自 Google Fonts 官方仓库。
