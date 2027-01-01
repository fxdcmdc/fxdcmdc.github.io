/* ============================================================
   core.js —— 状态、身份门、三页切换、翻页手势、后门面板
   谁能改：豆包（翻页与状态是全局，别人碰不得）
   依赖：无。必须最先加载，后面两个文件都读这里的变量
   ============================================================ */

/* ============================================================
   新年留言板 · 代码地图（改之前先看这里）
   ------------------------------------------------------------
   页面 = 三屏，全部 position:fixed，一次翻一屏，没有滚动条。
     page 1  #stage(烟花) + #copy(大字) + #swipe(上滑提示) + 左上齿轮
     page 2  #below  整页从下面推上来      ← 仙女棒点烟花
     page 3  #third  再推一层              ← 内容待定
   切换唯一入口：setPage(1|2|3)，body 加 .p2/.p3 class 控制位移。
   ------------------------------------------------------------
   一、身份门（打开就弹，每次刷新重问）
     IDENTITIES      四套文案：family / friend / guest / real（文案都在这改）
     judgeWho()      输入 → 路人(guest) 或 真名(real)
     applyIdentity() 换身份 = 换一整套文案
     openGate() / closeGate()
   二、首屏烟花（双画布，别合并成一层）
     #still  定格星芒，只画不擦
     #fw     实时升空 + 爆炸；每帧用 destination-out 擦，才能露出下层
     launch() / explode() / step() / drawStill()
   三、第二页 点烟花
     SVG 一束三根筒 #fwUnit；#fuseTipDot = 引线头；#mouthDot = 筒口
     #ig 透明 canvas：漂浮微尘 / 棒端火星 / 爆炸粒子 / 爆心白闪
     measureAnchors()  实测上面两个 SVG 点坐标（千万别写死公式）
     placeWand()       摆仙女棒 + 命中判定（距引线 72px）→ lightIt()
     lightIt()         1150ms 后 boomAt 到期 → igLoop 里爆炸 → 再 2400ms → setPage(3)
   四、后门与管理
     左上齿轮 → #panel；口令本应走 Supabase RPC admin_check（还没接库）
     CONFIG.url / CONFIG.anonKey 填上就自动联网；留空则纯本地演示
   ------------------------------------------------------------
   纪律：不新增全局滚动；不用 base64 图片；不引外链 CDN；
        单文件不超 200KB；每次改完同步更新 AI交接文本.txt。
   ============================================================ */

/* ============================================================
   身份 → 一套内容。文案、图片都在这里改。
   bg 填图片地址（相对路径或网址），留空就用纯烟花。
   ============================================================ */
const IDENTITIES = {
  family: {
    name: "家人",
    desc: "屋里的人",
    hero: "回来了就好",
    sub: "二〇二七 · 家里",
    belowTitle: "家里的这一句",
    belowDesc: "写一句挂在天上，谁回来都能看见。",
    bg: ""
  },
  friend: {
    name: "朋友",
    desc: "一起玩的人",
    hero: "新年快乐",
    sub: "二〇二七 · 聚一下",
    belowTitle: "留一句给今年",
    belowDesc: "写下来，明年这时候它还在天上。",
    bg: ""
  },
  guest: {
    name: "路过的人",
    desc: "不认识也没关系",
    hero: "新年好",
    sub: "二〇二七",
    belowTitle: "这一夜，留一句给自己",
    belowDesc: "写一句话，它会变成天上的一颗星。",
    bg: ""
  },
  /* 填了真实姓名之后那一版：内容还没定，先占位 */
  real: {
    name: "填了真名的人",
    hero: "你来了",
    sub: "二〇二七 · 专门留的",
    belowTitle: "这句只留给你",
    belowDesc: "写下来，它亮在别人看不见的地方。",
    bg: ""
  }
};

/* 只有两条路：路人 → 普通版；填了真名 → real 那一套（内容待定） */

/* ============================================================
   配置：接上 Supabase 之后填这里
   ============================================================ */
const CONFIG = { url: "", anonKey: "" };
const online = !!CONFIG.url;

const $ = (id) => document.getElementById(id);
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];

const stage = $("stage");
const copy = $("copy");
const swipe = $("swipe");

/* 只有用户真的点过、划过之后才允许震动（浏览器要求） */
let gestureSeen = false;
["pointerdown", "touchstart", "keydown"].forEach((t) => {
  window.addEventListener(t, () => { gestureSeen = true; }, { once: true, passive: true });
});

/* ============ 身份 ============ */
const WHO_KEY = "ny-who";
let currentWho = "guest";

