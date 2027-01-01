/* ============================================================
   js\photo_cloud.js —— v36   归：豆包
   ------------------------------------------------------------
   干什么：把访客拍的照片传到一个 Supabase Storage 桶里，
           让业主在管理员入口能看见「所有人」拍的，而不只是本机那台。

   为什么要有它：GitHub Pages 是纯静态托管，只能往下发文件，
                 收不了上传。所以必须外挂一个能收东西的后端。

   ★ 三条铁律（别改，改了会出事）
     1. 本机先存，云端后传。IndexedDB 写成功就算这一张「成了」，
        云端只是备份，传不上去不许挡住用户继续玩。
     2. 只用 publishable key。secret key 写到网页里等于把家门钥匙
        贴在门口 —— 谁打开源码谁就能删光所有照片。
     3. 照片文件名里编好「谁拍的 + 什么时候拍的」。
        因为 Storage 的列表接口受 RLS 管，读不到文件的自定义元数据，
        只能靠文件名带信息。

   对外暴露 window.PHOTO_CLOUD：
     PHOTO_CLOUD.ready          -> bool，配置齐了没
     PHOTO_CLOUD.upload(blob, who)   -> Promise<{url,name}>
     PHOTO_CLOUD.list()              -> Promise<[{name,url,at,who,size}]>
     PHOTO_CLOUD.flushPending()      -> Promise<number> 补传成功几张
   ============================================================ */

