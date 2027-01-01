/* ============================================================
   egg2.js —— 彩蛋第二页（v21.2）：哭 3 次 / 但 笑一整年
   谁能改：DeepSeek（整份归我）

   业主手稿 + 2027-01-01 当面纠正：
     画面①：左槽是一张**方形便签**（就是"小贴士"那张纸）写着文本1；右槽是「但是」圆钮，
            钮下小字「戳我一下」。周围冒小装饰，伤感又不失可爱。
     画面②：圆钮**向左边移动**扫过便签，把文本1 那张压住收走，露出文本2（同样是一张便签）；
            小装饰在圆钮左移的**同时**冒出，治愈温馨；右槽换成拍立得。
     业主补充：「掉小珍珠」= 哭；①② 同页内切换，不翻页；照片 3648×2736 正好 4:3。

   分工（v22）：
     - 长相与所有过渡/动画 = css\egg2.css（千问）。她的 .is-a/.is-b 状态规则直接驱动
       圆钮左扫 214px、便签A 往右下收走、便签B 露出并让位、拍立得淡入上浮、两套装饰错峰。
     - js\egg2.js（本文件）只管：状态机（open/close/busy）、切 .is-a/.is-b、emit、小字、
       两套内联 SVG 装饰节点。**不再用 JS 写 transform/opacity**，免得和 CSS 各推一次（D-12）。
     - 青蛙页上滑接入 / #eggSwipe 显隐 = js\egg.js（D-11-c）。

   对外契约（js\egg.js 会调，别改签名）：
     window.EGG2.open()        推进来；每次都重置回画面①
     window.EGG2.close()       退出去
     window.EGG2.isOpen()      -> bool
     window.EGG2.onState = fn({ scene: "a"|"b", busy: bool })

   状态类（只用这两套）：
     #egg2Page.on            本页可见
     #egg2Page.is-a          画面①（进来就加）
     #egg2Page.is-b          画面②（点圆钮后由 CSS 过渡，busy 到落定才放）
   ============================================================ */

