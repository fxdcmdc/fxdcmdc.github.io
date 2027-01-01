/* ============================================================
   js\sum.js —— 彩蛋第四页「年度总结」全部逻辑（D-17 初版，D-18 雷达溢出强化）
   归 DeepSeek；只在 index.html 已有骨架上工作，不改 index/css。

   对外只暴露 window.SUM：
     SUM.open()     显示页面，填好 8 条 + 雷达 + 总评，重启入场动画
     SUM.close()    隐藏页面，清计时器、复位圆点/高亮/缩放
     SUM.isOpen()   -> bool
     SUM.onExit     可选回调；#sumExit 点击时先 close() 再调用（egg3.js 用）

   雷达：8 条数据 → 8 根轴（不是业主口误的六边形）；外框八边形 100%、
   内圈 66% / 33%，再叠一圈六边形细线装饰框（半径 120），8 条数据都
   ≥124（业主给的数，一个不改），所以八个尖角会扎穿装饰框、冲过 100% 外框。
   数据面底层半透明暖金；超过 100% 的部分用 clipPath 的“框外”区域再叠一层
   .sum-radar__spill（亮填充 + 2.4 描边 + drop-shadow）。100% 外框是虚线警戒线，
   六边形虚线放在数据面之上。标签在顶点外侧（D-18 比初版再外推 20 单位），
   SVG overflow=visible，绝不裁尖角。手机宽度/矮屏只显示上下左右 4 个标签。
   ============================================================ */

