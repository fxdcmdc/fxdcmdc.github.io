/* ============================================================
   egg.js —— 彩蛋开场：口令通过之后放的那四段
   谁能改：豆包（主体；D-11-c 青蛙页上滑接入 / #eggSwipe 显隐由 DeepSeek 追加，2027-01-01）
   依赖：core.js（$ / body / toast / setPage）、fx_powder.js（window.POWDER，没有就用本文件的兜底粉）
   业主的口述（v18，2026-12-31 深夜，照抄别改味）：
     ① 确认按钮「喷涌」出大量闪粉，撞到屏幕边框后像物理引擎那样落下，积满这半边屏幕
     ② 天边飞来一颗星星，把这些闪粉撞开、洒满屏幕
     ③ 大光圈散焦把镜头盖住
     ④ 切页 → 给好友的彩蛋第一页
   （v17 早期版本是「向四周射 + 垂直砸下」，业主否掉了，别退回去）
   ------------------------------------------------------------
   分工：
     - 粉怎么画 = js\fx_powder.js（DeepSeek），这里只按时间点调 spray / settle / impact
     - 长什么样 = css\egg.css（千问精修），这里只负责在正确的时间加对 class
     - 唯一起 rAF 的地方就是这里，POWDER 自己不许起循环
   ============================================================ */

/* 时间轴（毫秒，从 openEgg 那一刻算）—— 三方都按这张表配合，改节奏只改这里
   v18（2026-12-31 深夜，业主新要求）：粉要「喷涌」出来、撞到屏幕边框反弹再落下堆满半屏，
   然后一颗星从「天边」横着冲进来把粉撞开、洒满屏幕，最后大光圈散焦盖住镜头转场。 */
const EGG_TL = {
  sprayTo: 1300,     /* 0~1300  主喷：8 波 fountain（每 162ms 一波）——「涌」要持续到星星出场 */
  tailFrom: 1300,    /* 1300~2050 细流：保持「还在往外涌」，别让天上提前空掉 */
  tailTo: 2050,
  settleFrom: 700,   /* 700 开始往下沉 */
  settleTo: 2200,    /* 2200 堆到屏高 0.5（业主说「积满这半边屏幕」） */
  starIn: 1700,      /* 星从左上屏外起飞，飞行 900ms（css 里的 eggStarFall） */
  starHit: 2600,     /* 撞进粉堆：impact + 抖 + 白闪 */
  /* ---- v19：业主说「粉被砸得四处乱飞那段结束太快」，所以砸完要让它乱飞够 1.8 秒 ---- */
  bokehOn: 3300,     /* 散焦开始放大（乱飞后半段才铺，别一砸完就盖住） */
  bokehFull: 4100,   /* 铺满：3300 + 600 动画 + 200 最大 delay（css 里按这个写死的） */
  /* ---- v19.2：业主说「转场跟没有一样」，所以加一段真动作：光斑往脸上扑 → 页从光里推出来 ---- */
  zoom: 4300,        /* 散焦光斑整体放大 2.3 倍 + 提亮，640ms → 4940 扑满（css 里 .egg-open.zoom） */
  fadeOut: 4650,     /* 薄白光（峰值 .34 / 450ms），页同时开始进场 */
  pageIn: 4820,      /* 彩蛋页 .on：scale 1.10→1 + opacity 0→1，520ms → 5340 定住。
                        故意压在 4940 之前 120ms：页起步那一瞬正好是光斑最大的一瞬，
                        观众看到的是「光斑糊满脸 → 从光里推出一页」，不是「先换页再看光」。*/
  end: 5500          /* 收尾、清空 */
};

let eggRaf = 0;
let eggStart = 0;
let eggRunning = false;
let eggOrigin = { x: 0, y: 0 };
let eggStarDone = false;
let eggBokehDone = false;
let eggZoomDone = false;
let eggHitCss = 0;

/* ---------- D-11-c：青蛙页上滑进第二页（DeepSeek 追加，2027-01-01） ----------
   #eggSwipe 的显隐由这里管；上滑判定照抄 core.js 的 46px / 纵向 / 手指向上那一套，
   不另发明阈值。事件挂在 #eggPage 上并在 touchend 停下冒泡，这样 core.js 的
   全局翻页不会在青蛙页下面跟着动。 */
