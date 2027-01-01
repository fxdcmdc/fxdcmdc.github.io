/* ============================================================
   heart.js —— 比心识别（摄像头 + MediaPipe Hands）
   谁能改：DeepSeek
   对外只暴露 window.HEART，契约见 交接_规则.txt【十】：
     HEART.start({ video, constraints }) -> Promise
     HEART.preload() -> Promise<boolean>   （空闲预建模型+小图预热，不碰相机；失败 resolve(false) 不推错误态）
     HEART.stop()                          （同时取消进行中的 preload）
     HEART.isReady() -> bool               （识别可用；不等于相机已打开/画面已出，UI 点亮 is-live 别用它）
     HEART.snapshot() -> HTMLCanvasElement | null   （已水平镜像、无白边）
     HEART.onState = fn(state)                       （最多 6 次/秒）

   实现选型：B 套老版 @mediapipe/hands@0.4.1675469240 + hand_landmark_lite.tflite，
   只用 SIMD wasm，全部资源在 ./models/hands/，不请求任何 CDN。
   采集固定 640×480@30fps（覆盖调用方传的 1280×720：4:3 正好对上相框和导出的 4:3 裁切）。
   检测走 CPU wasm，所以没有 tasks-vision 的 GPU→CPU delegate 重试；
   老版 Hands 在部分机器上会用 WebGL 做图像预处理，不可用时它自己退回 CPU。

   人在画面内：有原生 FaceDetector 就按规则用它的脸框；没有（本机测试浏览器就没有）
   或它运行时报错，按豆包 D-6 附授权改用「手掌 + 手腕」代理 face/faceOK，
   并在 state.faceSource 标记 "native" / "hand-proxy"，不把代理说成真人脸检测。

   比心阈值：D-6 给的起点 a-e 实测命中的是 OK 手势（三指伸直），不是手指比心。
   本文件按实测把“三指伸直”改成“三指自然弯拢”，并补了根部张开/松紧两条保护；
   最终数值和实测数据写在 CFG 注释与 G:\_tmp_s\heart_probe.txt，等豆包确认。
   ============================================================ */