(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var page = $("sumPage");
  var radarHost = $("sumRadar");
  var listHost = $("sumList");
  var finalEl = $("sumFinal");
  var exitBtn = $("sumExit");

  /* 业主原话给的 8 条；称号/解释/数值一个字不改。
     ★ short 是雷达轴上的短标签 —— 业主的要求是「**提炼特点**」：
       既不是把称号整句搬上去（作业界的永动机 / 笑容永动机…），
       也不是把属性原名照抄（最勤交作业 / 最爱玩相机…），
       而是从那条属性里抽出一个 2~3 字的**特征词**，像给人贴的标签。
       业主连纠正两次了，这条不许再动。 */
  var DATA = [
    { key: "hw", no: "01", name: "作业界的永动机",
      why: "她把作业当 KPI，永远在补，永远补得完。", val: 138, short: "作业狂" },
    { key: "save", no: "02", name: "省钱小能手",
      why: "零花钱不够就自己挖，刷条短视频能刷出矿来。", val: 127, short: "省钱瘾" },
    { key: "rich", no: "03", name: "零花钱终结者",
      why: "单日消费高达百万津巴布韦币，钱包当场通胀。", val: 156, short: "散财王" },
    { key: "laugh", no: "04", name: "笑容永动机",
      why: "甜甜的笑容常年挂在脸上，像是从来没断过电。", val: 143, short: "爱笑" },
    { key: "warm", no: "05", name: "惊喜制造商",
      why: "擅长把善意做成惊喜，然后精准砸到我头上。", val: 131, short: "贴心怪" },
    { key: "run", no: "06", name: "地球绕行者",
      why: "绕地球一圈只要 879 万 4070 秒，800 米对她算热身。", val: 149, short: "飞毛腿" },
    { key: "brand", no: "07", name: "班牌守门员",
      why: "成功阻止我玩班牌 10086 次，一次都没漏过。", val: 158, short: "班牌王" },
    { key: "cam", no: "08", name: "最爱玩相机之人",
      why: "谁的相机都想借来按两下，出不出片无所谓，先摸到手再说。", val: 124, short: "相机控" }
  ];

  /* 逐字照抄 D-17；外侧引号只是引用，不写进正文。 */
  var FINAL_TEXT = "综上，这八条没有一条是凑数的：作业补得最勤，钱挣得最野，花得也最狠；笑得最甜，也最会替别人着想；800 米跑得像绕地球，班牌守得比门卫还尽责；相机借遍全场。二〇二六这一年，你把「离谱」和「可爱」同时做到了满分。";

  var NS = "http://www.w3.org/2000/svg";
  var R = 100;               /* 100% 外框半径（viewBox 用户单位） */
  var HEX_R = 120;           /* 六边形装饰框半径；所有数值≥124，必被尖角扎穿 */
  var AXIS_R = 124;          /* 轴线到六边形略外 */
  var N = 8;

  var built = false;
  var opened = false;
  var seq = 0;
  var timers = [];
  var hitTimers = [];
  var svg = null;
  var dataG = null;
  var scaleAnim = null;
  var dots = [];
  var items = [];
  var labelObserver = null;
  var labelMq = null;

  function deg(i) { return (-90 + i * 45) * Math.PI / 180; }
  function pointAt(i, radius) {
    var a = deg(i);
    return [Math.cos(a) * radius, Math.sin(a) * radius];
  }
  function polygonPoints(radius) {
    var out = [];
    for (var i = 0; i < N; i++) {
      var p = pointAt(i, radius);
      out.push(p[0].toFixed(2) + "," + p[1].toFixed(2));
    }
    return out.join(" ");
  }
  function hexagonPoints() {
    var out = [];
    for (var i = 0; i < 6; i++) {
      var a = (-90 + i * 60) * Math.PI / 180;
      out.push((Math.cos(a) * HEX_R).toFixed(2) + "," + (Math.sin(a) * HEX_R).toFixed(2));
    }
    return out.join(" ");
  }
  function svgEl(tag, attrs) {
    var e = document.createElementNS(NS, tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
      }
    }
    return e;
  }

  function buildList() {
    if (!listHost) return;
    listHost.textContent = "";
    for (var i = 0; i < DATA.length; i++) {
      var d = DATA[i];
      var li = document.createElement("li");
      li.className = "sum-item";
      li.setAttribute("data-k", d.key);
      var no = document.createElement("span");
      no.className = "sum-item__no";
      no.textContent = d.no;
      var main = document.createElement("div");
      main.className = "sum-item__main";
      var name = document.createElement("h3");
      name.className = "sum-item__name";
      name.textContent = d.name;
      var why = document.createElement("p");
      why.className = "sum-item__why";
      why.textContent = d.why;
      main.appendChild(name);
      main.appendChild(why);
      var val = document.createElement("span");
      val.className = "sum-item__val";
      val.textContent = String(d.val);
      li.appendChild(no);
      li.appendChild(main);
      li.appendChild(val);
      listHost.appendChild(li);
    }
    items = listHost.querySelectorAll(".sum-item");
  }

  function buildRadar() {
    if (!radarHost) return;
    radarHost.textContent = "";
    var s = svgEl("svg", {
      "class": "sum-radar__svg",
      /* v34：viewBox 由 "-300 -300 600 600" 收紧到 "-230 -230 460 460"。
         原来 600 里真正有内容的只有半径 0~202（尖角 158 + 标签外推到 196~202），
         外侧 1/3 全是空气 —— 小屏容器又只有 150~230px，那圈空气直接把标签和
         数字压成 5px。收紧后同样大小的容器里可用的绘图单位翻了一倍多。
         尖角到边界仍留 (230-158)/230 ≈ 31% 余量（要求 ≥18%），照样扎得出去。 */
      "viewBox": "-230 -230 460 460",
      "preserveAspectRatio": "xMidYMid meet",
      "width": "100%",
      "height": "100%",
      "overflow": "visible",
      "role": "img",
      "aria-label": "年度属性雷达图：八项属性，数值都超过 100"
    });
    s.style.display = "block";
    s.style.overflow = "visible";

    var title = document.createElementNS(NS, "title");
    title.textContent = "八项年度属性雷达图";
    s.appendChild(title);

    var style = document.createElementNS(NS, "style");
    style.textContent = [
      ".sum-radar__svg{overflow:visible}",
      ".sum-radar__area{fill:rgba(240,192,96,.18);stroke:#e6b65a;stroke-width:1.6;stroke-linejoin:round}",
      ".sum-radar__spill{fill:rgba(255,196,86,.30);stroke:#ffd97a;stroke-width:2.4;stroke-linejoin:round;stroke-linecap:round;filter:drop-shadow(0 0 6px rgba(255,201,102,.75))}",
      ".sum-radar__hex{fill:none;stroke:#f2c766;stroke-width:1.2;opacity:.55;stroke-dasharray:5 4}",
      ".sum-radar__oct{fill:none;stroke:#f2c766;stroke-width:1.5;opacity:.92;stroke-dasharray:5 4}",
      ".sum-radar__ring{fill:none;stroke:#f0c060;stroke-width:.8;opacity:.2}",
      ".sum-radar__axis{stroke:#f0c060;stroke-width:.75;opacity:.28}",
      ".sum-radar__dot{opacity:.18;transition:opacity .28s ease;cursor:pointer;filter:drop-shadow(0 0 5px rgba(255,201,102,.8))}",
      ".sum-radar__dot.is-lit{opacity:1}",
      ".sum-radar__label{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:16px;font-weight:500;fill:#f4e6c8;letter-spacing:.06em;stroke:rgba(5,7,13,.72);stroke-width:3px;paint-order:stroke;stroke-linejoin:round;pointer-events:none}",
      ".sum-radar__svg.is-compact-label .sum-radar__label.is-aux{display:none}",
      "@media (prefers-reduced-motion:reduce){.sum-radar__dot{transition:none!important}}"
    ].join("");
    s.appendChild(style);

    /* 超出 100% 外框的描边用 clipPath：矩形减八边形，只留“框外”。 */
    var defs = svgEl("defs");
    var clip = svgEl("clipPath", { id: "sumOverflowClip" });
    var octPts = [];
    for (var c = 0; c < N; c++) {
      var cp = pointAt(c, R);
      octPts.push(cp[0].toFixed(2) + " " + cp[1].toFixed(2));
    }
    var clipPath = svgEl("path", {
      d: "M -300 -300 H 300 V 300 H -300 Z M " + octPts.join(" L ") + " Z",
      "clip-rule": "evenodd",
      "fill-rule": "evenodd"
    });
    clip.appendChild(clipPath);
    defs.appendChild(clip);
    s.appendChild(defs);

    /* 网格：33 / 66 / 100% 三圈 + 8 条轴；100% 圈就是八边形外框。 */
    var grid = svgEl("g", { "class": "sum-radar__grid" });
    [33, 66, 100].forEach(function (rr) {
      grid.appendChild(svgEl("polygon", {
        "class": rr === 100 ? "sum-radar__oct" : "sum-radar__ring",
        "points": polygonPoints(rr)
      }));
    });
    for (var a = 0; a < N; a++) {
      var end = pointAt(a, AXIS_R);
      grid.appendChild(svgEl("line", {
        "class": "sum-radar__axis", x1: "0", y1: "0",
        x2: end[0].toFixed(2), y2: end[1].toFixed(2)
      }));
    }
    s.appendChild(grid);

    var dataPts = [];
    var dataXY = [];
    for (var i = 0; i < N; i++) {
      var p = pointAt(i, DATA[i].val / 100 * R);
      dataXY.push(p);
      dataPts.push(p[0].toFixed(2) + "," + p[1].toFixed(2));
    }
    var ptsStr = dataPts.join(" ");

    dataG = svgEl("g", { "class": "sum-radar__data", "transform": "scale(1)" });
    dataG.appendChild(svgEl("polygon", { "class": "sum-radar__area", "points": ptsStr }));
    /* D-18：100% 外框之外才画 spill（更亮的填充 + 2.4 描边 + 发光），
       让越界的那一圈和里面的暗金面拉开层次。 */
    var spill = svgEl("polygon", { "class": "sum-radar__spill", "points": ptsStr });
    spill.setAttribute("clip-path", "url(#sumOverflowClip)");
    dataG.appendChild(spill);
    /* D-18：六边形装饰框放到数据面之上（spill 之后、圆点之前），
       8 个 ≥124 的尖角会实实在在从它上面穿过去。 */
    dataG.appendChild(svgEl("polygon", {
      "class": "sum-radar__hex", "points": hexagonPoints()
    }));

    dots = [];
    for (var j = 0; j < N; j++) {
      var dot = svgEl("circle", {
        "class": "sum-radar__dot",
        cx: dataXY[j][0].toFixed(2), cy: dataXY[j][1].toFixed(2),
        r: "4.2", fill: "#ffe9a8", stroke: "#f0c060", "stroke-width": "1.4",
        "data-i": String(j)
      });
      (function (idx) {
        dot.addEventListener("click", function () {
          if (!opened) return;
          clearHits();
          flashItem(idx, 900);
        });
      })(j);
      dataG.appendChild(dot);
      dots.push(dot);
    }

    /* SMIL 缩放：以 (0,0) 为原点，不依赖 CSS transform-origin。 */
    scaleAnim = svgEl("animateTransform", {
      attributeName: "transform", type: "scale",
      values: "0.05;1", keyTimes: "0;1",
      dur: "0.6s", begin: "indefinite", fill: "freeze",
      calcMode: "spline", keySplines: "0.16 0.84 0.3 1"
    });
    dataG.appendChild(scaleAnim);
    s.appendChild(dataG);

    /* 标签：D-18 再沿轴外推 20 单位（由 176 / +24 改为 196 / +44）。 */
    for (var l = 0; l < N; l++) {
      var valueR = DATA[l].val / 100 * R;
      var labelR = Math.max(196, valueR + 44);
      var lp = pointAt(l, labelR);
      var ang = deg(l);
      var cs = Math.cos(ang);
      var anchor = cs > 0.25 ? "start" : (cs < -0.25 ? "end" : "middle");
      var label = svgEl("text", {
        /* v34：这里原来带 `l % 2 ? " is-aux" : ""`，配合
           `.is-compact-label .is-aux{display:none}` 把小屏的 8 个轴标签砍成 4 个。
           业主两次指正：「8 条都要能看见」「不要只剩上下左右」。
           现在一个不藏，靠放宽 viewBox（600→460 收掉空白）+ 字号按容器反算，
           让 8 个 2~3 字短标签在 230px 容器里照样读得清。 */
        "class": "sum-radar__label",
        x: lp[0].toFixed(1), y: lp[1].toFixed(1),
        "text-anchor": anchor, "dominant-baseline": "central",
        "data-axis": String(l)
      });
      label.textContent = DATA[l].short;
      s.appendChild(label);
    }

    radarHost.appendChild(s);
    svg = s;
  }

  function build() {
    if (built) return true;
    if (!page || !listHost || !radarHost || !finalEl) return false;
    buildList();
    buildRadar();
    finalEl.textContent = FINAL_TEXT;
    built = true;
    bindObservers();
    refreshLabelMode();
    return true;
  }

  /* 只用 viewport / 容器尺寸判断，不看 UA：844×390、390×844 都只留 4 个方位标签。 */
  function compactRadar() {
    var w = radarHost ? radarHost.clientWidth : 0;
    var h = radarHost ? radarHost.clientHeight : 0;
    return (w > 0 && w < 460) || (h > 0 && h < 240) ||
           window.innerWidth <= 480 || window.innerHeight <= 520;
  }
  function refreshLabelMode() {
    if (!svg) return;
    var compact = compactRadar();
    svg.classList.toggle("is-compact-label", compact);
    /* 紧凑档按“屏幕像素”反算 SVG 字号：viewBox 宽 600，容器越小则用户单位
       要越大，否则 844×390 的 28vh 容器里 16 单位只剩约 3px。只放大仍显示的
       上下左右 4 个标签，桌面仍保持 16 单位。 */
    /* 字号按「屏幕像素」反算：viewBox 宽 460，容器 pxW 越小，
       一个用户单位占的像素就越少，所以字号单位要按 460/pxW 放大。
       目标落在 10~17px：桌面 640px 容器 → 17px；手机 234px 容器 → 10.5px。
       8 个标签现在全显示，这个下限必须守住，否则中间那几个会糊成一团。 */
    var labels = svg.querySelectorAll(".sum-radar__label");
    var pxW = svg.getBoundingClientRect().width || 0;
    if (!pxW) return;
    var wantPx = Math.max(10, Math.min(17, pxW * 0.045));
    for (var i = 0; i < labels.length; i++) {
      labels[i].style.fontSize = (wantPx * 460 / pxW).toFixed(2) + "px";
    }
  }
  function bindObservers() {
    if (typeof ResizeObserver === "function" && radarHost) {
      try {
        labelObserver = new ResizeObserver(refreshLabelMode);
        labelObserver.observe(radarHost);
      } catch (e) { labelObserver = null; }
    }
    if (window.matchMedia) {
      try {
        labelMq = window.matchMedia("(max-height: 520px), (max-width: 480px)");
        if (labelMq.addEventListener) labelMq.addEventListener("change", refreshLabelMode);
        else if (labelMq.addListener) labelMq.addListener(refreshLabelMode);
      } catch (e) { labelMq = null; }
    }
    window.addEventListener("resize", refreshLabelMode);
    window.addEventListener("orientationchange", function () {
      setTimeout(refreshLabelMode, 120);
    });
  }

  function clearTimers() {
    for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]);
    timers = [];
  }
  function clearHits() {
    for (var i = 0; i < hitTimers.length; i++) clearTimeout(hitTimers[i]);
    hitTimers = [];
    for (var j = 0; j < items.length; j++) items[j].classList.remove("is-hit");
  }
  function flashItem(idx, ms) {
    var li = items[idx];
    if (!li) return;
    li.classList.add("is-hit");
    var t = setTimeout(function () {
      li.classList.remove("is-hit");
    }, ms || 650);
    hitTimers.push(t);
  }
  function resetPlay() {
    seq++;
    clearTimers();
    clearHits();
    for (var i = 0; i < dots.length; i++) dots[i].classList.remove("is-lit");
    if (scaleAnim) {
      try { scaleAnim.endElement(); } catch (e) {}
      /* 提前关闭时 endElement() + fill="freeze" 会把中间缩放值冻住，
         之后再开（尤其 reduced-motion 不 begin）就会停在半截。直接把节点
         摘下来，正常入场时再挂回去。 */
      if (scaleAnim.parentNode) scaleAnim.parentNode.removeChild(scaleAnim);
    }
    if (dataG) dataG.setAttribute("transform", "scale(1)");
  }
  function reduceMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (e) { return false; }
  }
  function startPlay() {
    var mySeq = seq;
    if (!svg || !dots.length) return;
    var reduce = reduceMotion();
    if (!reduce && scaleAnim) {
      if (dataG && !scaleAnim.parentNode) dataG.appendChild(scaleAnim);
      if (dataG) dataG.setAttribute("transform", "scale(1)");
      try { scaleAnim.beginElement(); } catch (e) {}
    }
    if (reduce) {
      /* 静态图：所有点立刻亮，不缩放、不跑 stagger。 */
      for (var j = 0; j < dots.length; j++) dots[j].classList.add("is-lit");
      return;
    }
    for (var i = 0; i < dots.length; i++) {
      (function (idx) {
        var t = setTimeout(function () {
          if (mySeq !== seq || !opened) return;
          dots[idx].classList.add("is-lit");
          flashItem(idx, 900);
        }, 650 + idx * 60);
        timers.push(t);
      })(i);
    }
  }

  function open() {
    if (!page) return;
    if (opened) { refreshLabelMode(); return; }
    if (!build()) return;
    resetPlay();
    opened = true;
    page.classList.add("on");
    page.setAttribute("aria-hidden", "false");
    refreshLabelMode();
    if (listHost) { try { listHost.scrollLeft = 0; } catch (e) {} }
    startPlay();
  }
  function close() {
    if (!page) return;
    opened = false;
    resetPlay();
    page.classList.remove("on");
    page.setAttribute("aria-hidden", "true");
  }
  function isOpen() {
    return !!(page && page.classList.contains("on"));
  }

  var SUM = window.SUM = {
    open: open,
    close: close,
    isOpen: isOpen,
    onExit: null
  };

  if (exitBtn) {
    exitBtn.addEventListener("click", function (e) {
      if (e && e.stopPropagation) e.stopPropagation();
      close();
      if (typeof SUM.onExit === "function") {
        try { SUM.onExit(); } catch (err) {}
      }
    });
  }

  /* index.html 的 sum.js 在页面末尾加载；若宿主提前打不开，SUM.open() 还会再 build。 */
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { build(); }, { once: true });
  } else {
    build();
  }
})();
