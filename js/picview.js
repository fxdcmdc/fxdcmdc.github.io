/* ============================================================
   picview.js — 比心照片的两种「看大图」（v32 / 2027-01-01 夜）
   归属：豆包。长相全靠 css\preview.css（WorkBuddy），这里只管开关与行为。

   同一层 #picView 两个身份，靠 .pic-view--light 这个类区分：
     ① 拍完预览（默认）
        点开时：照片放大到屏幕中间，底部「再来一张」/「保存这张」
     ② 灯箱（管理员模式点开某张）
        直接把底部两个按钮改字：左「关闭」、右「下载这张」

   v32 两个关键修正（业主 2027-01-01 报的 bug）：
     A) 「保存这张」**不再顺手关掉预览**。
        旧版点了保存就 close()，人还没看清照片就没了，接着礼物盒顶上来，
        观感是「点了保存，照片反而消失了」——业主原话「点了保存这张之后
        没跳出来那张照片」。现在保存只是下载 + 按钮变「已保存」置灰，
        照片一直留在屏幕中间，人自己按 X 才关、才轮到礼物盒。
     B) 下载不信任 payload.blob 的体积。
        跨窗口递过来的 Blob 在某些浏览器上会变成 0 字节，
        拿它造 URL 下出来是个坏文件。所以 size<=0 一律退回用 url fetch。

   对外：
     PICVIEW.open({url, blob}, {onAgain, onSave, onSaved, onClose})
     PICVIEW.light(url, {id, onDownload, onClose})
     PICVIEW.close()
     LIGHTBOX.open(url, {id})      ← admin_ui.js 只认这个，进来就是灯箱模式
   ============================================================ */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };

  var root, img, btnAgain, btnSave, btnClose, mask;
  var mode = "shot";
  var cbs = {};
  var payload = { url: "", blob: null };
  var isOpen = false;

  function sfx(name, gain) {
    try { if (window.AUDIO && window.AUDIO.play) window.AUDIO.play(name, { gain: gain || 0.6 }); } catch (e) {}
  }

  function paint() {
    if (!root) return;
    root.classList.toggle("pic-view--light", mode === "light");
    btnAgain.textContent = mode === "light" ? "关闭" : "再来一张";
    btnSave.textContent = mode === "light" ? "下载这张" : "保存这张";
    /* v32：每张新照片都把「保存」按钮复原，不然第二张一进来就顶着「已保存」 */
    btnSave.disabled = false;
    btnSave.classList.remove("is-done");
  }

  /* 下载：优先用 blob（但必须是真货）；没有或体积为 0 就 fetch 回来 */
  function download() {
    var name = "比心-" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + ".png";
    function go(blob) {
      if (!blob || !blob.size) return;
      var u = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = u;
      a.download = name;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        try { document.body.removeChild(a); } catch (e) {}
        /* 给浏览器一点时间去接这个 URL，别马上 revoke */
        setTimeout(function () { try { URL.revokeObjectURL(u); } catch (e) {} }, 4000);
      }, 60);
    }
    if (payload.blob && payload.blob.size) { go(payload.blob); return; }
    if (payload.url) {
      fetch(payload.url).then(function (r) { return r.blob(); }).then(go).catch(function () {
        /* 取不回来就退回长按提示，别让人以为按了没反应 */
        if (window.toast) toast("长按图片另存为吧");
      });
    }
  }

  function openShot(p, callbacks) {
    mode = "shot";
    payload = { url: (p && p.url) || "", blob: (p && p.blob) || null };
    cbs = callbacks || {};
    show();
  }

  function openLight(url, callbacks) {
    mode = "light";
    payload = { url: url || "", blob: null };
    cbs = callbacks || {};
    show();
  }

  function show() {
    if (!root) return;
    img.setAttribute("src", payload.url);
    paint();
    root.classList.add("is-show");
    root.setAttribute("aria-hidden", "false");
    isOpen = true;
    sfx(mode === "light" ? "pop" : "heart", 0.8);
  }

  function close(silentSound) {
    if (!root || !isOpen) return;
    isOpen = false;
    root.classList.remove("is-show");
    root.setAttribute("aria-hidden", "true");
    setTimeout(function () {
      /* 关掉之后把 src 放掉：一张图几百 KB，留在 DOM 里白占内存 */
      if (!isOpen && img) img.removeAttribute("src");
    }, 320);
    if (!silentSound) sfx("click", 0.45);
  }

  function onAgain() {
    if (mode === "light") {
      close(true);
      if (cbs.onClose) cbs.onClose();
      return;
    }
    close(true);
    if (cbs.onAgain) cbs.onAgain();
  }

  function onSave() {
    if (mode === "light") {
      download();
      if (cbs.onDownload) cbs.onDownload(payload);
      return;
    }
    /* v32：只下载、只改按钮，**不关预览、不弹礼物盒**。
       照片留在屏幕中央让人看够，他按 X 之后才轮礼物盒。 */
    download();
    btnSave.textContent = "已保存";
    btnSave.classList.add("is-done");
    btnSave.disabled = true;
    sfx("pop", 0.6);
    if (cbs.onSave) cbs.onSave(payload);
    if (cbs.onSaved) cbs.onSaved(payload);
  }

  function onCloseBtn() {
    close(true);
    if (cbs.onClose) cbs.onClose();
  }

  function init() {
    root = $("picView");
    if (!root) return;
    img = $("picViewImg");
    btnAgain = $("picAgain");
    btnSave = $("picSave");
    btnClose = $("picClose");
    mask = $("picMask");

    if (btnAgain) btnAgain.addEventListener("click", onAgain);
    if (btnSave) btnSave.addEventListener("click", onSave);
    if (btnClose) btnClose.addEventListener("click", onCloseBtn);
    if (mask) mask.addEventListener("click", onCloseBtn);

    /* Esc 关掉：桌面顺手 */
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && isOpen) onCloseBtn();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.PICVIEW = {
    open: openShot,
    light: openLight,
    close: close,
    isOpen: function () { return isOpen; },
    mode: function () { return mode; }
  };
  /* admin_ui.js / admin.js 只认这个名字 */
  window.LIGHTBOX = {
    open: function (url, opts) { openLight(url, opts || {}); },
    close: function () { close(true); }
  };
})();
