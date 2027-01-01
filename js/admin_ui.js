/* ============================================================
   js\admin_ui.js — 管理员照片墙渲染层（v31 / D-20）
   归属：DeepSeek

   对外只暴露 window.ADMIN_WALL：
     render(list, gridEl)  清空并把 list 渲染成 .admin-cell
     destroy()             清空 gridEl、解绑点击监听、复位空态类
     onDelete(id)          空钩子；admin.js 可替换成真正的 IndexedDB 删除。
                           单元格里若出现删除控件（.admin-cell__del / .admin-del /
                           [data-admin-delete] / [data-action="delete"]），
                           点击时只调用这个钩子，不打开灯箱。

   list 每项：{id:number, url:string, at:number, w:number, h:number}
   url 是 blob: URL，同源直接给 <img>；**不 revoke**（生命周期归 admin.js）。
   本文件不建灯箱 DOM、不加 CSS、不写 IndexedDB、不加 base64/外链。
   DOM 严格按 D-20：
     li.admin-cell[data-id]
       img.admin-cell__img[src][loading=lazy][alt=比心照片]
       span.admin-cell__no  两位序号 01 起
   ============================================================ */
(function () {
  "use strict";

  var gridEl = null;
  var pageEl = null;
  var boundGrid = null;
  var currentList = [];

  /* 删除控件由 admin/index 侧决定要不要放；这里只做事件委托，不自造按钮。 */
  var DELETE_SELECTOR = ".admin-cell__del, .admin-del, [data-admin-delete], [data-action=\"delete\"]";

  function byId(id) {
    return document.getElementById(id);
  }

  function sfx(name, gain) {
    try {
      if (window.AUDIO && typeof window.AUDIO.play === "function") {
        window.AUDIO.play(name, { gain: gain || 0.6 });
      }
    } catch (e) {}
  }

  function twoDigit(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function gridChildren() {
    if (!gridEl) return;
    while (gridEl.firstChild) gridEl.removeChild(gridEl.firstChild);
  }

  function findItem(id) {
    for (var i = 0; i < currentList.length; i++) {
      if (String(currentList[i] && currentList[i].id) === String(id)) return currentList[i];
    }
    return null;
  }

  function onGridClick(e) {
    if (!gridEl || !e) return;
    var target = e.target;
    if (!target || typeof target.closest !== "function") return;
    var cell = target.closest(".admin-cell");
    if (!cell || !gridEl.contains(cell)) return;

    var item = findItem(cell.getAttribute("data-id"));
    var del = target.closest(DELETE_SELECTOR);

    if (del) {
      if (e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      sfx("click", 0.5);
      var api = window.ADMIN_WALL;
      if (item && api && typeof api.onDelete === "function") {
        try { api.onDelete(item.id); } catch (err) {}
      }
      return;
    }

    if (!item) return;
    sfx("click", 0.45);
    if (window.LIGHTBOX && typeof window.LIGHTBOX.open === "function") {
      try { window.LIGHTBOX.open(item.url, { id: item.id }); } catch (e2) {}
    }
  }

  function bindGrid(g) {
    if (boundGrid) {
      try { boundGrid.removeEventListener("click", onGridClick); } catch (e) {}
      boundGrid = null;
    }
    gridEl = g;
    if (gridEl && gridEl.addEventListener) {
      gridEl.addEventListener("click", onGridClick);
      boundGrid = gridEl;
    }
  }

  function render(list, grid) {
    var g = grid || byId("admGrid");
    if (!g || typeof g.appendChild !== "function") return;

    if (g !== boundGrid) bindGrid(g);
    else gridEl = g;

    pageEl = byId("adminPage");
    currentList = Array.isArray(list) ? list.slice() : [];
    gridChildren();

    if (!currentList.length) {
      if (pageEl) pageEl.classList.add("is-empty");
      return;
    }
    if (pageEl) pageEl.classList.remove("is-empty");

    var frag = document.createDocumentFragment();
    for (var i = 0; i < currentList.length; i++) {
      var it = currentList[i] || {};
      var li = document.createElement("li");
      li.className = "admin-cell";
      li.setAttribute("data-id", String(it.id));

      var img = document.createElement("img");
      img.className = "admin-cell__img";
      img.loading = "lazy";
      img.decoding = "async";
      img.alt = "比心照片";
      if (typeof it.url === "string" && it.url) img.src = it.url;

      var no = document.createElement("span");
      no.className = "admin-cell__no";
      no.textContent = twoDigit(i + 1);

      li.appendChild(img);
      li.appendChild(no);
      frag.appendChild(li);
    }
    gridEl.appendChild(frag);
  }

  function destroy() {
    if (boundGrid) {
      try { boundGrid.removeEventListener("click", onGridClick); } catch (e) {}
      boundGrid = null;
    }
    gridChildren();
    if (pageEl) pageEl.classList.remove("is-empty");
    gridEl = null;
    pageEl = null;
    currentList = [];
  }

  window.ADMIN_WALL = {
    render: render,
    destroy: destroy,
    /* admin.js 会把它替换成真正删 IndexedDB 的实现；这里保持空实现。 */
    onDelete: function (id) {}
  };
})();