(function () {
  "use strict";

  var page = document.getElementById("egg2Page");
  var but = document.getElementById("egg2But");
  var exit = document.getElementById("egg2Exit");
  var decoA = document.getElementById("egg2DecoA");
  var decoB = document.getElementById("egg2DecoB");
  var notes = document.getElementById("egg2Notes");
  var side = document.getElementById("egg2Side");
  var stage = document.getElementById("egg2Stage");

  /* D-14（2027-01-01）：宽屏要把「便签 + 侧槽」当一整组缩放/居中。
     index.html 归豆包，这里只在运行时把 #egg2Notes、#egg2Side 包进
     .egg2-group；ID、class、状态机、装饰节点全部不动。手机 844 上
     .egg2-group 只是原 flex 布局的中性容器。 */
  if (stage && notes && side) {
    var group = stage.querySelector(".egg2-group");
    if (!group) {
      group = document.createElement("div");
      group.className = "egg2-group";
      stage.insertBefore(group, notes);
      group.appendChild(notes);
      group.appendChild(side);
    }
  }

  /* CSS v22 的切换：圆钮位移 .72s；圆钮 opacity .6s 延迟 + .34s = .94s；
     拍立得 .22s + .66s = .88s；B 便签 .1s + .58s = .68s；
     B 套装饰 delay 最大 350ms + .62s = .97s。1000ms 时全部落定，仍 ≤1200ms。 */
  var SWITCH_MS = 1000;
  var st = { scene: "a", busy: false };
  var switchTimer = 0;

  /* ---------- D-13：画面② → 第三页（DeepSeek，2027-01-01） ----------
     画面② 落定后先安静 600ms（这段时间出口仍是「回去」），再把 #egg2Exit
     变成「上滑 · 还有一份礼物」。点它或上滑 → EGG3.open() 让第三页在第二页
     上面淡入（不碰 #egg3Page 的 class）；等第三页自己的 opacity transitionend
     （520ms 兜底）后，第二页才摘 .on 在第三页底下淡出。
     实测“先让第二页淡完再 open”会露出底下的主站首页约 0.2s（旧版转场逐帧），
     所以改成现在这个顺序；可见转场只有第三页的 .42s，第二页等它盖住后再在
     底下用 .28s 退完。若 iframe 冷载模型占住主线程，transitionend 会顺延，
     但第二页一直垫在第三页下面，不露底。
     不新增 DOM；egg3.js 比本文件后加载，onExit 的挂接会重试到它出现为止。 */
  var NEXT_DELAY = 600;
  var NEXT_LABEL = "上滑 · 还有一份礼物";
  var NEXT_ARIA = "上滑或点击，还有一份礼物";
  var BACK_LABEL = "回去";
  var EGG2_SWIPE_MIN = 46;       /* 和 core.js / egg.js 的上滑门槛一致 */
  var NEXT_LEAVE_FALLBACK = 520; /* 第三页 opacity/transform .42s + 余量 */
  var nextReady = false;
  var nextTimer = 0;
  var nextSeq = 0;
  var nextSwiping = false;
  var nextSwipeX = 0;
  var nextSwipeY = 0;
  var nextSwipedAt = -1e9;
  var nextLeaveTimer = 0;
  var nextLeaveHandler = null;
  var nextLeaveTarget = null;

  function emit() {
    if (window.EGG2 && typeof window.EGG2.onState === "function") {
      try { window.EGG2.onState({ scene: st.scene, busy: st.busy }); } catch (e) {}
    }
  }

  function cancelSwitchTimer() {
    if (switchTimer) {
      clearTimeout(switchTimer);
      switchTimer = 0;
    }
  }

  /* 重写便签里的 .egg2-sub。D-11 说那两句是豆包垫的，归我写；DOM 文本仍由这里接管，
     不动 index.html（豆包的结构文件）。短一点、软一点，不说教。 */
  var SUBS = [
    ["egg2CardA", "有几回你没出声，我也没追问"],
    ["egg2CardB", "这些好时候，我替你收着"]
  ];
  for (var si = 0; si < SUBS.length; si++) {
    var card = document.getElementById(SUBS[si][0]);
    var sub = card && card.querySelector(".egg2-sub");
    if (sub) sub.textContent = SUBS[si][1];
  }

  /* ---------- 两套装饰：内联 SVG path，禁 emoji / 外链图 ----------
     D-16：每套加到 16 个（DOM 共 32 个 ≤40），宽屏全显；手机/竖屏隐藏每套 4 个
     小号 opt 节点后各显 12 个。大小分层：1 大 + 4 中 + 11 小（A/B 同）。
     A 套：冷蓝云/泪 4 个保留“哭”的识别形，其余金色为主 + 少量米白；
            配色 3 种：#a8c4e0(蓝)、#f0c060(金)、#f5efe0(米白)。
     B 套：金色为主 + 少量米白/暖黄；3 种：#f0c060、#f5efe0、#ffe08a。 */
  var PATHS = {
    tear: "M12 2.4c4.2 6 6.2 9.1 6.2 12.1a6.2 6.2 0 0 1-12.4 0c0-3 2-6.1 6.2-12.1z",
    cloud: "M4.6 16.4a4.2 4.2 0 0 1 .5-8.3 6.6 6.6 0 0 1 12.6 1.5 3.9 3.9 0 0 1-.6 7.4H4.6z",
    dot: "M12 4a3.2 3.2 0 1 1 0 6.4A3.2 3.2 0 0 1 12 4z",
    star: "M12 3.2l2.1 5.4 5.7 .4-4.4 3.7 1.5 5.5L12 15.2l-4.9 3 1.5-5.5L4.2 9l5.7-.4z",
    glow: "M12 5.6a6.4 6.4 0 1 1 0 12.8 6.4 6.4 0 0 1 0-12.8z",
    arc: "M2 20Q12 2 22 20",
    sparkle: "M12 1.6l2 8.4 8.4 2-8.4 2-2 8.4-2-8.4-8.4-2 8.4-2z",
    heart: "M12 20.8C8.2 17.8 3.3 14.2 3.3 8.9A4.5 4.5 0 0 1 12 6.9a4.5 4.5 0 0 1 8.7 2c0 5.3-4.9 8.9-8.7 11.9z",
    ring: "M12 3.1a8.9 8.9 0 1 1 0 17.8 8.9 8.9 0 0 1 0-17.8z",
    confetti: "M3.4 8.8L9.7 4l8.7 2.6-2.4 7.6-7.4 4.3-5.2-4.2z",
    snow: "M12 2v20M3.3 7l17.4 10M20.7 7L3.3 17",
    cross: "M12 2.4v19.2M2.4 12h19.2"
  };
  var GOLD = "#f0c060", WHITE = "#f5efe0", WARM = "#ffe08a", BLUE = "#a8c4e0";
  /* wide = 相对便签左上角的 px（宽屏/手机横屏用）；narrow = 竖屏时相对便签左上角
     的 px（放在便签上方/两侧）。d=出场延迟 ms，同时用于呼吸动画的错拍。 */
  var DECO_A = [
    /* --- 原 6 个（保留形态/位置骨架） --- */
    { k: "cloud", s: 46, o: 0.38, d: 0,   c: BLUE,  wide: [-78,   6], narrow: [  4, -66] },
    { k: "tear",  s: 52, o: 0.62, d: 70,  c: BLUE,  wide: [-66,  68], narrow: [252, -92] }, /* 大：主泪 */
    { k: "tear",  s: 20, o: 0.42, d: 140, c: BLUE,  wide: [-44, 136], narrow: [-28, 132] }, /* 中 */
    { k: "tear",  s: 15, o: 0.34, d: 210, c: BLUE,  wide: [-30, 178], narrow: [332, 160] },
    { k: "dot",   s: 9,  o: 0.36, d: 280, c: GOLD,  wide: [-14,  30], narrow: [ 70, -30] },
    { k: "dot",   s: 7,  o: 0.32, d: 350, c: WHITE, wide: [-18, 118], narrow: [330,  50] },
    /* --- 新增 10 个：上/下/左留白散开，右缘不越过 dot9 的 -5 --- */
    { k: "heart",   s: 28, o: 0.52, d: 40,  c: GOLD,  wide: [-52, -32], narrow: [ 40, -84] }, /* 中 */
    { k: "ring",    s: 30, o: 0.36, d: 110, c: WHITE, wide: [-92,  20], narrow: [-22, -40] }, /* 中 */
    { k: "sparkle", s: 20, o: 0.50, d: 180, c: GOLD,  wide: [-42, -58], narrow: [100,-110] },
    { k: "sparkle", s: 13, o: 0.40, d: 250, c: GOLD,  wide: [-96, 150], narrow: [150,-150], opt: true },
    { k: "confetti", s: 18, o: 0.46, d: 320, c: GOLD,  wide: [-70, 220], narrow: [180, -60] },
    { k: "confetti", s: 12, o: 0.34, d: 390, c: GOLD,  wide: [-88,  58], narrow: [240,-130], opt: true },
    { k: "snow",    s: 15, o: 0.48, d: 460, c: GOLD,  wide: [-60, 258], narrow: [260,-100] },
    { k: "cross",   s: 14, o: 0.32, d: 530, c: WHITE, wide: [-98,   8], narrow: [ 60,-150], opt: true },
    { k: "arc",     s: 22, o: 0.38, d: 600, c: GOLD,  wide: [-88, -56], narrow: [290, -40] },
    { k: "dot",     s: 6,  o: 0.30, d: 670, c: GOLD,  wide: [-34, 240], narrow: [320,-150], opt: true }
  ];
  var DECO_B = [
    /* --- 原 6 个 --- */
    { k: "arc",  s: 78, o: 0.42, d: 0,   c: GOLD,  wide: [-84,   0], narrow: [234, -112] }, /* 大：弧光 */
    { k: "glow", s: 44, o: 0.42, d: 70,  c: GOLD,  wide: [-62,  76], narrow: [ 10,  -80] }, /* 中 */
    { k: "star", s: 22, o: 0.54, d: 140, c: GOLD,  wide: [-34, 142], narrow: [-24,  120] },
    { k: "star", s: 14, o: 0.44, d: 210, c: GOLD,  wide: [-20,  34], narrow: [332,   34] },
    { k: "dot",  s: 11, o: 0.48, d: 280, c: GOLD,  wide: [-10, 180], narrow: [-18,  168] }, /* 最右：右缘 +1 */
    { k: "glow", s: 18, o: 0.40, d: 350, c: GOLD,  wide: [-50, 112], narrow: [330,   86] },
    /* --- 新增 10 个：上方/下方/左侧留白，右缘不越过 dot11 的 +1 --- */
    { k: "heart",   s: 30, o: 0.50, d: 40,  c: GOLD,  wide: [-52, -28], narrow: [ 45, -88] }, /* 中 */
    { k: "ring",    s: 32, o: 0.34, d: 110, c: WHITE, wide: [-78,  18], narrow: [-20, -44] }, /* 中 */
    { k: "sparkle", s: 24, o: 0.56, d: 180, c: GOLD,  wide: [-40, -58], narrow: [105,-112] }, /* 中 */
    { k: "sparkle", s: 16, o: 0.42, d: 250, c: GOLD,  wide: [-86, 120], narrow: [150,-150], opt: true },
    { k: "sparkle", s: 11, o: 0.38, d: 320, c: WARM,  wide: [-70, 210], narrow: [185, -64] },
    { k: "confetti", s: 20, o: 0.46, d: 390, c: GOLD,  wide: [-62, 238], narrow: [215,-128] },
    { k: "confetti", s: 13, o: 0.34, d: 460, c: WHITE, wide: [-78,  58], narrow: [250,-150], opt: true },
    { k: "snow",    s: 16, o: 0.50, d: 530, c: GOLD,  wide: [-54, 262], narrow: [265, -98] },
    { k: "cross",   s: 14, o: 0.32, d: 600, c: WARM,  wide: [-84, 160], narrow: [ 70,-150], opt: true },
    { k: "dot",     s: 7,  o: 0.30, d: 670, c: WHITE, wide: [-30, 230], narrow: [320,-142], opt: true }
  ];

  function buildDeco(host, list) {
    if (!host || host.childElementCount) return;   /* 已经造过就不重复造 */
    var NS = "http://www.w3.org/2000/svg";
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      var svg = document.createElementNS(NS, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      svg.setAttribute("class", "egg2-dot");
      if (it.opt) svg.classList.add("egg2-dot--opt");
      if (it.c) svg.style.color = it.c;
      svg.style.left = "0px";
      svg.style.top = "0px";
      svg.style.width = it.s + "px";
      svg.style.height = it.s + "px";
      svg.style.setProperty("--d", (it.d || 0) + "ms");
      /* 透明度交给 CSS 变量；不要写 inline opacity，否则会压掉 .is-a/.is-b 的过渡 */
      svg.style.setProperty("--o", it.o);
      var p = document.createElementNS(NS, "path");
      p.setAttribute("d", PATHS[it.k] || PATHS.dot);
      if (it.k === "arc" || it.k === "ring" || it.k === "cross" || it.k === "snow") {
        p.setAttribute("fill", "none");
        p.setAttribute("stroke", "currentColor");
        p.setAttribute("stroke-width", it.k === "arc" ? "1.6" : (it.k === "ring" ? "1.25" : "1.05"));
        p.setAttribute("stroke-linecap", "round");
        p.setAttribute("stroke-linejoin", "round");
      } else if (it.k === "glow") {
        p.setAttribute("fill", "currentColor");
        p.setAttribute("opacity", ".5");
      } else {
        p.setAttribute("fill", "currentColor");
      }
      svg.appendChild(p);
      host.appendChild(svg);
    }
  }
  buildDeco(decoA, DECO_A);
  buildDeco(decoB, DECO_B);

  /* D-15：宽屏下装饰最右元素到便签左缘的目标间距（50~80 区间取 55，1366 下
     整簇也不会贴到屏幕最左沿）。 */
  var WIDE_DECO_GAP = 55;

  /* D-14 宽屏整组的缩放倍率（CSS 变量，手机/竖屏=1）。宽屏画面② 时
     整组还会左移 10.2×scale 来把「便签B + 照片」居中，装饰要预判这个落点。 */
  function wideMetrics() {
    var scale = 1;
    if (page && window.getComputedStyle) {
      var cs = window.getComputedStyle(page);
      var v = parseFloat(cs.getPropertyValue("--wide-scale"));
      if (isFinite(v) && v > 0) scale = v;
    }
    var wide = scale > 1.001;
    return { scale: scale, shift: wide ? 10.2 * scale : 0, wide: wide };
  }

  /* 贴着便签摆装饰。宽屏放便签左侧；窄竖屏放便签上方/两侧，最后再 clamp
     到视口里，任何尺寸都不至于跑出屏或全被便签盖住。
     D-14：宽屏时装饰尺寸、偏移按 --wide-scale 一起放大。
     D-15：宽屏不再按固定偏移摆——先算出这一套里「最右元素的右缘」，把整簇
     锚到可见便签左缘外侧 WIDE_DECO_GAP（55px）；纵向同时把整簇中心对齐
     便签中线。画面① 用便签A 的矩形，画面② 用便签B 的矩形；手机/竖屏完全
     不进入这段逻辑（仍走 nr.left / nr.top + 原偏移）。 */
  function layoutDecos() {
    if (!page || !notes) return;
    var nr = notes.getBoundingClientRect();
    var wm = wideMetrics();
    var scale = wm.scale;
    var narrow = !wm.wide && nr.left < 100;
    var vw = page.clientWidth || window.innerWidth;
    var vh = page.clientHeight || window.innerHeight;
    var cardAEl = document.getElementById("egg2CardA");
    var cardBEl = document.getElementById("egg2CardB");
    var sets = [[decoA, DECO_A], [decoB, DECO_B]];
    for (var s = 0; s < sets.length; s++) {
      var host = sets[s][0], list = sets[s][1];
      if (!host) continue;
      var baseLeft = nr.left;
      var baseTop = nr.top;
      if (wm.wide) {
        var rightMax = -1e9, topMin = 1e9, topMax = -1e9;
        for (var k = 0; k < list.length; k++) {
          var rk = list[k].wide;
          rightMax = Math.max(rightMax, rk[0] + list[k].s);
          topMin = Math.min(topMin, rk[1]);
          topMax = Math.max(topMax, rk[1] + list[k].s);
        }
        var noteLeft;
        if (s === 0) {
          var ca = cardAEl && cardAEl.getBoundingClientRect();
          noteLeft = ca ? ca.left : nr.left;
        } else if (st.scene === "a") {
          /* 画面① 时先预测画面② 的落点：整组左移 + 宽屏 B 便签不再右移（约 -1.7） */
          noteLeft = nr.left - wm.shift - 1.7 * scale;
        } else {
          var cb = cardBEl && cardBEl.getBoundingClientRect();
          noteLeft = cb ? cb.left : nr.left;
        }
        /* 这一套里最右元素的右缘 = noteLeft - 55；整簇中心 = 便签中线 */
        baseLeft = noteLeft - WIDE_DECO_GAP - rightMax * scale;
        baseTop = (nr.top + nr.height / 2) - ((topMin + topMax) / 2) * scale;
      }
      for (var i = 0; i < list.length && i < host.children.length; i++) {
        var it = list[i], el = host.children[i];
        var rel = narrow ? it.narrow : it.wide;
        var size = it.s * scale;
        var left = baseLeft + rel[0] * scale;
        var top = baseTop + rel[1] * scale;
        left = Math.max(2, Math.min(vw - size - 2, left));
        top = Math.max(2, Math.min(vh - size - 2, top));
        el.style.width = size.toFixed(1) + "px";
        el.style.height = size.toFixed(1) + "px";
        el.style.left = left.toFixed(1) + "px";
        el.style.top = top.toFixed(1) + "px";
      }
    }
  }
  layoutDecos();

  /* ---------- 状态机 ---------- */
  /* 每次进来先让便签/圆钮/照片直接落回 A 的基态，再挂 .is-a：这样从 B 退出去再进来，
     不会让按钮倒着滑回右边；A 套装饰仍按 --d 重新错峰冒出。 */
  function resetToA() {
    if (!page) return;
    cancelSwitchTimer();
    clearNextTimer();
    clearNextLeave();
    nextReady = false;
    nextSwiping = false;
    nextSwipedAt = -1e9;
    nextSeq++;
    st.scene = "a";
    st.busy = false;
    page.classList.remove("is-a", "is-b");

    var snap = page.querySelectorAll(".egg2-group, .egg2-card, .egg2-but, .egg2-photo");
    for (var i = 0; i < snap.length; i++) snap[i].style.transition = "none";
    void page.offsetWidth;          /* 先落基态，再切 A；否则会从 B 倒着过渡回来 */
    page.classList.add("is-a");
    void page.offsetWidth;
    for (var j = 0; j < snap.length; j++) snap[j].style.transition = "";
    syncExitLabel();
  }

  function open() {
    if (!page) return;
    resetToA();
    layoutDecos();
    page.classList.add("on");
    page.setAttribute("aria-hidden", "false");
    emit();
  }

  function close() {
    if (!page) return;
    cancelSwitchTimer();
    clearNextTimer();
    clearNextLeave();
    nextReady = false;
    nextSwiping = false;
    nextSeq++;
    st.busy = false;
    page.classList.remove("on");
    page.setAttribute("aria-hidden", "true");
    syncExitLabel();
    emit();
  }

  /* 点「但是」：busy 挡住连点；is-b 一下去，CSS 的圆钮位移/便签换手/拍立得/装饰过渡
     全部同时开始。st.scene 在 1000ms 落定后才写 b，并 emit（D-11-a 更正）。 */
  function goB() {
    if (!page || st.busy || st.scene !== "a" || !page.classList.contains("on")) return;
    st.busy = true;
    emit();
    page.classList.remove("is-a");
    page.classList.add("is-b");
    cancelSwitchTimer();
    switchTimer = setTimeout(function () {
      switchTimer = 0;
      if (!page.classList.contains("on")) return;    /* 途中被关掉就不落定 */
      st.scene = "b";
      st.busy = false;
      emit();
      armNext();
      /* 只有宽屏会把整组左移；手机/竖屏不重排，保持 D-11/D-12 的原始表现 */
      if (wideMetrics().wide) layoutDecos();
    }, SWITCH_MS);
  }

  if (but) but.addEventListener("click", goB);
  if (exit) exit.addEventListener("click", onExitClick);
  window.addEventListener("resize", function () {
    if (page && page.classList.contains("on")) layoutDecos();
  });
  window.addEventListener("orientationchange", function () {
    setTimeout(function () { if (page && page.classList.contains("on")) layoutDecos(); }, 120);
  });

  window.EGG2 = {
    open: open,
    close: close,
    isOpen: function () { return !!(page && page.classList.contains("on")); },
    onState: null
  };

  /* ==========================================================================
     【D-13 · DeepSeek 2027-01-01】画面② → 第三页的出口
     --------------------------------------------------------------------------
     复用 #egg2Exit（844 横向没有位置再加第二颗按钮，也不新增 DOM）。
     画面② 落定 → 先「回去」600ms → 再变成「上滑 · 还有一份礼物」。
     点它 / 上滑都能走；EGG3.open() 先让第三页在第二页上面淡入
     （css\egg3.css 的 scale(.985)→1 / .42s），等它 opacity transitionend
     后第二页才在底下退场；动画时长 .42s + .28s = .70s ≤ 900ms。
     （iframe 冷载模型时主线程忙，事件实际派发会晚；第二页一直被第三页盖住，
       底下主站首页全程不露。）
     ========================================================================== */
  function clearNextTimer() {
    if (nextTimer) {
      clearTimeout(nextTimer);
      nextTimer = 0;
    }
  }

  function clearNextLeave() {
    if (nextLeaveTimer) {
      clearTimeout(nextLeaveTimer);
      nextLeaveTimer = 0;
    }
    if (nextLeaveHandler && nextLeaveTarget) {
      nextLeaveTarget.removeEventListener("transitionend", nextLeaveHandler);
      nextLeaveHandler = null;
      nextLeaveTarget = null;
    }
  }

  function canGoNext() {
    return !!(page && page.classList.contains("on") &&
      st.scene === "b" && !st.busy && nextReady &&
      window.EGG3 && typeof window.EGG3.open === "function" &&
      !(typeof window.EGG3.isOpen === "function" && window.EGG3.isOpen()));
  }

  function syncExitLabel() {
    if (!exit) return;
    var canNext = canGoNext();
    exit.textContent = canNext ? NEXT_LABEL : BACK_LABEL;
    exit.classList.toggle("is-next", !!canNext);
    exit.setAttribute("aria-label", canNext ? NEXT_ARIA : BACK_LABEL);
  }

  /* 画面② 落定后才开始这 600ms 的安静期；期内出口仍是「回去」。 */
  function armNext() {
    clearNextTimer();
    nextReady = false;
    syncExitLabel();
    nextTimer = setTimeout(function () {
      nextTimer = 0;
      if (!page || !page.classList.contains("on")) return;
      if (st.scene !== "b" || st.busy) return;
      nextReady = true;
      syncExitLabel();
    }, NEXT_DELAY);
  }

  function onExitClick(e) {
    /* 上滑已经触发过前进时，某些内核仍可能补一个 click；这里吞掉，
       免得它把刚淡出的第二页又 close 一次。 */
    if (Date.now() - nextSwipedAt < 700) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (canGoNext()) {
      e.preventDefault();
      e.stopPropagation();
      goNext();
      return;
    }
    close();
  }

  function restoreAfterFailedNext() {
    if (!page) return;
    clearNextTimer();
    clearNextLeave();
    nextReady = false;
    nextSwiping = false;
    nextSeq++;
    st.busy = false;
    page.classList.add("on");
    page.setAttribute("aria-hidden", "false");
    syncExitLabel();
    emit();
    armNext();
  }

  function goNext() {
    if (!canGoNext()) return;
    st.busy = true;
    emit();
    nextReady = false;
    nextSwiping = false;
    clearNextTimer();
    clearNextLeave();
    var seq = ++nextSeq;

    if (!window.EGG3 || typeof window.EGG3.open !== "function") {
      restoreAfterFailedNext();
      return;
    }
    /* 第三页先从第二页上面淡进来；两页谁在上谁在下由 z-index 决定。
       第三页 opacity 过渡没结束前，第二页一直盖着主站首页。 */
    try {
      window.EGG3.open();
    } catch (err) {
      restoreAfterFailedNext();
      return;
    }
    nextLeaveTarget = document.getElementById("egg3Page");

    var settled = false;
    function finish() {
      if (settled) return;
      settled = true;
      if (seq !== nextSeq) return;
      clearNextLeave();
      nextReady = false;
      st.busy = false;
      /* 这里故意不 emit：EGG2 的监听者是 egg.js，它看到"第二页关了"会把
         青蛙页那条上滑提示重新点亮，导致第三页淡入时背后透出提示。
         等 EGG3 自己 open；用户从第三页回来时由 onEgg3Exit 再 emit。 */
      if (page && page.classList.contains("on")) {
        /* 只摘第二页的 .on；第三页的 class 由 EGG3 自己管。 */
        page.classList.remove("on");
        page.setAttribute("aria-hidden", "true");
      }
    }
    nextLeaveHandler = function (e) {
      if (e.target !== nextLeaveTarget || e.propertyName !== "opacity") return;
      finish();
    };
    if (nextLeaveTarget) nextLeaveTarget.addEventListener("transitionend", nextLeaveHandler);
    nextLeaveTimer = setTimeout(finish, NEXT_LEAVE_FALLBACK);
  }

  /* 第三页按了「回去」：回到画面②（保留 .is-b），不重置到①。 */
  function onEgg3Exit() {
    if (!page) return;
    clearNextTimer();
    clearNextLeave();
    nextSeq++;
    nextReady = false;
    nextSwiping = false;
    st.busy = false;
    page.classList.add("on");
    page.setAttribute("aria-hidden", "false");
    syncExitLabel();
    emit();
    armNext();
  }

  /* egg3.js 比本文件后加载（index.html 里就在下一行），等它出现再挂 onExit。 */
  function hookEgg3Back() {
    if (!window.EGG3) return false;
    window.EGG3.onExit = onEgg3Exit;
    syncExitLabel();
    return true;
  }
  (function waitForEgg3() {
    if (hookEgg3Back()) return;
    var tries = 0;
    (function retry() {
      if (hookEgg3Back()) return;
      if (++tries < 100) setTimeout(retry, 20);
    })();
  })();

  /* 上滑（照 core.js 的手势门槛）：|dy|≥46、纵向为主、手指向上。
     touchstart / touchend 在页面这一层停住冒泡，core.js 的 window 监听就
     不会把主站页码也翻走；普通轻点不 preventDefault，按钮 click 照常。 */
  if (page) {
    page.addEventListener("touchstart", function (e) {
      e.stopPropagation();
      if (e.touches.length !== 1 || !canGoNext()) {
        nextSwiping = false;
        return;
      }
      nextSwiping = true;
      nextSwipeX = e.touches[0].clientX;
      nextSwipeY = e.touches[0].clientY;
    }, { passive: true });

    page.addEventListener("touchend", function (e) {
      e.stopPropagation();
      if (!nextSwiping) return;
      nextSwiping = false;
      if (!canGoNext()) return;
      var t = e.changedTouches && e.changedTouches[0];
      if (!t) return;
      var dx = t.clientX - nextSwipeX;
      var dy = t.clientY - nextSwipeY;
      if (Math.abs(dy) < EGG2_SWIPE_MIN || Math.abs(dx) > Math.abs(dy) || dy >= 0) return;
      nextSwipedAt = Date.now();
      goNext();
      /* 这里不要在 touchend 上 preventDefault：滚动已开始的内核会把这条
         拒绝记成 console error（实测 Edge 会报 "Ignored attempt to cancel..."）。
         上滑后若补发 click，由 onExitClick 里的 nextSwipedAt 时间窗吞掉。 */
    }, { passive: true });

    page.addEventListener("touchcancel", function () {
      nextSwiping = false;
    }, { passive: true });
  }

  syncExitLabel();

})();
