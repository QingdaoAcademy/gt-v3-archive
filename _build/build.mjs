// 静态站点生成脚本：读取 data/ 下的 JSON，预渲染所有页面为纯静态 HTML。
// 用法：cd _build && npm i && node build.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "marked";
import sanitizeHtml from "sanitize-html";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const p = (...a) => path.join(ROOT, ...a);
const readJSON = f => JSON.parse(fs.readFileSync(f, "utf8"));
const ASSET_VER = Date.now().toString(36);

const SITE = "瓜田存档";
const SITE_SUB = "QA 瓜田 v3 的只读归档：2022—2024 年的全部帖子与评论";

/* ---------------- 读取数据 ---------------- */
const usersIndex = readJSON(p("data/users.json")); // id -> username
const articleIndex = readJSON(p("data/articles.json")); // id -> title
const articles = new Map();
for (const f of fs.readdirSync(p("data/articles"))) {
    if (!f.endsWith(".json")) continue;
    const d = readJSON(p("data/articles", f));
    articles.set(d.id, d);
}
const userFiles = new Map();
for (const f of fs.readdirSync(p("data/users"))) {
    if (!f.endsWith(".json")) continue;
    const d = readJSON(p("data/users", f));
    userFiles.set(d.id, d);
}
const articleIds = [...articles.keys()].sort((a, b) => a - b);

// 统计每个用户的评论
const userComments = new Map();
let totalComments = 0;
for (const a of articles.values()) {
    for (const c of a.comments) {
        totalComments++;
        const uid = c.author?.id;
        if (!userComments.has(uid)) userComments.set(uid, []);
        userComments.get(uid).push({ article: a, comment: c });
    }
}

