# 第三方前端库清单（自托管）

> 位置：`public/invite/assets/vendor/`（请柬与后台静态资源）。升级时请同步更新本表并跑 `npm test` + E2E。
> 版本依据为文件头部注释 / 内嵌版本串；未能从文件内确认的已注明。

| 文件 | 库 | 版本 | 许可 | 来源 / 说明 |
|---|---|---|---|---|
| `react-umd.js` | React | 18.3.1（文件内版本串） | MIT（文件头声明） | React 生产构建 UMD |
| `react-dom-umd.js` | React DOM | 18.3.1（文件内版本串） | MIT（文件头声明） | React 生产构建 UMD，与 React 同版本 |
| `htm.mjs` | htm | 3.1.1（文件头 `esm.sh - htm@3.1.1`） | Apache-2.0 | esm.sh 构建（ESM） |
| `three.mjs` | three.js | 0.160.0（文件头 `esm.sh - three@0.160.0`） | MIT | esm.sh 构建（ESM） |
| `swiper-bundle.min.js` / `swiper-bundle.min.css` | Swiper | 11.1.14（文件头） | MIT（文件头声明） | 官方 bundle，2024-09-12 发布 |
| `echarts.min.js` | Apache ECharts | 5.6.0（文件内版本串） | Apache-2.0（文件头 ASF 声明） | 生产构建 |
| `echarts-gl.min.js` | ECharts GL | 文件内未内嵌版本号；配套 ECharts 5.6 的 2.0.x 构建（按引入时来源核对为 2.0.9） | BSD-3-Clause（以上游 LICENSE 为准） | 生产构建；如需精确版本请对照下载来源 |

## 说明

- 全部为自托管静态文件，不经第三方 CDN；`public/_headers` 已设置 `x-content-type-options: nosniff` 与缓存策略。
- 未引用的 `*.gz` 与 `maps/world.json` 已在 W3-3 清理（2026-12-16）；新增库必须登记到本表，并在 `public/index.html` 的 `INV_ASSETS` 里按需登记素材。
- 构建产物未附 source map；排障请使用对应版本的官方 source map。