const EGG_SWIPE_MIN = 46;
let eggSwipeTimer = 0;
let eggSwipeTouchY = 0;
let eggSwipeTouchX = 0;
let eggSwipeTracking = false;
let egg2BridgeBound = false;

function eggPageIsOn(){
  const pg = $("eggPage");
  return !!(pg && pg.classList.contains("on") && pg.getAttribute("aria-hidden") !== "true");
}
function egg2IsOpen(){
  return !!(window.EGG2 && typeof window.EGG2.isOpen === "function" && window.EGG2.isOpen());
}
function setEggSwipeHint(on){
  const sw = $("eggSwipe");
  if (!sw) return;
  sw.classList.toggle("on", !!on);
  sw.setAttribute("aria-hidden", on ? "false" : "true");
}
function hideEggSwipeHint(){
  if (eggSwipeTimer){
    clearTimeout(eggSwipeTimer);
    eggSwipeTimer = 0;
  }
  setEggSwipeHint(false);
}
function armEggSwipeHint(delay){
  if (eggSwipeTimer){
    clearTimeout(eggSwipeTimer);
    eggSwipeTimer = 0;
  }
  eggSwipeTimer = setTimeout(() => {
    eggSwipeTimer = 0;
    if (eggPageIsOn() && !egg2IsOpen()) setEggSwipeHint(true);
  }, Math.max(0, delay || 0));
}
function canOpenEgg2(){
  return !!(eggPageIsOn() && !egg2IsOpen() && window.EGG2 && typeof window.EGG2.open === "function");
}
function openEgg2(){
  if (!canOpenEgg2()) return false;
  hideEggSwipeHint();
  try { window.EGG2.open(); } catch (e) { return false; }
  return true;
}
function onEgg2State(){
  if (egg2IsOpen()){
    hideEggSwipeHint();
    return;
  }
  if (eggPageIsOn()) armEggSwipeHint(260);
  else hideEggSwipeHint();
}
function bindEgg2Bridge(){
  if (egg2BridgeBound || !window.EGG2) return;
  egg2BridgeBound = true;
  const prev = window.EGG2.onState;
  window.EGG2.onState = function (state){
    if (typeof prev === "function"){
      try { prev.call(window.EGG2, state); } catch (e) {}
    }
    onEgg2State();
  };
  if (eggPageIsOn() && !egg2IsOpen()) armEggSwipeHint(0);
}

/* ---------- 兜底粉：fx_powder.js 还没到位时先顶上，保证今天能看 ----------
   DeepSeek 的 POWDER 一加载就接管（它是先加载的，window.POWDER 存在就不用兜底）。
   这一版只做「能看」：飞得远、落下来堆成起伏的一层，闪烁靠相位抖。
   沙丘轮廓、砸散的层次感全交给他那边做。 */
