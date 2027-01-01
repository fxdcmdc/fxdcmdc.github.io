/* ============================================================
   photo_store.js — 比心照片的本地仓库（v31 / 2027-01-01 夜）
   归属：豆包

   为什么要有它：
     业主加了个「简易管理员模式」，要能翻看、下载比心拍的照片。
     现在照片拍完只是在内存里转手一次就丢了，刷新即无。
     这里用 IndexedDB 把**本机拍过的**存下来（照片是 Blob，几 MB 都放得下，
     localStorage 那 5MB 且只能存字符串，不够看）。

   ⚠️ 边界说清楚：
     这是**本机存储**。只有在这台设备、这个浏览器里拍过的照片能看见。
     要看所有访客拍的照片，必须有后端（Supabase 那套，还没接）。
     面板上「PRIVATE · 仅本机可见」这行字就是提醒这件事，别改掉。

   API（admin.js 与 admin_ui.js 只认这几个）：
     PHOTO_STORE.put(blob, {w,h})   → Promise<id>
     PHOTO_STORE.list()             → Promise<[{id, at, w, h, url}]>   新的在前
     PHOTO_STORE.del(id)            → Promise<void>
     PHOTO_STORE.clear()            → Promise<void>
     PHOTO_STORE.count()            → Promise<number>
     PHOTO_STORE.ok()               → boolean   浏览器支不支持

   注意：list() 每次都会 **新建 blob URL**（每个 URL 都占一份内存）。
   调用方用完必须调 PHOTO_STORE.release(list) 把旧的收回，否则翻几次就爆。
   ============================================================ */
(function () {
  "use strict";

  var DB_NAME = "ny27_photos";
  var STORE = "shots";
  var VERSION = 1;
  var dbPromise = null;

  function ok() {
    try { return !!window.indexedDB; } catch (e) { return false; }
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!ok()) { reject(new Error("这个浏览器没有 IndexedDB")); return; }
      var req = indexedDB.open(DB_NAME, VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          var st = db.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
          st.createIndex("at", "at", { unique: false });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error("打不开数据库")); };
      req.onblocked = function () { reject(new Error("数据库被另一个标签页占着")); };
    });
    return dbPromise;
  }

  function withStore(mode) {
    return openDB().then(function (db) {
      return db.transaction(STORE, mode).objectStore(STORE);
    });
  }

  function put(blob, meta) {
    meta = meta || {};
    return withStore("readwrite").then(function (st) {
      return new Promise(function (resolve, reject) {
        /* v36：多存两个字段 —— who（谁拍的，管理员页要显示）、
           cloud（云端地址，传成功才填）。老记录没这两个字段，
           读出来当匿名 / 未上传处理，不需要升 DB 版本。 */
        var rec = {
          at: Date.now(),
          w: meta.w || 0,
          h: meta.h || 0,
          who: meta.who || "匿名",
          cloud: "",
          blob: blob
        };
        var req = st.add(rec);
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  /* 云端传成功之后回来打个记号，避免下次开站重复上传同一张 */
  function markCloud(id, url, name) {
    return withStore("readwrite").then(function (st) {
      return new Promise(function (resolve, reject) {
        var g = st.get(id);
        g.onsuccess = function () {
          var rec = g.result;
          if (!rec) { resolve(); return; }
          rec.cloud = url || "";
          rec.cloudName = name || "";
          var p = st.put(rec);
          p.onsuccess = function () { resolve(); };
          p.onerror = function () { reject(p.error); };
        };
        g.onerror = function () { reject(g.error); };
      });
    });
  }

  function list() {
    return withStore("readonly").then(function (st) {
      return new Promise(function (resolve, reject) {
        var req = st.getAll();
        req.onsuccess = function () {
          var arr = (req.result || []).slice().sort(function (a, b) { return b.at - a.at; });
          resolve(arr.map(function (x) {
            return {
              id: x.id,
              at: x.at,
              w: x.w,
              h: x.h,
              who: x.who || "匿名",
              cloud: x.cloud || "",
              cloudName: x.cloudName || "",
              url: URL.createObjectURL(x.blob),
              blob: x.blob
            };
          }));
        };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  function release(arr) {
    if (!arr) return;
    arr.forEach(function (x) {
      if (x && x.url && x.url.indexOf("blob:") === 0) {
        try { URL.revokeObjectURL(x.url); } catch (e) {}
      }
    });
  }

  function del(id) {
    return withStore("readwrite").then(function (st) {
      return new Promise(function (resolve, reject) {
        var req = st.delete(id);
        req.onsuccess = function () { resolve(); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  function clear() {
    return withStore("readwrite").then(function (st) {
      return new Promise(function (resolve, reject) {
        var req = st.clear();
        req.onsuccess = function () { resolve(); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  function count() {
    return withStore("readonly").then(function (st) {
      return new Promise(function (resolve, reject) {
        var req = st.count();
        req.onsuccess = function () { resolve(req.result || 0); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  /* 兜底：清掉太老的，别把手机塞满。保留最近 60 张。 */
  function prune(keep) {
    keep = keep || 60;
    return list().then(function (arr) {
      var extra = arr.slice(keep);
      release(extra);
      return Promise.all(extra.map(function (x) { return del(x.id); }))
        .then(function () { return extra.length; });
    }).catch(function () { return 0; });
  }

  window.PHOTO_STORE = {
    ok: ok,
    put: put,
    list: list,
    del: del,
    clear: clear,
    count: count,
    release: release,
    prune: prune,
    markCloud: markCloud
  };
})();
