# KM Download Manager Browser Integration (KMDM 浏览器扩展)

<p>
  <a href="https://github.com/Heccdod/km-download-manager-browser-integration/releases/latest"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/Heccdod/km-download-manager-browser-integration?color=brightgreen&label=latest%20release"></a>
  <a href="https://github.com/Heccdod/km-download-manager-browser-integration/blob/master/LICENSE"><img alt="License" src="https://img.shields.io/github/license/Heccdod/km-download-manager-browser-integration?color=blue"></a>
</p>

> 桌面主程序仓库请访问：[Heccdod/km-download-manager](https://github.com/Heccdod/km-download-manager)。

## 简介与核心改进

本扩展是 **KM Download Manager (KMDM)** 的配套浏览器扩展，支持 Chromium 内核（Chrome / Edge / Brave 等，Manifest V3）与 Firefox（Manifest V2）。

相比原版扩展，本分支做了以下关键优化：

- **根治双弹窗**：Chrome MV3 收敛至 `downloads.onCreated` 单出口拦截，并引入 3 秒同链接去重与延长 HTTP 接口超时（`3500ms`），避免误触 HTTP + Native Messaging 双重派发。
- **更快更稳的下载劫持**：
  - 遵循 MV3 规范在顶层同步注册所有监听器，冷唤醒不漏单；启动后端通信检测改为异步非阻塞，并在启动时预填充标签页缓存。
  - 捕获下载入口第一时间暂停浏览器原生下载（失败或交还时无损恢复 `resumeDownload`），防止严格鉴权直链在慢一拍时被浏览器抢先消耗或报废。
  - 完整追踪 HTTP 重定向链并按最新 `requestId` 精准匹配 Cookie（含 `storeId`）、`Referer`、User-Agent 与 `filename*=` 多编码文件名，放行 `Content-Disposition: attachment` 与 `application/octet-stream` 强下载响应，并透传 `suggestedName` / `finalUrl`。
- **静默下载联动**：配合桌面端 **设置 → 浏览器集成 → 静默下载（仅提示）**，实现无确认弹窗自动开下与右下角可点击提示卡片。

> ⚠️ **注意**：本扩展固定连接 KMDM 独立端口 `15152` 及 Native Messaging 主机 `com.kmdownloadmanager`，与原版浏览器应用商店的 ABDM 扩展（端口 `15151`）**互不兼容**，请务必从本仓库 Releases 下载安装。

## 功能特性

- 在浏览器右键菜单添加 `Download With KMDM`
- 自动劫持并接管浏览器触发的文件下载请求
- 划选页面包含链接的区域时展示快捷下载悬浮操作（`Download Selected`）

## 安装方式

1. 确保已在电脑上安装并运行 [KM Download Manager](https://github.com/Heccdod/km-download-manager/releases/latest)。
2. 前往本仓库 [Releases 页面](https://github.com/Heccdod/km-download-manager-browser-integration/releases/latest) 下载对应浏览器的扩展包：
   - **Chrome / Edge 等 Chromium 浏览器**：下载 `chrome.zip` 并解压到固定目录；打开 `chrome://extensions/`（或 `edge://extensions/`），开启右上角 **开发者模式**，点击 **加载已解压的扩展程序** 选择解压后的目录即可。
   - **Firefox**：下载 `firefox.zip`（如需临时调试，可通过 `about:debugging#/runtime/this-firefox` 加载或使用已签名包）。

## 本地构建 (How To Build)

```bash
# 安装依赖
npm ci

# 构建并打包 Chrome / Firefox / 源码压缩包（输出至 ./dist/）
npm run pack

# 或单独打包
npm run pack:chrome
npm run pack:firefox
```

构建产物将生成在 `./dist/chrome.zip` 与 `./dist/firefox.zip`。

## 相关仓库 (Repositories)

| 仓库 | 说明 |
|---|---|
| [Main Application](https://github.com/Heccdod/km-download-manager) | **KM Download Manager** 桌面主程序 |
| [Browser Integration](https://github.com/Heccdod/km-download-manager-browser-integration)（当前仓库） | **KMDM** 配套浏览器扩展 |

## 致谢 (Credits)

本项目基于 [amir1376/ab-download-manager-browser-integration](https://github.com/amir1376/ab-download-manager-browser-integration) 开发，遵循 [Apache-2.0 License](./LICENSE) 开源协议，感谢原作者的开源贡献。
