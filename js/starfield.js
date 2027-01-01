/* ============================================================
   starfield.js —— 第三页「星空点灯」
   谁能改：豆包（v13 新建的独立文件，别的 AI 别动；要改先看 交接_规则.txt【九】）
   依赖：
     · core.js 的全局 page / setPage —— 本文件靠 window.starEnter / window.starLeave
       两个钩子被 setPage 调用（见 core.js 里 "第三页星空点灯挂在" 那几行注释）
     · index.html 里这几个 id：third / sky / starForm / starText / starBtn /
       starTip / starRead / starReadText / starReadMeta
     · css\page3.css 的 .star-input / .star-btn / .star-read 等
   做什么：
     访客写一句 ≤30 字的话 → 按"点灯" → 一颗星从屏幕底往上升（约 0.9 秒）
     → 停在天上开始闪 → 点那颗星，卡片里把那句话读回来
   数据：
     现在存 localStorage（键 ny27-stars），换手机就看不到别人的。
     将来接 Supabase 时，把 load() / save() 换成接口调用即可，
     句子对象结构 {nx, ny, text, ts} 不要改，nx/ny 是 0~1 的相对坐标（窗口缩放不会错位）。
   性能红线：
     · 所有星的位置用相对坐标，resize 只重算像素，不重算分布
     · 光晕用一次预渲染的 sprite（makeGlow）+ drawImage，绝不每帧 createRadialGradient
     · 画面限到约 30fps（第三页是静景，60fps 只是白烧电）
     · 自己点的星上限 MAX_MY = 40，超了不再生成（旧的挤掉）
   ============================================================ */