function makeFallbackPowder(cv){
  const ctx = cv.getContext("2d");
  let W = 1, H = 1, dpr = 1;
  const ps = [];
  const MAX = 1400;
  let settleT = 0;

  /* 地面高度：t=0 时在屏底，t=1 时抬到 0.5H（也就是下半一半全是粉）。
     再用两个 sin 叠一点起伏，不然堆出来是一条死直线。 */
  function groundAt(x, t){
    const top = H - H * 0.5 * t;
    const n = 0.5 + 0.5 * Math.sin(x * 0.013 + 1.7) * Math.cos(x * 0.0051 + .4);
    return top + (H - top) * 0.32 * n;
  }

  function resize(w, h, ratio){
    W = w; H = h; dpr = Math.min(2, ratio || 1);
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    cv.style.width = W + "px";
    cv.style.height = H + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function spawn(n, x, y){
    /* 面板在左边，「进入」按钮也在左边；光靠四散的初速，粉飞不到屏幕中间，
       更别说「充满一半」。所以给每一粒一个朝画面中心的整体漂移。 */
    const cx = W * 0.5, cy = H * 0.56;
    for (let i = 0; i < n && ps.length < MAX; i++){
      const a = rand(0, Math.PI * 2);
      /* 初速要够大才铺得到半屏：最慢 200、最快 560，配合下面很小的重力 */
      const sp = rand(200, 560);
      ps.push({
        x, y,
        vx: Math.cos(a) * sp + (cx - x) * 0.85,
        vy: Math.sin(a) * sp - rand(40, 160) + (cy - y) * 0.16,
        r: Math.random() < 0.1 ? rand(2.4, 3.8) : (Math.random() < 0.45 ? rand(1.6, 2.4) : rand(0.9, 1.5)),
        ph: rand(0, Math.PI * 2),
        warm: Math.random(),
        land: false
      });
    }
  }

  return {
    mount(el){ cv = el; },
    resize,
    spray(o){
      spawn(o.count || 110, o.x, o.y);
    },
    settle(t){
      settleT = Math.min(1, Math.max(0, t));
    },
    impact(o){
      settleT = 0;                    /* 砸中之后沙丘没了，整片被掀起来 */
      const R = Math.max(W, H) * 0.9;
      for (const p of ps){
        const dx = p.x - o.x, dy = p.y - o.y;
        const d = Math.hypot(dx, dy) + 1;
        const f = (o.power || 1) * 1500 * (1 - Math.min(1, d / R));
        p.vx += (dx / d) * f * rand(0.7, 1.5);
        p.vy += (dy / d) * f * rand(0.7, 1.5) - rand(120, 420);
        p.land = false;
      }
    },
    tick(dt){
      /* 重力压到 300：太高的话粉 0.4 秒就砸地，铺不开半屏 */
      const g = 300;
      ctx.clearRect(0, 0, W, H);
      for (let i = ps.length - 1; i >= 0; i--){
        const p = ps[i];
        if (!p.land){
          p.vy += g * dt;
          p.vx *= 0.988;                 /* 空气阻力：越飘越好，别像撒豆子 */
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          const gy = groundAt(p.x, settleT);
          if (p.y >= gy && p.vy > 0){
            p.y = gy; p.vy = 0; p.vx = 0; p.land = true;
          }
          if (p.y > H + 60 || p.x < -80 || p.x > W + 80){ ps.splice(i, 1); continue; }
        }
        p.ph += dt * 9;
        const a = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(p.ph));
        const c = p.warm > 0.88 ? "234,242,255" : (p.warm > 0.82 ? "255,155,106" : "255,217,160");
        ctx.beginPath();
        ctx.fillStyle = "rgba(" + c + "," + a.toFixed(3) + ")";
        ctx.arc(p.x, p.y, p.r, 0, 6.2832);
        ctx.fill();
      }
    },
    clear(){ ps.length = 0; settleT = 0; ctx.clearRect(0, 0, W, H); }
  };
}

/* ---------- 彩蛋第一页的青蛙（v19）----------
   业主的话：「今年我发了 22 只青蛙…你回应了我 8 只青蛙，简直就是养蛙大户。」
   这里只负责把 22 个和 8 个 <svg><use> 摆进两个容器；青蛙长什么样是 index.html 里的
   <symbol id="frogIcon">，跳动节奏是 css\egg.css（千问）。
   每只给一个 --i 序号，CSS 用它错峰（nth-child 也行，但 --i 更灵活）。 */
function fillFrogs(){
  const mine = $("frogMine"), yours = $("frogYours");
  if (!mine || !yours || mine.childElementCount) return;   /* 已经填过就不重复填 */
  const NS = "http://www.w3.org/2000/svg";
  const XL = "http://www.w3.org/1999/xlink";
  function one(i){
    const s = document.createElementNS(NS, "svg");
    s.setAttribute("class", "frog");
    s.setAttribute("aria-hidden", "true");
    s.style.setProperty("--i", i);
    const u = document.createElementNS(NS, "use");
    u.setAttribute("href", "#frogIcon");
    /* 老 WebView（部分安卓微信）只认 xlink:href，两个都设一遍最稳 */
    u.setAttributeNS(XL, "xlink:href", "#frogIcon");
    s.appendChild(u);
    return s;
  }
  for (let i = 0; i < 22; i++) mine.appendChild(one(i));
  for (let i = 0; i < 8; i++) yours.appendChild(one(i));
}

