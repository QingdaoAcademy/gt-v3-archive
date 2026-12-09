(function () {
    "use strict";
    var d = document;
    var each = function (list, fn) { Array.prototype.forEach.call(list, fn); };
    var me = d.currentScript;
    var ASSETS = me ? me.src.replace(/[^/]*$/, "") : "assets/";
    var VER = (me && (/[?&]v=([^&]+)/.exec(me.src) || [])[1]) || "1";
    var ROOT = ASSETS.replace(/assets\/$/, "");
    var escHtml = function (s) {
        return String(s).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
    };

    /* ==========================================================
       全文搜索弹窗（引擎在 search.js，默认跑在 Web Worker 里；
       索引只在第一次打开搜索时才下载，平时不占流量）
       ========================================================== */
    var Search = (function () {
        var el, input, statusEl, usersEl, listEl, moreBtn, helpEl, recentEl;
        var post = null, queue = [], worker = null, usedFallback = false;
        var seq = 0, limit = 30, active = -1, stage = "idle", lastRes = null, timer = 0, isOpen = false;
        var RECENT_KEY = "gt-recent-search";

        var send = function (m) { if (post) post(m); else queue.push(m); };
        var ready = function (fn) { post = fn; var q = queue; queue = []; q.forEach(fn); };
        var fallback = function () {
            if (usedFallback) return;
            usedFallback = true;
            if (worker) { worker.terminate(); worker = null; }
            post = null;
            var s = d.createElement("script");
            s.src = ASSETS + "search.js?v=" + VER;
            s.onload = function () { ready(window.GTSearch.create(ASSETS, VER, onMsg)); };
            d.head.appendChild(s);
        };
        var boot = function () {
            if (stage !== "idle") return;
            stage = "loading";
            try {
                worker = new Worker(ASSETS + "search.js?v=" + VER);
                worker.onmessage = function (e) { onMsg(e.data); };
                worker.onerror = function (e) { if (e && e.preventDefault) e.preventDefault(); fallback(); };
                worker.postMessage({ t: "init", base: ASSETS, ver: VER });
                ready(function (m) { worker && worker.postMessage(m); });
            } catch (e) {
                fallback();
            }
        };

        var recent = function () {
            try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch (e) { return []; }
        };
        var remember = function (q) {
            q = (q || "").trim();
            if (!q) return;
            try {
                var r = recent().filter(function (x) { return x !== q; });
                r.unshift(q);
                localStorage.setItem(RECENT_KEY, JSON.stringify(r.slice(0, 8)));
            } catch (e) {}
        };

        var build = function () {
            el = d.createElement("div");
            el.className = "sx";
            el.hidden = true;
            el.setAttribute("role", "dialog");
            el.setAttribute("aria-modal", "true");
            el.setAttribute("aria-label", "全文搜索");
            el.innerHTML =
                '<div class="sx-panel">' +
                '<div class="sx-bar"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
                '<input type="search" placeholder="搜索标题、正文、评论、用户…" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="搜索">' +
                '<button type="button" class="sx-close">取消</button></div>' +
                '<div class="sx-body">' +
                '<p class="sx-status" aria-live="polite"></p>' +
                '<div class="sx-users"></div>' +
                '<ol class="sx-list"></ol>' +
                '<button type="button" class="sx-more" hidden></button>' +
                '<div class="sx-help">' +
                '<div class="sx-recent"></div>' +
                '<div class="sx-tips"><p class="sx-label">搜索技巧</p><ul>' +
                "<li><code>瓜田 更新</code>空格分隔，同时包含多个词</li>" +
                "<li><code>\"服务器崩溃\"</code>加引号，精确匹配整句</li>" +
                "<li><code>表白 -八年级</code>减号排除某个词</li>" +
                "<li><code>user:test</code> 或 <code>@test</code>只看某位作者</li>" +
                "<li><code>year:2023</code> 或 <code>2023年</code>只看某一年</li>" +
                "<li><code>#25</code>按编号直达文章</li>" +
                "<li>打错字也没关系，找不到时会给出近似结果</li>" +
                "</ul></div></div>" +
                "</div></div>";
            d.body.appendChild(el);
            input = el.querySelector("input");
            statusEl = el.querySelector(".sx-status");
            usersEl = el.querySelector(".sx-users");
            listEl = el.querySelector(".sx-list");
            moreBtn = el.querySelector(".sx-more");
            helpEl = el.querySelector(".sx-help");
            recentEl = el.querySelector(".sx-recent");

            el.addEventListener("click", function (e) {
                if (e.target === el) close();
                var r = e.target.closest && e.target.closest("[data-q]");
                if (r) { input.value = r.getAttribute("data-q"); input.focus(); run(true); }
                if (e.target.closest && e.target.closest(".sx-item")) remember(input.value);
            });
            el.querySelector(".sx-close").addEventListener("click", close);
            moreBtn.addEventListener("click", function () { limit += 30; run(false); });
            input.addEventListener("input", function () {
                clearTimeout(timer);
                timer = setTimeout(function () { run(true); }, 60);
            });
            input.addEventListener("keydown", function (e) {
                var items = listEl.querySelectorAll(".sx-item");
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    if (!items.length) return;
                    active = e.key === "ArrowDown" ? Math.min(items.length - 1, active + 1) : Math.max(0, active - 1);
                    setActive(items);
                } else if (e.key === "Enter") {
                    e.preventDefault();
                    var target = items[active >= 0 ? active : 0];
                    if (target) { remember(input.value); location.href = target.href; }
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    if (input.value) { input.value = ""; run(true); } else close();
                }
            });
        };
        var setActive = function (items) {
            each(items, function (it, i) { it.classList.toggle("on", i === active); });
            if (items[active]) items[active].scrollIntoView({ block: "nearest" });
        };

        var showRecent = function () {
            var r = recent();
            recentEl.innerHTML = r.length
                ? '<p class="sx-label">最近搜索</p><div class="sx-chips">' +
                  r.map(function (q) { return '<button type="button" class="sx-chip" data-q="' + escHtml(q) + '">' + escHtml(q) + "</button>"; }).join("") +
                  "</div>"
                : "";
        };

        var run = function (reset) {
            if (reset) { limit = 30; active = -1; }
            var q = input.value;
            if (!q.trim()) { render({ empty: true }); return; }
            send({ t: "q", q: q, limit: limit, seq: ++seq });
        };

        var stageNote = function () {
            if (stage === "loading") return "正在加载索引…";
            if (stage === "meta") return "正文和评论索引加载中，目前只搜索了标题和作者";
            if (stage === "meta-only" || stage === "error") return "正文索引加载失败，目前只能搜索标题和作者";
            return "";
        };

        var render = function (res) {
            lastRes = res;
            if (res.empty) {
                listEl.innerHTML = "";
                usersEl.innerHTML = "";
                moreBtn.hidden = true;
                helpEl.hidden = false;
                statusEl.textContent = stageNote();
                showRecent();
                return;
            }
            helpEl.hidden = true;
            var note = stageNote();
            statusEl.innerHTML = res.total
                ? "找到 <b>" + res.total + "</b> 篇" + (res.fuzzy ? "（含近似结果）" : "") + '<span class="sx-ms">' + res.ms + " ms</span>" + (note ? '<span class="sx-note">' + note + "</span>" : "")
                : res.users && res.users.length
                ? "没有找到相关文章" + (note ? '<span class="sx-note">' + note + "</span>" : "")
                : "没有找到相关内容。试试更短的词，或去掉筛选条件" + (note ? '<span class="sx-note">' + note + "</span>" : "");

            usersEl.innerHTML = (res.users || []).length
                ? '<p class="sx-label">用户</p><div class="sx-chips">' +
                  res.users
                      .map(function (u) {
                          var inner = "<span>" + u.name + "</span><em>" + (u.posts ? u.posts + " 篇" : u.cmts ? u.cmts + " 评" : "") + "</em>";
                          return u.page ? '<a class="sx-chip" href="' + ROOT + "u/" + u.id + '.html">' + inner + "</a>" : '<span class="sx-chip off">' + inner + "</span>";
                      })
                      .join("") +
                  "</div>"
                : "";

            var hl = (res.terms || []).join(" ");
            listEl.innerHTML = res.results
                .map(function (r) {
                    var href = ROOT + "a/" + r.id + ".html" + (hl ? "?hl=" + encodeURIComponent(hl) : "") + (r.cid ? "#c" + r.cid : "");
                    var tag =
                        r.where === "fuzzy" ? '<span class="tag warn">近似</span>' :
                        r.where === "comment" ? '<span class="tag">评论</span>' :
                        r.where === "content" ? '<span class="tag">正文</span>' : "";
                    return (
                        '<li><a class="sx-item" href="' + href + '">' +
                        '<span class="sx-title">' + (r.title || '<span class="muted">（无标题）</span>') + "</span>" +
                        (r.snippet ? '<span class="sx-snip">' + (r.cauthor ? "<b>" + r.cauthor + "：</b>" : "") + r.snippet + "</span>" : "") +
                        '<span class="sx-meta">' + tag + "<span>#" + r.id + "</span><span>" + r.author + "</span><span>" + r.date + "</span>" +
                        (r.cc ? '<span class="cmt">' + r.cc + " 评论</span>" : "") +
                        "</span></a></li>"
                    );
                })
                .join("");
            var rest = res.total - res.results.length;
            moreBtn.hidden = rest <= 0;
            moreBtn.textContent = "显示更多（还有 " + rest + " 篇）";
            if (active >= 0) setActive(listEl.querySelectorAll(".sx-item"));
        };

        var onMsg = function (m) {
            if (m.t === "stage") {
                stage = m.stage;
                if (lastRes && isOpen) render(lastRes);
                return;
            }
            if (m.t === "r" && m.seq === seq && input.value.trim()) render(m);
        };

        var onPop = function () { if (isOpen) close(true); };
        var open = function (q) {
            if (!el) build();
            boot();
            if (typeof q === "string" && q) input.value = q;
            if (!isOpen) {
                isOpen = true;
                el.hidden = false;
                d.documentElement.classList.add("sx-open");
                try { history.pushState({ sx: 1 }, ""); } catch (e) {}
                window.addEventListener("popstate", onPop);
            }
            input.focus();
            input.select();
            run(true);
        };
        var close = function (fromPop) {
            if (!isOpen) return;
            isOpen = false;
            el.hidden = true;
            d.documentElement.classList.remove("sx-open");
            window.removeEventListener("popstate", onPop);
            if (fromPop !== true && history.state && history.state.sx) history.back();
        };

        d.addEventListener("click", function (e) {
            var b = e.target.closest && e.target.closest("[data-search-open]");
            if (b) { e.preventDefault(); open(); }
        });
        d.addEventListener("keydown", function (e) {
            var tag = (e.target.tagName || "").toLowerCase();
            var typing = tag === "input" || tag === "textarea" || e.target.isContentEditable;
            if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) { e.preventDefault(); isOpen ? close() : open(); }
            else if (e.key === "/" && !typing && !isOpen) { e.preventDefault(); open(); }
        });
        // 鼠标移到搜索入口上时提前开始加载索引，打开时几乎无需等待
        d.addEventListener("pointerover", function (e) {
            if (stage === "idle" && e.target.closest && e.target.closest("[data-search-open]")) boot();
        }, { passive: true });
        // 页面从缓存恢复（返回上一页）时把弹窗关掉
        window.addEventListener("pageshow", function (e) { if (e.persisted && isOpen) close(true); });

        return { open: open };
    })();

    /* ---------- 文章页：高亮从搜索带过来的关键词 ---------- */
    (function () {
        var hl = new URLSearchParams(location.search).get("hl");
        var article = d.querySelector(".article");
        if (!hl || !article) return;
        var norm1 = function (c) {
            var n = c;
            try { var k = c.normalize("NFKC").toLowerCase(); n = k.length === 1 ? k : c.toLowerCase().length === 1 ? c.toLowerCase() : c; } catch (e) {}
            return n;
        };
        var normStr = function (s) { var o = ""; for (var i = 0; i < s.length; i++) o += norm1(s[i]); return o; };
        var terms = hl.split(/\s+/).map(function (t) { try { t = t.normalize("NFKC"); } catch (e) {} return t.toLowerCase(); }).filter(Boolean);
        if (!terms.length) return;
        var marks = [];
        var roots = d.querySelectorAll(".article-title, .prose");
        each(roots, function (root) {
            var walker = d.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
            var nodes = [], n;
            while ((n = walker.nextNode())) if (n.nodeValue.trim()) nodes.push(n);
            nodes.forEach(function (node) {
                var text = node.nodeValue, low = normStr(text), rs = [];
                terms.forEach(function (t) {
                    var p = low.indexOf(t);
                    while (p >= 0) { rs.push([p, p + t.length]); p = low.indexOf(t, p + t.length); }
                });
                if (!rs.length) return;
                rs.sort(function (a, b) { return a[0] - b[0]; });
                var frag = d.createDocumentFragment(), at = 0;
                rs.forEach(function (r) {
                    if (r[0] < at) return;
                    frag.appendChild(d.createTextNode(text.slice(at, r[0])));
                    var m = d.createElement("mark");
                    m.className = "hl";
                    m.textContent = text.slice(r[0], r[1]);
                    frag.appendChild(m);
                    marks.push(m);
                    at = r[1];
                });
                frag.appendChild(d.createTextNode(text.slice(at)));
                node.parentNode.replaceChild(frag, node);
            });
        });
        if (!marks.length) return;
        var cur = -1;
        var bar = d.createElement("div");
        bar.className = "hlbar";
        bar.innerHTML =
            '<span>高亮 <b>' + escHtml(terms.join(" ")) + "</b> · " + marks.length + ' 处</span>' +
            '<button type="button" data-hl="next">下一处</button><button type="button" data-hl="clear" aria-label="清除高亮">×</button>';
        d.body.appendChild(bar);
        var go = function () {
            if (marks[cur]) marks[cur].classList.remove("cur");
            cur = (cur + 1) % marks.length;
            marks[cur].classList.add("cur");
            marks[cur].scrollIntoView({ block: "center", behavior: "smooth" });
            bar.querySelector("span").lastChild.nodeValue = " · " + (cur + 1) + " / " + marks.length + " 处";
        };
        bar.addEventListener("click", function (e) {
            var a = e.target.getAttribute("data-hl");
            if (a === "next") go();
            if (a === "clear") {
                marks.forEach(function (m) { m.replaceWith(d.createTextNode(m.textContent)); });
                bar.remove();
                var p = new URLSearchParams(location.search);
                p.delete("hl");
                var s = p.toString();
                history.replaceState(history.state, "", location.pathname + (s ? "?" + s : "") + location.hash);
            }
        });
        // 从评论命中跳过来时保留锚点位置，否则滚到第一处
        if (!location.hash) setTimeout(go, 60);
    })();

    /* ---------- 列表：搜索 / 排序 / 年份 / 范围 ---------- */
    var list = d.querySelector("[data-list]");
    if (list) {
        var items = Array.prototype.slice.call(list.children);
        var keys = items.map(function (li) { return li.textContent.replace(/\s+/g, " ").toLowerCase(); });
        var input = d.querySelector("[data-filter]");
        var countEl = d.querySelector("[data-count]");
        var emptyEl = d.querySelector("[data-empty]");
        var ftHint = d.querySelector("[data-fulltext]");
        if (ftHint) ftHint.addEventListener("click", function () { Search.open(state.q.trim()); });
        var params = new URLSearchParams(location.search);
        var groups = {};
        var state = { q: params.get("q") || "" };

        each(d.querySelectorAll("[data-group]"), function (g) {
            var name = g.getAttribute("data-group");
            var def = g.getAttribute("data-default") || "";
            var btns = g.querySelectorAll("[data-v]");
            var valid = [];
            each(btns, function (b) { valid.push(b.getAttribute("data-v")); });
            var v = params.get(name);
            groups[name] = { def: def, btns: btns };
            state[name] = v !== null && valid.indexOf(v) >= 0 ? v : def;
            each(btns, function (b) {
                b.addEventListener("click", function () {
                    state[name] = b.getAttribute("data-v");
                    update(name === "sort");
                });
            });
        });

        var num = function (li, a) { return +li.getAttribute(a); };
        var sorters = {
            id: function (a, b) { return num(a, "data-id") - num(b, "data-id"); },
            new: function (a, b) { return num(b, "data-t") - num(a, "data-t") || num(b, "data-id") - num(a, "data-id"); },
            old: function (a, b) { return num(a, "data-t") - num(b, "data-t") || num(a, "data-id") - num(b, "data-id"); },
            hot: function (a, b) { return num(b, "data-c") - num(a, "data-c") || num(a, "data-id") - num(b, "data-id"); },
        };
        var unit = list.classList.contains("ugrid") ? " 位" : " 篇";

        var update = function (resort) {
            // 选中态
            Object.keys(groups).forEach(function (name) {
                each(groups[name].btns, function (b) {
                    var on = b.getAttribute("data-v") === state[name];
                    b.classList.toggle("on", on);
                    b.setAttribute("aria-pressed", on ? "true" : "false");
                });
            });
            // 排序
            if (resort) {
                var f = sorters[state.sort] || sorters.id;
                var frag = d.createDocumentFragment();
                items.map(function (li, i) { return [li, i]; })
                    .sort(function (a, b) { return f(a[0], b[0]); })
                    .forEach(function (x) { frag.appendChild(x[0]); });
                list.appendChild(frag);
            }
            // 筛选
            var words = state.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
            var n = 0;
            for (var i = 0; i < items.length; i++) {
                var li = items[i];
                var ok = true;
                if (state.scope === "posted" && li.hasAttribute("data-nopost")) ok = false;
                if (ok && state.year && li.getAttribute("data-y") !== state.year) ok = false;
                if (ok) for (var j = 0; j < words.length; j++) if (keys[i].indexOf(words[j]) < 0) { ok = false; break; }
                li.hidden = !ok;
                if (ok) n++;
            }
            if (countEl) countEl.textContent = (n === items.length ? "共 " : "找到 ") + n + unit;
            if (emptyEl) emptyEl.hidden = n > 0;
            if (ftHint) {
                var qq = state.q.trim();
                ftHint.hidden = !qq;
                ftHint.textContent = "在正文和评论中搜索「" + qq + "」→";
            }
            // 同步地址栏，方便分享
            var p = new URLSearchParams();
            if (state.q.trim()) p.set("q", state.q.trim());
            Object.keys(groups).forEach(function (name) { if (state[name] !== groups[name].def) p.set(name, state[name]); });
            var s = p.toString();
            history.replaceState(null, "", location.pathname + (s ? "?" + s : "") + location.hash);
        };

        if (input) {
            input.value = state.q;
            var t;
            input.addEventListener("input", function () {
                clearTimeout(t);
                t = setTimeout(function () { state.q = input.value; update(false); }, 80);
            });
        }
        update(state.sort && state.sort !== "id");
    }

    /* ---------- 图片：点击放大、加载失败提示 ---------- */
    d.addEventListener(
        "error",
        function (e) {
            var img = e.target;
            if (!img || img.tagName !== "IMG" || !img.closest(".prose") || img.dataset.failed) return;
            img.dataset.failed = "1";
            var box = d.createElement("div");
            box.className = "missing-img";
            box.textContent = "🖼️ 图片已丢失" + (img.alt ? "：" + img.alt : "");
            img.replaceWith(box);
        },
        true
    );
    d.addEventListener("click", function (e) {
        var img = e.target;
        if (!img || img.tagName !== "IMG" || !img.closest(".prose") || img.closest("a")) return;
        var box = d.createElement("div");
        box.className = "lightbox";
        var big = d.createElement("img");
        big.src = img.currentSrc || img.src;
        big.alt = img.alt;
        box.appendChild(big);
        var close = function () { box.remove(); d.removeEventListener("keydown", onKey); };
        var onKey = function (ev) { if (ev.key === "Escape") close(); };
        box.addEventListener("click", close);
        d.addEventListener("keydown", onKey);
        d.body.appendChild(box);
    });

    /* ---------- 阅读进度 + 回到顶部 ---------- */
    var bar = d.querySelector("[data-progress]");
    var btn = d.createElement("button");
    btn.className = "to-top";
    btn.type = "button";
    btn.setAttribute("aria-label", "回到顶部");
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
    btn.addEventListener("click", function () { window.scrollTo({ top: 0, behavior: "smooth" }); });
    d.body.appendChild(btn);
    var ticking = false;
    var onScroll = function () {
        ticking = false;
        var y = window.scrollY;
        btn.classList.toggle("show", y > 800);
        if (bar) {
            var h = d.documentElement.scrollHeight - window.innerHeight;
            bar.style.transform = "scaleX(" + (h > 0 ? Math.min(1, y / h) : 0) + ")";
        }
    };
    window.addEventListener("scroll", function () {
        if (!ticking) { ticking = true; requestAnimationFrame(onScroll); }
    }, { passive: true });
    onScroll();
})();
