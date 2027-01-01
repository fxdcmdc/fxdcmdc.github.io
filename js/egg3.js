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
    cardTimer: 0
  };

  /* 礼物盒什么时候出来：相纸出来之后留一拍，
     让人先看清自己那张拍立得，再让盒子从底下顶上来。太急会像广告弹窗。 */
  var GIFT_DELAY = 1100;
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
    var src = FRAME.getAttribute("data-src") || "./heart.html";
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
      clearTimeout(st.giftTimer);
      st.giftTimer = setTimeout(showGift, GIFT_DELAY);

    } else if (d.type === "heart:retry") {
      /* 里面点了「再来一张」：礼物盒收回去，回到 beating。
         业主没要求"再拍一次不给礼物"，但盒子一直杵在取景窗边上会挡手。 */
      clearTimeout(st.giftTimer);
      clearTimeout(st.cardTimer);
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
      FRAME.setAttribute("data-src", FRAME.getAttribute("src") || "./heart.html");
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
  }

  /* ---- 提前预载（v25，2027-01-01 补）--------------------------------------
     上线实测暴露的坑：GitHub Pages 对国内只有 ~72KB/s，
     12.75MB 的识别模型要跑近 3 分钟才下得完；本地 localhost 是瞬时的，测不出来。
     办法是访客一进彩蛋第一页，就在后台把这几个文件先灌进 HTTP 缓存，
     等他走到第三页，MediaPipe 直接命中缓存，等待就藏在前面那段路上了。

     三个要点，改之前先看：
     1) 只把副本下进缓存，拿到 body 立刻丢掉，不常驻 JS 内存（手机吃不消）。
     2) 并发 6。实测单连接只有 ~22KB/s，开满浏览器默认的 6 连接总时长最短（117s→约 70s），
        再往上只会排队，还会拖慢青蛙页动画。
     3) 失败一律吞掉。预载是白送的加速，不能因为它报错连累彩蛋本身。
     4) 路径必须跟 js\heart.js 的 HANDS_DIR（"./models/hands/"）一致，
        差一个字符缓存就命不中，等于白下 12MB。 */
  /* 顺序是**大的在前**，不是按 MediaPipe 的加载顺序。
     踩过的坑：按 hands.js→...→wasm 那种自然顺序排，wasm(1.84MB) 和 data(3.96MB)
     被排到队尾，等前面几个小文件下完才轮到它，尾部单独拖一分钟；
     实测 25 秒走完流程时预载只完成 5/7，访客还得再干等 75 秒。
     改成大的先开，尾巴就不会只剩一个大文件在跑。 */
  var PRELOAD_FILES = [
    "hands_solution_packed_assets.data",      /* 3.96MB（gzip 后） */
    "hands_solution_simd_wasm_bin.wasm",      /* 1.84MB */
    "hand_landmark_lite.tflite",              /* 1.77MB */
    "hands_solution_simd_wasm_bin.js",        /* 71KB */
    "hands.js",                               /* 17KB */
    "hands_solution_packed_assets_loader.js", /* 2.5KB */
    "hands.binarypb"                          /* 338B */
  ];
  var preloadState = { started: false, done: 0, total: PRELOAD_FILES.length };

  function preload() {
    if (preloadState.started) return;
    preloadState.started = true;
    if (!global.fetch || !global.URL) return;

    var queue = PRELOAD_FILES.slice();
    /* 并发 6 —— 实测单连接只有 ~22KB/s，并发 3 才跑到 ~65KB/s、总时长 117 秒；
       浏览器对同一域名默认就是 6 个连接，开到 6 能把总时长压到 70 秒上下。
       再高没用（超出的连接会排队），还会拖慢青蛙页那段动画。 */
    var CONCURRENCY = 6;

    function one(file) {
      var url;
      try {
        url = new URL("./models/hands/" + file, document.baseURI).href;
      } catch (e) { return Promise.resolve(); }
      return fetch(url, { cache: "force-cache" })
        .then(function (r) { return r.ok ? r.blob() : null; })
        .then(function (b) { if (b) preloadState.done++; })
        .catch(function () { /* 吞掉：预载失败不影响比心页正常拉取 */ });
    }

    function worker() {
      if (!queue.length) return Promise.resolve();
      return one(queue.shift()).then(worker);
    }

    for (var i = 0; i < CONCURRENCY; i++) worker();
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