(function () {
  "use strict";

  var KEY = "ny27-stars";   /* localStorage 键，接后端后废弃 */
  var MAX_MY = 40;          /* 自己点的星上限 */
  var BG_N = 85;            /* 背景碎星数量 */
  var RISE_MS = 900;        /* 升空耗时 */

  var elThird = document.getElementById("third");
  var cv = document.getElementById("sky");
  var form = document.getElementById("starForm");
  if (!elThird || !cv || !form) return;

  var ctx = cv.getContext("2d");
  var input = document.getElementById("starText");
  var btn = document.getElementById("starBtn");
  var tip = document.getElementById("starTip");
  var readBox = document.getElementById("starRead");
  var readText = document.getElementById("starReadText");
  var readMeta = document.getElementById("starReadMeta");

  var W = 1, H = 1, DPR = 1;
  var seeded = false;       /* 是否已经初始化过 */
  var bg = [];              /* 背景碎星 {nx,ny,r,ph,sp} */
  var mine = [];            /* 自己点亮的星 {nx,ny,ph,text,ts} */
  var rising = null;        /* 正在升空的一颗 */
  var chosen = -1;          /* 当前被点开的是 mine 里第几颗 */
  var raf = 0;
  var lastT = 0;
  var glow = null;          /* 预渲染的光晕 sprite */

  /* ---------- 尺寸 ---------- */
  function size() {
    var r = elThird.getBoundingClientRect();
    W = Math.max(1, Math.round(r.width));
    H = Math.max(1, Math.round(r.height));
    DPR = Math.min(window.devicePixelRatio || 1, 2);   /* 上限 2，3x 屏没必要烧 */
    cv.width = Math.round(W * DPR);
    cv.height = Math.round(H * DPR);
    cv.style.width = W + "px";
    cv.style.height = H + "px";
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }

  /* ---------- 光晕 sprite：只画一次 ---------- */
  function makeGlow() {
    var G = 64;
    glow = document.createElement("canvas");
    glow.width = glow.height = G;
    var g = glow.getContext("2d");
    var grd = g.createRadialGradient(G / 2, G / 2, 0, G / 2, G / 2, G / 2);
    grd.addColorStop(0, "rgba(255,240,208,1)");
    grd.addColorStop(0.16, "rgba(255,214,142,.72)");
    grd.addColorStop(0.48, "rgba(240,180,90,.20)");
    grd.addColorStop(1, "rgba(240,170,70,0)");
    g.fillStyle = grd;
    g.beginPath();
    g.arc(G / 2, G / 2, G / 2, 0, 6.2832);
    g.fill();
  }

  /* ---------- 横屏判断 ---------- */
  /* 横屏时第三页是左右分栏（见 css\landscape.css）：左边 54% 是星空，右边是文字。
     所以星星要收进左半区，不然会落在标题和输入框上。比例 0.52 要和 css 的 54% 对齐。 */
  function isLand(){
    return W > H * 1.15;
  }
  function xRange(){
    return isLand() ? [0.03, 0.52] : [0.02, 0.98];
  }
  function yRange(){
    return isLand() ? [0.05, 0.92] : [0.02, 0.52];
  }
  function between(a, b){
    return a + Math.random() * (b - a);
  }

  /* ---------- 背景碎星 ---------- */
  /* 竖屏只铺上半屏（文字贴底）；横屏铺满左半区。
     竖屏用 pow 让上密下疏，横屏均匀一点更自然。 */
  function seedBg() {
    var xr = xRange(), yr = yRange(), land = isLand();
    bg = [];
    for (var i = 0; i < BG_N; i++) {
      bg.push({
        nx: between(xr[0], xr[1]),
        ny: land ? between(yr[0], yr[1]) : (0.02 + Math.pow(Math.random(), 1.35) * 0.50),
        r: 0.5 + Math.random() * 0.9,
        ph: Math.random() * 6.2832,
        sp: 0.5 + Math.random() * 1.5
      });
    }
  }

  /* ---------- v34：天上本来就有的那几颗星（业主让造的评论） ----------
     业主原话：「那个星星点灯最后一页，你去帮我造点评论出来，幽默有趣，祝福多样化一点。」

     这里放 20 句，全都 ≤30 字（跟输入框上限一致，读起来不会撑爆卡片）。
     覆盖：健康 / 学业 / 恋爱 / 家里 / 朋友 / 跟自己和解，不全是「新年快乐」那种空话。

     u / v 是 0~1 的归一坐标，**不是**最终屏幕位置 —— 真正的 nx/ny 要等
     seedPreset() 里按当前是横屏还是竖屏再映射：横屏星区只在左半屏（0~0.52），
     竖屏铺满整屏上半部。写死像素的话换个屏就跑偏了。 */
  var PRESET = [
    { u: 0.08, v: 0.14, t: "新年愿望：早睡。第一天就失效了。" },
    { u: 0.22, v: 0.06, t: "祝你钱包鼓、体重轻、老板好、Wi-Fi 快。" },
    { u: 0.14, v: 0.34, t: "二〇二七，请对我温柔一点，就一点。" },
    { u: 0.31, v: 0.22, t: "今年一定要脱单。……先脱个困吧。" },
    { u: 0.44, v: 0.10, t: "祝我们都能在深夜十二点前睡着。" },
    { u: 0.38, v: 0.40, t: "考的全会，蒙的全对，交卷那一刻心跳刚好。" },
    { u: 0.52, v: 0.26, t: "愿你爱的人爱你，你烦的人堵在路上。" },
    { u: 0.60, v: 0.08, t: "新年 flag：不再立 flag。" },
    { u: 0.66, v: 0.30, t: "祝你像烟花，最重要的是敢炸。" },
    { u: 0.72, v: 0.16, t: "希望我妈今年多问一句「钱够不够」。" },
    { u: 0.80, v: 0.36, t: "身体健康，这个最重要，其余都是附赠的。" },
    { u: 0.88, v: 0.12, t: "祝你的努力都有人看见，包括你自己。" },
    { u: 0.94, v: 0.28, t: "愿快递永远当天到，愿外卖从来不洒。" },
    { u: 0.28, v: 0.52, t: "新年第一杯奶茶，记得加珍珠。" },
    { u: 0.46, v: 0.58, t: "祝你被爱的人围成一圈，一个都不缺。" },
    { u: 0.62, v: 0.50, t: "别怕，二〇二六那么难你都过来了。" },
    { u: 0.76, v: 0.62, t: "愿你每一句「算了」都有体面的退路。" },
    { u: 0.18, v: 0.66, t: "祝你笑起来还是那个样子，没被生活磨掉。" },
    { u: 0.54, v: 0.70, t: "今年少哭两次，多笑三次，就够本了。" },
    { u: 0.86, v: 0.56, t: "愿你身边永远有人接住你那句「我没事」。" }
  ];
  var presetDone = false;

  /* 把这些星挂上去。只挂一次；它们**不进 localStorage**（见 save()），
     也不占业主自己那 40 颗的名额（见 finishRise / submit 里的计数）。 */
  function seedPreset() {
    if (presetDone) return;
    presetDone = true;
    var land = isLand();
    var base = Date.now() - 20 * 3600 * 1000;   /* 假装是这一晚陆续有人点的 */
    for (var i = 0; i < PRESET.length; i++) {
      var p = PRESET[i];
      mine.push({
        nx: land ? 0.04 + p.u * 0.46 : 0.05 + p.u * 0.90,
        ny: land ? 0.10 + p.v * 0.66 : 0.05 + p.v * 0.36,
        ph: Math.random() * 6.2832,
        text: p.t.slice(0, 30),
        ts: base + i * 41 * 60 * 1000,
        preset: true
      });
    }
  }

  /* 只数「自己点的」，preset 不算进上限 */
  function myCount() {
    var n = 0;
    for (var i = 0; i < mine.length; i++) if (!mine[i].preset) n++;
    return n;
  }


  function save() {
    try {
      /* v34：只存自己点的。preset 那 20 句是代码里带的，
         写进 localStorage 反而会让下次进站变成"40 颗里塞满别人"、
         还挤掉用户真正点的那几颗。 */
      var out = mine.filter(function (s) { return !s.preset; }).map(function (s) {
        return { nx: s.nx, ny: s.ny, text: s.text, ts: s.ts };
      });
      localStorage.setItem(KEY, JSON.stringify(out));
    } catch (e) { /* 隐私模式 / 配额满：不存也能用，只是换个设备就没了 */ }
  }

  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return;
      var arr = JSON.parse(raw);
      if (!arr || !arr.length) return;
      /* v34：必须 concat 而不是赋值 —— 赋值会把 seedPreset 刚挂上的那 20 句冲掉，
         进站就只剩自己以前点的几颗，页面冷冷清清。 */
      mine = mine.concat(arr.slice(-MAX_MY).filter(function (s) {
        return s && typeof s.text === "string" && s.text;
      }).map(function (s) {
        return {
          nx: Math.min(0.98, Math.max(0.02, Number(s.nx) || 0.5)),
          ny: Math.min(0.92, Math.max(0.05, Number(s.ny) || 0.4)),
          ph: Math.random() * 6.2832,
          text: String(s.text).slice(0, 30),
          ts: Number(s.ts) || Date.now()
        };
      }));
      if (mine.length) {
        tip.textContent = "天上已经有 " + mine.length + " 句了。再写一句？";
        tip.classList.add("hot");
      }
    } catch (e) { /* 存档坏了就当没有，不让页面挂掉 */ }
  }

  /* ---------- 画一颗已经停稳的星 ---------- */
  function drawStar(s, t, isChosen) {
    var x = s.nx * W, y = s.ny * H;
    var tw = 0.76 + 0.24 * Math.sin(t * 1.8 + s.ph);      /* 亮度呼吸，不做高频抖 */

    ctx.globalAlpha = (isChosen ? 1 : 0.8) * tw;
    ctx.drawImage(glow, x - 11, y - 11, 22, 22);

    ctx.globalAlpha = 1;
    ctx.fillStyle = isChosen ? "#ffffff" : "#fffdf2";
    ctx.beginPath();
    ctx.arc(x, y, isChosen ? 1.9 : 1.5, 0, 6.2832);
    ctx.fill();

    /* 四向短芒：很短，不会糊成一片 */
    ctx.globalAlpha = (isChosen ? 0.6 : 0.4) * tw;
    ctx.strokeStyle = "rgba(255,226,168,1)";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(x - 5.5, y); ctx.lineTo(x - 2.2, y);
    ctx.moveTo(x + 2.2, y); ctx.lineTo(x + 5.5, y);
    ctx.moveTo(x, y - 5.5); ctx.lineTo(x, y - 2.2);
    ctx.moveTo(x, y + 2.2); ctx.lineTo(x, y + 5.5);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  /* ---------- 主绘制 ---------- */
  function draw(now) {
    var t = now * 0.001;
    ctx.clearRect(0, 0, W, H);

    /* 背景碎星 */
    ctx.fillStyle = "#eaf0ff";
    for (var i = 0; i < bg.length; i++) {
      var s = bg[i];
      ctx.globalAlpha = 0.16 + 0.2 * (0.5 + 0.5 * Math.sin(t * s.sp + s.ph));
      ctx.beginPath();
      ctx.arc(s.nx * W, s.ny * H, s.r, 0, 6.2832);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    /* 自己的星 */
    for (var j = 0; j < mine.length; j++) drawStar(mine[j], t, j === chosen);

    /* 正在升空的那一颗 */
    if (rising) {
      var p = (now - rising.t0) / RISE_MS;
      if (p >= 1) {
        finishRise();
      } else {
        var e = 1 - Math.pow(1 - p, 2.2);   /* 先快后慢，像被"送"上去 */
        rising.y = rising.y0 + (rising.ty - rising.y0) * e;

        for (var k = 1; k <= 4; k++) {
          var ty = rising.y + k * 9;
          ctx.globalAlpha = 0.34 * (1 - k / 4.8);
          ctx.drawImage(glow, rising.x - 5, ty - 5, 10, 10);
        }
        ctx.globalAlpha = 0.95;
        ctx.drawImage(glow, rising.x - 10, rising.y - 10, 20, 20);
        ctx.globalAlpha = 1;
        ctx.fillStyle = "#fffef8";
        ctx.beginPath();
        ctx.arc(rising.x, rising.y, 2, 0, 6.2832);
        ctx.fill();
      }
    }
  }

  /* ---------- 升空结束，正式挂到天上 ---------- */
  function finishRise() {
    var r = rising;
    rising = null;
    if (!r) return;
    mine.push({
      nx: r.x / W,
      ny: r.ty / H,
      ph: Math.random() * 6.2832,
      text: r.text,
      ts: r.ts
    });
    /* v34：上限只算自己点的，preset 那 20 句不算名额 */
    if (myCount() > MAX_MY) {
      for (var q = 0; q < mine.length; q++) {
        if (!mine[q].preset) { mine.splice(q, 1); break; }
      }
    }
    save();
    btn.disabled = false;
    chosen = -1;
    if (readBox) readBox.hidden = true;
    tip.textContent = "它已经亮了。再写一句？";
    tip.classList.add("hot");
  }

  /* ---------- 时间显示 ---------- */
  function fmt(ts) {
    var d = new Date(ts);
    var p2 = function (n) { return n < 10 ? "0" + n : "" + n; };
    return p2(d.getMonth() + 1) + "·" + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes());
  }

  /* ---------- 点名一颗星，把那句读回来 ---------- */
  function showRead(i) {
    var s = mine[i];
    if (!s) return;
    chosen = i;
    readText.textContent = s.text;
    readMeta.textContent = fmt(s.ts);
    readBox.hidden = false;
    try {
      readBox.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } catch (e) { /* 老内核忽略 */ }
  }

  /* ---------- 主循环：限到约 30fps ---------- */
  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (now - lastT < 33) return;
    lastT = now;
    draw(now);
  }

  /* ---------- 对外只暴露这两个钩子 ---------- */
  window.starEnter = function () {
    /* 进第三页先把 toast 收掉：身份门那边刚弹的「那随便逛。」会正好压在输入框上 */
    var tEl = document.getElementById("toast");
    if (tEl) tEl.classList.remove("show");

    if (!seeded) {
      size();
      makeGlow();
      seedBg();
      seedPreset();
      load();
      seeded = true;
    } else {
      size();
      seedBg();
    }
    if (!raf) {
      lastT = 0;
      raf = requestAnimationFrame(loop);
    }
  };

  window.starLeave = function () {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    chosen = -1;
    if (readBox) readBox.hidden = true;
  };

  /* ---------- 写一句 → 点亮 ---------- */
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var txt = (input.value || "").trim();
    if (!txt) {
      input.focus();
      return;
    }
    if (rising) return;                       /* 上一颗还在升，别叠 */
    /* 兜底：万一 setPage(3) 的钩子没跑到（切换太快、某些浏览器顺序怪），
       这里先自己初始化一次，否则 W/H 还是初始的 1，星会被算到屏幕外。 */
    if (!seeded) window.starEnter();
    if (myCount() >= MAX_MY) {
      tip.textContent = "天上已经很满了，先看看别人留的。";
      return;
    }
    var xr = xRange(), yr = yRange();
    rising = {
      x: between(xr[0], xr[1]) * W,
      y0: H + 10,
      y: H + 10,
      /* 停在天上：竖屏落在 0.07~0.39；横屏落在左半区 0.10~0.78 */
      ty: (isLand() ? between(0.10, 0.78) : between(0.07, 0.39)) * H,
      text: txt.slice(0, 30),
      ts: Date.now(),
      t0: performance.now()
    };
    input.value = "";
    btn.disabled = true;
    chosen = -1;
    if (readBox) readBox.hidden = true;
    if (navigator.vibrate) {
      try { navigator.vibrate(10); } catch (err) { /* 无振动马达 */ }
    }
  });

  /* ---------- 点画布范围的星 → 读句；点空白 → 收起卡片 ---------- */
  elThird.addEventListener("click", function (e) {
    var tgt = e.target;
    if (tgt === input || tgt === btn || (form && form.contains(tgt))) return;
    if (readBox && readBox.contains(tgt)) return;

    var r = cv.getBoundingClientRect();
    var x = (e.clientX || 0) - r.left;
    var y = (e.clientY || 0) - r.top;

    var best = -1, bd = 26;                   /* 26px 内算点中，手指友好 */
    for (var i = 0; i < mine.length; i++) {
      var dx = mine[i].nx * W - x;
      var dy = mine[i].ny * H - y;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0) {
      showRead(best);
    } else {
      chosen = -1;
      if (readBox) readBox.hidden = true;
    }
  });

  /* ---------- 输入框获得焦点：手机上别被键盘挡住 ---------- */
  input.addEventListener("focus", function () {
    setTimeout(function () {
      try { input.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch (e) {}
    }, 320);
  });

  /* ---------- 窗口变化：只重算像素，不动星星分布 ---------- */
  var rt = 0;
  window.addEventListener("resize", function () {
    clearTimeout(rt);
    rt = setTimeout(function () {
      if (!seeded) return;
      size();
      seedBg();
    }, 180);
  });

  /* ---------- 切到后台就停，回来继续 ---------- */
  document.addEventListener("visibilitychange", function () {
    if (!seeded) return;
    if (document.hidden) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
    } else if (document.body.classList.contains("p3") && !raf) {
      lastT = 0;
      raf = requestAnimationFrame(loop);
    }
  });
})();