/* ---------------- 工具函数 ---------------- */
const esc = s =>
    String(s ?? "").replace(
        /[&<>"']/g,
        c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
    );
const titleOf = a => (a.title && a.title.trim()) || "（无标题）";
const shortDate = t => (t || "").slice(0, 10);
const shortTime = t => (t || "").slice(0, 16);
const hue = s => {
    let h = 0;
    for (const ch of String(s)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return h % 360;
};
const avatar = (name, size = "") => {
    const n = String(name || "?").trim() || "?";
    const ch = [...n][0].toUpperCase();
    return `<span class="avatar ${size}" style="--h:${hue(n)}" aria-hidden="true">${esc(ch)}</span>`;
};
const hasUserPage = id => userFiles.has(id);
const userLink = (u, rel) =>
    u && hasUserPage(u.id)
        ? `<a class="user-link" href="${rel}u/${u.id}.html">${esc(u.username)}</a>`
        : `<span class="user-link">${esc(u?.username ?? "未知用户")}</span>`;

/* ---------------- 链接 / 图片地址改写 ---------------- */
// 线上 CDN 地址 -> 本地 cdn/ 目录（文件存在时），站内文章/用户链接 -> 本地静态页
function mapUrl(url, rel) {
    if (!url) return url;
    let u = url.trim();
    let m = u.match(/^https?:\/\/gtcdn\.(?:qdzx\.icu|yxzl\.top)\/(.+?)(?:\/30)?$/);
    if (m) {
        const local = "cdn/" + decodeSafe(m[1]);
        if (fs.existsSync(p(local))) return rel + encodePath(local);
        return u;
    }
    m = u.match(/^https?:\/\/(?:qa|gt)\.(?:yxzl\.top|qdzx\.icu)\/article\/(\d+)\/?$/);
    if (m && articles.has(+m[1])) return `${rel}a/${m[1]}.html`;
    m = u.match(/^https?:\/\/(?:qa|gt)\.(?:yxzl\.top|qdzx\.icu)\/user\/(\d+)\/?$/);
    if (m && hasUserPage(+m[1])) return `${rel}u/${m[1]}.html`;
    return u;
}
function decodeSafe(s) {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
}
const encodePath = s => s.split("/").map(encodeURIComponent).join("/");
function oldImage(name, rel) {
    name = name.trim();
    if (/^https?:\/\//.test(name)) return name;
    if (/^[\w.-]+\.[a-z]{2,}\//i.test(name) && !fs.existsSync(p("cdn/atc_images_old", name)))
        return "https://" + name;
    return rel + encodePath("cdn/atc_images_old/" + name);
}

/* ---------------- Markdown 渲染 ---------------- */
function makeMarked(rel) {
    const md = new Marked({ gfm: true, breaks: true });
    md.use({
        tokenizer: {
            // 裸链接只吃 ASCII 字符，避免把后面的中文吞进链接里
            url(src) {
                const m = src.match(/^(?:https?:\/\/|www\.)[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/);
                if (!m) return false;
                let raw = m[0].replace(/[.,;:!?'")\]]+$/, "");
                if (raw.length < 8) return false;
                const href = raw.startsWith("www.") ? "http://" + raw : raw;
                return { type: "link", raw, text: raw, href, tokens: [{ type: "text", raw, text: raw }] };
            },
        },
        walkTokens(t) {
            if (t.type === "link" || t.type === "image") t.href = mapUrl(t.href, rel);
        },
    });
    return md;
}
const markedCache = {};
const getMarked = rel => (markedCache[rel] ??= makeMarked(rel));

const BASE_TAGS = [
    "p", "br", "hr", "a", "img", "b", "i", "em", "strong", "u", "s", "del", "ins", "mark",
    "sub", "sup", "small", "code", "pre", "kbd", "blockquote", "ul", "ol", "li",
    "table", "thead", "tbody", "tr", "th", "td", "span", "div", "center", "font",
    "details", "summary", "input",
];
function sanitize(html, rel, { headings = true } = {}) {
    const allowedTags = headings ? [...BASE_TAGS, "h1", "h2", "h3", "h4", "h5", "h6"] : BASE_TAGS;
    return sanitizeHtml(html, {
        allowedTags,
        disallowedTagsMode: "escape",
        allowedAttributes: {
            a: ["href", "title", "target", "rel"],
            img: ["src", "alt", "title", "width", "height", "loading", "decoding"],
            code: ["class"],
            span: ["class", "style"],
            div: ["style"],
            p: ["style"],
            font: ["color"],
            td: ["align", "style"],
            th: ["align", "style"],
            input: ["type", "checked", "disabled"],
        },
        allowedStyles: {
            "*": {
                color: [/^#[0-9a-f]{3,8}$/i, /^[a-z]+$/i, /^rgba?\([\d\s,.%]+\)$/i],
                "text-align": [/^(left|right|center|justify)$/],
            },
        },
        allowedSchemes: ["http", "https", "mailto"],
        allowedSchemesAppliedToAttributes: ["href", "src"],
        nonTextTags: ["style", "textarea", "option", "noscript"],
        transformTags: {
            red: () => ({ tagName: "span", attribs: { class: "c-red" } }),
            input: (tag, attribs) =>
                attribs.type === "checkbox"
                    ? { tagName: "input", attribs: { type: "checkbox", disabled: "", ...(attribs.checked !== undefined ? { checked: "" } : {}) } }
                    : { tagName: "span", attribs: {} },
            div: (tag, attribs) => {
                const a = {};
                if (attribs.style) a.style = attribs.style;
                if (attribs.color) a.style = `color:${attribs.color}`;
                return { tagName: "div", attribs: a };
            },
            img: (tag, attribs) => {
                const a = { ...attribs, src: mapUrl(attribs.src, rel), loading: "lazy", decoding: "async" };
                if (a.width && !/^\d+(px)?$/.test(a.width)) delete a.width;
                if (a.width) a.width = a.width.replace("px", "");
                delete a.height;
                return { tagName: "img", attribs: a };
            },
            a: (tag, attribs) => {
                const href = mapUrl(attribs.href, rel);
                const ext = /^https?:/i.test(href || "");
                return {
                    tagName: "a",
                    attribs: { href, ...(ext ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {}) },
                };
            },
        },
        allowedClasses: { code: [/^language-[\w-]+$/], span: ["c-red"] },
    });
}
function renderContent(text, rel, opts) {
    let s = String(text || "").replace(/\r\n?/g, "\n");
    s = s.replace(/!!!IMAGE:(.+?)!!!/g, (_, name) => `\n![](<${oldImage(name, rel)}>)\n`);
    const html = getMarked(rel).parse(s);
    return sanitize(html, rel, opts);
}

/* ---------------- 摘要 ---------------- */
function excerpt(text, n = 60) {
    const s = String(text || "")
        .replace(/```[\s\S]*?```/g, " [代码] ")
        .replace(/!!!IMAGE:.+?!!!/g, " [图片] ")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " [图片] ")
        .replace(/<img[^>]*>/gi, " [图片] ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/g, " [链接] ")
        .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
        .replace(/[*_`~|]+/g, "")
        .replace(/-{3,}/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const chars = [...s];
    return chars.length > n ? chars.slice(0, n).join("") + "…" : s;
}

/* ---------------- 图标 / Logo ---------------- */
const LOGO_SYMBOL = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><symbol id="logo" viewBox="0 0 64 64"><g transform="rotate(-20 32 30)"><path d="M4 22h56a28 28 0 0 1-56 0Z" fill="#1d7a4c"/><path d="M7.5 22h49a24.5 24.5 0 0 1-49 0Z" fill="#cfeec0"/><path d="M10.5 22h43a21.5 21.5 0 0 1-43 0Z" fill="#ef4b50"/><path d="M10.5 22h43" stroke="#f7838a" stroke-width="2"/><g fill="#1b201d"><ellipse cx="21" cy="29" rx="1.7" ry="2.7" transform="rotate(-25 21 29)"/><ellipse cx="32" cy="34" rx="1.7" ry="2.7"/><ellipse cx="43" cy="29" rx="1.7" ry="2.7" transform="rotate(25 43 29)"/><ellipse cx="26.5" cy="38.5" rx="1.5" ry="2.4" transform="rotate(-15 26.5 38.5)"/><ellipse cx="37.5" cy="38.5" rx="1.5" ry="2.4" transform="rotate(15 37.5 38.5)"/></g></g></symbol></svg>`;
const logo = (cls = "logo") => `<svg class="${cls}" aria-hidden="true"><use href="#logo"/></svg>`;
function icon(name) {
    const paths = {
        search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
        reply: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
        arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    };
    return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}
const pill = n => (n ? `<span class="pill${n >= 10 ? " hot" : ""}">${n}</span>` : "");

/* ---------------- 页面骨架 ---------------- */
function page({ title, rel, active, body, description = "", progress = false }) {
    const navItems = [
        ["index.html", "首页", "home"],
        ["articles.html", "文章", "articles"],
        ["users.html", "用户", "users"],
    ];
    const nav = navItems
        .map(([href, label, key]) => `<a href="${rel}${href}"${active === key ? ' class="active" aria-current="page"' : ""}>${label}</a>`)
        .join("");
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f5f3ec" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0d1210" media="(prefers-color-scheme: dark)">
<title>${esc(title)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ""}
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cg transform='rotate(-20 32 30)'%3E%3Cpath d='M4 22h56a28 28 0 0 1-56 0Z' fill='%231d7a4c'/%3E%3Cpath d='M7.5 22h49a24.5 24.5 0 0 1-49 0Z' fill='%23cfeec0'/%3E%3Cpath d='M10.5 22h43a21.5 21.5 0 0 1-43 0Z' fill='%23ef4b50'/%3E%3C/g%3E%3C/svg%3E">
<link rel="stylesheet" href="${rel}assets/style.css?v=${ASSET_VER}">
</head>
<body>
${LOGO_SYMBOL}
${progress ? '<div class="progress" data-progress></div>' : ""}
<header class="topbar">
  <div class="topbar-inner">
    <a class="brand" href="${rel}index.html">${logo()}<span class="brand-text"><span class="brand-name">${SITE}</span><span class="brand-sub">QA · ARCHIVE</span></span></a>
    <div class="top-actions">
      <button type="button" class="search-btn" data-search-open aria-label="搜索（快捷键 /）">${icon("search")}<span>搜索</span><kbd>/</kbd></button>
      <nav class="nav">${nav}</nav>
    </div>
  </div>
</header>
<main class="main">
${body}
</main>
<script src="${rel}assets/app.js?v=${ASSET_VER}" defer></script>
</body>
</html>
`;
}

/* ---------------- 列表项 ---------------- */
const articleTime = a => Date.parse((a.create_time || "").replace(" ", "T")) || 0;
const dateBlock = t => {
    const s = t || "";
    return `<span class="date"><b>${esc(s.slice(5, 7))}.${esc(s.slice(8, 10))}</b><small>${esc(s.slice(0, 4))}</small></span>`;
};
function articleRow(a, rel, { showAuthor = true } = {}) {
    const t = titleOf(a);
    return `<li class="row" data-id="${a.id}" data-t="${articleTime(a)}" data-c="${a.comments.length}" data-y="${(a.create_time || "").slice(0, 4)}">
<a class="row-link" href="${rel}a/${a.id}.html">${dateBlock(a.create_time)}<span class="row-body"><span class="row-title${a.title?.trim() ? "" : " muted"}">${esc(t)}</span><span class="row-meta"><span>#${a.id}</span>${showAuthor ? `<span>${esc(a.author?.username ?? "")}</span>` : ""}</span></span><span class="row-end">${pill(a.comments.length)}</span></a></li>`;
}
const searchBox = ph =>
    `<label class="search">${icon("search")}<input type="search" placeholder="${esc(ph)}" data-filter autocomplete="off" enterkeyhint="search" aria-label="${esc(ph)}"></label>`;
const optGroup = (label, group, def, opts) =>
    `<div class="side-box"><div class="side-label">${label}</div><div class="opts" data-group="${group}" data-default="${def}" role="group" aria-label="${label}">${opts
        .map(([v, l, n]) => `<button type="button" class="opt" data-v="${v}">${l}${n != null ? `<em>${n}</em>` : ""}</button>`)
        .join("")}</div></div>`;

/* ---------------- 首页 ---------------- */
const ym = t => `${t.slice(0, 4)} 年 ${+t.slice(5, 7)} 月`;
function buildIndex() {
    const all = articleIds.map(id => articles.get(id));
    const latest = [...all].sort((a, b) => articleTime(b) - articleTime(a)).slice(0, 6);
    const hot = [...all].sort((a, b) => b.comments.length - a.comments.length || a.id - b.id).slice(0, 6);
    const first = all.reduce((m, a) => (a.create_time < m ? a.create_time : m), "9999");
    const last = all.reduce((m, a) => (a.create_time > m ? a.create_time : m), "0000");
    const topUsers = [...userFiles.values()]
        .map(u => ({ ...u, n: u.articles.length }))
        .sort((a, b) => b.n - a.n || a.id - b.id)
        .slice(0, 16);

    // 月度发帖柱状图
    const byMonth = new Map();
    for (const a of all) {
        const m = (a.create_time || "").slice(0, 7);
        byMonth.set(m, (byMonth.get(m) || 0) + 1);
    }
    const months = [];
    let [y, mo] = first.slice(0, 7).split("-").map(Number);
    const [ly, lm] = last.slice(0, 7).split("-").map(Number);
    while (y < ly || (y === ly && mo <= lm)) {
        months.push(`${y}-${String(mo).padStart(2, "0")}`);
        if (++mo > 12) (mo = 1), y++;
    }
    const max = Math.max(...byMonth.values());
    const peak = [...byMonth.entries()].sort((a, b) => b[1] - a[1])[0];
    const bars = months
        .map(m => {
            const n = byMonth.get(m) || 0;
            return `<span${n ? "" : ' class="zero"'} style="--v:${n ? Math.max(4, (n / max) * 100).toFixed(1) : 0}%" data-tip="${ym(m)} · ${n} 篇"></span>`;
        })
        .join("");
    const yearCounts = new Map();
    for (const m of months) yearCounts.set(m.slice(0, 4), (yearCounts.get(m.slice(0, 4)) || 0) + 1);

    const years = new Map();
    for (const a of all) {
        const yy = (a.create_time || "").slice(0, 4);
        const e = years.get(yy) || { n: 0, c: 0 };
        e.n++;
        e.c += a.comments.length;
        years.set(yy, e);
    }
    const axis = [...yearCounts]
        .map(([yy, n]) => `<a style="--n:${n}" href="articles.html?year=${yy}">${yy}<em>${years.get(yy)?.n ?? 0} 篇</em></a>`)
        .join("");

    const featureItem = (a, lead) => `<li><a href="a/${a.id}.html">${lead}<span class="f-body"><span class="f-title"><span>${esc(titleOf(a))}</span>${pill(a.comments.length)}</span><span class="f-ex">${esc(excerpt(a.content, 48)) || "（无正文）"}</span><span class="f-meta"><span>${esc(a.author?.username ?? "")}</span><span>${shortDate(a.create_time)}</span></span></span></a></li>`;

    const body = `<div class="wrap">
<section class="intro">
  <div class="intro-text">
    <h1>瓜田存档</h1>
    <p>QA 瓜田 v3 的只读归档。收录 ${ym(first)}至 ${ym(last)}间的全部帖子与评论，按原样保存，不再更新。</p>
    <dl class="facts">
      <div><dt>文章</dt><dd><a href="articles.html">${all.length.toLocaleString()}</a></dd></div>
      <div><dt>评论</dt><dd>${totalComments.toLocaleString()}</dd></div>
      <div><dt>用户</dt><dd><a href="users.html?scope=all">${Object.keys(usersIndex).length.toLocaleString()}</a></dd></div>
    </dl>
    <button type="button" class="home-search" data-search-open>${icon("search")}<span>搜索帖子、评论和用户…</span><kbd>/</kbd></button>
  </div>
  <figure class="trend">
    <figcaption>每月发帖<span>高峰 ${ym(peak[0])}，${peak[1]} 篇</span></figcaption>
    <div class="bars">${bars}</div>
    <div class="bars-axis">${axis}</div>
  </figure>
</section>
<div class="grid-2">
  <section class="card">
    <div class="card-head"><h2>最新发布</h2><a class="more" href="articles.html?sort=new">查看更多</a></div>
    <ul class="feature">${latest.map(a => featureItem(a, dateBlock(a.create_time))).join("")}</ul>
  </section>
  <section class="card">
    <div class="card-head"><h2>讨论最热</h2><a class="more" href="articles.html?sort=hot">查看更多</a></div>
    <ul class="feature">${hot.map((a, i) => featureItem(a, `<span class="rank">${i + 1}</span>`)).join("")}</ul>
  </section>
</div>
<section class="card">
  <div class="card-head"><h2>活跃作者</h2><a class="more" href="users.html?sort=new">全部用户</a></div>
  <div class="chips">${topUsers.map(u => `<a class="chip" href="u/${u.id}.html">${avatar(u.username, "sm")}<span>${esc(u.username)}</span><em>${u.n} 篇</em></a>`).join("")}</div>
</section>
</div>`;
    fs.writeFileSync(p("index.html"), page({ title: `${SITE} · QA 瓜田 v3`, rel: "", active: "home", body, description: SITE_SUB }));
}

/* ---------------- 文章列表 ---------------- */
function buildArticles() {
    const all = articleIds.map(id => articles.get(id));
    const years = new Map();
    for (const a of all) {
        const yy = (a.create_time || "").slice(0, 4);
        years.set(yy, (years.get(yy) || 0) + 1);
    }
    const body = `<div class="wrap">
<div class="page-head"><h1>全部文章</h1><p>${all.length.toLocaleString()} 篇文章 · ${totalComments.toLocaleString()} 条评论</p></div>
<div class="layout">
  <aside class="side">
    ${searchBox("搜索标题、作者或编号")}
    ${optGroup("排序", "sort", "id", [["id", "按编号"], ["new", "最新发布"], ["old", "最早发布"], ["hot", "评论最多"]])}
    ${optGroup("年份", "year", "", [["", "全部年份", all.length], ...[...years].sort().map(([yy, n]) => [yy, `${yy} 年`, n])])}
  </aside>
  <section>
    <p class="count" data-count>共 ${all.length} 篇</p>
    <button type="button" class="ft-hint" data-fulltext hidden></button>
    <ul class="rows list" data-list>${all.map(a => articleRow(a, "")).join("\n")}</ul>
    <p class="empty" data-empty hidden>没有找到匹配的文章</p>
  </section>
</div>
</div>`;
    fs.writeFileSync(p("articles.html"), page({ title: `全部文章 · ${SITE}`, rel: "", active: "articles", body }));
}

/* ---------------- 用户列表 ---------------- */
function buildUsers() {
    const ids = Object.keys(usersIndex).map(Number).sort((a, b) => a - b);
    const withPosts = ids.filter(hasUserPage).length;
    const items = ids
        .map(id => {
            const name = usersIndex[id];
            const u = userFiles.get(id);
            const n = u ? u.articles.length : 0;
            const c = userComments.get(id)?.length ?? 0;
            const meta = [`#${id}`, n ? `${n} 篇` : "", c ? `${c} 评` : ""].filter(Boolean).join(" · ");
            const inner = `${avatar(name)}<span class="ucard-body"><span class="ucard-name">${esc(name)}</span><span class="ucard-meta">${meta}</span></span>`;
            return `<li data-id="${id}" data-t="${n}" data-c="${c}"${u ? "" : " data-nopost"}>${
                u ? `<a class="ucard" href="u/${id}.html">${inner}</a>` : `<div class="ucard disabled" title="该用户没有发表过帖子">${inner}</div>`
            }</li>`;
        })
        .join("\n");
    const body = `<div class="wrap">
<div class="page-head"><h1>用户</h1><p>${ids.length.toLocaleString()} 位注册用户，其中 ${withPosts} 位发过帖</p></div>
<div class="layout">
  <aside class="side">
    ${searchBox("搜索用户名或 ID")}
    ${optGroup("范围", "scope", "posted", [["posted", "发过帖", withPosts], ["all", "全部用户", ids.length]])}
    ${optGroup("排序", "sort", "id", [["id", "按 ID"], ["new", "发帖最多"], ["hot", "评论最多"]])}
  </aside>
  <section>
    <p class="count" data-count></p>
    <ul class="ugrid" data-list>${items}</ul>
    <p class="empty" data-empty hidden>没有找到匹配的用户</p>
  </section>
</div>
</div>`;
    fs.writeFileSync(p("users.html"), page({ title: `用户 · ${SITE}`, rel: "", active: "users", body }));
}

/* ---------------- 文章详情 ---------------- */
function buildArticle(a, prev, next) {
    const rel = "../";
    const t = titleOf(a);
    const byId = new Map(a.comments.map((c, i) => [c.id, { c, floor: i + 1 }]));
    const comments = a.comments
        .map((c, i) => {
            const r = c.reply != null ? byId.get(c.reply) : null;
            const quote =
                c.reply != null
                    ? r
                        ? `<a class="quote" href="#c${c.reply}"><b>${icon("reply")} ${esc(r.c.author?.username)}</b> · #${r.floor}<span>${esc(excerpt(r.c.content, 70)) || "（空）"}</span></a>`
                        : `<span class="quote">${icon("reply")} 回复了一条已不存在的评论</span>`
                    : "";
            const state = c.state ? `<span class="tag warn" title="原始状态码">状态 ${c.state}</span>` : "";
            const isOP = c.author?.id === a.author?.id;
            return `<li class="comment" id="c${c.id}">
${avatar(c.author?.username)}
<div class="comment-main">
  <div class="comment-head">${userLink(c.author, rel)}${isOP ? '<span class="tag op">楼主</span>' : ""}${state}<time>${esc(shortTime(c.time))}</time><span class="floor">#${i + 1}</span></div>
  ${quote}
  <div class="prose small">${renderContent(c.content, rel, { headings: false })}</div>
  <time class="comment-time-m">${esc(shortTime(c.time))}</time>
</div>
</li>`;
        })
        .join("\n");
    const updated = a.update_time && a.update_time !== a.create_time ? `<span>编辑于 ${esc(shortTime(a.update_time))}</span>` : "";
    const state = a.state ? `<span class="tag warn" title="原始状态码">状态 ${a.state}</span>` : "";
    const navLink = (x, dir) =>
        x
            ? `<a class="pn ${dir}" href="${x.id}.html"><small>${dir === "prev" ? "← 上一篇" : "下一篇 →"}</small><span>${esc(titleOf(x))}</span></a>`
            : `<span class="pn ${dir} none"></span>`;
    const body = `<div class="wrap narrow">
<article class="card article">
  <nav class="crumbs"><a href="${rel}articles.html">全部文章</a><span>/</span><span>#${a.id}</span></nav>
  <h1 class="article-title${a.title?.trim() ? "" : " muted"}">${esc(t)}</h1>
  <div class="byline">
    ${avatar(a.author?.username, "md")}
    <div class="byline-main"><div class="byline-name">${userLink(a.author, rel)}</div>
    <div class="byline-meta"><time>${esc(shortTime(a.create_time))}</time>${updated}${state}</div></div>
    ${a.comments.length ? `<a href="#comments">${pill(a.comments.length)}</a>` : ""}
  </div>
  <div class="prose">${renderContent(a.content, rel) || '<p class="muted">（无正文）</p>'}</div>
</article>
<section class="card comments-card" id="comments">
  <div class="card-head"><h2>评论 <span class="muted">${a.comments.length}</span></h2></div>
  ${a.comments.length ? `<ol class="comments">${comments}</ol>` : '<p class="empty">还没有人评论</p>'}
</section>
<nav class="prevnext">${navLink(prev, "prev")}${navLink(next, "next")}</nav>
</div>`;
    fs.writeFileSync(p("a", `${a.id}.html`), page({ title: `${t} · ${SITE}`, rel, active: "articles", body, description: excerpt(a.content, 100), progress: true }));
}

/* ---------------- 用户详情 ---------------- */
function buildUser(u) {
    const rel = "../";
    const list = u.articles
        .map(x => articles.get(x.id) ?? { id: x.id, title: x.title, comments: [], author: u })
        .sort((a, b) => articleTime(b) - articleTime(a) || b.id - a.id);
    const cs = (userComments.get(u.id) ?? []).slice().sort((a, b) => (b.comment.time > a.comment.time ? 1 : -1));
    const commentItems = cs
        .map(
            ({ article: a, comment: c }) => `<li class="ucomment"><a href="${rel}a/${a.id}.html#c${c.id}">
<span class="ucomment-text">${esc(excerpt(c.content, 120)) || "（空）"}</span>
<span class="row-meta"><span>评论于</span><span>${esc(titleOf(a))}</span><span>${shortDate(c.time)}</span></span></a></li>`
        )
        .join("\n");
    const body = `<div class="wrap narrow">
<section class="card profile" style="--h:${hue(u.username)}">
  <div class="profile-banner"></div>
  <div class="profile-body">
    ${avatar(u.username, "lg")}
    <div class="profile-name">
      <h1>${esc(u.username)}</h1>
      <p>用户 ID ${u.id}${list.length ? ` · 首帖 ${shortDate(list[list.length - 1].create_time)}` : ""}</p>
    </div>
    <div class="profile-stats">
      <div><b>${list.length}</b><span>文章</span></div>
      <div><b>${cs.length}</b><span>评论</span></div>
    </div>
  </div>
</section>
<section class="card">
  <div class="card-head"><h2>发表的文章 <span class="muted">${list.length}</span></h2></div>
  <ul class="rows">${list.map(a => articleRow(a, rel, { showAuthor: false })).join("\n")}</ul>
</section>
${cs.length ? `<section class="card"><div class="card-head"><h2>发表的评论 <span class="muted">${cs.length}</span></h2></div><ul class="rows">${commentItems}</ul></section>` : ""}
</div>`;
    fs.writeFileSync(p("u", `${u.id}.html`), page({ title: `${u.username} · ${SITE}`, rel, active: "users", body }));
}

/* ---------------- 旧地址兼容 ---------------- */
function buildRedirect(file, dir, label) {
    const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>跳转中…</title>
<script>
(function(){var id=new URLSearchParams(location.search).get("id");
location.replace(id && /^\\d+$/.test(id) ? "${dir}/" + id + ".html" : "${label}");})();
</script></head>
<body><p>正在跳转… <a href="${label}">返回列表</a></p></body></html>
`;
    fs.writeFileSync(p(file), html);
}

/* ---------------- 全文搜索索引 ---------------- */
// 只保留可搜索的纯文本，体积尽量小；浏览器端按需加载（首次打开搜索时）
function plainText(text) {
    return String(text || "")
        .replace(/```[^\n]*\n?/g, " ")
        .replace(/!!!IMAGE:.+?!!!/g, " ")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/<img[^>]*>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
        .replace(/[*_`~|]{2,}/g, "")
        .replace(/-{3,}|={3,}/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}
function buildSearchIndex() {
    const order = articleIds.map(id => articles.get(id));
    const pos = new Map(order.map((a, i) => [a.id, i]));
    // 第一层：标题 / 作者 / 用户（小，打开搜索立即可用）
    const meta = {
        a: order.map(a => [a.id, a.title?.trim() || "", a.author?.username ?? "", hasUserPage(a.author?.id) ? a.author.id : 0, shortDate(a.create_time), a.comments.length]),
        u: Object.keys(usersIndex)
            .map(Number)
            .sort((x, y) => x - y)
            .map(id => [id, usersIndex[id], userFiles.get(id)?.articles.length ?? 0, userComments.get(id)?.length ?? 0, hasUserPage(id) ? 1 : 0]),
    };
    // 第二层：正文与评论全文（后台加载）
    const text = { x: order.map(a => plainText(a.content)), c: [] };
    for (const a of order)
        for (const c of a.comments) {
            const t = plainText(c.content);
            if (t) text.c.push([pos.get(a.id), c.id, c.author?.username ?? "", t]);
        }
    const m = JSON.stringify(meta);
    const t = JSON.stringify(text);
    fs.writeFileSync(p("assets/search-meta.json"), m);
    fs.writeFileSync(p("assets/search-text.json"), t);
    fs.rmSync(p("assets/search-index.json"), { force: true });
    return [m.length, t.length];
}

/* ---------------- 执行 ---------------- */
for (const d of ["a", "u"]) {
    fs.rmSync(p(d), { recursive: true, force: true });
    fs.mkdirSync(p(d), { recursive: true });
}
buildIndex();
buildArticles();
buildUsers();
articleIds.forEach((id, i) => buildArticle(articles.get(id), articles.get(articleIds[i - 1]), articles.get(articleIds[i + 1])));
for (const u of userFiles.values()) buildUser(u);
const indexSize = buildSearchIndex();
buildRedirect("article.html", "a", "articles.html");
buildRedirect("user.html", "u", "users.html");

// 404 页面（a/u 目录下不存在的页面）
fs.writeFileSync(
    p("404.html"),
    page({
        title: `页面不存在 · ${SITE}`,
        rel: "/",
        active: "",
        body: `<div class="wrap narrow"><section class="card empty-state">${logo()}<h1>页面不存在</h1><p class="muted">这个瓜可能已经被吃完了。</p><a class="btn primary" href="/index.html">回到首页</a></section></div>`,
    })
);

const orphan = Object.keys(articleIndex).filter(id => !articles.has(+id)).length;
console.log(`articles: ${articles.size}, user pages: ${userFiles.size}, users: ${Object.keys(usersIndex).length}, comments: ${totalComments}, index-only articles: ${orphan}, search index: meta ${(indexSize[0] / 1024).toFixed(0)}K chars, text ${(indexSize[1] / 1024).toFixed(0)}K chars`);