/* ---------- 入口 ---------- */
function openEgg(origin){
  const openEl = $("eggOpen");
  const cv = $("eggPowder");
  if (!openEl || !cv) return;

  fillFrogs();

  /* 一进彩蛋第一页就偷偷下比心页的识别模型（见 js\egg3.js 的 preload 注释）。
     延迟 800ms 再起，先让喷粉那一段把带宽和主线程占了，别跟开场动画抢。
     预载失败不影响任何流程，所以整段裹 try。 */
  (function kickPreload(){
    var run = function () {
      try { if (window.EGG3 && window.EGG3.preload) window.EGG3.preload(); } catch (e) {}
    };
    setTimeout(run, 800);
  })();
  /* 原点：口令「进入」按钮的屏幕中心（core.js 传进来）；没传就按屏幕下半中间 */
  eggOrigin = origin && origin.x != null
    ? origin
    : { x: window.innerWidth * 0.5, y: window.innerHeight * 0.62 };

  document.body.classList.add("egging");
  openEl.classList.add("on");
  openEl.setAttribute("aria-hidden", "false");
  $("eggPage").classList.remove("on", "out");
  hideEggSwipeHint();
  eggSwipeTracking = false;
  if (window.EGG2 && typeof window.EGG2.isOpen === "function" && window.EGG2.isOpen()){
    try { window.EGG2.close(); } catch (e) {}
  }

  eggStarDone = false;
  eggBokehDone = false;
  eggZoomDone = false;
  eggHitCss = 0;
  $("eggStar").classList.remove("on", "gone");
  $("eggBokeh").classList.remove("on");
  $("eggWhite").classList.remove("flash");

  const P = window.POWDER || makeFallbackPowder(cv);
  P.mount(cv);
  P.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  if (P.clear) P.clear();
  window.__eggPowder = P;

  eggStart = performance.now();
  eggRunning = true;
  const MAIN_WAVES = 8;
  const MAIN_GAP = EGG_TL.sprayTo / MAIN_WAVES;   /* 112ms 一波 */
  const TAIL_GAP = 160;
  let wavesFired = 0;
  let tailFired = 0;
  let last = eggStart;

  /* ---- 引擎能力探测 ----
     v18 要的是「喷涌 + 边框碰撞」，需要 DeepSeek 新版 fx_powder（info().modes 里会有 fountain）。
     如果他这版还没到，就退回 v17 的参数（均匀四散），宁可先维持旧观感，也不要因为参数被旧引擎
     截断（旧引擎 speed 封顶 340、基准角固定朝上）反而更难看。 */
  let fountainOK = false;
  try {
    const meta = (typeof P.info === "function") ? P.info() : null;
    fountainOK = !!(meta && meta.modes && meta.modes.indexOf && meta.modes.indexOf("fountain") >= 0);
  } catch (e){ fountainOK = false; }

  cancelAnimationFrame(eggRaf);
  function frame(now){
    if (!eggRunning) return;
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 0.05) dt = 0.05;           /* 掉帧时别让物理炸开 */
    const t = now - eggStart;

    /* ① 主喷：v18 改成「喷涌」——朝斜上方一束打出去，靠边框反弹才会散开，
          所以这里 spread 只有 ±26°，不是 2π 乱撒。每波角度抖 ±5°，看着像压力不稳。 */
    if (wavesFired < MAIN_WAVES && t >= wavesFired * MAIN_GAP){
      /* 这里不能用 igW/igH —— 那是第二页画布的尺寸，首屏时还没算过 */
      const wide = window.innerWidth > window.innerHeight * 1.15;
      if (fountainOK){
        /* v18c 方向：源头在左下（按钮位置），所以必须**先朝右上**打出去，
           喷流横扫到顶边和右壁、反弹落下来，才会把整片下半屏铺满。
           上一版从「朝左上」开始扫，结果粉全糊在左上角、右半屏一直是空的。
           现在主方向 -60°（右上），只用 sw 做 ±10° 的小幅摆动，别让它扫回左边。 */
        const sw = (wavesFired - (MAIN_WAVES - 1) / 2) / ((MAIN_WAVES - 1) / 2);   /* -1 → +1 */
        P.spray({
          x: eggOrigin.x, y: eggOrigin.y,
          count: wide ? 96 : 84,
          speed: 880,
          spread: 0.55,
          dir: -Math.PI / 3 + sw * 0.18,
          tilt: (Math.random() - 0.5) * 0.10,
          hue: 40,
          mode: "fountain"
        });
      } else {
        /* 旧引擎：spread 必须给整圈，speed 超过 340 会被截断。
           粒数按 v17 的比例给（6 波 x200≈1200，这里 8 波 x152≈1216，总量一样），免得降级后反而更稀 */
        P.spray({ x: eggOrigin.x, y: eggOrigin.y, count: wide ? 152 : 130, speed: 340, spread: Math.PI * 2, hue: 40 });
      }
      wavesFired++;
    }

    /* ①b 细流：主喷停了之后还得继续涌一会儿，不然「喷涌」只有开头一下 */
    if (t >= EGG_TL.tailFrom && t <= EGG_TL.tailTo
        && tailFired < 7 && t >= EGG_TL.tailFrom + tailFired * TAIL_GAP){
      if (fountainOK){
        /* 细流也朝右上（-60° 附近小抖），补右侧的落粉，别再甩回左边 */
        P.spray({
          x: eggOrigin.x, y: eggOrigin.y,
          count: 16, speed: 620, spread: 0.34,
          dir: -Math.PI / 3 + (Math.random() - 0.5) * 0.55,
          hue: 40, mode: "fountain"
        });
      } else {
        P.spray({ x: eggOrigin.x, y: eggOrigin.y, count: 26, speed: 300, spread: Math.PI * 2, hue: 40 });
      }
      tailFired++;
    }

    /* ② 流沙堆积：0→1 */
    if (t >= EGG_TL.settleFrom && t <= EGG_TL.settleTo + 200){
      const k = Math.min(1, Math.max(0, (t - EGG_TL.settleFrom) / (EGG_TL.settleTo - EGG_TL.settleFrom)));
      P.settle(k);
    }

    /* ③ 星星出现 */
    if (!eggStarDone && t >= EGG_TL.starIn){
      eggStarDone = true;
      $("eggStar").classList.add("on");
    }

    /* ④ 砸中：冲击 + 抖 + 白闪 */
    if (eggHitCss === 0 && t >= EGG_TL.starHit){
      eggHitCss = 1;
      P.impact({
        x: window.innerWidth * 0.5,
        y: window.innerHeight * 0.62,
        power: 1.15
      });
      document.body.classList.add("egg-hit");
      $("eggWhite").classList.add("flash");
      if (navigator.vibrate){ try { navigator.vibrate([0, 30, 40, 18]); } catch (e) {} }
      setTimeout(() => document.body.classList.remove("egg-hit"), 90);
      /* 星在落点停一下再淡出：立刻撤掉的话「砸」这个动作就没有画面了 */
      setTimeout(() => $("eggStar").classList.add("gone"), 260);
    }

    /* ⑤ 散焦铺满 */
    if (!eggBokehDone && t >= EGG_TL.bokehOn){
      eggBokehDone = true;
      $("eggBokeh").classList.add("on");
    }

    /* ⑤.5 光斑往脸上扑（v19.2 新增）：整层散焦放大 + 提亮，
       让观众先感到「镜头被推近」，随后彩蛋页从这片光里推出来。
       放大/提亮的时长与缓动全在 css\egg.css 的 .egg-open.zoom 那一段。 */
    if (!eggZoomDone && t >= EGG_TL.zoom){
      eggZoomDone = true;
      openEl.classList.add("zoom");
    }

    /* ⑥ 过曝 → 切彩蛋页 */
    if (t >= EGG_TL.fadeOut && !openEl.classList.contains("out")){
      openEl.classList.add("out");
    }
    if (t >= EGG_TL.pageIn && !document.body.classList.contains("egg-on")){
      document.body.classList.add("egg-on");
      $("eggPage").classList.add("on");
      $("eggPage").setAttribute("aria-hidden", "false");
      armEggSwipeHint(620);              /* 等 .egg-wrap 上浮完，再点亮相提示 */
    }
    if (t >= EGG_TL.end){
      eggRunning = false;
      openEl.classList.remove("on", "out", "zoom");
      openEl.setAttribute("aria-hidden", "true");
      $("eggStar").classList.remove("on", "gone");
      $("eggBokeh").classList.remove("on");
      $("eggWhite").classList.remove("flash");
      if (P.clear) P.clear();
      eggZoomDone = false;   /* 下一轮（replay）还能再触发一次 */
      eggRaf = 0;
      return;
    }

    P.tick(dt);
    eggRaf = requestAnimationFrame(frame);
  }
  eggRaf = requestAnimationFrame(frame);
}

