/* ============================================================
   heart_ui.js —— 比心页的接线层（v1.1，2027-01-01）
   谁能改：豆包
   它干这几件事：
     1. 开局做环境体检：https / localhost？微信内置？有没有摄像头 API？竖着拿没？
     2. 按按钮 → 调 window.HEART.start() / .stop()，出错时翻译成人话
     3. 收 HEART 推上来的 state → 更新那行小字 + 相框状态
     4. 保存按钮 → window.HEART_PIC.build() 拿成品 canvas → <img> → 下载/长按
   不知道 HEART 内部怎么实现（那是 DeepSeek 的 js\heart.js），
   也不知道相框长什么样（那是千问的 css\heart.css）。

   window.HEART 契约（DeepSeek 必须实现，见 交接_规则.txt【十】）：
     HEART.start({video, constraints}) -> Promise，成功后开始逐帧检测
     HEART.stop()
     HEART.isReady() -> bool
     HEART.snapshot() -> HTMLCanvasElement ｜ null
         // 已经镜像好的纯相机画面（跟用户在相框里看到的一致），不含任何白边
     HEART.onState = function(state){}
   state = {
     face: bool, faceOK: bool,
     hands: int,
     heart: bool, heartConf: 0~1,
     hint: "……",                    // 可选：DeepSeek 想自己给文案就给
     kind: "ok"|"warn"|"wait"|"err"
   }
   ============================================================ */

