# 构建说明

站点内容已全部预渲染为静态 HTML，部署时无需此目录。

- 数据源：`../data/*.json`（未改动）
- 生成物：`../index.html`、`../articles.html`、`../users.html`、`../a/*.html`、`../u/*.html`、`../404.html`，
  以及兼容旧链接的 `../article.html?id=` / `../user.html?id=` 跳转页
- 手写资源：`../assets/style.css`、`../assets/app.js`、`../assets/search.js`（全文搜索引擎，运行在 Web Worker 中）
- 搜索索引（构建生成）：`../assets/search-meta.json`（标题/作者/用户，打开搜索时加载）、`../assets/search-text.json`（正文/评论全文，后台加载）

重新生成：

```bash
cd _build && npm i && node build.mjs
```

原始页面与数据备份在 `../_backup_original/`。
