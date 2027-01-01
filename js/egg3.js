/* ==========================================================================
   js\egg3.js —— 彩蛋第三页（v24）：比心拍立得 + 礼物盒
   归：豆包
   --------------------------------------------------------------------------
   这一页要完成的事（业主 2027-01-01 的原话）：
     哭和笑那页之后加个转场 → 第三页 = 比心拍立得；
     页上挂一句小贴士「可以给我个比心吗？」；
     对面拍完比心、存下来之后 → 跳出一个礼物盒 +「感谢你的比心，那我也给你回一份礼物吧」；
     点开礼物盒 → 自动播一段音频 → 盒里再弹出一张纸，纸上是业主留的话。

   三个设计决定，改代码前先读这三条，不然很容易做回老路：
   1) **比心页是 iframe，不是搬进来的 DOM。**
      src 一开始是空字符串，第一次 EGG3.open() 才写进去。
      这样 models\hands\ 那 12.16MB 只有真进第三页才开始下，首屏一点不受影响。
      千万别在 index.html 里写死 src —— 那等于首屏直接背 12MB。
   2) **"存下来"的判据是相纸出来，不是点按。**
      iframe 里点「保存这张」之后，相纸（.heart-result）出现才算数；
      heart_ui.js 那边会 postMessage {type:'heart:saved'} 过来。
      移动端很多人是长按存图，不强求他点「下载这张」。
   3) **音频是"点了才下"。** audio 元素 preload="none"，
      只有点礼物盒那一刻才开始取；用户手势在手，移动端 autoplay 才不会被拦。

   对外契约（给 js\egg2.js 用，DeepSeek 那边只调这几个，别自己动 #egg3Page 的 class）：
     window.EGG3.open()
     window.EGG3.close()
     window.EGG3.isOpen()
     window.EGG3.onState = fn({ scene:"beating"|"gift"|"card", busy:bool })
   ========================================================================== */
