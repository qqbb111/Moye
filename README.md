<p align="center"><img src="assets/moye.svg" alt="" width="56" height="56"></p>
<h1 align="center">墨页 Moye</h1>
<p align="center">面向日常笔记、学习资料与技术文档的 Windows Markdown 编辑器。</p>
<p align="center"><a href="https://github.com/qqbb111/Moye/releases/latest"><strong>下载 Windows x64 便携版</strong></a> · <a href="#功能介绍">功能介绍</a> · <a href="#开始使用">开始使用</a> · <a href="CHANGELOG.md">版本记录</a></p>

![墨页白色主题的编辑窗口，左边是大纲，右边是带路线表格的城市漫步示例](docs/preview.png)

墨页在输入 Markdown 时直接呈现排版，支持透明窗口对照资料，也能把带代码、表格和公式的笔记整理成 PDF。笔记保存为普通 `.md` 文件，可以继续使用自己的文件夹管理资料。

## 功能介绍

### 即时排版与直接编辑

- **写下去就能看到效果。** 标题、引用、列表、任务、链接和图片在正文中呈现，技术笔记还可以加入数学公式与 Mermaid 图表。
- **随时查看原文。** 在排版与源码模式之间切换时，以当前可见内容保留阅读位置，检查 Markdown 后可以继续读写。
- **直接修改表格。** 点击单元格编辑，用 `Tab` 切换单元格、在末尾续行，用 ↑ / ↓ 在同列及上下正文间移动；工具栏支持增删行列、调整对齐，以及取消或恢复表头，保留首行文字。
- **整理中文笔记。** 对选区或全文整理中英文间距、数字单位和常见标点，保留代码、公式及链接目标；也可按需开启保存前整理。

### 长文与多文档导航

- **树状大纲。** 按标题层级展开或收起章节，点击跳转；搜索大纲时保留真实的上级标题，长文结构仍然清楚。
- **多标签与独立窗口。** 拖动标签调整顺序，标签较多时用鼠标滚轮横向浏览，也可以把文档移到独立窗口并排查看。
- **文件树与快速打开。** 打开笔记文件夹浏览目录，在原位置重命名文件；按 `Ctrl+P` 通过文件名或路径查找已打开、最近使用及当前目录中的文档。
- **查找与替换。** 在当前文档中定位关键词、替换文字，配合大纲浏览学习笔记、项目记录和长篇资料。

### 对照资料记笔记

切换「主题 → 透明」，可以透过墨页看到背后的参考资料，适合边阅读边摘录、对照代码记笔记。整窗不透明度可在「设置 → 常规」调节，并在下次启动时保留。

![透明主题实际桌面截图，墨页笔记后方的参考资料依然可见](docs/preview-transparent.png)

### 技术笔记与打印

代码块支持语法高亮、语言选择和一键复制；长行可以横向滚动，也可以自动折行。代码配色默认「跟随主题」，让代码背景、边框与文字融入当前界面，也可独立选择配色或读取本机 VS Code 的代码配色。用 ↑ / ↓ 可以在正文、代码语言栏和代码内容之间连续移动。

取消表头的表格使用一条 HTML 注释保存状态，HTML、PDF 和字帖导出会输出普通数据行。在不识别该注释的 Markdown 编辑器中，首行仍会显示为表头。

正文可以直接写箭头简写，不需要 `$`：`-->` →、`<--` ←、`<-->` ↔、`==>` ⇒、`<==` ⇐、`<==>` ⇔、`/==/` ⇌。在箭头后用花括号添加上下标注：

```text
原料 -->{加热}{催化剂} 产品
条件 <==>{必要条件}{充分条件} 结论
平衡 /==/{正向反应}{逆向反应} 平衡
```

只写上方用 `-->{上方文字}`，只写下方用 `-->{}{下方文字}`。光标离开后显示排版，点击箭头即可修改；原文仍以简写保存，HTML、PDF 和字帖导出保留效果并可离线打开。用行内代码或 `\-->` 可保留原样。在其他 Markdown 编辑器中，这些简写可能仍显示为普通文字。