(function () {
  "use strict";

  /* v39：模型改从 Supabase Storage 取。
     实测（2027-01-01 23:5x，本机联通环境）：
       GitHub Pages        28~33 KB/s  →  12.16 MB 要 6~7 分钟
       jsDelivr / fastly   34 KB/s（cdn.jsdelivr.net 与 raw 全部连不上）
       国内 GitHub 代理     0.6~8.3 KB/s，更差
       Supabase Storage    70 KB/s    →  12.16 MB 约 3 分钟
     Supabase 是唯一免实名、又已经配好的后端，所以模型放它上面。
     桶是 public，实测响应头 Access-Control-Allow-Origin: * 、wasm 的
     Content-Type 是 application/webassembly 该有的 application/wasm，跨域能用。
     assetUrl() 原本就认绝对 URL，所以只改这一个常量即可。 */
  var HANDS_DIR = "https://mflubzgtqiyrenjhkaje.supabase.co/storage/v1/object/public/photos/models/hands/";

  /* 本地模型清单（字节）。只用于给用户报加载百分比，不参与识别。 */
  var ASSET_BYTES = {
    "hands.js": 45581,
    "hands_solution_packed_assets_loader.js": 8327,
    "hands_solution_simd_wasm_bin.js": 276479,
    "hands_solution_simd_wasm_bin.wasm": 6026259,
    "hands_solution_packed_assets.data": 4326731,
    "hand_landmark_lite.tflite": 2071408,
    "hands.binarypb": 550
  };
  var ASSET_TOTAL = 0;
  for (var ab in ASSET_BYTES) { if (Object.prototype.hasOwnProperty.call(ASSET_BYTES, ab)) ASSET_TOTAL += ASSET_BYTES[ab]; }
  /* hands.js 由 <script> 载入；loader.js / simd.js 由 hands.js 自己用 <script> 载入。
     这两段小脚本不走 fetch/XHR，载入 hands.js 后先把它们算进基数，百分比不跳变。 */
  var ASSET_JS_BASE = ASSET_BYTES["hands.js"] +
                      ASSET_BYTES["hands_solution_packed_assets_loader.js"] +
                      ASSET_BYTES["hands_solution_simd_wasm_bin.js"];

  /* 判定参数（起点来自 D-6，实测后如调整只改这里，并在自测日志里写最终值） */
  var CFG = {
    captureW: 640,
    captureH: 480,
    captureFps: 30,

    detectGapMs: 80,       /* 两次检测至少隔 80ms（D-6 下限）；真实速率受单帧推理耗时影响，实测约 10fps */
    tickMs: 25,
    emitGapMs: 180,        /* 最多 5.56 次/秒，留余量，满足 ≤6 次/秒 */

    closeRatio: 0.42,      /* a: d(4,8)/palm < 0.42（实测：真实手指比心 / 媒体库 landmark 约 .38；fist .51，OK .10~.15） */
    openFactor: 1.0,       /* b: d(4,8) < d(2,5)（写成 d(4,8) < d(2,5)×1.0） */
    /* b2: 根部张开程度。实测手指比心 d(2,5)/palm 约 .61~.62；双手握拳误判帧只有 .41~.56。
           只比较 d(4,8)<d(2,5) 不够，加这一条挡住握拳/十指交握。 */
    rootSpreadMin: 0.57,
    /* c: 实测修正。D-6 初稿写“其余三指伸直”，但 a+b+c(直) 实测命中的是 OK 手势：
           OK 三指伸直比值 1.30~1.39；真实手指比心三指是弯拢的，比值 .73~.84。
           改成其余三指自然弯拢（指尖到腕 < PIP 到腕），避免把 OK 当比心。 */
    curlFactor: 1.0,
    curlMin: 0.60,         /* 三指要“自然弯拢”：太紧的拳头（<.60）不算 */
    wristMin: 0.15,        /* d: 腕点 x,y 在 [0.15, 0.85] */
    wristMax: 0.85,
    pointMin: 0.02,        /* e: 21 点都在 [0.02, 0.98] */
    pointMax: 0.98,

    confFrames: 6,         /* heartConf = 连续成立帧数 / 6 */
    onFrames: 4,           /* 连续 4 帧成立才把 heart 置 true */
    offFrames: 3,          /* 连续 3 帧不成立才把 heart 置 false */

    warmupTimeoutMs: 20000,/* 冷启动第一帧实测约 6.08s（wasm/图初始化），单独给足时间 */
    detectTimeoutMs: 6000,

    faceMinW: 0.12,
    faceMaxW: 0.60,
    faceCenterMin: 0.15,
    faceCenterMax: 0.85,
    faceEdgeMin: 0.01,
    faceEdgeMax: 0.99
  };

  var handsScriptPromise = null;
  var handsReadyPromise = null;
  var handsInstance = null;
  var faceApiBroken = false;

  /* ---------- 加载进度（外援新增） ----------
     为什么单设一个模块级变量而不是挂在 run 上：preload 发生在 start() 之前，
     那时还没有会话（run=null），但进度条已经要动了。
     loadProgress 语义：0=没开始/失败已复位，0~1=加载中，1=模型就绪且已预热。
     每次变化同步写 CSS 变量 --load（写在 <html> 上），css 的极细进度条只认这个变量，
     这样接线层不用再转发一遍；state 里也带同一字段供程序查询，两处永远一致。 */
  var loadProgress = 0;
  var modelWarmed = false;      /* 首帧推理（图初始化）是否已用小图预热过 */
  var preloadPromise = null;
  var preloadGen = 0;           /* stop() 时 +1，preload 靠它发现自己被取消 */

  function setLoadProgress(v) {
    v = clamp(v, 0, 1);
    /* 加载中只许前进不许倒退：fetch/XHR 两路统计可能先后报到，倒退会让进度条抽搐；
       只有显式复位（传 0 且当前不是 1）才允许归零，失败重试时从头来。 */
    if (v !== 0 && v < loadProgress) v = loadProgress;
    if (v === loadProgress) return;
    loadProgress = v;
    try {
      if (document.documentElement && document.documentElement.style) {
        document.documentElement.style.setProperty("--load", String(v));
      }
    } catch (_) {}
  }

  /* 当前一次「开相机」会话。token 每次 stop/失败都会 +1，所有异步回调都要对 token。 */
  var run = null;

  var pendingResult = null;
  var activeSend = null;
  var sendSeq = 0;

  var emitTimer = null;
  var pendingOut = null;
  var lastEmitAt = 0;

  /* ---------- 小工具 ---------- */
  function now() {
    return (window.performance && typeof window.performance.now === "function")
      ? window.performance.now() : Date.now();
  }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function zeroBox() { return { x: 0, y: 0, w: 0, h: 0 }; }
  function copyBox(b) { return { x: b.x, y: b.y, w: b.w, h: b.h }; }
  function makeError(name, message, cause) {
    var e = new Error(message);
    e.name = name || "Error";
    if (cause) { try { e.cause = cause; } catch (_) {} }
    return e;
  }
  function abortError() { return makeError("AbortError", "相机被关掉了"); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function assetUrl(file) {
    if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(file) || file.charAt(0) === "/") return file;
    return new URL(HANDS_DIR + file, document.baseURI).href;
  }

  function assetNameFromUrl(url) {
    try {
      var pathname = new URL(String(url), document.baseURI).pathname;
      var name = pathname.substring(pathname.lastIndexOf("/") + 1);
      name = decodeURIComponent(name);
      return Object.prototype.hasOwnProperty.call(ASSET_BYTES, name) ? name : "";
    } catch (_) { return ""; }
  }

  function allowedLocation() {
    var secureProto = location.protocol === "https:" ||
      (location.protocol === "http:" &&
       /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(location.hostname));
    return secureProto && (typeof window.isSecureContext === "undefined" || window.isSecureContext);
  }
  function insecureError() {
    return makeError("InsecureContextError", "这一页要在 https 或 localhost 下开");
  }

  /* ---------- 模型加载进度：包一层 fetch/XHR，只统计模型文件，初始化完立即还原 ---------- */
  var capture = {
    active: false, seen: {}, bytes: 0, lastPercent: -1,
    origFetch: null, origOpen: null, origSend: null
  };

  function captureRecompute() {
    if (!capture.active) return;
    var total = ASSET_JS_BASE;
    for (var k in capture.seen) {
      if (Object.prototype.hasOwnProperty.call(capture.seen, k)) total += capture.seen[k];
    }
    if (total < capture.bytes) total = capture.bytes;
    capture.bytes = total;
    var pct = Math.min(99, Math.floor(total * 100 / ASSET_TOTAL));
    /* 字节下载只占总进度的 5%~85%：前面留给脚本载入，后面 15% 留给 wasm 编译/
       initialize + 首帧预热——那段没有字节可数，若下载完就报 100%，条会满格干等好几秒。 */
    setLoadProgress(0.05 + 0.80 * Math.min(1, total / ASSET_TOTAL));
    if (pct !== capture.lastPercent) {
      capture.lastPercent = pct;
      queueState("正在载入识别模型 " + pct + "%…", "wait");
    }
  }
  function captureMark(name, loaded) {
    if (!capture.active || !name) return;
    var known = ASSET_BYTES[name];
    if (!known) return;
    if (!(loaded >= 0)) loaded = known;
    loaded = Math.min(known, loaded);
    var prev = capture.seen[name] || 0;
    if (loaded > prev) {
      capture.seen[name] = loaded;
      captureRecompute();
    }
  }

  function startCapture() {
    if (capture.active) return;
    capture.active = true;
    capture.seen = {};
    capture.bytes = ASSET_JS_BASE;
    capture.lastPercent = -1;

    if (typeof window.fetch === "function") {
      capture.origFetch = window.fetch;
      window.fetch = function (input, init) {
        var url = (typeof input === "string") ? input : ((input && input.url) || "");
        var name = assetNameFromUrl(url);
        var p = capture.origFetch.apply(this, arguments);
        if (!name || !capture.active) return p;
        return p.then(function (res) {
          if (!capture.active || !res || !res.ok) return res;
          try {
            if (res.body && typeof res.body.getReader === "function" && typeof res.clone === "function") {
              var reader = res.clone().body.getReader();
              var loaded = 0;
              (function pump() {
                reader.read().then(function (chunk) {
                  if (chunk && chunk.done) { captureMark(name, ASSET_BYTES[name]); return; }
                  if (chunk && chunk.value) loaded += chunk.value.byteLength || 0;
                  captureMark(name, loaded);
                  pump();
                }, function () { captureMark(name, ASSET_BYTES[name]); });
              })();
            } else {
              captureMark(name, ASSET_BYTES[name]);
            }
          } catch (_) { captureMark(name, ASSET_BYTES[name]); }
          return res;
        });
      };
    }

    if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype) {
      capture.origOpen = XMLHttpRequest.prototype.open;
      capture.origSend = XMLHttpRequest.prototype.send;
      var origOpen = capture.origOpen, origSend = capture.origSend;
      XMLHttpRequest.prototype.open = function (method, url) {
        try { this.__heartAsset = assetNameFromUrl(url); } catch (_) { this.__heartAsset = ""; }
        return origOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function () {
        var xhr = this, name = xhr.__heartAsset;
        if (name && typeof xhr.addEventListener === "function") {
          xhr.addEventListener("progress", function (e) {
            if (e && e.lengthComputable && e.loaded > 0) captureMark(name, e.loaded);
          });
          xhr.addEventListener("load", function () { captureMark(name, ASSET_BYTES[name]); });
        }
        return origSend.apply(this, arguments);
      };
    }
  }

  function stopCapture() {
    if (!capture.active) return;
    capture.active = false;
    try { if (capture.origFetch) window.fetch = capture.origFetch; } catch (_) {}
    try {
      if (capture.origOpen) XMLHttpRequest.prototype.open = capture.origOpen;
      if (capture.origSend) XMLHttpRequest.prototype.send = capture.origSend;
    } catch (_) {}
    capture.origFetch = null;
    capture.origOpen = null;
    capture.origSend = null;
  }

  /* ---------- 状态推送：最多 5.56 次/秒，只保留最新一条 ---------- */
  function heartStateHint(s, faceW) {
    if (s.faceSource === "native") {
      if (!s.face) return { hint: "画面里没看到人，站进来一点", kind: "warn" };
      if (!s.faceOK) {
        if (faceW > 0 && faceW < CFG.faceMinW) return { hint: "离镜头近一点，脸再大一点", kind: "warn" };
        if (faceW > CFG.faceMaxW) return { hint: "离镜头远一点，别只露出半张脸", kind: "warn" };
        return { hint: "人往画面中间站一点，别出画", kind: "warn" };
      }
      if (!s.hands) return { hint: "手抬起来，比个心给我看", kind: "warn" };
    } else {
      /* 没有原生人脸检测：至少看到一只手才认为人在画面里；提示如实引导把手放进画面 */
      if (!s.hands) return { hint: "把手抬到画面里，比个心吧", kind: "warn" };
      if (!s.faceOK) return { hint: "手往画面中间收一点，别出画", kind: "warn" };
    }
    if (!s.heart) return { hint: "拇指和食指比个小心心，其余三指自然收拢", kind: "warn" };
    if (s.heartConf >= 0.75) return { hint: "比心到位了，可以按保存", kind: "ok" };
    return { hint: "有点像了，再稳住一秒", kind: "ok" };
  }

  function baseState() {
    var conf = run ? clamp(run.level / CFG.confFrames, 0, 1) : 0;
    if (conf < 0.001) conf = 0;          /* 只剩 1e-80 这种小数时直接显示 0，别让日志难看 */
    return {
      face: run ? !!run.face : false,
      faceBox: run ? copyBox(run.faceBox) : zeroBox(),
      faceOK: run ? !!run.faceOK : false,
      hands: run ? run.hands : 0,
      heart: run ? !!run.heart : false,
      heartConf: conf,
      loadProgress: loadProgress,
      hint: "",
      kind: "wait",
      faceSource: run ? run.faceSource : "hand-proxy"
    };
  }

  function queueState(hintOverride, kindOverride) {
    var s = baseState();
    if (hintOverride) {
      s.hint = hintOverride;
      s.kind = kindOverride || "wait";
    } else {
      var h = heartStateHint(s, run ? run.faceW : 0);
      s.hint = h.hint;
      s.kind = h.kind;
    }
    pendingOut = s;
    if (emitTimer) return;
    var wait = Math.max(0, CFG.emitGapMs - (now() - lastEmitAt));
    emitTimer = setTimeout(flushState, wait);
  }

  function flushState() {
    emitTimer = null;
    var s = pendingOut;
    pendingOut = null;
    if (!s) return;
    var cb = window.HEART && window.HEART.onState;
    lastEmitAt = now();
    if (typeof cb === "function") {
      try { cb(s); } catch (e) {
        if (window.console && console.warn) console.warn("[heart] onState 回调抛错：", e);
      }
    }
  }

  function clearPendingState() {
    if (emitTimer) { clearTimeout(emitTimer); emitTimer = null; }
    pendingOut = null;
  }

  /* 载入完成那一条要保证用户看到（UI 在 start() 返回后才清掉「正在开相机…」），
     所以按 180ms 间隔等它可发时直接推一次，不算违规加速。 */
  function deliverReadyState(token) {
    clearPendingState();
    var wait = Math.max(0, CFG.emitGapMs - (now() - lastEmitAt));
    return sleep(wait).then(function () {
      if (!run || run.token !== token) throw abortError();
      var s = baseState();
      s.hint = "相机好了，比个心吧";
      s.kind = "wait";
      var cb = window.HEART && window.HEART.onState;
      lastEmitAt = now();
      if (typeof cb === "function") {
        try { cb(s); } catch (e) {
          if (window.console && console.warn) console.warn("[heart] onState 回调抛错：", e);
        }
      }
    });
  }

  /* ---------- 模型：懒加载 hands.js，再建 Hands 实例 ---------- */
  function loadHandsScript() {
    if (window.Hands) return Promise.resolve(window.Hands);
    if (handsScriptPromise) return handsScriptPromise;
    var p = new Promise(function (resolve, reject) {
      var el = document.createElement("script");
      el.src = assetUrl("hands.js");
      el.async = true;
      el.onload = function () {
        if (window.Hands) resolve(window.Hands);
        else reject(new Error("hands.js 载入了，但没找到 Hands"));
      };
      el.onerror = function () { reject(new Error("hands.js 没载进来")); };
      (document.head || document.documentElement).appendChild(el);
    });
    handsScriptPromise = p;
    p.then(null, function () { if (handsScriptPromise === p) handsScriptPromise = null; });
    return p;
  }

  function withTimeout(promise, ms, message) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        reject(makeError("ModelLoadError", message || "识别模型没载进来"));
      }, ms);
      Promise.resolve(promise).then(function (v) {
        if (done) return;
        done = true; clearTimeout(timer); resolve(v);
      }, function (e) {
        if (done) return;
        done = true; clearTimeout(timer); reject(e);
      });
    });
  }

  function ensureModel() {
    if (handsInstance) return Promise.resolve(handsInstance);
    if (handsReadyPromise) return handsReadyPromise;

    var p = (async function () {
      var ctor;
      setLoadProgress(0.02);   /* 阶段 1/4：载 hands.js（小，但先让进度条露头） */
      try {
        ctor = await loadHandsScript();
      } catch (e) {
        throw makeError("ModelLoadError", "识别模型没载进来", e);
      }
      if (typeof ctor !== "function") throw makeError("ModelLoadError", "识别模型没载进来");

      var hands = null;
      startCapture();
      try {
        hands = new ctor({ locateFile: function (file) { return assetUrl(file); } });
        hands.setOptions({
          maxNumHands: 2,
          modelComplexity: 0,              /* 0 → hand_landmark_lite.tflite */
          minDetectionConfidence: 0.6,
          minTrackingConfidence: 0.6,
          selfieMode: false                /* 送的是未镜像原帧；snapshot 再镜像 */
        });
        hands.onResults(function (results) {
          var p = pendingResult;
          if (p) { pendingResult = null; p.resolve(results || {}); }
        });
        await hands.initialize();
        handsInstance = hands;
        setLoadProgress(0.9);  /* 阶段 3/4：wasm 编译+图构建完；剩下 10% 是首帧预热 */
        return hands;
      } catch (e) {
        if (hands) { try { hands.close(); } catch (_) {} }
        throw makeError("ModelLoadError", "识别模型没载进来", e);
      } finally {
        stopCapture();
      }
    })();

    handsReadyPromise = p;
    p.then(null, function () { if (handsReadyPromise === p) handsReadyPromise = null; });
    /* 成功后也清掉，下次直接走 handsInstance；失败时清掉让用户能重试 */
    p.then(function () { if (handsReadyPromise === p) handsReadyPromise = null; }, function () {});
    return p;
  }

  /* ---------- 首帧预热 + preload（外援新增） ----------
     为什么用 160×120 小画布预热而不是等相机帧：
       首帧慢（实测 ~6s）贵在 wasm/计算图第一次推理的初始化，不在输入尺寸；
       MediaPipe 内部本来就会把输入缩到模型尺寸。用一张小黑画布先把这笔
       初始化付掉，start() 后第一帧真实画面就是常规推理速度。
       小图同时省了纹理上传/缩放的开销，预热本身也更快。
       识别不受影响：预热结果直接丢弃（黑图必然无手），不进判定状态。 */
  function warmupModel() {
    if (modelWarmed) { setLoadProgress(1); return Promise.resolve(); }
    var cv = document.createElement("canvas");
    cv.width = 160; cv.height = 120;
    try {
      var c = cv.getContext("2d");
      if (c) { c.fillStyle = "#111318"; c.fillRect(0, 0, cv.width, cv.height); }
    } catch (_) {}
    return sendFrame(cv, CFG.warmupTimeoutMs).then(function () {
      modelWarmed = true;
      setLoadProgress(1);      /* 阶段 4/4：预热完，进度满格（条随即淡出，见 css） */
    });
  }

  /* preload：页面空闲时先把「下载 12MB + wasm 编译 + 首帧预热」这十几二十秒干完，
     用户读文案摆姿势的时间就把最贵的活覆盖了；点「开相机」只剩开相机本身。
     契约：
       · 不碰相机、不弹权限；
       · 幂等：重复调用返回同一个 Promise，已就绪直接 resolve(true)；
       · stop() 可取消：取消后 resolve(false)，不推错误态；
         底层 initialize 无法真正中断，但结果会被丢弃式忽略——实例若已建好会留作缓存，
         下次 start() 直接复用，不白下载（这不是污染，是省流量）；
       · 失败 resolve(false) 且不 queueState(err)：preload 是「顺手帮忙」，
         失败了就当没发生，start() 会走原来的完整加载并正常报错，错误态不被预热污染。 */
  function preload() {
    if (handsInstance && modelWarmed) { setLoadProgress(1); return Promise.resolve(true); }
    if (preloadPromise) return preloadPromise;
    var gen = preloadGen;
    var p = (async function () {
      try {
        await withTimeout(ensureModel(), 300000, "识别模型没载进来");
        if (gen !== preloadGen) return false;          /* 被 stop() 取消 */
        await warmupModel();
        if (gen !== preloadGen) return false;
        /* 没开相机时把提示还给初始文案，别让「正在载入 99%」挂在那儿 */
        if (!run || (!run.running && !run.startPromise)) queueState("按「开相机」开始", "wait");
        return true;
      } catch (e) {
        if (gen !== preloadGen) return false;          /* 取消不是失败，静默 */
        setLoadProgress(0);                            /* 复位进度条，下次从头报 */
        if (!run || (!run.running && !run.startPromise)) queueState("按「开相机」开始", "wait");
        return false;
      } finally {
        if (preloadPromise === p) preloadPromise = null;
      }
    })();
    preloadPromise = p;
    return p;
  }

  /* ---------- 比心判定 ---------- */
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  function isHeartPose(h) {
    if (!h || h.length < 21) return false;

    /* e) 21 点全部在 [0.02, 0.98]（先查，避免拿残缺手算出一堆碰巧的距离） */
    for (var i = 0; i < 21; i++) {
      var q = h[i];
      if (!q || !isFinite(q.x) || !isFinite(q.y)) return false;
      if (q.x < CFG.pointMin || q.x > CFG.pointMax || q.y < CFG.pointMin || q.y > CFG.pointMax) return false;
    }

    var palm = Math.max(dist(h[0], h[5]), dist(h[5], h[17]));
    if (!(palm > 1e-5)) return false;

    var d48 = dist(h[4], h[8]);
    var d25 = dist(h[2], h[5]);

    /* a) 拇指尖和食指尖靠拢 */
    if (!(d48 / palm < CFG.closeRatio)) return false;
    /* b) 指尖相碰、根部张开 */
    if (!(d48 < d25 * CFG.openFactor)) return false;
    if (!(d25 / palm > CFG.rootSpreadMin)) return false;
    /* c) 中指 / 无名指 / 小指自然弯拢（实测修正：伸直的是 OK 手势，不是手指比心） */
    var m = dist(h[0], h[12]) / dist(h[0], h[10]);
    var r = dist(h[0], h[16]) / dist(h[0], h[14]);
    var p = dist(h[0], h[20]) / dist(h[0], h[18]);
    if (!(m > CFG.curlMin && m < CFG.curlFactor)) return false;
    if (!(r > CFG.curlMin && r < CFG.curlFactor)) return false;
    if (!(p > CFG.curlMin && p < CFG.curlFactor)) return false;
    /* d) 腕点在手势中心安全区 */
    if (h[0].x < CFG.wristMin || h[0].x > CFG.wristMax ||
        h[0].y < CFG.wristMin || h[0].y > CFG.wristMax) return false;

    return true;
  }

  /* ---------- 「人在画面内」 ---------- */
  function faceBoxOK(raw) {
    if (!raw || !(raw.w > 0) || !(raw.h >= 0)) return false;
    var cx = raw.x + raw.w / 2, cy = raw.y + raw.h / 2;
    return raw.w >= CFG.faceMinW && raw.w <= CFG.faceMaxW &&
      cx >= CFG.faceCenterMin && cx <= CFG.faceCenterMax &&
      cy >= CFG.faceCenterMin && cy <= CFG.faceCenterMax &&
      raw.x >= CFG.faceEdgeMin && raw.y >= CFG.faceEdgeMin &&
      raw.x + raw.w <= CFG.faceEdgeMax && raw.y + raw.h <= CFG.faceEdgeMax;
  }
  function clampBoxForState(raw) {
    var x0 = clamp(raw.x, 0, 1), y0 = clamp(raw.y, 0, 1);
    var x1 = clamp(raw.x + raw.w, 0, 1), y1 = clamp(raw.y + raw.h, 0, 1);
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }

  /* 没有原生人脸检测时的代理框：取腕 + 掌根（0/1/2/5/9/13/17）的包围盒，向四周扩一圈。
     它表示「手/人在画面里的位置」，不是人脸框；状态里 faceSource 会标 hand-proxy。 */
  function handProxyBox(h) {
    var idx = [0, 1, 2, 5, 9, 13, 17];
    var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    for (var i = 0; i < idx.length; i++) {
      var q = h[idx[i]];
      if (!q || !isFinite(q.x) || !isFinite(q.y)) continue;
      if (q.x < minX) minX = q.x;
      if (q.x > maxX) maxX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.y > maxY) maxY = q.y;
    }
    if (!(maxX >= minX) || !(maxY >= minY)) return null;
    var w0 = maxX - minX, h0 = maxY - minY;
    var pad = 0.07 + 0.38 * Math.max(w0, h0);
    var w = Math.max(0.16, w0 + pad * 2);
    var hh = Math.max(0.16, h0 + pad * 2);
    var cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    return { x: cx - w / 2, y: cy - hh / 2, w: w, h: hh };
  }

  function createNativeFaceDetector() {
    if (faceApiBroken || typeof window.FaceDetector !== "function") return null;
    try {
      var fd = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 2 });
      if (fd && typeof fd.detect === "function") return fd;
    } catch (_) { faceApiBroken = true; }
    return null;
  }

  function applyNativeFaces(boxes) {
    if (!boxes || !boxes.length) {
      run.face = false; run.faceOK = false; run.faceBox = zeroBox(); run.faceW = 0;
      return;
    }
    var best = null, bestArea = -1;
    for (var i = 0; i < boxes.length; i++) {
      var bb = boxes[i] && (boxes[i].boundingBox || boxes[i]);
      if (!bb) continue;
      var width = (typeof bb.width === "number") ? bb.width : bb.w;
      var height = (typeof bb.height === "number") ? bb.height : bb.h;
      if (!(width > 0) || !(height > 0)) continue;
      var area = width * height;
      if (area > bestArea) { bestArea = area; best = { x: bb.x, y: bb.y, width: width, height: height }; }
    }
    var vw = (run.video && run.video.videoWidth) || 0;
    var vh = (run.video && run.video.videoHeight) || 0;
    if (!best || !vw || !vh) {
      run.face = false; run.faceOK = false; run.faceBox = zeroBox(); run.faceW = 0;
      return;
    }
    var raw = { x: best.x / vw, y: best.y / vh, w: best.width / vw, h: best.height / vh };
    run.face = true;
    run.faceW = raw.w;
    run.faceOK = faceBoxOK(raw);
    run.faceBox = clampBoxForState(raw);
  }

  function applyProxyFaces(hands) {
    run.faceSource = "hand-proxy";
    if (!hands.length) {
      run.face = false; run.faceOK = false; run.faceBox = zeroBox(); run.faceW = 0;
      return;
    }
    var chosen = null, chosenOK = false, chosenRaw = null;
    for (var i = 0; i < hands.length; i++) {
      var raw = handProxyBox(hands[i]);
      if (!raw) continue;
      var ok = faceBoxOK(raw);
      if (chosenRaw === null || (ok && !chosenOK)) {
        chosenRaw = raw;
        chosenOK = ok;
        chosen = clampBoxForState(raw);
        if (ok) break;
      }
    }
    if (!chosen) {
      run.face = true; run.faceOK = false; run.faceBox = zeroBox(); run.faceW = 0;
      return;
    }
    run.face = true;
    run.faceOK = chosenOK;
    run.faceBox = chosen;
    run.faceW = chosenRaw.w;
  }

  /* ---------- 单帧检测 ---------- */
  function sendFrame(video, timeoutMs) {
    /* 同一时间只发一帧。上一会话还没回来的帧先等它结束，再发这一帧的新请求；
       不把旧结果当成新会话的结果用。 */
    if (activeSend) {
      return activeSend.then(function () { return sendFrame(video, timeoutMs); },
                             function () { return sendFrame(video, timeoutMs); });
    }
    var id = ++sendSeq;
    var limit = timeoutMs || CFG.detectTimeoutMs;
    var inner = new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        settle(makeError("DetectTimeoutError", "识别超时"));
      }, limit);
      function settle(err, res) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (pendingResult && pendingResult.id === id) pendingResult = null;
        if (err) reject(err); else resolve(res);
      }
      pendingResult = {
        id: id,
        resolve: function (r) { settle(null, r); },
        reject: function (e) { settle(e); }
      };
      var sp;
      try {
        sp = handsInstance.send({ image: video });
      } catch (e) {
        settle(e);
        return;
      }
      Promise.resolve(sp).then(function () {
        /* 老版 Hands 正常会在 send 完成前回调 onResults；给异步回调留一点余量 */
        setTimeout(function () {
          if (!done && pendingResult && pendingResult.id === id) {
            settle(makeError("DetectTimeoutError", "识别结果没返回"));
          }
        }, 500);
      }, function (e) { settle(e); });
    });
    activeSend = inner.then(function (r) { activeSend = null; return r; },
                            function (e) { activeSend = null; throw e; });
    return activeSend;
  }

  /* 把一帧的手势结果转成 hands / heart / heartConf 的累积状态，同时返回原始手列表供人脸代理用 */
  function scoreHands(results) {
    var list = results && results.multiHandLandmarks;
    var hands = [];
    if (list && list.length) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].length >= 21) hands.push(list[i]);
      }
    }
    run.hands = hands.length;

    var anyHeart = false;
    for (var j = 0; j < hands.length; j++) {
      if (isHeartPose(hands[j])) { anyHeart = true; break; }
    }

    /* 时间平滑（外援改，单帧阈值一个没动）：
       原逻辑要求「连续 4 帧成立」才点亮，中间只要抖一帧（landmark 噪声、
       指尖恰好擦过 closeRatio）就清零重数，真实比心时提示会反复横跳。
       改成最近 confFrames(6) 帧的滑动窗口计数 + 滞回：
         · 未点亮时：窗口内 ≥ onFrames(4) 帧成立 → 点亮（容忍 2 帧抖动）；
         · 已点亮时：窗口内成立帧掉到 < offFrames(3)… 即 ≤2 才熄灭，
           进出门槛不同（4 进 / 2 出），临界姿势不会一闪一闪。
       heartConf = 窗口内成立帧 / 6，和原来「连续帧/6」同量纲，
       UI 的 0.75「到位」线不用改。识别率只升不降：单帧判据原样，
       只是不再要求帧帧连续。 */
    if (!run.recent) run.recent = [];
    run.recent.push(anyHeart ? 1 : 0);
    if (run.recent.length > CFG.confFrames) run.recent.shift();
    var hit = 0;
    for (var k = 0; k < run.recent.length; k++) hit += run.recent[k];
    run.level = hit;
    if (anyHeart) {
      run.goodFrames = Math.min(1000000, run.goodFrames + 1);
      run.badFrames = 0;
    } else {
      run.goodFrames = 0;
      run.badFrames = Math.min(1000000, run.badFrames + 1);
    }
    if (!run.heart && hit >= CFG.onFrames) run.heart = true;
    else if (run.heart && hit < CFG.offFrames) run.heart = false;
    return hands;
  }

  async function detectFrame(token) {
    var video = run && run.video;
    if (!video) return;

    var fd = run.faceDetector;
    var facePromise = null;
    if (fd) {
      facePromise = Promise.resolve().then(function () { return fd.detect(video); }).then(
        function (boxes) { return { ok: true, boxes: boxes || [] }; },
        function (err) { return { ok: false, error: err }; }
      );
    }

    var results;
    try {
      results = await sendFrame(video);
    } catch (e) {
      if (token !== run.token || !run.running) return;
      run.gap = 500;                       /* 出错后降速，别每 90ms 打一次日志 */
      if (now() - run.lastErrorAt > 1500) {
        run.lastErrorAt = now();
        queueState("识别出错了，先关掉相机再开一次", "err");
      }
      return;
    }
    if (token !== run.token || !run.running) return;

    var faceInfo = null;
    if (facePromise) {
      faceInfo = await facePromise;
      if (token !== run.token || !run.running) return;
      if (faceInfo && faceInfo.ok === false) {
        /* 原生 FaceDetector 在这台机器上跑不起来：本次及以后退回手势代理 */
        run.faceDetector = null;
        faceApiBroken = true;
        run.faceSource = "hand-proxy";
        faceInfo = null;
      }
    }

    run.gap = CFG.detectGapMs;
    var hands = scoreHands(results);

    if (faceInfo && faceInfo.ok) {
      run.faceDetector = fd;              /* 上一轮若还在，保持 */
      run.faceSource = "native";
      applyNativeFaces(faceInfo.boxes);
    } else {
      applyProxyFaces(hands);
    }

    run.hasDetection = true;
    queueState();
  }

  /* ---------- 摄像头 ---------- */
  function cameraError(e) {
    var n = (e && e.name) || "";
    if (n === "NotAllowedError" || n === "PermissionDeniedError") {
      return makeError(n, "没拿到摄像头权限，请在浏览器里允许一下", e);
    }
    if (n === "NotFoundError" || n === "DevicesNotFoundError") {
      return makeError(n, "没找到摄像头", e);
    }
    if (n === "NotReadableError" || n === "TrackStartError") {
      return makeError(n, "摄像头被别的程序占用了，先关掉它再试", e);
    }
    if (n === "OverconstrainedError" || n === "ConstraintNotSatisfiedError") {
      return makeError(n, "摄像头不支持 640×480，换一台再试", e);
    }
    if (n === "SecurityError") return makeError(n, "这一页要在 https 或 localhost 下开", e);
    if (n === "AbortError") return makeError(n, "相机被关掉了", e);
    return makeError(n || "CameraError", "相机没打开" + (e && e.message ? "：" + e.message : ""), e);
  }

  function getCameraStream() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      return Promise.reject(makeError("NotSupportedError", "这个浏览器开不了相机，换个新版浏览器试试"));
    }
    /* 固定覆盖 UI 传的 1280×720：D-6 要求 640×480@30，检测只吃这一路；
       4:3 与相框 / 导出裁切一致。ideal 让不支持的设备仍能开，不自断后路。 */
    var c = {
      audio: false,
      video: {
        width: { ideal: CFG.captureW },
        height: { ideal: CFG.captureH },
        aspectRatio: { ideal: CFG.captureW / CFG.captureH },
        frameRate: { ideal: CFG.captureFps, max: CFG.captureFps },
        facingMode: "user"
      }
    };
    return navigator.mediaDevices.getUserMedia(c).catch(function (e) { throw cameraError(e); });
  }

  function stopTracks(stream) {
    if (!stream || typeof stream.getTracks !== "function") return;
    try {
      var tracks = stream.getTracks();
      for (var i = 0; i < tracks.length; i++) { try { tracks[i].stop(); } catch (_) {} }
    } catch (_) {}
  }

  function waitUntil(ms, token, predicate) {
    return new Promise(function (resolve) {
      var start = now();
      (function step() {
        if (!run || token !== run.token) return resolve(false);
        var ok = false;
        try { ok = predicate(); } catch (_) {}
        if (ok) return resolve(true);
        if (now() - start >= ms) return resolve(false);
        setTimeout(step, 50);
      })();
    });
  }

  function waitForPresentedFrame(video, token, timeoutMs) {
    return new Promise(function (resolve) {
      var done = false, id = null, timer = null;
      var supportsRvfc = typeof video.requestVideoFrameCallback === "function";
      function finish(ok) {
        if (done) return;
        done = true;
        if (id !== null && typeof video.cancelVideoFrameCallback === "function") {
          try { video.cancelVideoFrameCallback(id); } catch (_) {}
        }
        clearTimeout(timer);
        clearInterval(watch);
        resolve(ok);
      }
      var watch = setInterval(function () {
        if (!run || token !== run.token) return finish(false);
        if (!supportsRvfc && video.readyState >= 2 && video.videoWidth > 0 && video.currentTime > 0) {
          run.hasFrame = true;
          finish(true);
        }
      }, 30);
      timer = setTimeout(function () { finish(false); }, timeoutMs || 3000);
      if (supportsRvfc) {
        try {
          id = video.requestVideoFrameCallback(function () {
            if (run && token === run.token) run.hasFrame = true;
            finish(true);
          });
        } catch (_) { /* 交给超时和 watch 兜底 */ }
      }
    });
  }

  async function attachStream(video, stream, token) {
    try {
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      if (video.setAttribute) {
        video.setAttribute("muted", "");
        video.setAttribute("playsinline", "");
        video.setAttribute("autoplay", "");
      }
    } catch (_) {}
    video.srcObject = stream;

    if (typeof video.play === "function") {
      try {
        await video.play();
      } catch (e) {
        if (!run || token !== run.token) throw abortError();
        if (!(video.readyState >= 2)) {
          throw makeError((e && e.name) || "VideoNotReadyError", "相机画面没出来", e);
        }
      }
    }
    if (!run || token !== run.token) throw abortError();

    var ready = await waitUntil(8000, token, function () {
      return video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
    });
    if (!run || token !== run.token) throw abortError();
    if (!ready) throw makeError("VideoNotReadyError", "相机画面没出来");

    var framed = await waitForPresentedFrame(video, token, 3000);
    if (!run || token !== run.token) throw abortError();
    if (framed) {
      run.hasFrame = true;
    } else if (video.readyState >= 2 && video.videoWidth > 0 && video.currentTime > 0) {
      run.hasFrame = true;
    } else {
      throw makeError("VideoNotReadyError", "相机画面没出来");
    }
  }

  /* ---------- 会话生命周期 ---------- */
  function newRun(video) {
    return {
      token: 0,                  /* 由 start() 接着号 */
      startPromise: null,
      running: false, cameraReady: false, modelReady: false,
      video: video, stream: null,
      timer: null, detecting: false, activeDetectToken: 0,
      lastDetectAt: 0, lastFrameTime: -1, gap: CFG.detectGapMs,
      hasFrame: false, hasDetection: false,
      faceSource: "hand-proxy", faceDetector: null,
      face: false, faceOK: false, faceBox: zeroBox(), faceW: 0,
      hands: 0, heart: false, level: 0, goodFrames: 0, badFrames: 0, recent: [],
      lastErrorAt: -1e9
    };
  }

  function resetDetection() {
    if (!run) return;
    run.face = false; run.faceOK = false; run.faceBox = zeroBox(); run.faceW = 0;
    run.hands = 0; run.heart = false; run.level = 0; run.recent = [];
    run.goodFrames = 0; run.badFrames = 0;
    run.hasDetection = false;
    run.gap = CFG.detectGapMs;
    run.detecting = false;
  }

  function stopLoop() {
    if (run && run.timer) { clearInterval(run.timer); run.timer = null; }
  }

  function cleanupMedia() {
    stopLoop();
    stopCapture();
    clearPendingState();
    if (!run) return;
    if (run.video) {
      try { if (run.video.pause) run.video.pause(); } catch (_) {}
    }
    if (run.stream) stopTracks(run.stream);
    if (run.video) {
      try { if (run.video.srcObject === run.stream) run.video.srcObject = null; } catch (_) {}
    }
    run.stream = null;
    run.video = null;
    run.running = false;
    run.cameraReady = false;
    run.modelReady = false;
    run.faceDetector = null;
    run.faceSource = "hand-proxy";
    run.lastFrameTime = -1;
    resetDetection();
  }

  /* isReady() = 识别可用（相机在跑 + 模型就绪），不是"相机已打开/画面已出"的指示。
     相机的 is-live 由 UI 看 video.readyState / 自己的 cameraOn 决定；start() 期间、
     preload 期间、stop() 之后这里都是 false。别拿它当相机开关用（D-9，豆包实测踩过）。 */
  function isReady() {
    return !!(run && run.running && run.modelReady && handsInstance);
  }

  function snapshot() {
    if (!run || !run.running || !run.hasFrame) return null;
    var v = run.video;
    if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return null;
    var w = v.videoWidth, h = v.videoHeight;
    var cv = document.createElement("canvas");
    cv.width = w; cv.height = h;
    var c = cv.getContext("2d");
    if (!c) return null;
    c.save();
    c.translate(w, 0);
    c.scale(-1, 1);              /* 水平镜像：存下来和 CSS 里看到的一致 */
    c.drawImage(v, 0, 0, w, h);
    c.restore();
    return cv;
  }

  function tick(token) {
    if (!run || token !== run.token || !run.running || run.detecting || activeSend) return;
    var v = run.video;
    if (!v || v.readyState < 2 || !v.videoWidth) return;
    var t = now();
    if (t - run.lastDetectAt < run.gap) return;
    /* video.currentTime 变了才送检；暂停或重复帧不浪费算力 */
    if (v.currentTime === run.lastFrameTime) return;
    run.lastFrameTime = v.currentTime;
    run.lastDetectAt = t;
    run.detecting = true;
    run.activeDetectToken = token;
    detectFrame(token).then(function () {
      if (run && token === run.token) run.detecting = false;
    }, function (e) {
      if (run && token === run.token) run.detecting = false;
      if (window.console && console.warn) console.warn("[heart] 检测异常：", e);
    });
  }

  function startLoop(token) {
    if (run.timer) clearInterval(run.timer);
    run.lastDetectAt = 0;
    run.lastFrameTime = -1;
    run.gap = CFG.detectGapMs;
    run.detecting = false;
    run.timer = setInterval(function () { tick(token); }, CFG.tickMs);
    tick(token);
  }

  async function runSession(token, video) {
    try {
      /* 1) 相机（先要权限，用户马上看到反应；模型随后懒加载） */
      var stream = await getCameraStream();
      if (!run || token !== run.token) { stopTracks(stream); throw abortError(); }
      run.stream = stream;
      await attachStream(video, stream, token);
      if (!run || token !== run.token) throw abortError();
      run.cameraReady = true;

      /* 2) 人脸检测优先原生；没有就明确走手势代理 */
      var fd = createNativeFaceDetector();
      if (fd) { run.faceDetector = fd; run.faceSource = "native"; }
      else { run.faceDetector = null; run.faceSource = "hand-proxy"; }

      /* 3) 模型（只在 start() 里懒加载；带百分比等待提示） */
      queueState("正在载入识别模型…", "wait");
      var model;
      try {
        /* v25 修：这里原来是 60000（60 秒）。
           线上实测：GitHub Pages 对国内只有 30~70KB/s，这套模型 gzip 后 7.66MB，
           首次要下 75~250 秒 —— 60 秒必然超时，于是不管等多久都报「识别模型没载进来」。
           本地 localhost 是瞬时的，所以这个坑在本地一万年也测不出来。
           放宽到 5 分钟，期间进度条一直在走，用户看得见它在动。
           下面 ensureModel 那处 preload 的超时同步改了。 */
        model = await withTimeout(ensureModel(), 300000, "识别模型没载进来");
      } catch (e) {
        if (e && e.name === "ModelLoadError") throw e;
        throw makeError("ModelLoadError", "识别模型没载进来", e);
      }
      if (!run || token !== run.token) throw abortError();
      if (!model) throw makeError("ModelLoadError", "识别模型没载进来");
      /* 4) 预热：冷启动第一帧实测约 6s（wasm/图首次推理），把它算进「载入完成」里，
            免得刚说「相机好了」又卡 6 秒没有状态。
            外援改：预热改用 160×120 小画布（见 warmupModel 注释），且 preload()
            已经预热过时整段跳过——这正是 preload 省下的那几秒。
            预热后补一帧真实画面打分，让「相机好了」那条状态带着真实 hands 数。 */
      queueState("正在准备识别模型…", "wait");
      resetDetection();
      var warmResults;
      try {
        if (!modelWarmed) await warmupModel();
        if (!run || token !== run.token) throw abortError();
        warmResults = await sendFrame(video, CFG.detectTimeoutMs);
      } catch (e) {
        if (e && e.name === "AbortError") throw e;
        throw makeError("ModelLoadError", "识别模型没载进来", e);
      }
      if (!run || token !== run.token) throw abortError();
      run.gap = CFG.detectGapMs;
      scoreHands(warmResults);
      run.hasDetection = true;

      /* 5) 相机好了：先把这条状态推给 UI（UI 在 start() 返回后才清掉它的等待文案），再开始 8~12fps 检测 */
      run.modelReady = true;
      run.running = true;
      await deliverReadyState(token);
      if (!run || token !== run.token) throw abortError();
      startLoop(token);
    } catch (e) {
      if (run && token === run.token) {
        /* 失败时把相机放掉，避免 UI 停在「没开」但摄像头还亮着 */
        cleanupMedia();
        if (run) run.token++;             /* 让这条错误提示不被当作正常会话继续用 */
        var msg = (e && e.name === "ModelLoadError") ? "识别模型没载进来"
          : ((e && e.message) || "相机没打开");
        queueState(msg, "err");
      }
      throw e;
    }
  }

  function start(options) {
    if (!allowedLocation()) return Promise.reject(insecureError());
    if (run && run.startPromise) return run.startPromise;
    if (run && run.running) return Promise.resolve();

    var opts = options || {};
    var video = opts.video || document.getElementById("cam");
    if (!video) return Promise.reject(makeError("VideoError", "没找到相机画面"));
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      return Promise.reject(makeError("NotSupportedError", "这个浏览器开不了相机，换个新版浏览器试试"));
    }

    if (!run) run = newRun(video);
    else {
      /* 上一次失败/停掉留下的空壳，清干净再开 */
      stopLoop();
      stopCapture();
      clearPendingState();
      run.stream = null;
      run.running = false; run.cameraReady = false; run.modelReady = false;
      run.video = video;
      run.faceDetector = null;
      resetDetection();
    }
    run.token++;
    var token = run.token;
    run.video = video;
    run.hasFrame = false;

    queueState("正在开相机…", "wait");

    var p = runSession(token, video);
    run.startPromise = p;
    var clear = function () { if (run && run.startPromise === p) run.startPromise = null; };
    p.then(clear, clear);
    return p;
  }

  function stop() {
    preloadGen++;              /* 取消进行中的 preload（见 preload 契约注释） */
    preloadPromise = null;
    if (run) {
      run.token++;
      run.startPromise = null;
    }
    cleanupMedia();
  }

  /* ---------- 对外唯一入口 ---------- */
  var prevOnState = (window.HEART && typeof window.HEART.onState === "function") ? window.HEART.onState : null;
  window.HEART = {
    start: start,
    preload: preload,
    stop: stop,
    isReady: isReady,
    snapshot: snapshot,
    onState: prevOnState
  };
})();
