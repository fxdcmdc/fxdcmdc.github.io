/* ============================================================
   audio.js — 全站音频中枢（v30 / 2027-01-01）
   归属：豆包（交接_1_豆包.txt）

   为什么要一个独立文件：
     音效要挂到首屏、彩蛋二三四页五个地方，那些 js 分属 DeepSeek 和 WorkBuddy。
     直接改别人的文件会踩分工边界，所以这里全部用**事件委托 + MutationObserver**
     观察已有的状态类（body.egging / #egg3Page.on / #giftBox.is-show / #sumPage.on …），
     一行别人的代码都不动。

   素材：assets\sfx\*.m4a（9 个，共 ~94KB，自行合成，无版权风险）
         assets\bgm.m4a（八音盒 3/4 拍，51s，732KB）
   规则：
     - 第一次用户手势里解锁：AudioContext.resume() + BGM 静默预启动（muted，音量 0）
       —— iOS 只认手势同一个调用栈，晚一步就再也放不出来。
     - 首屏不出声；进彩蛋（body.egging）才把 BGM 淡进来。
     - 业主语音（#giftAudio）播放时 BGM 自动 ducking 到 0.10，读完回 0.34。
     - 静音状态存 localStorage，heart.html 那层 iframe 也读同一份。
   ============================================================ */