/* 退出彩蛋页，回主线首屏（业主还要能当普通访客逛） */
function closeEgg(){
  eggRunning = false;
  cancelAnimationFrame(eggRaf);
  const openEl = $("eggOpen");
  if (openEl){ openEl.classList.remove("on", "out"); openEl.setAttribute("aria-hidden", "true"); }
  const pg = $("eggPage");
  if (pg){ pg.classList.remove("on"); pg.setAttribute("aria-hidden", "true"); }
  document.body.classList.remove("egging", "egg-on", "egg-hit");
  $("eggStar").classList.remove("on");
  $("eggBokeh").classList.remove("on");
  $("eggWhite").classList.remove("flash");
  if (window.__eggPowder && window.__eggPowder.clear) window.__eggPowder.clear();
  hideEggSwipeHint();
  eggSwipeTracking = false;
  if (window.EGG2 && typeof window.EGG2.isOpen === "function" && window.EGG2.isOpen()){
    try { window.EGG2.close(); } catch (e) {}
  }
  try { setPage(1); } catch (e) {}
}

/* 尺寸变了：粉画布重排（彩蛋播到一半转屏也不至于糊） */
window.addEventListener("resize", () => {
  const P = window.__eggPowder;
  if (!P || !P.resize) return;
  P.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
});

