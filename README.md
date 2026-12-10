![墨笺 logo](src-tauri/icons/icon.png)

# 墨笺 (Mojian)

> 一个 WYSIWYG 的文本编辑器。

**当前版本：1.1.6**

## ✨ 功能特性

墨笺适合经常和这些文件打交道的人：**Markdown、HTML、PDF、EPUB、JSON、各种纯文本**。

-   **所见即所得**：可以在渲染页直接编辑 Markdown / HTML。
-   **多标签支持**：可以记住上次打开的状态。
-   **PDF 不止能看**：查找、批注、签章、加水印、旋转、合并、拆分、导出图片都可以。
-   **JSON 如表格修改**： JSON可以像表格一样修改。
-   **纯文本不挑格式**：`.txt` / `.log` / `.csv` / `.py` 等直接改，原编码、BOM、换行方式按原样写回；未知后缀的文本也能打开。
-   **本地优先**：所有处理在本机完成，不依赖云端，也没有账号。
-   **其他**：支持SVG预览，支持大纲显示，目录显示，文档比较，截图粘贴，HTML源码自排版，主题色切换，读取编码选择，外观及编辑按钮自定义，文件关联注册（仅Windows）。

![墨笺主界面：Markdown 所见即所得编辑](docs/images/screenshot-md.png)

![墨笺打开 JSON：左侧表格可改、右侧原文对照](docs/images/screenshot-json.png)

## 🚀 快速开始

1.  到 [Releases 页面](https://github.com/highwindmx/mojian/releases) 下载最新版：
    
    -   Windows：`.msi` 安装器，或 `.zip` 便携版（解压后双击 `mojian.exe`，不用安装）
        
    -   为了支持PDF等多种格式使用了WebView2技术栈，如果 Windows 10 提示缺少 WebView2，装一下「Microsoft Edge WebView2 Runtime」即可（Windows 11 自带）。
        
    -   macOS：`.dmg`；
        
    -   Linux：`.deb` / `.AppImage`
        
2.  把文件**拖进窗口**，或点「打开」选择文件（可以一次选多个）。
    
3.  改完按 `Ctrl+S` 保存。
    

### 各类型文件怎么打开

| 文件 | 打开后是什么样 |
| --- | --- |
| .md / .html | 所见即所得编辑区 |
| .svg | 左边预览、右边源码 |
| .pdf | 查看、批注、签章、水印等工具 |
| .epub | 像读书一样，保留原排版（只读） |
| .json | 左边表格改值、右边原文对照 |
| .txt / .log / .csv 等 | 全屏原文编辑 |
| 未知后缀文件 | 判断是文本才可编辑 |

## 💻 系统要求

-   Windows 10 / 11；macOS、Linux 都能构建运行。

## 🛠 构建与运行（开发者）

只需 Rust 工具链，**不需要 npm / Node**：

```bash
cd src-tauri
cargo build --release
```

产物在 `src-tauri/target/release/mojian.exe`。细节见 [BUILD.md](./docs/BUILD.md)。

## 🧱 技术栈（开发者）

| 层 | 技术 |
| --- | --- |
| 界面 | 原生 HTML / CSS / JS，零构建；离线自带 marked、turndown、pdf.js、KaTeX、reveal.js 等 |
| 程序 | Rust + Tauri 2，负责文件读写、系统对话框、拖放和 Windows 文件关联 |

## 📁 目录结构（开发者）

```text
mojian/
├── src/               # 界面与前端逻辑（vendor/ 为离线第三方库）
├── src-tauri/         # Rust 程序、配置、图标
├── docs/              # 截图、架构设计、BUILD.md、CHANGELOG.md
├── tools/             # 验证与图标生成脚本
└── .github/workflows/ # 多平台自动构建（含 Windows 便携版 ZIP）
```

## ⚠️ 已知限制

-   **保存会覆盖原文件**：重要文件请先备份，或用「另存副本」。
-   **未保存内容不会自动写回原文件**：关闭时选「不保存」，默认会在系统临时目录留一份副本，可在「设置 → 其他」关掉这个行为。
-   **Markdown 极复杂嵌套**可能无法 100% 还原；JSON 只能改已有值，要增删字段请在右侧原文里改。
-   **PDF 签章是画进页面的图片**，不是具有法律效力的电子签名，也不能在 Acrobat 里当注释删除。
-   **PDF / EPUB 切到别的标签会关闭视图**，切回时重新打开；有未保存的旋转 / 签章会先询问你。

## 📄 许可证

本项目基于 [GNU General Public License v3.0](LICENSE) 开源，版权 © 2026 highwindmx。

你可以自由使用、修改和分发本项目的代码，但任何衍生作品必须以相同的 GPL-3.0 许可证发布。

Powered by WorkBuddy