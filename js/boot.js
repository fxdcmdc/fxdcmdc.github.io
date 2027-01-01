/* ============================================================
   boot.js — 进站开场进度条 + 后台预载模型（v34）
   归属：豆包。新文件，谁的代码都不碰。

   业主 2027-01-01 的原话：
     「能不能只要我一点开这个网页，它就开始在后台预加载这个模型。
       点开网页时先来个小小的进度条，拖延一点时间，行不行？」

   所以这里干三件事：
     1) 进站立刻把 12MB 手部模型踢下去（调 EGG3.preload，幂等）
     2) 进度条**不是假的**：一半来自真实预载进度，一半来自最短展示时长
     3) 最长只等 MAX_MS，绝不把人卡在这儿 —— 模型没下完也放行，
        剩下的交给第三页自己去下（浏览器会把同一批请求合并，不会下两遍）

   为什么要在首屏就下：
     国内直连 GitHub Pages 实测只有 ~66KB/s，12MB 要 3~4 分钟。
     走「口令 → 喷粉 → 青蛙 → 哭笑脸」那 1~2 分钟动画正好把下载吃掉大半。

   对外：window.BOOT = { isDone(), skip() }
   ============================================================ */
(function () {
  "use strict";

  var MASK, FILL, PCT, LABEL;
  var t0 = 0;

  var MIN_MS = 1900;    /* 至少让这条走满这么久 —— 业主要的「拖延一点时间」 */
  var MAX_MS = 7000;    /* 最多等到这儿，到点无条件放行 */
  var FADE_MS = 620;    /* 跟 css 的 transition 对齐 */

  var done = false;
  var timer = 0;

  function q(id) { return document.getElementById(id); }

  /* 真实预载进度 0~1。egg3.js 的 preloadState 用 done/total 记文件数。
     注意：它在 DOMContentLoaded 之后才会被 RequestIdleCallback 踢起来，
     所以刚开始拿不到是正常的，拿不到就按 0 算。 */
  function realProgress() {
    var st = window.EGG3 && window.EGG3.preloadState;
    if (!st || !st.total) return 0;
    return Math.min(1, Math.max(0, st.done / st.total));
  }

  function paint(p) {
    var v = Math.round(p * 100);
    if (FILL) FILL.style.width = v + "%";
    if (PCT) PCT.textContent = v + "%";
  }

  function finish() {
    if (done) return;
    done = true;
    clearInterval(timer);
    paint(1);
    if (LABEL) LABEL.textContent = "点灯完成";
    setTimeout(function () {
      if (!MASK) return;
      MASK.classList.add("is-done");
      MASK.setAttribute("aria-hidden", "true");
      /* 淡完就把节点摘掉，别留一个全屏 fixed 在 DOM 里挡后续输入 */
      setTimeout(function () {
        if (MASK && MASK.parentNode) MASK.parentNode.removeChild(MASK);
      }, FADE_MS + 120);
    }, 240);
  }

  function tick() {
    var el = performance.now() - t0;
    var real = realProgress();

    /* 两股进度取大值：
       · 视觉进度 el/MIN_MS 涨到 92%，保证条一定在动、一定走满
       · 真实预载进度按 0.95 折算，最多推到 95%，压在视觉之上
       只有「时间够了」且「文件下完了」才给 100%；到 MAX_MS 也强行给 100%。 */
    var vis = Math.min(0.92, (el / MIN_MS) * 0.92);
    var p = Math.max(vis, real * 0.95);

    if (el >= MIN_MS && real >= 1) p = 1;
    if (el >= MAX_MS) p = 1;

    paint(p);
    if (p >= 1) finish();
  }

  function boot() {
    MASK = q("bootMask");
    FILL = q("bootFill");
    PCT = q("bootPct");
    LABEL = q("bootLabel");

    /* 没这个结构也别报错：直接当没有，页面照常用 */
    if (!MASK) return;

    t0 = performance.now();
    paint(0);

    /* 立刻踢预载。EGG3 可能还没定义（脚本顺序），那就等 DOM 好再踢一次。 */
    var kicked = false;
    function kick() {
      if (kicked) return;
      if (window.EGG3 && typeof window.EGG3.preload === "function") {
        kicked = true;
        try { window.EGG3.preload(); } catch (e) { /* 预载只是提速，炸了不能影响开场 */ }
      }
    }
    kick();
    if (!kicked) {
      /* 这段脚本被放在 <body> 开头（为了尽早把进度条动起来），
         那时下面所有 <script> 都还没执行，window.EGG3 必然拿不到。
         所以不能只盯 1.2 秒就放弃 —— 得一直等到它挂上（最多 8 秒）。 */
      var tries = 0;
      var wait = setInterval(function () {
        kick();
        if (kicked || ++tries > 80) clearInterval(wait);
      }, 100);
    }

    timer = setInterval(tick, 120);
    tick();

    /* 页面藏起来就别再烧定时器；回来继续（进度按真实时间算，不会倒退） */
    document.addEventListener("visibilitychange", function () {
      if (done) return;
      if (document.hidden) {
        clearInterval(timer);
      } else {
        clearInterval(timer);
        timer = setInterval(tick, 120);
        tick();
      }
    });
  }

  /* 这段脚本现在挂在 <body> 中间（紧跟在遮罩后面）。
     那一刻一整个文档还没解析完，readyState 一定还是 "loading"，
     老写法会老老实实等 DOMContentLoaded —— 而 DOMContentLoaded 要等
     下面所有脚本都加载完才来，加载慢的机器上人先盯着一个静止的 0% 发呆。
     所以：只要遮罩这个节点已经存在，就立刻开工，不等任何人。 */
  if (document.getElementById("bootMask")) {
    boot();
  } else if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  window.BOOT = {
    isDone: function () { return done; },
    /* 别处要用的话可以手动跳过（目前没人调，留着备用） */
    skip: function () { finish(); }
  };
})();