(function () {
  "use strict";

  /* ---------- 配置：换后端只改这三行 ---------- */
  var CFG = {
    url: "https://mflubzgtqiyrenjhkaje.supabase.co",
    key: "sb_publishable_aMKKx4CAGvMCcnpHqekghQ_xZ6jx166",
    bucket: "photos"
  };

  var READY = !!(CFG.url && CFG.key && CFG.bucket);
  var TIMEOUT = 25000;          /* 单次上传超时；欧洲节点实测 400~870ms，25s 够宽容 */

  function api(path) { return CFG.url + path; }

  function baseHeaders(extra) {
    var h = {
      "apikey": CFG.key,
      "Authorization": "Bearer " + CFG.key
    };
    if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) h[k] = extra[k];
    return h;
  }

  /* ---------- 昵称 ↔ 文件名的编码 ----------
     中文昵称直接塞进 key 会被 URL 编码成一长串 %E9%9D%99，又丑又容易踩
     Storage 的字符限制。转 base64url（去掉 + / =）之后只剩字母数字和 - _，
     任何桶都收得住。 */
  function enc(s) {
    try {
      return btoa(unescape(encodeURIComponent(String(s || ""))))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    } catch (e) {
      return "";
    }
  }
  function dec(s) {
    try {
      var t = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
      while (t.length % 4) t += "=";
      return decodeURIComponent(escape(atob(t)));
    } catch (e) {
      return "";
    }
  }

  function rand(n) {
    var s = "";
    var chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (var i = 0; i < n; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
    return s;
  }

  function extOf(blob) {
    var t = (blob && blob.type) || "";
    if (t.indexOf("png") >= 0) return "png";
    if (t.indexOf("webp") >= 0) return "webp";
    return "jpg";
  }

  /* 文件名三段：毫秒时间戳_昵称(base64url)_随机4位.扩展名
     例：1767225600123_6Z2Z5Z2leni_a9f3.jpg
     时间戳排在前面，列表按名字倒序就是按时间倒序，不用额外排序。 */
  function makeName(who, blob) {
    return Date.now() + "_" + (enc(who) || "anon") + "_" + rand(4) + "." + extOf(blob);
  }
  function parseName(name) {
    var base = String(name || "").replace(/\.[a-z0-9]+$/i, "");
    var p = base.split("_");
    if (p.length < 2) return { at: 0, who: "" };
    return { at: Number(p[0]) || 0, who: dec(p[1]) || "" };
  }

  function publicUrl(name) {
    return api("/storage/v1/object/public/" + CFG.bucket + "/" + encodeURIComponent(name));
  }

  /* ---------- 带超时的 fetch ----------
     不设超时的话，网络烂的时候这个 Promise 会一直挂着，
     上传队列就永远卡在第一张。 */
  function timed(url, opt) {
    return new Promise(function (resolve, reject) {
      var ctl = null;
      var timer = null;
      try {
        if (typeof AbortController === "function") {
          ctl = new AbortController();
          opt.signal = ctl.signal;
        }
      } catch (e) { ctl = null; }
      timer = setTimeout(function () {
        try { if (ctl) ctl.abort(); } catch (e) {}
        reject(new Error("timeout"));
      }, TIMEOUT);
      fetch(url, opt).then(function (r) {
        clearTimeout(timer);
        resolve(r);
      }, function (e) {
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  /* ---------- 上传一张 ----------
     关键细节：Supabase 在文件已存在时默认 409。我们文件名带随机后缀，
     正常不会撞，但网络重试可能重复提交同一个名字，所以带 x-upsert，
     让它把同名覆盖掉而不是报错。 */
  function upload(blob, who) {
    if (!READY) return Promise.reject(new Error("not-configured"));
    if (!blob || !blob.size) return Promise.reject(new Error("empty-blob"));

    var name = makeName(who, blob);
    return timed(api("/storage/v1/object/" + CFG.bucket + "/" + encodeURIComponent(name)), {
      method: "POST",
      headers: baseHeaders({
        "Content-Type": blob.type || "image/jpeg",
        "x-upsert": "true",
        "cache-control": "public, max-age=31536000"
      }),
      body: blob
    }).then(function (r) {
      if (!r.ok) {
        return r.text().then(function (t) {
          throw new Error("up-" + r.status + " " + String(t).slice(0, 160));
        });
      }
      return { url: publicUrl(name), name: name };
    });
  }

  /* ---------- 列全部照片 ----------
     桶设了 public=true，所以「读」本身不需要策略；
     但 list 走的是 storage.objects 的 select 权限，被 RLS 管，
     策略没配的话会返回空数组而不是报错 —— 这一点踩过，别当成桶是空的。 */
  function list() {
    if (!READY) return Promise.resolve([]);
    return timed(api("/storage/v1/object/list/" + CFG.bucket), {
      method: "POST",
      headers: baseHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        prefix: "",
        limit: 300,
        offset: 0,
        sortBy: { column: "name", order: "desc" }
      })
    }).then(function (r) {
      if (!r.ok) return [];
      return r.json();
    }).then(function (arr) {
      if (!Array.isArray(arr)) return [];
      var out = [];
      for (var i = 0; i < arr.length; i++) {
        var o = arr[i];
        if (!o || !o.name) continue;
        if (!/\.(jpe?g|png|webp)$/i.test(o.name)) continue;   /* 跳过探测用的 .txt */
        var meta = parseName(o.name);
        out.push({
          name: o.name,
          url: publicUrl(o.name),
          at: meta.at || Date.parse(o.created_at || "") || 0,
          who: meta.who || "匿名",
          size: (o.metadata && o.metadata.size) || 0
        });
      }
      out.sort(function (a, b) { return b.at - a.at; });
      return out;
    }).catch(function () { return []; });
  }

  /* ---------- 补传队列 ----------
     拍的时候网络断了、或者当时策略还没配好，这张就留在本机。
     下次进管理员页 / 下次开站时把没传过的挑出来重传。
     照片本体不搬进 localStorage（5MB 装不下几张），只打标记，
     实体仍然从 IndexedDB 里现读。 */
  function flushPending() {
    if (!READY || !window.PHOTO_STORE) return Promise.resolve(0);
    return window.PHOTO_STORE.list().then(function (rows) {
      var todo = (rows || []).filter(function (r) { return r && r.blob && !r.cloud; });
      if (!todo.length) return 0;
      var ok = 0;
      /* 串行传，别一口气开十个请求把手机网络打满 */
      return todo.reduce(function (chain, row) {
        return chain.then(function () {
          return upload(row.blob, row.who || "匿名").then(function (res) {
            ok++;
            if (window.PHOTO_STORE.markCloud) {
              return window.PHOTO_STORE.markCloud(row.id, res.url, res.name);
            }
          }).catch(function () { /* 单张失败不影响后面 */ });
        });
      }, Promise.resolve()).then(function () { return ok; });
    }).catch(function () { return 0; });
  }

  window.PHOTO_CLOUD = {
    ready: READY,
    upload: upload,
    list: list,
    flushPending: flushPending,
    publicUrl: publicUrl,
    /* 给调试用：临时改指向，方便以后换国内节点而不用改文件 */
    _cfg: CFG
  };
})();
