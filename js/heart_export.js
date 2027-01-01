/* ============================================================
   heart_export.js —— 把相机画面拼成一张「拍立得」PNG
   谁能改：豆包
   它不做识别、不做样式，只做一件事：
     拿 window.HEART.snapshot() 的纯画面 canvas，
     按拍立得的白边比例，画成一张可以直接长按保存的成品图。

   —— 白边比例是硬参数，写在下面 POLA 里。千问要改版式就改这几个数（改完告诉我），
      页面上 .polaroid 的 CSS 必须跟这套比例一致，否则「看到的样子」和「存下来的样子」不一样。
   —— snapshot() 交回来的是**已经镜像**的画面（前置相机），这里不再翻一次，
      否则存下来的字/手势会左右反掉。
   ============================================================ */

window.HEART_PIC = (function () {
  "use strict";

  /* 拍立得版式（都以「内容宽」为 1 来算，等比缩放到任意尺寸）
     side  = 左右上三边的白边
     bottom= 底部那条宽白边（拍立得的灵魂）
     corner= 纸张圆角
     paper = 纸色，别用纯白，纯白在手机屏幕上发死 */
  var POLA = {
    side:   0.045,
    bottom: 0.160,
    corner: 0.012,
    paper:  "#fbf8f0",
    ink:    "#4a4238",
    dateSize: 0.052,      /* 相对内容宽 */
    dateY:    0.62        /* 在底部白边里的纵向位置（0=白边顶，1=白边底） */
  };

  function pad2(n) { return n < 10 ? "0" + n : "" + n; }
  function today() {
    var d = new Date();
    return d.getFullYear() + "." + pad2(d.getMonth() + 1) + "." + pad2(d.getDate());
  }

  /* 圆角矩形（老 Safari 没有 roundRect，自己画） */
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y,     x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x,     y + h, r);
    ctx.arcTo(x,     y + h, x,     y,     r);
    ctx.arcTo(x,     y,     x + w, y,     r);
    ctx.closePath();
  }

  /* 粗判「这张图是不是全黑」：取 5×5 网格采样，平均亮度太低就认为相机还没出图。
     相机没出图时 snapshot 往往是一块纯黑 canvas，存下来等于给好友发个黑方块。 */
  function isTooDark(src) {
    try {
      var t = document.createElement("canvas");
      t.width = 40; t.height = 30;
      var tc = t.getContext("2d");
      tc.drawImage(src, 0, 0, 40, 30);
      var d = tc.getImageData(0, 0, 40, 30).data;
      var sum = 0;
      for (var i = 0; i < d.length; i += 4) sum += (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114);
      return (sum / (d.length / 4)) < 9;
    } catch (e) {
      return false;          /* 跨域污染之类的情况，宁可让上层照常出图 */
    }
  }

  /* 纸纹：一层很淡的颗粒，跨平台一致（安卓上没有手写体，靠颗粒撑质感） */
  function paperGrain(c, W, H) {
    var n = Math.round(W * H / 260);
    var old = c.globalAlpha;
    for (var i = 0; i < n; i++) {
      var x = Math.random() * W, y = Math.random() * H;
      c.globalAlpha = 0.018 + Math.random() * 0.026;
      c.fillStyle = Math.random() > 0.5 ? "#6b5844" : "#ffffff";
      c.fillRect(x, y, 1.4, 1.4);
    }
    c.globalAlpha = old;
  }

  function build() {
    var src = (window.HEART && window.HEART.snapshot) ? window.HEART.snapshot() : null;
    if (!src || !src.width || !src.height) return null;

    /* 画面还没出来时（相机刚开、或者全黑），别存一张黑图给人 */
    if (isTooDark(src)) return null;

    /* 统一成 4:3：从画面中间等比裁一块，保证相框不会把脑袋切掉一半。
       竖着拍的相机（手机竖屏）也走这条，裁中间那块。 */
    var TW = 1000, TH = 750;
    var sw = src.width, sh = src.height;
    var targetRatio = TW / TH;
    var cw = sw, ch = sw / targetRatio;
    if (ch > sh) { ch = sh; cw = sh * targetRatio; }   /* 源太窄，反过来按高算 */
    var sx = (sw - cw) / 2, sy = (sh - ch) / 2;

    var side   = Math.round(TW * POLA.side);
    var bottom = Math.round(TW * POLA.bottom);
    var W = TW + side * 2;
    var H = TH + side + bottom;
    var r = Math.round(TW * POLA.corner);

    var cv = document.createElement("canvas");
    cv.width = W;
    cv.height = H;
    var c = cv.getContext("2d");

    /* 1. 纸（先画纸，撒颗粒，再压相片——颗粒只会留在白边上） */
    c.fillStyle = POLA.paper;
    roundRect(c, 0, 0, W, H, r);
    c.fill();
    paperGrain(c, W, H);

    /* 2. 相片本体（含一点极轻的暗角，像真的晒出来的） */
    c.save();
    c.translate(side, side);
    c.beginPath();
    c.rect(0, 0, TW, TH);
    c.clip();
    c.drawImage(src, sx, sy, cw, ch, 0, 0, TW, TH);

    var g = c.createRadialGradient(TW / 2, TH / 2, TW * 0.30, TW / 2, TH / 2, TW * 0.72);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, "rgba(28,20,10,0.16)");
    c.fillStyle = g;
    c.fillRect(0, 0, TW, TH);
    c.restore();

    /* 3. 照片边缘一圈内阴影（贴住白边的厚度感） */
    c.save();
    c.strokeStyle = "rgba(60,44,26,0.13)";
    c.lineWidth = Math.max(2, Math.round(TW * 0.004));
    c.strokeRect(side, side, TW, TH);
    c.restore();

    /* 4. 底部那行日期（手写的感觉：手写体取不到就退回衬线，绝不用黑体） */
    var fs = Math.round(TW * POLA.dateSize);
    c.fillStyle = POLA.ink;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.font = "italic " + fs + "px 'Segoe Script','Bradley Hand','LXGW WenKai','Kaiti SC',cursive,serif";
    var dy = side + TH + bottom * POLA.dateY;
    c.globalAlpha = 0.86;
    c.fillText(today(), side + TW / 2, dy);

    /* 5. 右下角一个小小的 ♡（业主是要发给好友的，这点记号够了） */
    c.globalAlpha = 0.5;
    c.font = Math.round(fs * 0.82) + "px sans-serif";
    c.textAlign = "right";
    c.fillText("♡", side + TW - TW * 0.01, dy);
    c.globalAlpha = 1;

    return cv;
  }

  return { build: build, POLA: POLA, today: today, isTooDark: isTooDark };
})();