function heroRender(text){
  const h1 = $("heroLine");
  h1.textContent = "";
  Array.from(text).forEach((ch, i) => {
    const s = document.createElement("span");
    s.textContent = ch;
    s.style.animationDelay = (i * 0.07).toFixed(2) + "s";
    h1.appendChild(s);
  });
}

function applyIdentity(key, name, egg){
  const conf = IDENTITIES[key] || IDENTITIES.guest;
  currentWho = IDENTITIES[key] ? key : "guest";
  const whoName = (name || "").trim();

  heroRender(conf.hero);
  $("heroSub").textContent = conf.sub;
  $("belowTitle").textContent = conf.belowTitle;
  $("belowDesc").textContent = conf.belowDesc;

  const eggEl = $("eggLine");
  if (whoName && egg){
    eggEl.textContent = "是你啊，" + whoName;
    eggEl.hidden = false;
  } else {
    eggEl.textContent = "";
    eggEl.hidden = true;
  }

  const bg = $("bgImg");
  if (conf.bg){
    bg.style.backgroundImage = 'url("' + conf.bg + '")';
    bg.classList.add("on");
  } else {
    bg.style.backgroundImage = "";
    bg.classList.remove("on");
  }

  /* v17：面板里「当前：xxx / 换一个」那行已随身份门一起删掉，这里不再写 whoLabel */
  document.documentElement.setAttribute("data-who", currentWho);
  applyIdentity._name = whoName;
  applyIdentity._egg = !!egg;
}

/* ============================================================
   v17：身份门整个删除
   ------------------------------------------------------------
   业主决定「不再问你是谁，所有人统一从首屏进」，所以：
     - judgeWho() / GUEST_WORDS / openGate / closeGate / #gateForm 提交 —— 全删
     - 进页直接 applyIdentity("guest")（在 js\wand.js 末尾调）
     - 原来「填真名解锁彩蛋」那条路也没有了，彩蛋改由左上齿轮输口令进（见下面的 openEgg）
   ============================================================ */

/* ============ 三页切换（整页推，不滚动长页） ============ */
let vh = window.innerHeight;
let fwPaused = false;
let page = 1;
let lockUntil = 0;

function setPage(n){
  if (n === page) return;
  const prev = page;
  page = n;
  lockUntil = Date.now() + 840;

  document.body.classList.toggle("p2", n >= 2);
  document.body.classList.toggle("p3", n >= 3);

  const v = n >= 2 ? "1" : "0";
  stage.style.setProperty("--open", v);
  copy.style.setProperty("--p", v);
  swipe.style.setProperty("--p", v);

  if (n >= 2 && prev === 1){
    fireFlash();
    if (!fwPaused){ fwPaused = true; stopFireworks(); }
  }
  if (n === 1 && fwPaused){
    fwPaused = false;
    startFireworks();
  }
  if (n === 2) resetIgnite();
  /* 第三页星空点灯挂在 js\starfield.js 里，用 window.starEnter / window.starLeave
     两个钩子接进来。这样 core.js 不需要知道星空内部怎么实现，
     starfield.js 也可以单独删掉不影响前两页。 */
  if (n === 3) {
    stopIgLoop();
    if (typeof starEnter === "function") starEnter();
  } else if (typeof starLeave === "function") {
    starLeave();
  }
  if (n === 1){
    stopIgLoop();
    if (typeof igCtx !== "undefined") igCtx.clearRect(0, 0, igW, igH);
    litState = 0;
    fwEl.classList.remove("lit", "spent");
    clearTimeout(page3Timer);
  }
}
function goPage2(){ setPage(2); }
function goPage1(){ setPage(1); }

function fireFlash(){
  const el = $("flash");
  el.classList.remove("go");
  void el.offsetWidth;
  el.classList.add("go");
  if (gestureSeen && navigator.vibrate){
    try { navigator.vibrate(14); } catch (e) {}
  }
}

/* 视口高度与安全区：dvh 让整页跟地址栏收放；不支持时用 innerHeight 兜底；
   同时把 visualViewport 的实际可见高度交给身份门，软键盘弹出时卡片不落在键盘后面。 */
const rootEl = document.documentElement;
const HAS_DVH = !!(window.CSS && window.CSS.supports && window.CSS.supports("height", "100dvh"));

function syncViewportVars(){
  const vv = window.visualViewport;
  if (!HAS_DVH) rootEl.style.setProperty("--app-h", window.innerHeight + "px");
  if (vv){
    rootEl.style.setProperty("--vvh", vv.height.toFixed(2) + "px");
    rootEl.style.setProperty("--vvt", Math.max(0, vv.offsetTop).toFixed(2) + "px");
  } else {
    rootEl.style.setProperty("--vvh", window.innerHeight + "px");
    rootEl.style.setProperty("--vvt", "0px");
  }
}

