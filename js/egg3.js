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
      GIFT = null, LID = null, CARD = null, AUDIO = null, EXIT = null, NEXT = null;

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
  var VER = "33";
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
      /* v31：轮询这条路只拿到时间戳。先试着从 iframe 里把图捞出来，
         捞到了就走"放大预览 → 关掉弹盒"那条正路；捞不到才退回直接弹盒。 */
      offerPreview(pickFramePic());
    }, GUARD_MS);
  }

  function showGift() {
    if (!GIFT) return;
    st.busy = false;
    GIFT.classList.add("is-show");
    GIFT.setAttribute("aria-hidden", "false");
    setScene("gift");
  }

  /* ---- v31：拍完先放大看（业主本轮新增）----------------------------------- */
  /* 业主原话：拍完先把照片放大到中间给他看，让他选「再拍一张」还是「保存一张」，
     等他叉掉了，礼物盒才冒出来。
     放大这一层在**父页**（js\picview.js + css\preview.css），
     iframe 只负责拍、只负责把图递上来；它自己那张相纸在嵌入模式下不再显示。 */
  var previewUrl = 0;

  /* ---------- v36：一张照片两处落地 ----------
     业主原话：「只要你拍了，无论保不保存，它都会存在那个网页上面，
     我能通过管理员那个入口去查看到他们谁拍了照片。」

     顺序是刻意的：**先本机、后云端**。
       本机（IndexedDB）毫秒级，写进去就等于这张「成了」；
       云端（Supabase 欧洲节点）实测 400~870ms，还可能失败。
     云端要是先失败、再卡住流程，人就会觉得「点完没反应」。
     所以云端永远是「扔出去就不管」，成功了再回头给本机那条打记号。

     还有一个坑：轮询兜底那条路（pickFramePic）只拿得到 blob: 地址、
     拿不到 Blob 本体。没有 Blob 就没法上传，只能存本机 —— 这是已知取舍，
     正常路径（iframe postMessage 递 blob）不受影响。 */
  function shotWho() {
    /* 优先**现读输入框**，不依赖 init() 里那次事件绑定。
       线上实测踩过：绑定在 GitHub Pages 上没接住（同一份代码在 127.0.0.1 却正常），
       拍照那一刻直接读 DOM 最保险 —— 多一层兜底，总比整张照片退化成「匿名」好。 */
    try {
      var el = global.document && global.document.getElementById("egg3WhoIn");
      if (el) {
        var v0 = String(el.value || "").replace(/[\s\r\n]+/g, " ").trim().slice(0, 12);
        if (v0) return v0;
      }
    } catch (e) {}
    try {
      if (global.SHOT_WHO) {
        var s = String(global.SHOT_WHO).replace(/[\s\r\n]+/g, " ").trim();
        if (s) return s.slice(0, 12);
      }
    } catch (e) {}
    try {
      var ls = localStorage.getItem("ny27-who");
      if (ls) return String(ls).slice(0, 12);
    } catch (e) {}
    return "匿名";
  }

  function saveShot(blob) {
    if (!blob || !blob.size) return;
    var who = shotWho();

    var localP = null;
    try {
      if (global.ADMIN && global.ADMIN.save) localP = global.ADMIN.save(blob, { who: who });
    } catch (e) { localP = null; }

    if (!(global.PHOTO_CLOUD && global.PHOTO_CLOUD.ready)) return;

    var cloudP = null;
    try { cloudP = global.PHOTO_CLOUD.upload(blob, who); } catch (e) { return; }

    if (localP && localP.then) {
      localP.then(function (id) {
        cloudP.then(function (res) {
          try {
            if (id !== null && id !== undefined && global.PHOTO_STORE && global.PHOTO_STORE.markCloud) {
              global.PHOTO_STORE.markCloud(id, res.url, res.name);
            }
          } catch (e) {}
        }).catch(function () { /* 传不上去就留在本机，下次开站补传 */ });
      }).catch(function () {});
    } else {
      cloudP.catch(function () {});
    }
  }

  function offerPreview(p) {
    var url = (p && p.url) || "";
    var blob = (p && p.blob) || null;
    if (blob && !blob.size) blob = null;             /* 空壳 Blob 一概当没有 */

    /* v32：**只有在 url 缺失时才拿 Blob 去造**。
       旧版是无条件优先用 Blob 造，结果踩了个大坑：跨窗口递过来的 Blob 在部分浏览器
       （尤其 iOS/Safari 的嵌入场景）会变成 0 字节空壳，造出来的 URL 能设进 <img>，
       但画出来是空白 —— 业主看到的就是「拍完点了保存，照片根本没跳出来」。
       iframe 自己那个 blob: 地址是同源的，父页 <img> 可以直接显示，比转手可靠得多。 */
    if (!url && blob) {
      try { url = URL.createObjectURL(blob); } catch (e) { blob = null; }
    }
    var ownUrl = !!(url && blob && url !== p.url);   /* 这个 URL 是我造的，关闭时要撤 */
    if (!url) { armGift(320); return; }              /* 真没图，别把流程卡在这儿 */

    if (!global.PICVIEW || typeof global.PICVIEW.open !== "function") {
      armGift(320);                                  /* 预览层没加载，退回老流程 */
      return;
    }

    /* v36：存一份（本机必成 + 云端尽力）。业主的要求是「拍完就存，
       保不保存都存」，所以这一步放在预览之前，人还没点任何按钮就已经落库了。 */
    saveShot(blob);

    if (previewUrl) { try { URL.revokeObjectURL(previewUrl); } catch (e) {} }
    previewUrl = ownUrl ? url : 0;

    global.PICVIEW.open({ url: url, blob: blob }, {
      onAgain: function () {
        /* 再来一张：**不给礼物盒**，页面和 iframe 一起复位 */
        if (previewUrl) { try { URL.revokeObjectURL(previewUrl); } catch (e) {} }
        previewUrl = 0;
        backToBeating();
        tellFrame({ type: "reset" });
      },
      onSave: function () {
        /* v32：**这里不再弹礼物盒**。
           业主的流程是「拍照 → 照片跳出来 → 我选再拍一张 / 就这样 →
           我自己把照片叉掉 → 礼物盒才出来」。
           旧版在 onSave 里 armGift，等于一点保存盒子就顶上来，
           人还没看清自己的照片，观感是「保存完照片就没了」。
           现在保存只负责存一份，关预览才走 onClose 那条弹盒。 */
      },
      onClose: function () {
        /* 叉掉 / 点蒙版 / Esc：当成"看完了"，放礼物盒 */
        if (previewUrl) { try { URL.revokeObjectURL(previewUrl); } catch (e) {} }
        previewUrl = 0;
        armGift(360);
      }
    });
  }

  /* 轮询兜底只拿得到时间戳、拿不到 Blob，就从 iframe 里把图捞出来。
     父页和 iframe 同源，resultImg 的 blob: 地址可以直接给父页的 <img> 用。 */
  function pickFramePic() {
    if (!FRAME) return null;
    var w;
    try { w = FRAME.contentWindow; } catch (e) { return null; }
    if (!w) return null;
    var img = null;
    try { img = w.document.getElementById("resultImg"); } catch (e) { return null; }
    if (!img || !img.src || img.src.indexOf("blob:") !== 0) return null;
    return { url: img.src, blob: null };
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
      /* v29：纸出来了才给「下一页」。人还没读完信就摆个"下一页"在底下，
         等于催人走，节奏不对。 */
      if (NEXT) {
        NEXT.classList.add("is-show");
        NEXT.setAttribute("aria-hidden", "false");
      }
    }, CARD_DELAY);
  }

  /* ---- 下一页：进年度总结（v29）------------------------------------------- */
  function goSum() {
    var S = global.SUM;
    if (!S || typeof S.open !== "function") {
      /* 年度总结还没加载好（js\sum.js 归 DeepSeek，还没交付时就是这个状态）。
         不弹错、不跳白屏，什么都不做 —— 少一个按钮比多一个报错强。 */
      return;
    }
    close();
    try { S.open(); } catch (e) {}
    /* 从总结页「回去」时回到这一页的礼物场景，别让人重新拍一遍比心。 */
    try {
      S.onExit = function () { open(); showGift(); };
    } catch (e) {}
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
    /* v29：每次进来都把「下一页」收回，等纸真的升起来再给 */
    if (NEXT) {
      NEXT.classList.remove("is-show");
      NEXT.setAttribute("aria-hidden", "true");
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
  /* 回到"还没拍"的样子：盒子收回去、纸收回去、下一页收回去。
     v31 把这段从 heart:retry 分支里抽出来，因为父页的预览层也要用（点「再来一张」）。 */
  function backToBeating() {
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
    if (NEXT) {
      NEXT.classList.remove("is-show");
      NEXT.setAttribute("aria-hidden", "true");
    }
    setScene("beating");
  }

  function onMessage(e) {
    var d = e.data;
    if (!d || typeof d !== "object") return;

    /* v33：**不再用 e.source !== FRAME.contentWindow 来筛消息**。
       这是本轮 bug 的真正元凶，实测数据在 _临时 的 peek_dbg 里：
       明明就是自家 iframe 发的消息（blob 17173B、url 正常），
       可 e.source === iframe.contentWindow 却返回 false ——
       headless Edge 上如此，真机某些浏览器同样如此。
       旧写法于是把每条真消息全丢了，只剩 800ms 轮询兜底；
       而兜底只拿得到时间戳、拿不到图，最后就退化成一弹礼物盒、照片不现身。

       现在只认私有 type 前缀 "heart:"（外部页面不可能知道这几个字符串），
       足够安全，也不依赖任何 WindowProxy 比较。 */
    if (String(d.type).indexOf("heart:") !== 0) return;

    if (d.type === "heart:saved") {
      /* v31：拍到了，但**先不弹礼物盒**。
         先把他这张照片放大到屏幕中间，让他挑「再来一张」还是「保存这张」，
         等他关掉预览，礼物盒才出来（业主本轮原话）。 */
      st.lastSaved = d.at || Date.now();
      offerPreview(d);

    } else if (d.type === "heart:retry") {
      /* 里面点了「再来一张」：礼物盒收回去，回到 beating。 */
      backToBeating();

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
    NEXT  = $("sumGo");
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

    /* v37：署名 —— 走 document 级事件委托，不押在 init() 的执行时机上。
       实测过：直接把监听器绑在元素上，本地 127.0.0.1 能用，
       线上 GitHub Pages 却没接住（派发 input 后值一直没写进去）。
       委托到 document 之后两种环境都能收到。 */
    if (!global.__whoBound) {
      global.__whoBound = true;
      var putWho = function (v) {
        global.SHOT_WHO = v;
        try {
          if (v) localStorage.setItem("ny27-who", v);
          else localStorage.removeItem("ny27-who");
        } catch (e) {}
      };
      document.addEventListener("input", function (e) {
        var t = e.target;
        if (!t || String(t.id || "").indexOf("egg3WhoIn") < 0) return;
        putWho(String(t.value || "").replace(/[\s\r\n]+/g, " ").trim().slice(0, 12));
      }, true);

      /* 上次填过的名字自动回填，免得每次重打 */
      var fillWho = function () {
        var el = $("egg3WhoIn");
        if (!el || el.value) return;
        var w = "";
        try { w = localStorage.getItem("ny27-who") || ""; } catch (e) {}
        if (w) { el.value = w; global.SHOT_WHO = w; }
      };
      fillWho();
      setTimeout(fillWho, 600);
      document.addEventListener("DOMContentLoaded", fillWho);
    }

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

    if (NEXT) {
      NEXT.addEventListener("click", function (e) {
        e.stopPropagation();
        goSum();
      });
    }

    global.addEventListener("message", onMessage);

    /* v28：轮询兜底一起点上。它自己会因为 st.open 为 false 空转，开销可以忽略；
       比起"进了第三页才起定时器"，这样少一处容易忘的状态。 */
    startGuard();

    /* 冷启动时 preload() 可能比 DOM 解析更早被调用（core.js 首屏空闲就喊了），
       那时 fetch 不依赖 DOM，其实不用补；这里只保证 DOM 一好就把预载踢起来。 */
    if (preloadState.started) { /* 已经在跑，什么都不用做 */ }

    /* v33：**首屏就开始偷偷下模型**（业主 2027-01-01 实测：国内直连 GitHub Pages
       只有 ~66KB/s，12MB 的识别模型要 3~4 分钟。等进了第三页才下，人只能盯着
       「正在载入识别模型 2%」干等，观感就是「点了开相机一点用都没有」。）
       现在只要不是省流量模式，进站就地就开始下；走口令 → 喷粉 → 青蛙 → 哭笑脸
       那 1~2 分钟动画，正好把下载吃掉大半，到第三页通常已经好了。
       预载失败一律静默 —— 它只是提速，永远不能变成故障源。 */
    if (!preloadState.started &&
        !(navigator.connection && navigator.connection.saveData)) {
      if (typeof requestIdleCallback === "function") {
        requestIdleCallback(function () { preload(); }, { timeout: 3000 });
      } else {
        setTimeout(function () { preload(); }, 1200);
      }
    }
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
  /* v39：预载也走 Supabase（与 js\heart.js 的 HANDS_DIR 保持一致）。
     原来这里是相对路径 models/hands/，也就是 GitHub Pages，
     实测只有 28~33 KB/s，12 MB 要六分多钟；换 Supabase 后约 70 KB/s，
     三分钟左右。两个文件必须同源，否则浏览器不会复用同一份缓存，会下两遍。 */
  var MODEL_BASE = "https://mflubzgtqiyrenjhkaje.supabase.co/storage/v1/object/public/photos/models/hands/";
  var MODEL_FILES = [
    MODEL_BASE + "hands_solution_packed_assets.data",
    MODEL_BASE + "hands_solution_simd_wasm_bin.wasm",
    MODEL_BASE + "hand_landmark_lite.tflite",
    MODEL_BASE + "hands_solution_simd_wasm_bin.js",
    MODEL_BASE + "hands.js",
    MODEL_BASE + "hands_solution_packed_assets_loader.js",
    MODEL_BASE + "hands.binarypb"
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
