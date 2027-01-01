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
  var gridCloud, countCloud, emptyCloud, tabsEl, subEl, retryBtn;
  var items = [];          /* 当前这批（带 blob: url，关页面要 release） */
  var cloudItems = [];     /* 云端那批（纯 https url，不需要 release） */
  var tab = "local";       /* local | cloud */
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
      img.loading = "eager";
      img.decoding = "async";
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

  /* ---------- v36：云端那一批（全员拍的） ----------
     Supabase Storage 的 list 受 RLS 管：策略没配好会返回空数组，
     而不是报错。所以「0 张」有两种可能 —— 真没人拍，或者没权限。
     这两种情况必须让人分得清，否则会以为功能坏了。 */
  function renderCloud(list) {
    if (!gridCloud) return;
    gridCloud.innerHTML = "";
    if (!list.length) {
      if (emptyCloud) emptyCloud.hidden = false;
      if (page) page.classList.add("is-empty");
      /* 本机视图可能还有图，别被云端空态连累 */
      if (tab === "local" && items.length) page.classList.remove("is-empty");
      return;
    }
    if (emptyCloud) emptyCloud.hidden = true;
    if (page && tab === "cloud") page.classList.remove("is-empty");

    list.forEach(function (it, i) {
      var li = document.createElement("li");
      li.className = "admin-cell";
      li.setAttribute("data-name", it.name);
      var img = document.createElement("img");
      img.className = "admin-cell__img";
      /* v37：云端图必须立刻抓，lazy 在这个全屏层里会一直不触发，卡片就一片黑 */
      img.loading = "eager";
      img.decoding = "async";
      img.alt = "比心照片 " + (i + 1);
      img.src = it.url;
      var no = document.createElement("span");
      no.className = "admin-cell__no";
      no.textContent = (i + 1 < 10 ? "0" : "") + (i + 1);
      /* 谁拍的 + 什么时候 —— 业主原话「能看到他们谁拍了照片」 */
      var who = document.createElement("span");
      who.className = "admin-cell__who";
      who.textContent = it.who || "匿名";
      var tm = document.createElement("span");
      tm.className = "admin-cell__at";
      try {
        var d = new Date(it.at);
        tm.textContent = (d.getMonth() + 1) + "/" + d.getDate() + " " +
          ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
      } catch (e) { tm.textContent = ""; }
      li.appendChild(img);
      li.appendChild(no);
      li.appendChild(who);
      li.appendChild(tm);
      li.addEventListener("click", function () {
        if (window.LIGHTBOX) window.LIGHTBOX.open(it.url, { id: it.name });
      });
      gridCloud.appendChild(li);
    });
  }

  function refreshCloud() {
    if (!window.PHOTO_CLOUD || !window.PHOTO_CLOUD.ready) {
      if (countCloud) countCloud.textContent = "0";
      renderCloud([]);
      return Promise.resolve();
    }
    return window.PHOTO_CLOUD.list().then(function (arr) {
      cloudItems = arr || [];
      if (countCloud) countCloud.textContent = cloudItems.length;
      renderCloud(cloudItems);
    }).catch(function () {
      if (countCloud) countCloud.textContent = "0";
      renderCloud([]);
    });
  }

  function setTab(next) {
    tab = next === "cloud" ? "cloud" : "local";
    if (grid) grid.hidden = tab !== "local";
    if (gridCloud) gridCloud.hidden = tab !== "cloud";
    if (emptyEl) emptyEl.hidden = tab !== "local" || !!items.length;
    if (emptyCloud) emptyCloud.hidden = tab !== "cloud" || !!cloudItems.length;
    if (tabsEl) {
      var bs = tabsEl.querySelectorAll(".admin-tab");
      for (var i = 0; i < bs.length; i++) {
        bs[i].classList.toggle("is-on", bs[i].getAttribute("data-tab") === tab);
      }
    }
    if (subEl) {
      subEl.textContent = tab === "local"
        ? "这台设备上一共 " + items.length + " 张"
        : "云端一共 " + cloudItems.length + " 张，所有人拍的都在这里";
    }
    if (page) {
      var emptyNow = tab === "local" ? !items.length : !cloudItems.length;
      page.classList.toggle("is-empty", emptyNow);
    }
  }

  function refresh() {
    if (!window.PHOTO_STORE || !PHOTO_STORE.ok()) {
      if (countEl) countEl.textContent = "0";
      if (page) page.classList.add("is-empty");
    }
    var localDone = (!window.PHOTO_STORE || !PHOTO_STORE.ok())
      ? Promise.resolve()
      : PHOTO_STORE.count().then(function (n) {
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

    /* 两个视图一起备好，切 tab 不用再转圈 */
    return Promise.all([localDone, refreshCloud()]).then(function () {
      setTab(tab);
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
    if (gridCloud) gridCloud.innerHTML = "";
    cloudItems = [];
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
    gridCloud = $("admCloudGrid");
    countCloud = $("admCloudCount");
    emptyCloud = $("admCloudEmpty");
    tabsEl = $("admTabs");
    subEl = $("admSub");
    retryBtn = $("admRetry");

    if (exitBtn) exitBtn.addEventListener("click", close);

    /* tab 切换：一个按钮只管一个视图 */
    if (tabsEl) {
      tabsEl.addEventListener("click", function (e) {
        var b = e.target;
        while (b && b !== tabsEl && !b.getAttribute("data-tab")) b = b.parentNode;
        if (!b || b === tabsEl) return;
        setTab(b.getAttribute("data-tab"));
        sfx("tap", 0.5);
        if (tab === "cloud") refreshCloud();
      });
    }

    /* 补传：把之前没传上云的照片再试一遍（网络恢复、策略刚配好时用） */
    if (retryBtn) {
      retryBtn.addEventListener("click", function () {
        if (!window.PHOTO_CLOUD || !window.PHOTO_CLOUD.ready) {
          if (window.toast) toast("云端还没配置好");
          return;
        }
        retryBtn.disabled = true;
        retryBtn.textContent = "正在补传…";
        window.PHOTO_CLOUD.flushPending().then(function (n) {
          retryBtn.disabled = false;
          retryBtn.textContent = "补传未上传";
          if (window.toast) toast(n > 0 ? "补传成功 " + n + " 张" : "没有需要补传的");
          return refresh();
        }).catch(function () {
          retryBtn.disabled = false;
          retryBtn.textContent = "补传未上传";
          if (window.toast) toast("补传失败，网络可能不通");
        });
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener("click", function () {
        if (!window.PHOTO_STORE) return;
        if (!window.confirm("把本机存的所有比心照片都删掉？删了就找不回来了。\n（云端那些不受影响，那是别人的照片。）")) return;
        PHOTO_STORE.release(items);
        items = [];
        PHOTO_STORE.clear().then(function () {
          if (grid) grid.innerHTML = "";
          if (countEl) countEl.textContent = "0";
          setTab(tab);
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