(function (global) {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };

  var PAGE = null, STAGE = null, FRAME = null, CAM = null, TIP = null,
      GIFT = null, LID = null, CARD = null, AUDIO = null, EXIT = null;

  /* 舞台三态：
       beating —— 比心中，只有取景窗和那句小贴士
       gift    —— 相纸已出，礼物盒摆在旁边（不遮相纸）
       card    —— 盒子开了，纸升起来
     busy 是短时锁，防连点（跟 egg2 里那套用法一致，不再发明第四套状态类）。 */
  var st = {
    scene: "beating",
    busy: false,
    open: false,
    frameLoaded: false,   // iframe 的 load 事件到过没
    giftTimer: 0,
    cardTimer: 0,
    lastSaved: 0          // v28：最近处理过的那张照片的时间戳（防两条路重复弹盒）
  };

  /* 礼物盒什么时候出来：相纸出来之后留一拍，
     让人先看清自己那张拍立得，再让盒子从底下顶上来。太急会像广告弹窗。 */
  var GIFT_DELAY = 1100;

  /* v28：iframe 地址也带版本号。
     index.html 自己的引用加了 ?v 之后，**iframe 里那套文件还是可能被缓存**——
     因为 iframe 的 src 是 "./heart.html" 没版本号，浏览器就当它没变，
     里面再引用的 js/heart_ui.js 也跟着走旧缓存。
     曾经踩过：手机上 heart_ui.js 还是 v24 之前的版本，拍完照根本不发消息，
     礼物盒自然永远不弹，而电脑端因为缓存不同看着一切正常。 */
  var VER = "28";
  var HEART_SRC = "./heart.html?v=" + VER;

  /* v28：同源轮询兜底（比 postMessage 硬）。
     父页和 iframe 在 GitHub Pages 上同源，可以直接读里面的全局变量。
     heart_ui.js 存下照片时会置 window.__HEART_SAVED = 时间戳；
     这里每 800ms 瞄一眼，只要看见了就照常弹盒子。
     这样即使某些浏览器把 iframe 的 postMessage 吞了（iOS 上真出现过），
     流程也不会卡死在一张存好的照片上。 */
  var GUARD_MS = 800;
  /* 音频起来之后，纸等多久升出来。音频 3 秒左右时，纸在它讲到一半时开始升，
     观感比"音频放完才动"更连贯；太短则两句挤在一起。 */
  var CARD_DELAY = 900;

  function emit() {
    if (typeof EGG3.onState === "function") {
      try {
        EGG3.onState({ scene: st.scene, busy: st.busy });
      } catch (e) { /* 外部回调炸了不能连累页面 */ }
    }
  }

  function setScene(s) {
    if (st.scene === s) return;
    st.scene = s;
    if (PAGE) {
      PAGE.classList.toggle("is-gift", s !== "beating");
      PAGE.classList.toggle("is-card", s === "card");
    }
    emit();
  }

  /* ---- iframe：懒设 src + 载好后通知里面起相机 ---------------------------- */
  function bootFrame() {
    if (!FRAME) return;
    var src = FRAME.getAttribute("data-src") || HEART_SRC;
    if (!FRAME.getAttribute("src")) {
      FRAME.setAttribute("src", src);
      emit(); // 状态里 frameLoading 的心跳由页面自己看 Network，这里只是把状态推一次
    }
  }

  function tellFrame(msg) {
    if (!FRAME || !FRAME.contentWindow) return;
    try {
      /* 用 "*" 而不是写死 origin：本地 file:// 预览时 origin 是 "null"，
         写死 https 域名会让本地调试直接失效。里面只认 message 的 type 字段。 */
      FRAME.contentWindow.postMessage(msg, "*");
    } catch (e) { /* iframe 还没 load 完，吞掉，等 load 再补 */ }
  }

  /* ---- 礼物盒 ------------------------------------------------------------- */
  /* 相纸已经出来了，安排礼物盒上场。
     两条路（postMessage / 轮询兜底）都会走到这里，所以必须幂等：
     盒子已经在场就不重复排期，否则两次定时器叠着弹，观感是抖一下。 */
  function armGift(delay) {
    if (!GIFT) return;
    if (GIFT.classList.contains("is-show")) return;
    clearTimeout(st.giftTimer);
    st.giftTimer = setTimeout(showGift, typeof delay === "number" ? delay : GIFT_DELAY);
  }

  /* v28 轮询兜底：见文件头 VER / GUARD_MS 那段说明。
     读的是 iframe 里的 window.__HEART_SAVED（时间戳），同源可直接取。
     只在第三页开着时工作，失败一律静默 —— 它只是保险，不能自己变成故障源。 */
  var guardTimer = 0;
  function startGuard() {
    if (guardTimer) return;
    guardTimer = setInterval(function () {
      if (!st.open || !FRAME) return;
      var w;
      try { w = FRAME.contentWindow; } catch (e) { return; }
      if (!w) return;
      var saved = 0;
      try { saved = w.__HEART_SAVED || 0; } catch (e) { return; }
      if (!saved || saved === st.lastSaved) return;
      st.lastSaved = saved;
      /* 轮询本身已经晚了几百毫秒，这时候不必再等满 GIFT_DELAY，
         只留一点点缓冲让相纸的升起动画走完。 */
      armGift(420);
    }, GUARD_MS);
  }

  function showGift() {
    if (!GIFT) return;
    st.busy = false;
    GIFT.classList.add("is-show");
    GIFT.setAttribute("aria-hidden", "false");
    setScene("gift");
  }

  function openGift() {
    if (!GIFT || st.busy) return;
    /* 已经开过就别再开一次（音频会被从头重放，纸也会重升，很乱） */
    if (GIFT.classList.contains("is-open")) return;

    GIFT.classList.add("is-open");
    setScene("card");

    /* 音频：用户手势在手，直接 play。 */
    if (AUDIO) {
      try {
        AUDIO.currentTime = 0;
        var p = AUDIO.play();
        if (p && p.catch) {
          p.catch(function () {
            /* 被拦（有些 iOS 对 iframe 外的 audio 更严）——不打断流程，
               纸照升。真机验收时如果碰到，再来加一个「点一下听」的按钮。 */
          });
        }
      } catch (e) { /* 老浏览器 play 同步抛错，同样不影响纸 */ }
    }

    /* 纸：不用等音频播完。音频短的时候等完会显得空。 */
    clearTimeout(st.cardTimer);
    st.cardTimer = setTimeout(function () {
      if (CARD) {
        CARD.classList.add("is-show");
        CARD.setAttribute("aria-hidden", "false");
      }
    }, CARD_DELAY);
  }

  /* ---- 开关页 ------------------------------------------------------------- */
  function open() {
    if (!PAGE || st.open) return;
    st.open = true;
    st.scene = "beating";
    st.busy = false;

    PAGE.classList.add("on");
    PAGE.classList.remove("is-gift", "is-card");
    PAGE.setAttribute("aria-hidden", "false");

    /* 复位礼物盒（每次重新进来都从"没开过"开始） */
    if (GIFT) {
      GIFT.classList.remove("is-show", "is-open");
      GIFT.setAttribute("aria-hidden", "true");
    }
    if (CARD) {
      CARD.classList.remove("is-show");
      CARD.setAttribute("aria-hidden", "true");
    }
    if (AUDIO) { try { AUDIO.pause(); } catch (e) {} }

    /* 先把还没下完的预载掐掉，把带宽整个让给 MediaPipe，再建 iframe。
       反过来的话 MediaPipe 刚起步就被预载抢着，等于白掐。 */
    abortPreload();
    bootFrame();
    /* iframe 已经载过（第二次进页）就直接叫它复位 + 起相机；
       第一次的这份消息会丢在 load 之前，靠 onload 里的那一份兜住。 */
    if (st.frameLoaded) {
      tellFrame({ type: "reset" });
      tellFrame({ type: "boot" });
    }
    emit();
  }

  function close() {
    if (!PAGE || !st.open) return;
    st.open = false;
    clearTimeout(st.giftTimer);
    clearTimeout(st.cardTimer);

    PAGE.classList.remove("on", "is-gift", "is-card");
    PAGE.setAttribute("aria-hidden", "true");

    if (AUDIO) { try { AUDIO.pause(); } catch (e) {} }
    /* 松相机：不松的话退出去前置摄像头还亮着，手机上会被当成偷拍。 */
    tellFrame({ type: "stop" });
    emit();
  }

  /* ---- 收 iframe 的消息 ---------------------------------------------------- */
  function onMessage(e) {
    /* 只认我们自己 iframe 发来的。部署后是同源，本地预览是 "null"，
       所以这里只校验来源窗口是那个 iframe，不校验 origin。 */
    if (!FRAME || e.source !== FRAME.contentWindow) return;
    var d = e.data;
    if (!d || typeof d !== "object") return;

    if (d.type === "heart:saved") {
      /* 相纸真的出来了。留一拍再让礼物盒上来 —— 让人先看清自己那张。 */
      /* v28：顺手记下这张的时间戳，让轮询兜底知道"这条已经处理过了"，
         免得同一张照片被弹两次盒子。 */
      st.lastSaved = d.at || Date.now();
      armGift();

    } else if (d.type === "heart:retry") {
      /* 里面点了「再来一张」：礼物盒收回去，回到 beating。
         业主没要求"再拍一次不给礼物"，但盒子一直杵在取景窗边上会挡手。 */
      clearTimeout(st.giftTimer);
      clearTimeout(st.cardTimer);
      st.lastSaved = 0;            /* v28：重拍就是新的一张，兜底要能再触发 */
      if (GIFT) {
        GIFT.classList.remove("is-show", "is-open");
        GIFT.setAttribute("aria-hidden", "true");
      }
      if (CARD) {
        CARD.classList.remove("is-show");
        CARD.setAttribute("aria-hidden", "true");
      }
      setScene("beating");

    } else if (d.type === "heart:ready") {
      /* 相机起来了，把提示小字换成"比一下就成"那类鼓励语，不必等 */
      if (TIP) TIP.classList.add("is-live");
    }
  }

  /* ---- 启动 -------------------------------------------------------------- */
  function init() {
    PAGE  = $("egg3Page");
    STAGE = $("egg3Stage");
    FRAME = $("egg3Frame");
    CAM   = $("egg3Cam");
    TIP   = $("egg3Tip");
    GIFT  = $("giftBox");
    LID   = $("giftLid");
    CARD  = $("giftCard");
    AUDIO = $("giftAudio");
    EXIT  = $("egg3Exit");
    if (!PAGE) return;

    /* src 不写死在 HTML 里（见文件头决定 1），这里把真地址放在 data-src 上等懒设。
       如果 HTML 那边已经写了 src（有人图省事改了），就尊重它，不再重复设。 */
    if (FRAME && !FRAME.getAttribute("data-src")) {
      FRAME.setAttribute("data-src", FRAME.getAttribute("src") || HEART_SRC);
      if (!FRAME.getAttribute("src")) { /* 保持空 */ }
    }

    if (FRAME) {
      FRAME.addEventListener("load", function () {
        st.frameLoaded = true;
        if (st.open) tellFrame({ type: "boot" });
      });
    }

    if (LID) LID.addEventListener("click", openGift);

    /* 整块礼物区点一下也算开盒（盒盖小、手指粗，别让人戳三次才中） */
    if (GIFT) {
      GIFT.addEventListener("click", function (e) {
        if (e.target === CARD || (CARD && CARD.contains(e.target))) return; // 纸上不做手势
        if (!GIFT.classList.contains("is-show")) return;
        openGift();
      });
    }

    if (EXIT) {
      EXIT.addEventListener("click", function (e) {
        e.stopPropagation();
        close();
        /* 回去给谁？第二页还在。有人接了 onState 会自己回来。 */
        if (typeof EGG3.onExit === "function") {
          try { EGG3.onExit(); } catch (er) {}
        }
      });
    }

    global.addEventListener("message", onMessage);

    /* v28：轮询兜底一起点上。它自己会因为 st.open 为 false 空转，开销可以忽略；
       比起"进了第三页才起定时器"，这样少一处容易忘的状态。 */
    startGuard();

    /* 冷启动时 preload() 可能比 DOM 解析更早被调用（core.js 首屏空闲就喊了），
       那时 fetch 不依赖 DOM，其实不用补；这里只保证 DOM 一好就把预载踢起来。 */
    if (preloadState.started) { /* 已经在跑，什么都不用做 */ }
  }

  var preloadState = { started: false, done: 0, total: 7, aborted: false };

  /* ------------------------------------------------------------
     v26：预载重新启用（业主硬要求：点彩蛋入口就后台先下模型）
     ------------------------------------------------------------
     ⚠ 先读这段再决定要不要动它：

     v25 曾把这里关掉，理由是"三轮实测都不成立"。但那三轮全部是在
     **模型加载写死 60 秒超时**的前提下测的（js\heart.js 两处 60000）——
     当时不管预载做得多好，点开相机 60 秒后必然报「识别模型没载进来」，
     于是所有预载都显得"无效"。那个超时现已改成 300 秒（v25 已修），
     前提变了，结论要重判：

     已证实的部分（v25 那轮留下的实测数据，仍然有效）：
       · 自己 fetch 这 7 个文件塞进 HTTP 缓存后，MediaPipe 的 7 个请求
         **全部 fromDiskCache=true**，相机 10 秒就 ready —— 缓存这条路是通的。
       · 预载跑完 7/7 用了 117 秒（并发 3），和直接让 MediaPipe 自己下（104 秒）同量级。
         所以预载**不会让总时长变短**，它唯一的收益是：**把这 130 秒的下载提前开始**。
         业主输口令 + 喷粉 + 青蛙页 + 哭笑脸，能白捡 30~60 秒。

     仍然成立的坑（别踩）：
       · 不要提前设 iframe 的 src 让 MediaPipe 早拉 —— iframe 在 #egg3Page 的
         visibility:hidden 里，MediaPipe 初始化必然失败，卡 59% 救不回来。
       · **不要在进第三页时 abort() 掐断预载** —— 会把浏览器连接一起废掉，
         模型卡 18% 直接报错。所以 abortPreload() 保持空函数，让它在后台下完。

     并发取 2：给 MediaPipe 留带宽。如果用户飞快跳过彩蛋直接到第三页，
     两边请求同一批 URL，浏览器会把它们合并成一次，不会真的下两遍。 */
  var MODEL_FILES = [
    "models/hands/hands_solution_packed_assets.data",
    "models/hands/hands_solution_simd_wasm_bin.wasm",
    "models/hands/hand_landmark_lite.tflite",
    "models/hands/hands_solution_simd_wasm_bin.js",
    "models/hands/hands.js",
    "models/hands/hands_solution_packed_assets_loader.js",
    "models/hands/hands.binarypb"
  ];

  function preload() {
    if (preloadState.started) return;
    preloadState.started = true;
    var queue = MODEL_FILES.slice();
    var CONC = 2;
    function pump() {
      if (preloadState.aborted) return;
      var f = queue.shift();
      if (!f) return;
      fetch(f)
        .then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.arrayBuffer();            /* 读干，确保整份进缓存 */
        })
        .then(function () { preloadState.done++; })
        .catch(function () { /* 失败静默：预载只是提速，不能影响任何流程 */ })
        .then(function () { pump(); });
    }
    for (var i = 0; i < CONC; i++) pump();
  }

  function abortPreload() {
    /* 故意留空。v25 踩过的坑：进第三页掐断预载会把连接废掉，
       模型卡 18% 报「识别模型没载进来」。让它下完，MediaPipe 直接吃缓存。 */
  }

  var EGG3 = global.EGG3 = {
    open: open,
    close: close,
    isOpen: function () { return st.open; },
    /* 给 js\egg.js 的 openEgg() 调：进彩蛋第一页就开始偷偷下模型 */
    preload: preload,
    preloadState: preloadState,
    /* 供 egg2.js 挂自己的状态回调 */
    onState: null,
    /* 供 egg2.js 知道「用户按了回去」，它决定要不要把第二页接回来 */
    onExit: null
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  /* 本地调试快捷入口：在本机开服务访问 index.html#egg3 就能直接跳这一页。
     加了 hostname 白名单，**只在本机生效** —— 部署到 GitHub Pages 后
     https://xxx.github.io/...#egg3 不会触发，所以这不是一个绕过口令的后门。 */
  (function shortcut() {
    if (location.hash !== "#egg3") return;
    if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;
    var go = function () { setTimeout(function () { if (EGG3 && EGG3.open) EGG3.open(); }, 260); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", go);
    else go();
  })();

})(window);
