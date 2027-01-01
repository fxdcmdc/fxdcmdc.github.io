/* ============================================================
   admin.js — 管理员模式接线（v31 / 2027-01-01 夜）
   归属：豆包

   入口：左上齿轮 → 口令「262626 QW」→ 这里（core.js 里判的）
   能干什么：翻看本机拍过的比心照片、点开大图、下载、清空

   数据：js\photo_store.js（IndexedDB，本机）
   长相：css\admin.css（WorkBuddy）
   网格：js\admin_ui.js（DeepSeek，兜底版已就位）
   大图：js\picview.js 的灯箱模式

   ⚠️ 本机可见这件事写死在注释里，也写在面板上：这台设备这个浏览器拍过的才算数。
      要看全员照片必须接后端（Supabase 未接），不是这里能补的。
   ============================================================ */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };

  var page, grid, countEl, emptyEl, exitBtn, clearBtn;
  var items = [];          /* 当前这批（带 blob: url，关页面要 release） */
  var isOpen = false;

  function sfx(name, gain) {
    try { if (window.AUDIO && window.AUDIO.play) window.AUDIO.play(name, { gain: gain || 0.6 }); } catch (e) {}
  }

  /* admin_ui.js 万一没加载，也要能把照片摆出来 */
  function fallbackRender(list) {
    if (!grid) return;
    grid.innerHTML = "";
    if (!list.length) { if (page) page.classList.add("is-empty"); return; }
    if (page) page.classList.remove("is-empty");
    list.forEach(function (it, i) {
      var li = document.createElement("li");
      li.className = "admin-cell";
      li.setAttribute("data-id", it.id);
      var img = document.createElement("img");
      img.className = "admin-cell__img";
      img.loading = "lazy";
      img.alt = "比心照片 " + (i + 1);
      img.src = it.url;
      var no = document.createElement("span");
      no.className = "admin-cell__no";
      no.textContent = (i + 1 < 10 ? "0" : "") + (i + 1);
      li.appendChild(img);
      li.appendChild(no);
      li.addEventListener("click", function () {
        if (window.LIGHTBOX) window.LIGHTBOX.open(it.url, { id: it.id });
      });
      grid.appendChild(li);
    });
  }

  function refresh() {
    if (!window.PHOTO_STORE || !PHOTO_STORE.ok()) {
      if (countEl) countEl.textContent = "0";
      if (page) page.classList.add("is-empty");
      return Promise.resolve();
    }
    return PHOTO_STORE.count().then(function (n) {
      if (countEl) countEl.textContent = n;
    }).catch(function () {}).then(function () {
      return PHOTO_STORE.list();
    }).then(function (arr) {
      /* 上一次那批 blob: URL 先收回，不然翻几次内存就堆起来了 */
      PHOTO_STORE.release(items);
      items = arr;
      if (window.ADMIN_WALL && window.ADMIN_WALL.render) window.ADMIN_WALL.render(arr, grid);
      else fallbackRender(arr);
    }).catch(function (e) {
      if (window.toast) toast("照片库读不出来：" + (e && e.message ? e.message : "未知"));
    });
  }

  function open() {
    if (!page) return;
    if (!isOpen) {
      page.classList.add("is-show");
      page.setAttribute("aria-hidden", "false");
      document.body.classList.add("adm-open");
      isOpen = true;
      sfx("whoosh", 0.75);
    }
    refresh();
  }

  function close() {
    if (!page || !isOpen) return;
    isOpen = false;
    page.classList.remove("is-show");
    page.setAttribute("aria-hidden", "true");
    document.body.classList.remove("adm-open");
    /* 大图先关，别留一层浮在上面 */
    if (window.LIGHTBOX) window.LIGHTBOX.close();
    if (window.PHOTO_STORE) PHOTO_STORE.release(items);
    items = [];
    if (grid) grid.innerHTML = "";
    sfx("whoosh", 0.75);
  }

  /* 拍照流程存一张进库。egg3.js 收到照片时调这个。 */
  function save(blob, meta) {
    if (!window.PHOTO_STORE || !PHOTO_STORE.ok() || !blob) return Promise.resolve(null);
    return PHOTO_STORE.put(blob, meta || {}).then(function (id) {
      /* 顺手瘦身，最多留 60 张 */
      try { PHOTO_STORE.prune(60); } catch (e) {}
      return id;
    }).catch(function () { return null; });
  }

  function bind() {
    page = $("adminPage");
    grid = $("admGrid");
    countEl = $("admCount");
    emptyEl = $("admEmpty");
    exitBtn = $("admExit");
    clearBtn = $("admClear");

    if (exitBtn) exitBtn.addEventListener("click", close);

    if (clearBtn) {
      clearBtn.addEventListener("click", function () {
        if (!window.PHOTO_STORE) return;
        if (!window.confirm("把本机存的所有比心照片都删掉？删了就找不回来了。")) return;
        PHOTO_STORE.release(items);
        items = [];
        PHOTO_STORE.clear().then(function () {
          if (grid) grid.innerHTML = "";
          if (countEl) countEl.textContent = "0";
          if (page) page.classList.add("is-empty");
          sfx("pop", 0.7);
        }).catch(function () {
          if (window.toast) toast("清空失败，再试一次");
        });
      });
    }

    /* 管理页里按 Esc 退出 */
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && isOpen) close();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();

  window.ADMIN = {
    open: open,
    close: close,
    refresh: refresh,
    save: save,
    isOpen: function () { return isOpen; }
  };
})();