(function bindEgg(){
  const btn = $("eggExit");
  if (btn) btn.addEventListener("click", closeEgg);
})();

/* 青蛙页的上滑/点击/wheel 进第二页；EGG2.close() 之后自动把提示和入口恢复。
   egg.js 在 egg2.js 之前加载，所以 onState 的接管等 DOMContentLoaded 再做。 */
(function bindEggSwipe(){
  const pg = $("eggPage");
  const sw = $("eggSwipe");

  if (pg){
    pg.addEventListener("touchstart", (e) => {
      if (!eggPageIsOn() || egg2IsOpen()){
        eggSwipeTracking = false;
        return;
      }
      if (e.touches.length !== 1){
        eggSwipeTracking = false;
        return;
      }
      eggSwipeTracking = true;
      eggSwipeTouchY = e.touches[0].clientY;
      eggSwipeTouchX = e.touches[0].clientX;
    }, { passive: true });

    pg.addEventListener("touchend", (e) => {
      if (!eggPageIsOn()) return;
      /* 青蛙页盖着的时候，主站全局翻页不要跟着动 */
      e.stopPropagation();
      if (!eggSwipeTracking) return;
      eggSwipeTracking = false;
      if (egg2IsOpen()) return;
      const t = e.changedTouches && e.changedTouches[0];
      if (!t) return;
      const dy = t.clientY - eggSwipeTouchY;
      const dx = t.clientX - eggSwipeTouchX;
      /* 与 core.js 同门槛：|dy|≥46、纵向为主、手指向上 */
      if (Math.abs(dy) < EGG_SWIPE_MIN || Math.abs(dx) > Math.abs(dy) || dy >= 0) return;
      openEgg2();
    }, { passive: true });

    pg.addEventListener("wheel", (e) => {
      if (!eggPageIsOn()) return;
      e.stopPropagation();
      if (egg2IsOpen() || Math.abs(e.deltaY) < 8) return;
      if (e.deltaY > 0) openEgg2();
    }, { passive: true });
  }

  if (sw){
    sw.addEventListener("click", (e) => {
      if (!eggPageIsOn() || egg2IsOpen()) return;
      e.stopPropagation();
      openEgg2();
    });
  }

  const init = () => bindEgg2Bridge();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else setTimeout(init, 0);
})();