「陶土 · 纸页」在编辑、HTML 和 PDF 中保持宋体标题、等宽西文与暖灰细线；二级标题中显式写作 `<small>English notes</small>` 的说明采用较小字号，普通英文术语保留标题层级。「黑白省墨」保留层级并转换为灰度。其他主题导出 PDF 时使用独立的纸张排版，编辑器中的深色主题也可以输出为白底黑字。适合打印算法竞赛模板、课程笔记和技术速查资料。

<table>
  <thead><tr><th align="center" width="500">打印选项</th><th align="center" width="500">可选设置</th></tr></thead>
  <tbody>
    <tr><td align="center" width="50%">纸张与版式</td><td align="center" width="50%">A4 纵向单栏、A4 横向双栏</td></tr>
    <tr><td align="center" width="50%">代码配色</td><td align="center" width="50%">黑白省墨、浅色语法高亮</td></tr>
    <tr><td align="center" width="50%">代码字号</td><td align="center" width="50%">8–12 pt，单栏和双栏分别记住设置</td></tr>
    <tr><td align="center" width="50%">代码行号</td><td align="center" width="50%">按需显示或隐藏</td></tr>
    <tr><td align="center" width="50%">页脚</td><td align="center" width="50%">文档名、当前页与总页数</td></tr>
  </tbody>
</table>

长代码支持按行跨页，长行自动折行；在预览中确认页面后，保存的就是当前预览对应的 PDF。无法加载的图片会在原位置显示占位，其他内容可以继续导出。笔记也支持导出为 HTML，方便用浏览器查看和分享。

![墨页实际 PDF 打印预览，包含省墨设置、代码行号与算法速查表](docs/print-preview.png)

### 把知识点变成字帖

从「文件 → 导出字帖…」将整篇笔记或选中文字排成 A4 横线字帖，打印后可以沿浅灰范字描写。代码、公式、表格和图片保留为清晰的参考内容。

中英文可分别选择练字字体：中文默认使用随包提供的霞鹜文楷，也可选本机已有的华文行楷、楷体等；英文提供内置的「工整手写」（Edu NSW ACT Foundation）与「花体书信」（Great Vibes），也可跟随中文；两种英文字体均可离线预览和导出。字号支持 14–28 pt，字色有浅、中、深三档；成功导出后记住设置，与普通 PDF 设置相互独立。系统字体由本机调用，不随墨页分发。可以直接在预览纸张上跨段、跨页拖选文字，点击「使用选区」后重新排版，再保存 PDF；切回「整篇文档」即可重新选择。

![墨页字帖预览，中英文分别使用练字字体](docs/copybook.png)

### 外观与操作习惯

- **多种主题。** 默认使用白色主题，也提供陶土 · 纸页、夜间、WorkBuddy 深色、Copilot 深色和透明主题，适应不同的阅读环境。
- **调整阅读布局。** 可设置正文字号、阅读宽度和侧栏宽度，按需要显示标签栏、折叠侧栏，给正文留出空间。
- **自定义快捷键。** 在设置中按文件、编辑、段落、格式等功能分类查找操作，修改、清除或恢复按键；主题、字号等设置直接生效。
- **字体随包提供。** 内置霞鹜文楷、Source Code Pro，以及「陶土 · 纸页」使用的 Noto Serif SC、Noto Sans SC 与 Cascadia Mono，无需在另一台电脑上额外安装。本地笔记编辑、内置字体和 PDF 预览可离线使用。

## 开始使用