(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };

  var el = {
    cam: $("cam"), idle: $("polaroidIdle"), flash: $("flash"),
    polaroid: $("polaroid"), hint: $("hint"), hintText: $("hintText"),
    btnStart: $("btnStart"), btnShot: $("btnShot"),
    result: $("result"), resultImg: $("resultImg"), resultTip: $("resultTip"),
    btnDownload: $("btnDownload"), btnBack: $("btnBack"),
    rotateTip: $("rotateTip"), capDate: $("capDate")
  };

  var state = { running: false, cameraOn: false, last: null, busy: false, block: null, notice: null };

  /* ============================================================
     嵌入模式（v24，豆包加）
     比心页现在多了一个身份：被彩蛋第三页用 iframe 装进去（#egg3Frame）。
     靠 window.self !== window.top 就能判断，不用父页传参 —— 单独双击
     启动比心页.bat 打开时 self === top，行为一个字都不变。

     嵌入模式下只有三条差别：
       1) 不自动预载模型 —— 父页进第三页才设 iframe 的 src，它自己会管下载时机；
          这里再抢跑一次，等于父页的懒加载白做了。
       2) 相机由父页发消息来开（{type:'boot'}），不是自动开 —— iframe 里弹权限框
          容易把人吓一跳，等页面真出现了再要。
       3) 存下照片 / 要求重拍这两个动作，要 postMessage 告诉父页，
          父页才知道该弹礼物盒了。
     没有这三条，单独打开 heart.html 的老路径行为完全一致。
     ============================================================ */
  var EMBED = (function () {
    try { return window.self !== window.top; } catch (e) { return true; }
  })();

  /* 嵌入时给 <html> 挂个记号，css\heart.css 里可以写 html.is-embed 的窄宽布局。
     比心页整页布局是按"独占一屏"设计的，塞进第三页左边那半屏会太挤，
     所以要有一套窄版规则（千问的活，我这边只负责把记号挂上）。 */
  if (EMBED) { document.documentElement.classList.add("is-embed"); }

  /* 给父页递消息。地址用 "*"：部署后同源，本地 http 调试也同源，
     但 file:// 预览时 origin 是 "null"，写死域名会失败。父页只认 type 字段。 */
  function notify(type, payload) {
    if (!EMBED) return;
    try {
      var msg = { type: type };
      if (payload) { for (var k in payload) { if (Object.prototype.hasOwnProperty.call(payload, k)) msg[k] = payload[k]; } }
      window.parent.postMessage(msg, "*");
    } catch (e) { /* 父页可能已经关了，吞掉 */ }
  }

  var PREFERRED = {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    facingMode: "user"
  };

  var UA = navigator.userAgent || "";
  var IS_IOS = /iPad|iPhone|iPod/.test(UA) ||
               (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
  var IS_WECHAT = /MicroMessenger/i.test(UA);
  var IS_ANDROID = /Android/i.test(UA);

  /* ============================================================
     一、环境体检
     这几条决定了「点了开相机也白点」，所以**提前**说，别等报错。
     ============================================================ */
  function envCheck() {
    if (IS_WECHAT) {
      return { kind: "err", tip: "微信里开不了相机", text: "点右上角「···」，选「在浏览器中打开」" };
    }
    var secure = location.protocol === "https:" ||
                 /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    if (!secure) {
      return { kind: "err", tip: "这个地址拿不到相机", text: "要 https 或 localhost 才给开相机" };
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return { kind: "err", tip: "这个浏览器太旧了", text: "换个新版 Chrome 或 Safari 打开" };
    }
    return null;
  }

  /* getUserMedia 的报错翻译。业主不是程序员，必须说人话。 */
  function explainError(e) {
    var n = (e && (e.name || e.code)) || "";
    if (n === "NotAllowedError" || n === "PermissionDeniedError") {
      return "相机权限被拦了，点地址栏旁边的小锁，允许相机";
    }
    if (n === "NotFoundError" || n === "DevicesNotFoundError") {
      return "这台设备没找到摄像头";
    }
    if (n === "NotReadableError" || n === "TrackStartError") {
      return "相机被别的 App 占着，先关掉它再试";
    }
    if (n === "OverconstrainedError") {
      return "相机不支持这个分辨率，换一台再试";
    }
    if (n === "SecurityError") {
      return "浏览器不让开相机（要 https 或 localhost）";
    }
    if (!n && !navigator.mediaDevices) {
      return "这个浏览器不支持开相机";
    }
    return "相机没打开" + (e && e.message ? "：" + e.message : "（未知原因）");
  }

  /* ============================================================
     二、提示文案：state → 那行小字
     顺序就是「先顾人，再顾手，最后才管比心成没成」，
     业主原话：「要确保这个手指的比心和人物都在画面内」。
     ============================================================ */
  function composeHint(s) {
    if (!s) return { text: "按「开相机」开始", kind: "wait" };
    if (!s.face) return { text: "画面里没看到人，站进来一点", kind: "warn" };
    if (!s.faceOK) return { text: "离远一点，别只露出半张脸", kind: "warn" };
    if (!s.hands) return { text: "手抬起来，比个心给我看", kind: "warn" };
    if (!s.heart) return { text: "手再靠近一点，拇指和食指要碰在一起", kind: "warn" };
    if (s.heartConf >= 0.75) return { text: "比心到位了，可以按保存", kind: "ok" };
    return { text: "有点像了，再稳住一秒", kind: "ok" };
  }

  /* 一次性提示（报错、正在开相机…）。它比 state 优先，用过的下一次成功启动就清掉，
     否则 state 一来就把「相机没打开」顶成「手抬起来」，人就看不到为什么失败了。 */
  function say(text, kind) {
    state.notice = { text: text, kind: kind || "wait" };
    render();
  }

  var loadingSince = 0;
  var loadTrack = null; /* v40：按实测速率算剩余时间，别再甩一句固定的「2~4 分钟」糊人 */

  function render() {
    var s = state.last;
    var h;
    /* notice 只压两种情况：① 还没有任何 state（相机没开始推）；② 它是 err（失败原因必须让人看见）。
       进度类的 wait 一律让位给 HEART 推来的百分比 —— 否则「正在开相机…」会把
       「正在载入识别模型 42%…」整整盖住二十几秒，人只会以为页面卡死了。 */
    if (state.notice && (state.notice.kind === "err" || !s)) h = state.notice;
    else if (state.block) h = state.block;
    else h = (s && s.hint) ? { text: s.hint, kind: s.kind || "wait" } : composeHint(s);

    /* v40：12MB 模型首次要下几分钟，光甩百分比人会以为卡死。
       现在按「实测速率」算剩余分钟数，并说明下完会存在手机里、下次秒开。 */
    if (/载入识别模型/.test(h.text)) {
      if (!loadingSince) { loadingSince = Date.now(); loadTrack = null; }
      var pm = h.text.match(/(\d+)%/);
      var pct = pm ? Number(pm[1]) : -1;
      if (pct >= 8 && pct < 100) {
        if (!loadTrack || pct < loadTrack.p0) loadTrack = { p0: pct, t0: Date.now() };
      }
      if (Date.now() - loadingSince > 6000 && h.text.indexOf("还需") < 0) {
        var extra = "…首次约 3~6 分钟，下完后存在手机里，下次秒开";
        if (loadTrack && pct >= 12) {
          var elapsedMs = Date.now() - loadTrack.t0;
          var dp = pct - loadTrack.p0;
          if (elapsedMs > 5000 && dp > 0) {
            var eta = (100 - pct) * elapsedMs / dp / 1000;
            var tail = eta < 25 ? "还需约 " + Math.max(3, Math.round(eta)) + " 秒"
                     : "还需约 " + Math.max(1, Math.round(eta / 60)) + " 分钟";
            extra = "…" + tail + "（下完后存在手机里，下次秒开）";
          }
        }
        h = { text: h.text.replace(/…*\s*$/, "") + extra, kind: h.kind };
      }
    } else {
      loadingSince = 0;
      loadTrack = null;
    }

    if (el.hintText.textContent !== h.text) el.hintText.textContent = h.text;
    el.hint.className = "heart-hint is-" + h.kind;

    var ok = !!(!state.block && s && s.face && s.faceOK && s.hands > 0);
    /* is-live 跟着「画面真的有帧了」走，不等 start() 返回：
       模型那 12MB 要载十几二十秒，这段里相机其实早就出画面了，
       却一直不点亮，人会以为相机压根没开。 */
    el.polaroid.classList.toggle("is-live", !!(state.running || state.cameraOn));
    el.polaroid.classList.toggle("is-heart", !!(s && s.heart && state.running));
    el.btnShot.disabled = !ok;
  }

  /* ============================================================
     三、横屏提醒
     只在「触屏 + 窄屏 + 竖着」时盖上来。桌面窗口宽>高不该被打扰。
     ============================================================ */
  function checkOrient() {
    /* v24：被嵌在第三页里时不弹这张——
       第三页整页已经有横屏检测（主站那一层），而且 iframe 一旦被父页缩小成竖长条，
       这里会误判"用户竖着拿手机"把「把手机横过来」盖上去，实拍就是这样翻车的。 */
    if (EMBED) { if (el.rotateTip) el.rotateTip.style.display = "none"; return false; }
    var touch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    var w = innerWidth, h = innerHeight;
    var narrow = Math.min(w, h) <= 600;
    var portrait = h > w * 1.06;
    var need = !!touch && narrow && portrait;
    el.rotateTip.style.display = need ? "flex" : "none";
    if (need && state.running) stop();
    return need;
  }

  /* ============================================================
     四、开 / 关相机
     ============================================================ */
  function setStartLabel() {
    el.btnStart.textContent = state.running ? "关相机" : "开相机";
    el.btnStart.classList.toggle("is-on", state.running);
  }

  async function start() {
    if (state.block) { say(state.block.tip + "：" + state.block.text, "err"); return; }
    if (!window.HEART || typeof window.HEART.start !== "function") {
      say("识别模块还没就位（等 js/heart.js）", "err");
      return;
    }
    state.busy = true;
    el.btnStart.disabled = true;
    say("正在开相机…", "wait");
    try {
      await window.HEART.start({ video: el.cam, constraints: PREFERRED });
      state.running = true;
      state.cameraOn = true;
      state.notice = null;                   /* 开成了，把「正在开相机」擦掉，交回给 state */
      el.idle.classList.add("is-hidden");
    } catch (e) {
      state.running = false;
      state.cameraOn = false;
      el.idle.classList.remove("is-hidden");  /* 失败要退回空态，不能让一张死画面留在相框里 */
      say(explainError(e), "err");
      return;
    } finally {
      state.busy = false;
      el.btnStart.disabled = false;
      setStartLabel();
      render();
    }
  }

  function stop() {
    try { if (window.HEART && window.HEART.stop) window.HEART.stop(); } catch (e) {}
    state.running = false;
    state.cameraOn = false;
    state.last = null;
    state.notice = null;
    el.idle.classList.remove("is-hidden");
    el.polaroid.classList.remove("is-heart", "is-live");
    setStartLabel();
    render();
  }

  el.btnStart.addEventListener("click", function () {
    if (state.busy) return;
    if (state.running) stop(); else start();
  });

  /* ============================================================
     五、接 state
     ============================================================ */
  function bindState() {
    if (!window.HEART) return;
    window.HEART.onState = function (s) {
      state.last = s;
      /* 能收到 state 就说明相机那一段已经过了（heart.js 只在 cameraReady 之后才 queueState），
         再拿 video.readyState 兜一道，确认真有帧，才把空态心收掉。 */
      if (!state.cameraOn && el.cam && el.cam.readyState >= 2) {
        state.cameraOn = true;
        el.idle.classList.add("is-hidden");
        notify("heart:ready");            /* v24：相机真出帧了，父页可以把小提示换活跃态 */
      }
      render();
    };
  }

  /* ============================================================
     六、保存
     ============================================================ */
  function shoot() {
    if (!window.HEART_PIC) { say("导出模块还没就位（等 js/heart_export.js）", "err"); return; }
    if (!window.HEART || !window.HEART.snapshot) { say("识别模块还没就位", "err"); return; }

    el.flash.classList.remove("is-fire");
    void el.flash.offsetWidth;               /* 强制重排，让快门闪能重播 */
    el.flash.classList.add("is-fire");

    /* 快门声：audio.js 合成的那声「咔嚓」，跟白光同时出来。
       只在这里播快门；成片后的「叮」由父页（彩蛋第三页）收到 heart:saved 时统一播，
       两边各播一个，别在同一层重复，否则同一个音会叠两遍。 */
    if (window.AUDIO && window.AUDIO.play) window.AUDIO.play("shutter", { gain: 0.95 });

    var canvas;
    try {
      canvas = window.HEART_PIC.build();
    } catch (e) {
      say("照片没拼出来：" + (e && e.message ? e.message : "未知原因"), "err");
      return;
    }
    if (!canvas) { say("现在没有画面可以拍", "warn"); return; }

    canvas.toBlob(function (blob) {
      if (!blob) { say("照片生成失败", "err"); return; }

      if (el.resultImg.src && el.resultImg.src.indexOf("blob:") === 0) {
        URL.revokeObjectURL(el.resultImg.src);         /* 上一张别留着占内存 */
      }
      var url = URL.createObjectURL(blob);
      el.resultImg.src = url;

      /* iOS / 微信内置浏览器不认 <a download>，只能长按存；
         安卓 Chrome 与桌面直接给下载按钮，少一步长按。 */
      if (IS_IOS || IS_WECHAT) {
        el.btnDownload.style.display = "none";
        el.resultTip.textContent = "长按这张图，保存到相册";
      } else {
        el.btnDownload.style.display = "";
        el.btnDownload.href = url;
        el.btnDownload.download = "比心-" + (window.HEART_PIC.today ? window.HEART_PIC.today() : "2027") + ".png";
        el.resultTip.textContent = IS_ANDROID
          ? "点「下载这张」，或者长按图片保存"
          : "点「下载这张」，或者右键另存为";
      }

      /* v31：嵌入模式（彩蛋第三页的 iframe）里**不在这里摆相纸**。
         业主本轮要求：拍完先把照片放大到屏幕中间，让他在父页上选
         「再来一张」还是「保存这张」，等他关掉预览，礼物盒才冒出来。
         所以这张图交给父页去放大，iframe 只负责拍、只负责把图递上去。
         单独打开 heart.html（非嵌入）时还是老样子，自己把相纸摆出来。 */
      if (!EMBED) el.result.classList.add("is-show");

      /* v28：先落一个同源可见的标记，再发消息。
         父页（彩蛋第三页）除了听 postMessage，还会轮询这个时间戳——
         有些浏览器（尤其 iOS 上的嵌入场景）会把 iframe 发出去的消息吞掉，
         只靠 postMessage 的话表现就是「照片存好了、礼物盒永远不出现」。
         标记必须在 notify 之前写，这样即便 postMessage 这一步炸了也能兜住。
         v31 起这个标记只代表"拍到了"，不再等于"可以弹礼物盒"：
         父页收到之后要先放大预览，用户关掉预览才轮到礼物盒。 */
      window.__HEART_SAVED = Date.now();

      /* v24：存下来了，告诉父页。
         v31：把图本身（Blob）一起递上去。父页拿这份 Blob 自己造一个 URL，
         往后就算 iframe 里点「再来一张」把它自己那个 blob 撤了，父页那张也不会变黑。 */
      notify("heart:saved", {
        at: window.__HEART_SAVED,
        name: el.btnDownload.download || "比心.png",
        tip: el.resultTip ? el.resultTip.textContent : "",
        blob: blob,
        url: url
      });
    }, "image/png");
  }

  el.btnShot.addEventListener("click", shoot);

  el.btnBack.addEventListener("click", function () {
    el.result.classList.remove("is-show");
    /* v28：重拍就把标记清掉，否则父页的轮询兜底会以为"还是这张已存"，下次不弹。 */
    window.__HEART_SAVED = 0;
    setTimeout(function () {
      if (el.resultImg.src && el.resultImg.src.indexOf("blob:") === 0) {
        URL.revokeObjectURL(el.resultImg.src);
      }
      el.resultImg.removeAttribute("src");
      el.btnDownload.removeAttribute("href");
    }, 300);
    /* v24：要重拍，父页得把礼物盒收回去（否则盒子一直杵在取景窗边上挡手） */
    notify("heart:retry");
  });

  /* ============================================================
     七、开机
     ============================================================ */
  if (el.capDate && window.HEART_PIC && window.HEART_PIC.today) {
    el.capDate.textContent = window.HEART_PIC.today();
  }

  state.block = envCheck();
  bindState();
  setStartLabel();
  render();
  checkOrient();

  /* 空闲预载模型（外援加）：接线在 UI 层而不是 heart.js 内部，理由是
     只有 UI 知道环境体检结果——微信里/非 https 时点了也开不了相机，
     就别白白下载 12MB 模型；省流量模式（saveData）同理跳过。
     用 requestIdleCallback 等浏览器空闲再跑，不抢首屏渲染；
     不支持的浏览器退回延迟 800ms。preload 失败是静默的（resolve(false)），
     这里不用 catch 报错，用户点「开相机」时 start() 会正常加载并报错。 */
  (function schedulePreload() {
    if (state.block) return;
    /* v25 踩坑回退：这一行一度改成"嵌入时也抢跑"，结果是线上比心页直接废掉 ——
       抢跑（HEART.preload）和用户点「开相机」时的 HEART.start 会同时去拉同一批模型，
       状态错乱，最后报「相机没载进来」，干等 4 分钟也救不回来。
       结论：**嵌入模式下不要抢跑**，老老实实等用户点「开相机」再开始。
       要优化第三页的等待，只能从模型体积或下载源下手，不能在加载时序上玩花样。 */
    if (EMBED) return;                 /* v24/v25：被嵌在第三页里时不抢跑，等父页发 boot */
    var conn = navigator.connection;
    if (conn && conn.saveData) return;
    if (!window.HEART || typeof window.HEART.preload !== "function") return;
    var kick = function () { try { window.HEART.preload(); } catch (e) {} };
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(kick, { timeout: 2500 });
    } else {
      setTimeout(kick, 800);
    }
  })();
  addEventListener("resize", checkOrient);
  addEventListener("orientationchange", function () { setTimeout(checkOrient, 120); });

  /* 页面藏起来就把相机放掉，省电，也避免 iOS 回来后黑屏 */
  document.addEventListener("visibilitychange", function () {
    if (document.hidden && state.running) stop();
  });

  /* ============================================================
     八、嵌入模式的消息口（v24）
     父页（#egg3Page）发三种话：boot 开相机 / reset 复位 / stop 关相机。
     非嵌入时这段完全不生效，单开比心页的老路径一点不受影响。
     ============================================================ */
  if (EMBED) {
    addEventListener("message", function (e) {
      var d = e.data;
      if (!d || typeof d !== "object" || !d.type) return;

      if (d.type === "boot") {
        if (!state.running && !state.busy) start();
      } else if (d.type === "stop") {
        if (state.running) stop();
      } else if (d.type === "reset") {
        /* 复位到"还没拍"的样子：相纸收回去、相机若开着就关掉 */
        el.result.classList.remove("is-show");
        el.polaroid.classList.remove("is-heart", "is-live");
        setTimeout(function () {
          if (el.resultImg.src && el.resultImg.src.indexOf("blob:") === 0) {
            URL.revokeObjectURL(el.resultImg.src);
          }
          el.resultImg.removeAttribute("src");
          el.btnDownload.removeAttribute("href");
        }, 300);
        if (state.running) stop();
      }
    });
  }

  /* 暴露给调试用（真机排查时能在控制台看到体检结果） */
  window.HEART_UI = { envCheck: envCheck, isIOS: IS_IOS, isWeChat: IS_WECHAT, isAndroid: IS_ANDROID, embed: EMBED };
})();
