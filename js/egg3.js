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

    /* 冷启动时 preload() 可能比 DOM 解析更早被调用（core.js 首屏空闲就喊了），
       那时 FRAME 还是 null，先记一笔 pending，这里补上。 */
    if (warmState.pending) preload();
  }

  /* ---- 提前预热（v25 定稿，2027-01-01）------------------------------------
     起因：上线实测暴露 —— GitHub Pages 对国内只有 ~65KB/s，
     比心页那套识别模型（gzip 后 7.66MB）要下 110 秒上下；
     本地 localhost 是瞬时的，这个坑只有真上线才看得见。

     **踩过的两次弯路，别再走回去：**
     弯路 1（自己 fetch 7 个文件塞 HTTP 缓存）：实测反而更慢，123 秒 vs 100 秒。
       因为 fetch 预载和 MediaPipe 自己那套请求会同时跑，浏览器不会合并，
       等于同一批文件下两遍，互相抢那点可怜带宽。
     弯路 2（把大文件排到队首）：只是让"完成数"好看，总字节没变，
       尾部照样拖一分钟；而且小文件被挤到后面，第三页反而更晚能跑。

     正解：**直接把 iframe 建起来，让 MediaPipe 自己做唯一的那一次下载。**
     提前设 src → heart_ui.js 的 EMBED 分支（v25 已改）会自动 HEART.preload()，
     wasm 和模型就开始拉了；等真进第三页，bootFrame() 看到 src 已存在不会重设，
     相机直接接上同一次下载，一秒都不浪费。

     内存/CPU 代价：iframe 提前起来会多一个 JS 上下文，wasm 编译吃 1~2 秒 CPU。
     掉帧真出现了就把 egg.js 里的触发点从「第一页」挪到「第二页」。 */
  var warmState = { started: false, pending: false };
  function preload() {
    /* 名字沿用 preload，调用方（core.js / egg.js）不用改 */
    if (warmState.started) return;
    if (!FRAME) { warmState.pending = true; return; }  /* DOM 还没解析完，等 init 补 */
    if (FRAME.getAttribute("src")) { warmState.started = true; return; }
    warmState.started = true;
    /* 这里刻意不走 bootFrame()：它会 emit() 状态，
       而这时候 #egg3Page 还没 on，第二页收到 scene:"beating" 会以为第三页开了。 */
    var src = FRAME.getAttribute("data-src") || "./heart.html";
    FRAME.setAttribute("src", src);
  }
  var preloadState = warmState;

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