let vpRaf = 0;
/* 尺寸变化统一在这里处理：重算画布、第二页锚点；仙女棒按相同比例跟着走，不会和引线错位 */
function applyViewportChange(){
  vpRaf = 0;
  syncViewportVars();
  vh = window.innerHeight;
  resizeCanvas();
  if (page >= 2){
    const prevW = igW, prevH = igH;
    sizeIg();
    if (page === 2 && !dragging && prevW > 0 && prevH > 0){
      /* 转屏后不按旧坐标比例硬搬：竖屏「左下」和横屏「贴引线」是两套落点，
         直接按新方向重新摆一次更准（已点着就不再动它） */
      if (litState === 0) placeWandStart();
      else placeWand(wandTip.x / prevW * igW, wandTip.y / prevH * igH);
    }
    measureAnchors();
  }
}
function onResize(){
  if (vpRaf) return;
  vpRaf = requestAnimationFrame(applyViewportChange);
}
window.addEventListener("resize", onResize);
window.addEventListener("orientationchange", onResize);
if (window.visualViewport){
  const onVisualViewport = () => {
    syncViewportVars();
    if (window.innerHeight !== vh) onResize();
    if (page === 2) measureAnchors();
  };
  window.visualViewport.addEventListener("resize", onVisualViewport);
  window.visualViewport.addEventListener("scroll", onVisualViewport);
}

/* #gate 是早期"你是谁"身份门的遮罩，业主 2026-12 已删掉这个门（所有人统一首屏进），
   index.html 里不再有 #gate 节点。这里保留"门开着就不翻页"的原意，但要防空指针，
   否则 wheel / touchend / keydown 三个监听都会抛 TypeError，主站整页翻不动。
   豆包 2027-01-01 修（DeepSeek 报的跨文件 bug）。 */
function gateOn(){
  const g = $("gate");
  return !!(g && g.classList.contains("on"));
}

/* 滚轮：一页一下；第三页只能靠点燃烟花进去 */
window.addEventListener("wheel", (e) => {
  if (gateOn()) return;
  if (Date.now() < lockUntil) return;
  const dy = e.deltaY;
  if (Math.abs(dy) < 8) return;
  if (page === 1 && dy > 0) setPage(2);
  else if (page === 2 && dy < 0 && litState === 0) setPage(1);
  else if (page === 3 && dy < 0) setPage(2);
}, { passive: true });

/* 手指滑动 */
let touchY = 0, touchX = 0, touching = false;
window.addEventListener("touchstart", (e) => {
  if (e.touches.length !== 1) return;
  touching = true;
  touchY = e.touches[0].clientY;
  touchX = e.touches[0].clientX;
}, { passive: true });

window.addEventListener("touchend", (e) => {
  if (!touching) return;
  touching = false;
  if (dragging) return;
  /* 有的内核 pointerup 先于 touchend：刚拖完的这次抬手不许再当成翻页 */
  if (page === 2 && performance.now() < dragGuardUntil) return;
  if (gateOn()) return;
  if (Date.now() < lockUntil) return;
  const t = e.changedTouches[0];
  const dy = t.clientY - touchY;
  const dx = t.clientX - touchX;
  if (Math.abs(dy) < 46 || Math.abs(dx) > Math.abs(dy)) return;
  if (dy < 0 && page === 1) setPage(2);
  else if (dy > 0 && page === 2 && litState === 0) setPage(1);
  else if (dy < 0 && page === 3) setPage(2);
}, { passive: true });

/* 键盘 */
window.addEventListener("keydown", (e) => {
  if (gateOn()) return;
  if (document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (e.key === "ArrowDown" || e.key === "PageDown"){
    e.preventDefault();
    if (page === 1) setPage(2);
  } else if (e.key === "ArrowUp" || e.key === "PageUp"){
    e.preventDefault();
    if (page === 2 && litState === 0) setPage(1);
    else if (page === 3) setPage(2);
  }
});

swipe.addEventListener("click", goPage2);
$("backBtn").addEventListener("click", () => {
  if (page === 3) setPage(2);
  else if (page === 2) setPage(1);
});

/* ============ 第二页：仙女棒点烟花 ============ */
const page2El = $("below");
const igCv = $("ig");
const igCtx = igCv.getContext("2d");
const fwEl = $("fwUnit");
const wandEl = $("wand");
const hintEl = $("igniteHint");

let igW = 0, igH = 0, igRaf = null;
let litState = 0;                 // 0 没点 / 1 引线在烧 / 2 炸完了
let wandTip = { x: 0, y: 0 };
let fuseTip = { x: 0, y: 0 };
let mouthPt = { x: 0, y: 0 };
let igSparks = [];
let igBurst = [];
let dragging = false;
let dragGuardUntil = 0;           // 拖动结束后短暂屏蔽 touchend 翻页，防 pointerup/touchend 竞态
let dragPointerId = null;
let boomAt = 0;
let igFlashAt = 0;
let page3Timer = null;
let anchorTimer = null;

function measureAnchors(){
  const pr = page2El.getBoundingClientRect();
  const center = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2 - pr.left, y: r.top + r.height / 2 - pr.top };
  };
  fuseTip = center($("fuseTipDot"));
  mouthPt = center($("mouthDot"));
}