1. 在 [Releases](https://github.com/qqbb111/Moye/releases/latest) 下载 `Moye-…-windows-x64.zip`，完整解压后双击目录里的 **`Moye.exe`**。运行环境和字体已随包提供。
2. 点击「新建文档」开始写作，或按 `Ctrl+O` 打开已有的 `.md` 文件；也可以从「文件」打开整个笔记文件夹。
3. 直接开始写作，按 `Ctrl+S` 保存到自己的目录。在「主题」调整外观，在「文件」导出 PDF 或 HTML。

**后续更新：** 在「设置 → 关于 → 检查更新」中检查、下载并安装新版，无需每次手动下载解压。0.9.8 用户需要手动升级一次。检查更新、访问外链和加载网络图片需要联网。

便携版目前未签名，首次启动时 Windows 可能显示 SmartScreen 提示，下载页提供 ZIP 的 SHA-256 校验值。

## 文件、图片与草稿

笔记保存在本机，不需要注册账号。保存后的 `.md` 文件位于你选择的文件夹，可以继续用其他 Markdown 工具打开。

草稿、标签和设置的恢复目录：<code>%APPDATA%\Moye\recovery</code>

<table>
  <thead><tr><th align="center" width="500">内容</th><th align="center" width="500">恢复目录内的位置</th></tr></thead>
  <tbody>
    <tr><td align="center" width="50%">记录</td><td align="center" width="50%"><code>workspace.json</code></td></tr>
    <tr><td align="center" width="50%">备份</td><td align="center" width="50%"><code>workspace.json.bak</code></td></tr>
    <tr><td align="center" width="50%">大工作区的近期更改和备份</td><td align="center" width="50%"><code>workspace.changes.json</code> 和 <code>workspace.changes.json.bak</code></td></tr>
    <tr><td align="center" width="50%">编辑前的文件备份</td><td align="center" width="50%"><code>backups</code></td></tr>
    <tr><td align="center" width="50%">图片</td><td align="center" width="50%"><code>assets</code></td></tr>
  </tbody>
</table>

连续输入期间每隔约 2 秒安排草稿写入，停顿后会更快保存。正常退出时会将近期更改合并到完整记录。手动备份或迁移时请先正常关闭墨页，再复制整个恢复目录。每个文件路径保留最近 3 份不同的编辑前原件，旧版备份继续保留。

粘贴或插入的图片作为附件管理，保存和另存为时携带资源。已有相对图片从文档目录及其子目录加载，目录外的图片可通过「插入图片」复制为附件。跨目录另存时，无法读取的相对图片会保留原地址并提示。如果丢失草稿图片，请恢复附件或重新插入后再保存。

已保存的文件默认自动保存，也可在设置中关闭。未命名草稿、打开的标签和偏好会在本机恢复；发现磁盘文件被外部修改时，会提示处理冲突。从旧版升级时复制恢复数据并保留旧目录，新旧数据各有内容时会提示旧数据的位置。

## 常用快捷键

<table>
  <thead><tr><th align="center" width="500">操作</th><th align="center" width="500">默认快捷键</th></tr></thead>
  <tbody>
    <tr><td align="center" width="50%">切换源码与排版</td><td align="center" width="50%"><code>Ctrl+/</code></td></tr>
    <tr><td align="center" width="50%">快速打开文档</td><td align="center" width="50%"><code>Ctrl+P</code></td></tr>
    <tr><td align="center" width="50%">插入表格</td><td align="center" width="50%"><code>Ctrl+T</code></td></tr>
    <tr><td align="center" width="50%">插入代码块</td><td align="center" width="50%"><code>Ctrl+Shift+K</code></td></tr>
    <tr><td align="center" width="50%">整理中文排版</td><td align="center" width="50%"><code>Alt+Shift+F</code></td></tr>
    <tr><td align="center" width="50%">打开设置</td><td align="center" width="50%"><code>Ctrl+,</code></td></tr>
  </tbody>
</table>

更多操作与按键可在「设置 → 快捷键」中搜索和修改。

## 从源码构建与验证

使用 Node.js 24，在 Windows 上运行：

```powershell
npm ci
npm run build
npm start
```

- `npm test` 跑单元测试，`npm run test:e2e` 跑桌面测试。
- `npm run package` 生成本机便携版，入口为 `release/Moye-win32-x64/Moye.exe`。仓库根目录的 `启动墨页.bat` 是开发用快捷脚本。
- `npm run package:zip` 生成 Windows x64 ZIP，`node scripts/smoke-release.mjs --targeted` 验证刚解压的便携包。

[Windows CI](https://github.com/qqbb111/Moye/actions/workflows/windows-ci.yml) · [霞鹜文楷许可](assets/fonts/LICENSE-LXGWWenKai.txt) · [Source Code Pro 许可](assets/fonts/LICENSE-SourceCodePro.txt) · [第三方声明](THIRD_PARTY_NOTICES.txt)
