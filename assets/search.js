/*
 * 瓜田存档 · 全文搜索引擎
 * 既可作为 Web Worker 运行（默认），也可在主线程中作为普通脚本加载（Worker 不可用时的后备）。
 *
 * 数据分两层按需加载：
 *   search-meta.json  标题 / 作者 / 用户      —— 打开搜索后立刻可用
 *   search-text.json  正文 / 评论全文          —— 后台加载，完成后自动用全文重新搜索
 *
 * 查询语法：
 *   空格分隔多个词（同时包含）   "精确 短语"   -排除词
 *   user:作者 / @作者   year:2022 / 2022年   #编号
 */
(function (root) {
    "use strict";

    /* ---------- 文本归一化（逐字符，保持长度不变，便于把命中位置映射回原文） ---------- */
    var charCache = Object.create(null);
    function normChar(c) {
        var n = charCache[c];
        if (n !== undefined) return n;
        n = c;
        try {
            var k = c.normalize("NFKC").toLowerCase();
            if (k.length === 1) n = k;
            else {
                k = c.toLowerCase();
                if (k.length === 1) n = k;
            }
        } catch (e) {}
        charCache[c] = n;
        return n;
    }
    function norm(s) {
        s = s || "";
        var out = "";
        for (var i = 0; i < s.length; i++) {
            var code = s.charCodeAt(i);
            if (code < 128) out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : s[i];
            else out += normChar(s[i]);
        }
        return out;
    }
    // 查询词用完整的 NFKC 归一化（长度可以变）
    function normQuery(s) {
        try { s = s.normalize("NFKC"); } catch (e) {}
        return s.toLowerCase();
    }

    var esc = function (s) {
        return String(s).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
    };

    /* ---------- 查询解析 ---------- */
    var STRIP = /^[\s.,，。、!！?？:：;；'"“”‘’()（）\[\]【】<>《》~～·…]+|[\s.,，。、!！?？:：;；'"“”‘’()（）\[\]【】<>《》~～·…]+$/g;
    function parse(q) {
        var res = { inc: [], exc: [], author: [], year: "", id: 0, raw: q.trim(), phrase: false };
        var re = /(-?)(?:(user|author|作者|用户|year|年份)[:：])?(?:"([^"]*)"?|“([^”]*)”?|(\S+))/gi;
        var m;
        while ((m = re.exec(q))) {
            var neg = m[1] === "-";
            var key = (m[2] || "").toLowerCase();
            var val = m[3] != null ? m[3] : m[4] != null ? m[4] : m[5] || "";
            var phrase = m[3] != null || m[4] != null;
            if (!key && !phrase) {
                if (/^@./.test(val)) { key = "user"; val = val.slice(1); }
                else if (/^#\d+$/.test(val)) { res.id = +val.slice(1); continue; }
                else if (/^(19|20)\d\d年$/.test(val)) { key = "year"; val = val.slice(0, 4); }
            }
            if (!phrase) val = val.replace(STRIP, "");
            else if (!neg && !key) res.phrase = true;
            val = normQuery(val);
            if (!val) continue;
            if (key === "user" || key === "author" || key === "作者" || key === "用户") res.author.push(val);
            else if (key === "year" || key === "年份") res.year = val.slice(0, 4);
            else if (neg) res.exc.push(val);
            else res.inc.push(val);
        }
        // 去掉被更长词包含的重复词
        res.inc = res.inc.filter(function (t, i, arr) {
            for (var j = 0; j < arr.length; j++) if (j !== i && arr[j].length > t.length && arr[j].indexOf(t) >= 0) return false;
            return arr.indexOf(t) === i;
        });
        if (!res.inc.length && /^\d+$/.test(res.raw)) res.id = +res.raw;
        return res;
    }

    function countIn(hay, t, cap) {
        var n = 0, p = hay.indexOf(t);
        while (p >= 0 && n < cap) { n++; p = hay.indexOf(t, p + t.length); }
        return n;
    }
    function bigrams(t) {
        var g = [], seen = {};
        for (var i = 0; i + 1 < t.length; i++) {
            var b = t.substr(i, 2);
            if (!seen[b] && b.trim().length === 2) { seen[b] = 1; g.push(b); }
        }
        return g;
    }

    /* ---------- 高亮与摘要 ---------- */
    function ranges(n, terms) {
        var r = [];
        for (var i = 0; i < terms.length; i++) {
            var t = terms[i];
            if (!t) continue;
            var p = n.indexOf(t);
            while (p >= 0) { r.push([p, p + t.length]); p = n.indexOf(t, p + t.length); }
        }
        r.sort(function (a, b) { return a[0] - b[0]; });
        var out = [];
        for (var k = 0; k < r.length; k++) {
            var last = out[out.length - 1];
            if (last && r[k][0] <= last[1]) last[1] = Math.max(last[1], r[k][1]);
            else out.push(r[k].slice());
        }
        return out;
    }
    function mark(orig, n, terms) {
        var rs = ranges(n, terms), html = "", at = 0;
        for (var i = 0; i < rs.length; i++) {
            html += esc(orig.slice(at, rs[i][0])) + "<mark>" + esc(orig.slice(rs[i][0], rs[i][1])) + "</mark>";
            at = rs[i][1];
        }
        return html + esc(orig.slice(at));
    }
    function snippet(orig, n, terms, len) {
        len = len || 90;
        var first = -1;
        for (var i = 0; i < terms.length; i++) {
            var p = n.indexOf(terms[i]);
            if (p >= 0 && (first < 0 || p < first)) first = p;
        }
        if (first < 0) first = 0;
        var start = Math.max(0, first - 22);
        // 尽量从词或标点边界开始
        if (start > 0) {
            var cut = orig.slice(start, first).search(/[\s，。！？,.!?；;]/);
            if (cut >= 0 && cut < 12) start += cut + 1;
        }
        var end = Math.min(orig.length, start + len);
        return (start > 0 ? "…" : "") + mark(orig.slice(start, end), n.slice(start, end), terms) + (end < orig.length ? "…" : "");
    }

    /* ---------- 引擎 ---------- */
    function Engine() {
        this.A = []; // 文章：{id,title,author,aid,date,cc,nt,na,text,nx,cs:[评论下标]}
        this.C = []; // 评论：{a,id,author,text,nt,na}
        this.U = []; // 用户：{id,name,posts,cmts,page,nn}
        this.byId = Object.create(null);
        this.full = false;
    }
    Engine.prototype.loadMeta = function (m) {
        var A = this.A, byId = this.byId;
        for (var i = 0; i < m.a.length; i++) {
            var r = m.a[i];
            var o = { id: r[0], title: r[1], author: r[2], aid: r[3], date: r[4], cc: r[5], nt: norm(r[1]), na: norm(r[2]), text: "", nx: "", cs: [] };
            A.push(o);
            byId[o.id] = o;
        }
        for (var j = 0; j < m.u.length; j++) {
            var u = m.u[j];
            this.U.push({ id: u[0], name: u[1], posts: u[2], cmts: u[3], page: !!u[4], nn: norm(u[1]) });
        }
    };
    Engine.prototype.loadText = function (t) {
        var A = this.A;
        for (var i = 0; i < t.x.length; i++) { A[i].text = t.x[i]; A[i].nx = norm(t.x[i]); }
        for (var j = 0; j < t.c.length; j++) {
            var r = t.c[j];
            var c = { a: r[0], id: r[1], author: r[2], text: r[3], nt: norm(r[3]), na: norm(r[2]) };
            this.C.push(c);
            A[r[0]].cs.push(j);
        }
        this.full = true;
    };

    Engine.prototype.search = function (q, limit) {
        var t0 = Date.now();
        var P = parse(q || "");
        var A = this.A, C = this.C, full = this.full;
        var inc = P.inc, exc = P.exc;
        var joined = inc.length > 1 ? inc.join("") : "";
        var hits = [];
        var hasQuery = inc.length || P.author.length || P.year || P.id;
        if (!hasQuery) return { total: 0, results: [], users: [], fuzzy: false, ms: 0, full: full, empty: true };

        for (var i = 0; i < A.length; i++) {
            var a = A[i];
            if (P.year && a.date.slice(0, 4) !== P.year) continue;
            var ok = true, k;
            for (k = 0; k < P.author.length; k++) if (a.na.indexOf(P.author[k]) < 0) { ok = false; break; }
            if (!ok) continue;
            for (k = 0; k < exc.length; k++) if (a.nt.indexOf(exc[k]) >= 0 || a.nx.indexOf(exc[k]) >= 0) { ok = false; break; }
            if (!ok) continue;

            var score = 0, inT = false, inX = false, cHit = -1, cAll = {};
            for (k = 0; k < inc.length; k++) {
                var t = inc[k];
                var w = 1 + Math.min(t.length, 6) / 4; // 越长的词越有区分度
                var s = 0;
                var pt = a.nt.indexOf(t);
                if (pt >= 0) { s += 12 + (a.nt === t ? 12 : 0) + (pt === 0 ? 3 : 0); inT = true; }
                if (a.na.indexOf(t) >= 0) s += a.na === t ? 8 : 3;
                if (full) {
                    var cx = countIn(a.nx, t, 8);
                    if (cx) { s += 4 + Math.log(1 + cx) * 2.5; inX = true; }
                    var cc = 0;
                    for (var j = 0; j < a.cs.length && cc < 6; j++) {
                        var c = C[a.cs[j]];
                        if (c.nt.indexOf(t) >= 0) { cc++; cAll[a.cs[j]] = (cAll[a.cs[j]] || 0) + 1; }
                    }
                    if (cc) s += 2 + Math.log(1 + cc) * 1.5;
                }
                if (!s) { ok = false; break; }
                score += s * w;
            }
            if (!ok) continue;
            var where = inT ? "title" : inX ? "content" : "";
            if (!where && inc.length) {
                // 只在评论（或作者名）中命中：取命中词最多的那条评论做摘要
                var best = 0;
                for (var key in cAll) if (cAll[key] > best) { best = cAll[key]; cHit = +key; }
                where = cHit >= 0 ? "comment" : "author";
            }
            if (joined) {
                if (a.nt.indexOf(joined) >= 0) score += 15;
                else if (a.nx.indexOf(joined) >= 0) score += 6;
            }
            if (P.id && a.id === P.id) score += 1000;
            else if (P.id && !inc.length && !P.author.length && !P.year) continue;
            score += Math.log(1 + a.cc) * 0.6;
            hits.push({ a: a, s: score, where: where || "title", c: cHit });
        }

        // 近似匹配：精确结果太少时，用中文二字片段的重合度兜底，容忍错字、漏字、词序不同。
        // 只对含中文的词做近似；英文/数字词仍要求原样出现，避免误命中。
        var fuzzy = false;
        var CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
        var fz = inc.filter(function (t) { return CJK.test(t) && t.length >= 3; });
        if (hits.length < 5 && fz.length && !exc.length && !P.phrase) {
            var exact = inc.filter(function (t) { return fz.indexOf(t) < 0; });
            var grams = fz.map(bigrams);
            var seen = Object.create(null);
            for (var h = 0; h < hits.length; h++) seen[hits[h].a.id] = 1;
            var extra = [];
            for (var x = 0; x < A.length; x++) {
                var b = A[x];
                if (seen[b.id]) continue;
                if (P.year && b.date.slice(0, 4) !== P.year) continue;
                var good = true, fs = 0, y;
                for (y = 0; y < P.author.length && good; y++) if (b.na.indexOf(P.author[y]) < 0) good = false;
                for (y = 0; y < exact.length && good; y++) if (b.nt.indexOf(exact[y]) < 0 && b.nx.indexOf(exact[y]) < 0) good = false;
                if (!good) continue;
                for (var g = 0; g < grams.length; g++) {
                    var gs = grams[g], inT = 0, inX = 0;
                    for (var z = 0; z < gs.length; z++) {
                        if (b.nt.indexOf(gs[z]) >= 0) inT++;
                        else if (full && b.nx.indexOf(gs[z]) >= 0) inX++;
                    }
                    var ratio = (inT + inX) / gs.length;
                    if (ratio < 0.5 || inT + inX < 2) { good = false; break; }
                    // 有连续三个字对上的，更可能是同一个词
                    var tri = 0, ft = fz[g];
                    for (var z2 = 0; z2 + 2 < ft.length; z2++) {
                        var t3 = ft.substr(z2, 3);
                        if (b.nt.indexOf(t3) >= 0 || (full && b.nx.indexOf(t3) >= 0)) { tri = 1; break; }
                    }
                    fs += ratio * 6 + (inT / gs.length) * 6 + tri * 4;
                }
                if (good) extra.push({ a: b, s: fs + Math.log(1 + b.cc) * 0.3, where: "fuzzy", c: -1, grams: [].concat.apply(exact, grams) });
            }
            if (extra.length) {
                fuzzy = true;
                extra.sort(function (p, q2) { return q2.s - p.s; });
                hits = hits.concat(extra.slice(0, 50));
            }
        }

        hits.sort(function (p, q2) {
            if (p.where === "fuzzy" && q2.where !== "fuzzy") return 1;
            if (q2.where === "fuzzy" && p.where !== "fuzzy") return -1;
            return q2.s - p.s || (q2.a.date > p.a.date ? 1 : q2.a.date < p.a.date ? -1 : 0);
        });
        // 没有关键词（只用了 user: / year: 筛选）时按时间倒序
        if (!inc.length && !P.id) hits.sort(function (p, q2) { return q2.a.date > p.a.date ? 1 : q2.a.date < p.a.date ? -1 : q2.a.id - p.a.id; });

        var out = [];
        var lim = Math.min(hits.length, limit || 30);
        for (var r = 0; r < lim; r++) out.push(this.render(hits[r], inc));

        // 用户
        var users = [];
        if (!P.year && (inc.length || P.author.length) && !P.id) {
            var uq = P.author.length ? P.author : inc;
            for (var u = 0; u < this.U.length; u++) {
                var U = this.U[u], us = 0, all = true;
                for (var v = 0; v < uq.length; v++) {
                    var p2 = U.nn.indexOf(uq[v]);
                    if (p2 < 0) { all = false; break; }
                    us += U.nn === uq[v] ? 10 : p2 === 0 ? 5 : 2;
                }
                if (all) users.push({ u: U, s: us + Math.log(1 + U.posts + U.cmts) });
            }
            users.sort(function (p, q2) { return q2.s - p.s; });
            users = users.slice(0, 8).map(function (x) {
                return { id: x.u.id, name: mark(x.u.name, x.u.nn, uq), posts: x.u.posts, cmts: x.u.cmts, page: x.u.page };
            });
        }

        return { total: hits.length, results: out, users: users, fuzzy: fuzzy, ms: Date.now() - t0, full: full, terms: inc };
    };

    Engine.prototype.render = function (h, terms) {
        var a = h.a, C = this.C;
        var hl = h.where === "fuzzy" ? h.grams : terms;
        var r = {
            id: a.id,
            title: a.title ? mark(a.title, a.nt, hl) : "",
            author: esc(a.author),
            aid: a.aid,
            date: a.date,
            cc: a.cc,
            where: h.where,
            snippet: "",
            cid: 0,
            cauthor: "",
        };
        if (h.where === "comment" && h.c >= 0) {
            var c = C[h.c];
            r.cid = c.id;
            r.cauthor = esc(c.author);
            r.snippet = snippet(c.text, c.nt, hl, 80);
        } else if (a.text) {
            var inText = false;
            for (var i = 0; i < hl.length; i++) if (a.nx.indexOf(hl[i]) >= 0) { inText = true; break; }
            r.snippet = inText ? snippet(a.text, a.nx, hl, 90) : esc(a.text.slice(0, 80)) + (a.text.length > 80 ? "…" : "");
        }
        return r;
    };

    /* ---------- 宿主：Worker 或主线程 ---------- */
    function create(base, ver, emit) {
        var engine = new Engine();
        var stage = "loading";
        var pending = null;
        var last = null;
        var get = function (name) {
            return fetch(base + name + "?v=" + ver).then(function (r) {
                if (!r.ok) throw new Error(r.status);
                return r.json();
            });
        };
        var run = function (msg) {
            var res = engine.search(msg.q, msg.limit);
            res.seq = msg.seq;
            res.t = "r";
            emit(res);
        };
        get("search-meta.json")
            .then(function (m) {
                engine.loadMeta(m);
                stage = "meta";
                emit({ t: "stage", stage: stage });
                if (pending) { run(pending); last = pending; pending = null; }
                return get("search-text.json");
            })
            .then(function (t) {
                engine.loadText(t);
                stage = "full";
                emit({ t: "stage", stage: stage });
                if (last) run(last); // 全文就绪后用全文重新搜索一次
            })
            .catch(function (e) {
                emit({ t: "stage", stage: stage === "meta" ? "meta-only" : "error", error: String(e) });
            });
        return function (msg) {
            if (msg.t !== "q") return;
            if (stage === "loading") { pending = msg; return; }
            last = msg;
            run(msg);
        };
    }

    var api = { create: create, parse: parse, norm: norm };
    if (typeof document === "undefined" && typeof self !== "undefined" && typeof importScripts === "function") {
        // Worker 模式
        var handle = null;
        self.onmessage = function (e) {
            var d = e.data;
            if (d.t === "init") handle = create(d.base, d.ver, function (m) { self.postMessage(m); });
            else if (handle) handle(d);
        };
    } else {
        root.GTSearch = api;
    }
})(typeof self !== "undefined" ? self : this);