/* ============ 设置面板 ============ */
const panel = $("panel");
const gearBtn = $("gearBtn");

function openPanel(){
  panel.classList.add("open");
  panel.setAttribute("aria-hidden", "false");
  gearBtn.setAttribute("aria-expanded", "true");
}
function closePanel(){
  panel.classList.remove("open");
  panel.setAttribute("aria-hidden", "true");
  gearBtn.setAttribute("aria-expanded", "false");
}

/* v25：点了齿轮就说明这人要去彩蛋了，这时候就把比心页的识别模型偷偷拉起来。
   为什么提前到这一步而不是等进彩蛋：口令要打 10 个字，加上喷粉和青蛙页那段，
   足足能多抢 15~20 秒下载时间；等走到第三页，模型基本已经在缓存里了。
   见 js\egg3.js 的 preload()。失败不影响任何流程。 */
function kickModelPreload(){
  try { if (window.EGG3 && window.EGG3.preload) window.EGG3.preload(); } catch (e) {}
}

gearBtn.addEventListener("click", () => {
  if (panel.classList.contains("open")) { closePanel(); return; }
  openPanel();
  kickModelPreload();
});

/* v26（业主二次澄清）：**一打开网站就开始在后台预载比心拍照的识别模型**，不用等点齿轮。
   业主原话：「我的意思是一点开这个网站就先预加载那个比心拍照那个模型。」
   所以这里在 window load 之后 1.5 秒起跑 —— 留出一丁点时间让首屏烟花先起步，
   别在第一帧就抢带宽；点齿轮那条（上面 gearBtn）留作双保险，先起了会自动跳过。
   三条保护：
     · 省流量模式（saveData）/ 2G 直接跳过；
     · 预载失败是静默的，不影响任何流程；
     · 并发只有 2（见 js\egg3.js 的 preload），剩下的带宽留给烟花和字体。 */
(function kickModelPreloadOnStart(){
  try {
    var conn = navigator.connection;
    if (conn && conn.saveData) return;
    if (conn && conn.effectiveType && /^(slow-2g|2g)$/.test(conn.effectiveType)) return;
    var run = function () { setTimeout(kickModelPreload, 1500); };
    if (document.readyState === "complete") run();
    else window.addEventListener("load", run);
  } catch (e) {}
})();
$("panelClose").addEventListener("click", closePanel);

/* v17：面板里「换一个」按钮随身份门删了，这里不再有 switchWho */

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape"){
    if (panel.classList.contains("open")) closePanel();
  }
});

function toast(msg, ms = 2600){
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), ms);
}

/* ============ 口令（v17：改成彩蛋入口） ============
   业主原话（2026-12-31 v17 后）：口令改成「专属静静尼的小彩蛋」。
   改这一行常量就能换口令，别的地方不用动。
   顺序：先本地比 → 不对再看有没有接 Supabase（库里配了真口令就由服务器判）。
   命中就 closePanel() + openEgg()（开场四段在 js\egg.js 里）。
   ─────────────────────────────────────────── */
/* 口令（v31，2027-01-01 夜）：
   业主把左上角后门加了一条管理员路，口令「262626 QW」。
   输这串 → 进**管理员模式**（查看 / 下载比心照片，js\admin.js）；
   原来那串「专属静静尼的小彩蛋」**保留**，仍然放彩蛋开场。两条路互不影响。
   比对时统一去掉所有空白再转小写，所以 262626QW / 262626 QW / 262626qw 都算对。 */
const EGG_PASS = "专属静静尼的小彩蛋";
const ADMIN_PASS = "262626qw";

function normPwd(s){
  return String(s || "").replace(/\s+/g, "").toLowerCase();
}

function setPwdNote(msg, kind){
  const note = $("panelNote");
  if (!note) return;
  note.textContent = msg;
  note.classList.toggle("ok", kind === "ok");
  note.classList.toggle("bad", kind === "bad");
}