(function () {
  "use strict";

  var SFX_DIR = "./assets/sfx/";
  var BGM_SRC = "./assets/bgm.m4a";
  var KEY = "ny27_audio";
  var BGM_VOL = 0.34;
  var DUCK_VOL = 0.10;

  var ctx = null, unlocked = false, loading = false;
  var buffers = {};
  var bgmEl = null, bgmStarted = false, bgmDucked = false, fadeRaf = 0;
  var muted = false;
  try { muted = localStorage.getItem(KEY + "_mute") === "1"; } catch (e) {}

  var NAMES = ["click", "pop", "whoosh", "bell", "sparkle", "open", "paper", "shutter", "heart", "firework", "firework2"];

  /* ---------------- 基础 ---------------- */

  function ensureCtx() {
    if (ctx) return ctx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch (e) { ctx = null; }
    return ctx;
  }

  function loadAll() {
    if (loading) return;
    loading = true;
    var c = ensureCtx();
    if (!c || !c.decodeAudioData || !window.fetch) return;
    NAMES.forEach(function (n) {
      fetch(SFX_DIR + n + ".m4a")
        .then(function (r) { return r.ok ? r.arrayBuffer() : null; })
        .then(function (ab) { return ab ? c.decodeAudioData(ab) : null; })
        .then(function (b) { if (b) buffers[n] = b; })
        .catch(function () { /* 少一个音效不耽误页面 */ });
    });
  }

  function play(name, opt) {
    if (muted) return;
    var c = ensureCtx();
    if (!c || !buffers[name]) return;
    try {
      if (c.state === "suspended") c.resume();
      var src = c.createBufferSource();
      src.buffer = buffers[name];
      if (opt && typeof opt.rate === "number") src.playbackRate.value = opt.rate;
      var g = c.createGain();
      g.gain.value = (opt && typeof opt.gain === "number") ? opt.gain : 1;
      src.connect(g);
      g.connect(c.destination);
      src.start(0);
    } catch (e) { /* 播不出来就静着，不抛错 */ }
  }

  /* ---------------- BGM ---------------- */

  function fadeTo(target, ms) {
    if (!bgmEl) return;
    cancelAnimationFrame(fadeRaf);
    var from = bgmEl.volume, t0 = 0;
    function step(now) {
      if (!t0) t0 = now;
      var k = Math.min(1, (now - t0) / ms);
      bgmEl.volume = from + (target - from) * k;
      if (k < 1) fadeRaf = requestAnimationFrame(step);
    }
    fadeRaf = requestAnimationFrame(step);
  }

  function armBgm() {
    /* 手势里静默起播：muted=true + volume=0，用户听不见任何东西，但轨道已经转起来了 */
    if (bgmEl || !window.Audio) return;
    bgmEl = new Audio(BGM_SRC);
    bgmEl.loop = true;
    bgmEl.preload = "auto";
    bgmEl.volume = 0;
    bgmEl.muted = true;
    try { bgmEl.play().catch(function () {}); } catch (e) {}
  }

  function bgmStart() {
    if (!bgmEl) armBgm();
    if (!bgmEl) return;
    if (bgmStarted) return;
    bgmStarted = true;
    if (muted) return;
    bgmEl.muted = false;
    bgmEl.volume = 0;
    try { bgmEl.play().catch(function () {}); } catch (e) {}
    fadeTo(bgmDucked ? DUCK_VOL : BGM_VOL, 2400);
  }

  function duck(on) {
    if (!bgmStarted || muted) return;
    bgmDucked = on;
    fadeTo(on ? DUCK_VOL : BGM_VOL, on ? 500 : 900);
  }

  /* ---------------- 静音开关 ---------------- */

  function paintToggle() {
    var b = document.getElementById("sfxToggle");
    if (!b) return;
    b.classList.toggle("is-mute", muted);
    b.setAttribute("aria-label", muted ? "打开声音" : "关闭声音");
    b.setAttribute("aria-pressed", muted ? "true" : "false");
  }

  function setMuted(v) {
    muted = !!v;
    try { localStorage.setItem(KEY + "_mute", muted ? "1" : "0"); } catch (e) {}
    paintToggle();
    if (muted) {
      if (bgmEl) { fadeTo(0, 260); bgmEl.muted = true; }
    } else {
      if (bgmEl) { bgmEl.muted = false; if (bgmStarted) fadeTo(bgmDucked ? DUCK_VOL : BGM_VOL, 700); }
    }
  }

  function toggle() { setMuted(!muted); }

  /* ---------------- 首屏烟花环境声 ---------------- */
  /* 业主：首屏背景一直有烟花，但一点声都没有。
     不去改 fireworks.js（DeepSeek 的）——它画在 canvas 上，没有 DOM 事件可听。
     做法是自己按 2.2~6.5 秒的随机间隔放一声炸响（两个变体 + 随机音量/音高），
     不跟画面对齐；烟花本来就是密集连续的，听感反而更自然。
     离开首屏（body 出现 p2/p3）或进彩蛋（body.egging）就停。 */
  var fwOn = false, fwTimer = 0;

  function fwTick() {
    if (!fwOn) return;
    var gap = 2200 + Math.random() * 4300;
    fwTimer = setTimeout(function () {
      if (!fwOn) return;
      if (!muted) {
        var b = Math.random() < 0.5 ? "firework" : "firework2";
        play(b, { gain: 0.22 + Math.random() * 0.30, rate: 0.88 + Math.random() * 0.26 });
      }
      fwTick();
    }, gap);
  }

  function fwStart() {
    if (fwOn) return;
    fwOn = true;
    /* 第一声压着来，别一进站就炸 */
    fwTimer = setTimeout(function () {
      if (fwOn && !muted) play("firework", { gain: 0.30, rate: 1 });
      fwTick();
    }, 900);
  }

  function fwStop() {
    fwOn = false;
    clearTimeout(fwTimer);
  }

  function syncFireworks() {
    var cls = document.body && document.body.classList;
    if (!cls) return;
    var firstScreen = !cls.contains("p2") && !cls.contains("p3") && !cls.contains("egging");
    if (firstScreen && unlocked) fwStart();
    else fwStop();
  }

  /* ---------------- 首次手势解锁 ---------------- */

  function unlock() {
    if (unlocked) return;
    unlocked = true;
    var c = ensureCtx();
    if (c && c.state === "suspended") { try { c.resume(); } catch (e) {} }
    loadAll();
    armBgm();
    syncFireworks();
  }

  ["pointerdown", "touchstart", "keydown", "click"].forEach(function (ev) {
    document.addEventListener(ev, unlock, { once: false, capture: true, passive: true });
  });

  /* ---------------- 触发点 1：点击委托 ---------------- */

  document.addEventListener("click", function (ev) {
    var t = ev.target && ev.target.closest ? ev.target.closest("button, a, [data-sfx]") : null;
    if (!t) return;
    var id = t.id || "";

    if (id === "sfxToggle") { /* 自己处理，这里不发声 */ return; }
    if (id === "giftLid") { play("click", { gain: 0.7 }); return; }      /* 开盒声由 is-show 统一发 */
    if (id === "sumGo" || id === "egg3Exit" || id === "sumExit") { play("whoosh", { gain: 0.85 }); return; }
    if (id === "gearBtn") { play("pop", { gain: 0.8 }); return; }
    if (id === "enterBtn") { play("click", { gain: 0.9 }); return; }
    if (t.hasAttribute("data-sfx")) { play(t.getAttribute("data-sfx"), { gain: 0.9 }); return; }
    play("click", { gain: 0.45 });                                       /* 其他按钮统一轻点 */
  }, false);

  /* ---------------- 触发点 2：状态类观察 ---------------- */

  function onClass(el, cls, cb) {
    if (!el) return;
    var had = el.classList.contains(cls);
    new MutationObserver(function () {
      var now = el.classList.contains(cls);
      if (now && !had) { had = true; try { cb(); } catch (e) {} }
      else if (!now) { had = false; }
    }).observe(el, { attributes: true, attributeFilter: ["class"] });
  }

  function boot() {
    paintToggle();

    var body = document.body;
    var egg3 = document.getElementById("egg3Page");
    var egg2 = document.getElementById("egg2Page");
    var gift = document.getElementById("giftBox");
    var card = document.getElementById("giftCard");
    var sum = document.getElementById("sumPage");
    var giftAudio = document.getElementById("giftAudio");

    /* 首屏烟花声：跟着 body 的 p2/p3/egging 三个类一起开关 */
    new MutationObserver(function () { syncFireworks(); })
      .observe(body, { attributes: true, attributeFilter: ["class"] });
    syncFireworks();

    /* 进彩蛋：BGM 起 + 一颗铃 */
    onClass(body, "egging", function () { bgmStart(); play("bell", { gain: 0.7 }); });

    /* 彩蛋第二页 */
    onClass(egg2, "on", function () { play("pop", { gain: 0.8 }); });

    /* 第三页入场 */
    onClass(egg3, "on", function () { bgmStart(); play("pop", { gain: 0.7 }); });

    /* 礼物盒弹出来 */
    onClass(gift, "is-show", function () { play("open", { gain: 0.95 }); });

    /* 纸条（便签）升起来 */
    onClass(card, "is-show", function () { play("paper", { gain: 0.85 }); });

    /* 年度总结页：一片星光的颗粒 */
    onClass(sum, "on", function () { play("sparkle", { gain: 0.8 }); });

    /* 业主语音：播放时压低 BGM，读完抬回来 */
    if (giftAudio) {
      giftAudio.addEventListener("play", function () { duck(true); });
      giftAudio.addEventListener("pause", function () { duck(false); });
      giftAudio.addEventListener("ended", function () { duck(false); });
    }

    /* 比心成片：iframe 里存完照片会 postMessage（heart_ui.js），兜底也监听标记 */
    var lastHeart = 0;
    function heartCue() {
      var now = Date.now();
      if (now - lastHeart < 600) return;
      lastHeart = now;
      play("heart", { gain: 0.9 });
    }
    window.addEventListener("message", function (ev) {
      if (ev && ev.data && ev.data.type === "heart:saved") heartCue();
    }, false);
    var seenSaved = 0;
    setInterval(function () {
      var v = window.__HEART_SAVED || 0;
      if (v && v !== seenSaved) { seenSaved = v; heartCue(); }
    }, 900);

    /* 静音按钮 */
    var btn = document.getElementById("sfxToggle");
    if (btn) btn.addEventListener("click", function (e) { e.stopPropagation(); toggle(); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  /* 对外：heart.html 那层 iframe 直接调 AUDIO.play('shutter') */
  window.AUDIO = {
    play: play,
    duck: duck,
    toggle: toggle,
    setMuted: setMuted,
    isMuted: function () { return muted; },
    bgm: bgmStart,
    /* 验收用：已解码的音效个数、BGM 是否在转、首屏烟花声开没开 */
    debug: function () {
      return {
        sfx: Object.keys(buffers).length,
        names: Object.keys(buffers),
        ctx: ctx ? ctx.state : "none",
        bgmStarted: bgmStarted,
        bgmVolume: bgmEl ? Number(bgmEl.volume.toFixed(2)) : -1,
        muted: muted,
        fwOn: fwOn
      };
    }
  };
})();