$("loginForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const pwd = $("pwd").value.trim();
  const btn = $("enterBtn");

  if (!pwd){ setPwdNote("口令是空的。", "bad"); return; }

  /* v31：管理员口令优先判。它比彩蛋短路——输错了也不影响下面彩蛋那条 */
  const key = normPwd(pwd);
  if (key === ADMIN_PASS){
    setPwdNote("管理员口令，进去看看。", "ok");
    btn.disabled = true;
    try { $("pwd").blur(); } catch (e) {}
    closePanel();
    if (window.ADMIN && window.ADMIN.open) window.ADMIN.open();
    else toast("管理页没加载上（js\\admin.js）");
    setTimeout(() => { btn.disabled = false; $("pwd").value = ""; }, 1200);
    return;
  }

  if (key === normPwd(EGG_PASS)){
    setPwdNote("口令对了，开始放。", "ok");
    btn.disabled = true;
    try { $("pwd").blur(); } catch (e) {}
    /* 先记下「进入」按钮在屏幕上的位置（面板一关就量不到了），
       粉要从这个按钮往四周喷，不是从屏幕中央喷 —— 业主原话是「那个确认按钮开始向四周喷射」 */
    const r = btn.getBoundingClientRect();
    const origin = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    closePanel();
    if (typeof openEgg === "function") openEgg(origin);
    else toast("开场动画没加载上（js\\egg.js）");
    setTimeout(() => { btn.disabled = false; $("pwd").value = ""; }, 1200);
    return;
  }

  if (!online){ setPwdNote("口令不对。", "bad"); return; }

  btn.disabled = true;
  setPwdNote("正在核对…", "");
  try {
    const r = await fetch(CONFIG.url + "/rest/v1/rpc/admin_check", {
      method: "POST",
      headers: {
        apikey: CONFIG.anonKey,
        Authorization: "Bearer " + CONFIG.anonKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ pwd })
    });
    if (!r.ok) throw new Error(await r.text());
    const ok = await r.json();
    if (ok === true){
      setPwdNote("口令对了，开始放。", "ok");
      closePanel();
      if (typeof openEgg === "function") openEgg();
    } else {
      setPwdNote("口令不对。", "bad");
    }
  } catch (e) {
    console.error(e);
    setPwdNote("核对失败，检查网络再试。", "bad");
  } finally {
    btn.disabled = false;
  }
});

/* ============ 横屏检测（v14） ============
   目的：手机竖着打开时先拦住，让访客把手机横过来；横过来就自动消失。
   三条判断，缺一不拦：
     1. 屏幕是竖的（innerHeight > innerWidth）
     2. 是手指设备（pointer:coarse / 有触摸）—— 桌面把窗口拉窄不烦人
     3. 窄于 820 —— 平板竖着也不拦
   出口：点「就竖着看」写进 sessionStorage，关掉标签页就恢复（下次进来还会提示）。
   结构在 index.html 的 #rotate，样式在 css\rotate.css。
   ───────────────────────────────── */
(function initRotate(){
  const el = $("rotate");
  const skip = $("rotateSkip");
  if (!el || !skip) return;

  const MUTE_KEY = "rot-muted";
  let muted = false;
  try { muted = sessionStorage.getItem(MUTE_KEY) === "1"; } catch (e) {}

  function isHandheld(){
    if (matchMedia("(pointer: coarse)").matches) return true;
    if (navigator.maxTouchPoints > 0 && matchMedia("(hover: none)").matches) return true;
    return false;
  }

  function shouldBlock(){
    if (muted) return false;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw > vh) return false;        /* 已经是横的 */
    if (Math.min(vw, vh) >= 820) return false;  /* 平板竖着，别拦 */
    return isHandheld();
  }

  function sync(){
    const on = shouldBlock();
    el.classList.toggle("on", on);
    el.setAttribute("aria-hidden", on ? "false" : "true");
    document.body.classList.toggle("rot-block", on);
    /* 提示层本身铺满整屏且吃掉点击，不需要再去改 body 的 overflow
       （body 是 position:fixed，动它反而会把安全区算乱）。 */
  }

  skip.addEventListener("click", () => {
    muted = true;
    try { sessionStorage.setItem(MUTE_KEY, "1"); } catch (e) {}
    sync();
  });

  /* 转屏：orientationchange 在部分安卓上不稳，resize 一起听，双保险 */
  window.addEventListener("resize", sync);
  window.addEventListener("orientationchange", () => setTimeout(sync, 120));
  if (screen.orientation && screen.orientation.addEventListener){
    screen.orientation.addEventListener("change", () => setTimeout(sync, 120));
  }
  sync();
})();
