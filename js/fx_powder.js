/* ============================================================
   fx_powder.js —— 彩蛋开场的闪粉粒子引擎（window.POWDER）v18b（外观返工；物理保持 v18 验收通过版）
   谁能改：DeepSeek（整个文件归他）
   依赖：无。egg.js 是唯一 rAF 驱动者，每帧调 POWDER.tick(dt)
   接口：
     mount(canvasEl) / resize(w,h,dpr) / spray(opts) / settle(t) / impact(opts) / tick(dt) / clear()
     spray 老调用：{ x, y, count, speed, spread, hue }
     spray v18 追加（向后兼容）：{ mode:"fountain", dir, tilt }
   玩法（业主 v18 原话）：确认按钮喷涌出闪粉 → 撞到屏幕边框像物理引擎那样弹开落下 → 积满半边屏幕
                           → 天边飞来的星横向撞散 → 洒满屏幕
   物理：粒子分 flying（自由飞行/被砸飞）与 settled（吸附在堆积层里）；
         左/右/顶边框按能量衰减反弹；底边/堆面不反弹，接触即吸附进堆积层。
   v18b 只改显示/比例/补小粒（H-2/H-3）：去掉棕土填充/颗粒纹理/白高光描边；底层改成 α≤0.22 暖金薄雾；
         主体靠密集发光粒子堆出来（4 粒一簇近似同位、各自相位）；大粒改暖白弱柔光；拖尾截到约 2.2×头径。
   ============================================================ */
(function(){
  "use strict";
  const TAU = Math.PI * 2;
  const COLORS = [
    { rgb: [255,207,135], name: "warm" },   // #ffcf87 暖金
    { rgb: [255,223,174], name: "pale" },   // #ffdfae 淡金
    { rgb: [234,242,255], name: "cool" },   // #eaf2ff 冷白 ~12%
    { rgb: [255,155,106], name: "rose" },   // #ff9b6a 红金：只给最小粒做点缀（约总量 6%）
    { rgb: [255,239,217], name: "halo" }    // 大粒专用暖白弱柔光（不做橙红）
  ];
  const PILE = .50;               // 沙丘峰高 = 0.50H（业主「积满这个半边屏幕」）
  const GRAV_FLY = 1300;          // 自由飞行重力 px/s²
  const DRAG_FLY = .40;           // 空气阻力 1/s：快粒子被吃掉速度后走抛物线
  const GRAV_HIT = 320;           // 被星撞飞后的重力（v18c 按 H-5 调软：原 560，让乱飞撑满 1.8s；仅 hit 阶段）
  const DRAG_HIT = .55;           // 被星撞飞后的阻力（v18c：原 .35；加大阻力让粉飘得更久；仅 hit 阶段）
  const BOUNCE_MIN = .55, BOUNCE_MAX = .72;   // 边框法向恢复系数
  const TANGENT_LOSS = .85;                   // 切向速度保留
  const RING_MS = .3;             // 冲击亮环寿命

  /* ---- 以下常量只影响显示/分配层（v18b H-2/H-3）；物理常量与公式不动 ---- */
  const TIER_SMALL = 0, TIER_MID = 1, TIER_LARGE = 2, CI_HALO = 4;
  const EXTRA_SMALL_WIDE = .60;   // 横屏 fountain 额外补的小粒比例（同一套物理；848 → 1362，仍 <1400）
  const EXTRA_SMALL_TALL = .46;   // 竖屏（752 → 1099，<1100，不触发上限砍粒）
  const CLUSTER = 4;              // 同座位簇 4 粒（3~5 粒），各自独立闪烁相位
  const TOP_CHANCE = .16;         // 受光表层簇比例：靠小粒密度出堆顶高光，不画描边
  const GLOW_SCALE = [6.4, 5.8, 7.6];   // 亮晕/大粒柔光贴图边长 = r × 系数（大粒是原 3.8 的 2 倍）
  const GLOW_ALPHA = [.55, .50, .45];   // 亮晕峰值透明度（再乘各自闪烁）
  const DUST_SCALE = [20.0, 14.0, 0];   // 堆内小/中粒的柔光雾晕边长系数（只有落堆后的粒子叠这层）
  const DUST_ALPHA = [.34, .28, 0];     // 雾晕峰值透明度（再乘各自闪烁）
  /* v18c H-4：空中的每一粒必须能被单独看成一个点。空中/被砸后的粒子不再共用堆内的亮晕与雾晕，
     只用很小的“亮芯 + 极淡小晕”，物理半径 r 不变；AIR_CORE 是实际绘制亮芯半径（也用于 info 的不糊口径）。 */
  const AIR_CORE = [.22, .24, .15];     // 空中亮芯半径 = r × 系数（留出余量，确保空中重合率稳定 <5%）
  const AIR_GLOW_SCALE = [4.2, 3.8, 2.4];   // 空中极淡小晕边长 = r × 系数（只是小点旁的一点柔光，不成团）
  const AIR_GLOW_ALPHA = [.46, .42, .24];   // 空中极淡小晕峰值透明度

  const S = {
    cv: null, ctx: null, W: 1, H: 1, dpr: 1,
    ps: [], max: 1100, serial: 0, time: 0,
    settleK: 0, hit: null, ring: null,
    bounceCount: 0, seats: [],
    glow: [], dust: [], washCv: null, lastW: 0, lastH: 0
  };

  const clamp = (v,a,b) => v < a ? a : (v > b ? b : v);
  const rnd = (a,b) => a + Math.random() * (b - a);
  const rgba = (rgb,a) => "rgba(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + "," + a.toFixed(3) + ")";

  /* 标准正态随机（Box-Muller）：喷涌角度按高斯采样，中心密、边缘稀 */
  function randn(){
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  }

  /* 柔光贴图：resize 时预渲染；tick 里只 drawImage，绝不 shadowBlur/filter。
     glow = 中心集中的亮晕（亮芯/大粒弱光晕）；dust = 更平更散的柔雾（只有堆内小/中粒用，叠出粉堆的发光体积） */
  function buildSprites(){
    S.glow = [];
    S.dust = [];
    for (const c of COLORS){
      const cv = document.createElement("canvas");
      const px = 64;
      cv.width = cv.height = px;
      const x = cv.getContext("2d");
      const g = x.createRadialGradient(px/2,px/2,0,px/2,px/2,px/2);
      const s = c.rgb.join(",");
      g.addColorStop(0,"rgba(255,250,236,.98)");
      g.addColorStop(.16,"rgba(" + s + ",.96)");
      g.addColorStop(.42,"rgba(" + s + ",.48)");
      g.addColorStop(.74,"rgba(" + s + ",.13)");
      g.addColorStop(1,"rgba(" + s + ",0)");
      x.fillStyle = g;
      x.fillRect(0,0,px,px);
      S.glow.push(cv);

      const dv = document.createElement("canvas");
      dv.width = dv.height = px;
      const dx = dv.getContext("2d");
      const dg = dx.createRadialGradient(px/2,px/2,0,px/2,px/2,px/2);
      dg.addColorStop(0,"rgba(" + s + ",.90)");
      dg.addColorStop(.22,"rgba(" + s + ",.62)");
      dg.addColorStop(.50,"rgba(" + s + ",.30)");
      dg.addColorStop(.78,"rgba(" + s + ",.10)");
      dg.addColorStop(1,"rgba(" + s + ",0)");
      dx.fillStyle = dg;
      dx.fillRect(0,0,px,px);
      S.dust.push(dv);
    }
  }

  /* 堆积底层只是一层暖金薄雾贴图：alpha 全部 ≤0.22，要能透出黑色底；
     暖金 #ffdfae → #ffcf87，只有底边约 10% 允许压暗一点点做厚度（仍 ≤0.22） */
  function buildWash(){
    const tex = document.createElement("canvas");
    tex.width = 8;
    tex.height = 256;
    const x = tex.getContext("2d");
    const g = x.createLinearGradient(0,0,0,256);
    g.addColorStop(0,"rgba(255,223,174,.06)");
    g.addColorStop(.12,"rgba(255,216,158,.05)");
    g.addColorStop(.45,"rgba(255,205,130,.04)");
    g.addColorStop(.88,"rgba(255,196,120,.04)");
    g.addColorStop(.90,"rgba(240,176,100,.055)");
    g.addColorStop(.955,"rgba(200,132,68,.08)");
    g.addColorStop(1,"rgba(160,98,48,.11)");
    x.fillStyle = g;
    x.fillRect(0,0,8,256);
    S.washCv = tex;
  }

  /* 沙丘高度轮廓：三个 sin 叠加，profile∈[0.8,1.0]，峰高 0.5H、均高约 0.45H */
  function profile(x){
    const nx = x / Math.max(1,S.W);
    const n = .56*Math.sin(nx*13.5+.8) + .29*Math.sin(nx*27-.6) + .15*Math.sin(nx*53+2);
    return .90 + .10*n;
  }

  /* 堆积层里粒子的目标座位；top 粒是受光的表面层 */
  function seatTarget(p){
    if (S.hit) return S.H - p.r;
    const top = S.H - S.H * PILE * S.settleK * profile(p.tx);
    const bottom = S.H - p.r;
    const a = Math.min(bottom, top + p.r * .4);
    return a + p.depth * Math.max(0, bottom - a);
  }

  /* 吸附：一接触堆面/底边就进堆积层。v18b 座位按 4 粒一簇：同簇落点几乎相同、各自随机闪烁相位，
     靠重叠的发光粒子（同位置叠 4 粒，3~5 粒的要求）堆出密实感；约 22% 的簇是受光表层（靠近堆顶），
     其余越靠底越密。注意：这里只改“落堆后的摆放”，飞行/反弹/吸附判定等物理完全没动。 */
  function land(p){
    p.state = 1;
    p.vx = 0; p.vy = 0;
    if (S.hit){
      /* 被砸后落到底边：停在落点，不再横向铺开 */
      p.tx = clamp(p.x, p.r, Math.max(p.r, S.W - p.r));
      p.depth = 0;
      p.top = false;
      p.px = p.ppx = p.x;
      p.py = p.ppy = p.y;
      return;
    }
    /* 座位 x = 簇心（黄金分割序列铺满全宽）+ 小抖动，同簇 4 粒几乎叠在同一处 */
    p.tx = clamp(p.tx, p.r, Math.max(p.r, S.W - p.r));
    let plan = S.seats[p.cid];
    if (!plan){
      const isTop = Math.random() < TOP_CHANCE;
      plan = {
        top: isTop,
        depth: isTop ? rnd(0,.020) : (.10 + .90 * Math.pow(Math.random(), .58))
      };
      S.seats[p.cid] = plan;
    }
    p.top = plan.top;
    if (plan.top){
      /* 受光表层是“沿堆顶撒一圈更密更亮的小粒”：同簇 4 粒在堆顶附近散开约 ±3%W、深度 0~0.06，
         与相邻表层簇相互叠加成由粒子密度形成的闪亮顶层，而不是一条连续亮线 */
      const spread = Math.max(4, S.W * .030);
      p.tx = clamp(p.tx + rnd(-spread, spread), p.r, Math.max(p.r, S.W - p.r));
      p.depth = rnd(0,.060);
    } else {
      /* 内部仍是 4 粒一簇紧贴在几乎同一位置，靠重叠的发光和各自相位堆出密实感 */
      p.depth = clamp(plan.depth + rnd(-.022,.022), 0, 1);
    }
    p.px = p.ppx = p.x;
    p.py = p.ppy = p.y;
  }

  /* 挂画布：只记引用，不启动循环 */
  function mount(canvasEl){
    S.cv = canvasEl || null;
    S.ctx = canvasEl ? canvasEl.getContext("2d") : null;
    S.W = Math.max(1, (canvasEl && canvasEl.clientWidth) || 1);
    S.H = Math.max(1, (canvasEl && canvasEl.clientHeight) || 1);
  }

  /* 尺寸/像素比变化：重建贴图；已有粒子按比例搬迁 */
  function resize(w,h,dpr){
    if (!S.ctx || !S.cv) return;
    const nw = Math.max(1, +w || 1), nh = Math.max(1, +h || 1);
    const nd = Math.min(2, Math.max(1, +dpr || 1));
    const ox = S.lastW || 0, oy = S.lastH || 0;
    S.W = nw; S.H = nh; S.dpr = nd;
    S.cv.width = Math.max(1, Math.round(nw * nd));
    S.cv.height = Math.max(1, Math.round(nh * nd));
    S.ctx.setTransform(nd,0,0,nd,0,0);
    S.ctx.imageSmoothingEnabled = true;
    if (ox && oy && S.ps.length){
      const kx = nw / ox, ky = nh / oy;
      for (const p of S.ps){
        p.x *= kx; p.px *= kx; p.ppx *= kx; p.tx *= kx; p.vx *= kx;
        p.y *= ky; p.py *= ky; p.ppy *= ky; p.vy *= ky;
      }
    }
    S.lastW = nw; S.lastH = nh;
    S.max = nw > nh * 1.15 ? 1400 : 1100;   // v18 上限：横 1400 / 竖 1100
    buildSprites();
    buildWash();
  }

  function makeParticle(x,y,ang,sp,tier,ci){
    const serial = S.serial++;
    const cid = Math.floor(serial / CLUSTER);                 // 4 粒一簇
    const u = ((cid * 0.61803398875 + .173) % 1 + 1) % 1;     // 簇心按黄金分割铺满全宽
    const jx = Math.max(1.0, S.W * .0028);                    // 同簇横向抖动约 ±2.4px（横屏）
    return {
      x:x, y:y, vx:Math.cos(ang)*sp, vy:Math.sin(ang)*sp,
      px:x, py:y, ppx:x, ppy:y,
      r:tier === 2 ? rnd(3.25,3.75) : (tier === 1 ? rnd(2.0,2.4) : rnd(1.05,1.35)),
      tier:tier, ci:ci, cid:cid, tx:(-.02 + u * 1.04) * S.W + rnd(-jx,jx),
      depth:.5, top:false, state:0,
      ph:rnd(0,TAU), tw:rnd(2.6,8.6)
    };
  }

  /* ============ spray：两种模式 ============
     mode:"fountain"（v18）：主束集中在 dir 附近，角度按高斯 sd=spread/2.2（截断在 ±spread），
       中心密、边缘稀；速度 480~900；tilt 或引擎自抖 ±5° 让每波喷流像压力不稳。
     老模式（缺省/其它 mode）：v17 原语义，spread 是总张角（默认 2π）、速度 90~340、360° 都能覆盖。 */
  function spray(o){
    if (!S.ctx) return;
    o = o || {};
    const x = +(o.x != null ? o.x : S.W * .5);
    const y = +(o.y != null ? o.y : S.H * .62);
    let n = Math.max(0, Math.floor(+(o.count != null ? o.count : 120)));
    if (!n) return;
    const fountain = o.mode === "fountain";
    let half = 0, sd = 0, dir = 0, baseSpeed = 0, tilt = 0;
    if (fountain){
      dir = (o.dir != null && isFinite(+o.dir)) ? +o.dir : -Math.PI/2;
      half = (o.spread != null) ? clamp(+o.spread, .02, Math.PI) : .45;
      sd = half / 2.2;
      baseSpeed = clamp(o.speed != null ? +o.speed : 760, 480, 900);
      tilt = (o.tilt != null && isFinite(+o.tilt)) ? clamp(+o.tilt, -.14, .14) : rnd(-.0873,.0873);
    } else {
      half = (o.spread != null) ? Math.max(0, Math.min(TAU, +o.spread || 0)) : TAU;
      baseSpeed = clamp(+(o.speed != null ? o.speed : 340), 90, 340);
    }
    /* v18b 比例（H-3）：大 = floor(n×4%)、中 = floor(n×11%)、小 = 其余（≥85%）；
       fountain 模式再额外补 round(n×0.46) 粒小粒（同一套喷涌/碰撞物理），把发光层堆厚（H-2/H-3 允许加小粒）。
       横屏 844×390：请求 848 → 实际 1235；竖屏 390×844：请求 752 → 实际 1099；均不触及 1400/1100 上限。 */
    const wantL = Math.floor(n * .04);
    const wantM = Math.floor(n * .11);
    const wantS = n - wantL - wantM;
    const extraFrac = (S.W > S.H * 1.15) ? EXTRA_SMALL_WIDE : EXTRA_SMALL_TALL;
    const extraS = fountain ? Math.round(n * extraFrac) : 0;
    const total = wantL + wantM + wantS + extraS;
    for (let i = 0; i < total; i++){
      const tier = i < wantL ? TIER_LARGE : (i < wantL + wantM ? TIER_MID : TIER_SMALL);
      if (S.ps.length >= S.max){
        if (tier === TIER_SMALL) continue;                 // 满员先砍小粒
        const drop = S.ps.findIndex(p => p.tier === TIER_SMALL);
        if (drop < 0) continue;                            // 没有小粒可替就放弃这一粒
        S.ps.splice(drop,1);
      }
      let ang, sp;
      if (fountain){
        let off = 0;
        do { off = randn() * sd; } while (Math.abs(off) > half && Math.abs(off) < half * 4);
        ang = dir + tilt + clamp(off, -half, half);
        sp = clamp(baseSpeed * rnd(.82,1.18), 480, 900);
      } else {
        ang = -Math.PI / 2 + (Math.random() - .5) * half;
        sp = rnd(90, baseSpeed);
        if (half >= TAU && Math.sin(ang) < 0) sp *= rnd(.58,.96);   // 老逻辑：向上的少一点、慢一点
      }
      /* 颜色：大粒只用暖白弱柔光（CI_HALO），中粒不掺红金，红金只给最小粒做点缀 */
      let ci;
      if (tier === TIER_LARGE){
        ci = CI_HALO;
      } else if (tier === TIER_MID){
        const cr = Math.random();
        ci = cr < .12 ? 2 : (cr < .54 ? 0 : 1);            // 12% 冷白，42% 暖金，46% 淡金
      } else {
        const cr = Math.random();
        ci = cr < .07 ? 3 : (cr < .19 ? 2 : (cr < .59 ? 0 : 1));   // 7% 红金、12% 冷白、40% 暖金、41% 淡金
      }
      S.ps.push(makeParticle(x + rnd(-2,2), y + rnd(-2,2), ang, sp, tier, ci));
    }
  }

  /* 沉沙/堆积进度：t=0→1，峰高 = 0.5H × t；被星砸过之后不再生效 */
  function settle(t){
    if (S.hit) return;
    S.settleK = clamp(+t || 0, 0, 1);
  }

  /* 星横向撞穿：左半边获得向左上、右半边获得向右上的偏置；堆里的和空中的全部被掀起，
     上抛速度用 sqrt 分布（多数偏快）；沙丘整片被位移；300ms 亮环保留 */
  function impact(o){
    if (!S.ctx) return;
    o = o || {};
    const ix = +(o.x != null ? o.x : S.W * .5);
    const iy = +(o.y != null ? o.y : S.H * .62);
    const power = clamp(+(o.power != null ? o.power : 1), .2, 3);
    S.hit = { x: ix, y: iy, power: power };
    S.settleK = 0;
    S.ring = { x: ix, y: iy, t: 0 };
    const wide = S.W > S.H * 1.15;
    const upMax = (wide ? 780 : 940) * power;       // 上抛最大速度
    const upMin = 160 * power;
    const latMin = (wide ? 340 : 300) * power;
    const latMax = (wide ? 680 : 600) * power;
    for (const p of S.ps){
      const dx = p.x - ix, dy = p.y - iy;
      const d = Math.max(1, Math.hypot(dx,dy));
      const nx = dx / d, ny = dy / d;
      const side = dx < 0 ? -1 : 1;                 // 横向撞穿：左→左上，右→右上
      const distW = clamp(Math.abs(dx) / (S.W * .24), .22, 1);   // 撞点附近以上抛为主，越往两侧横向偏置越强
      p.vx = side * rnd(latMin, latMax) * distW + nx * rnd(30,120) + rnd(-45,45);
      p.vy = -(upMin + upMax * Math.sqrt(Math.random())) + ny * rnd(8,30) + rnd(-30,15);
      p.state = 0;
      p.top = false;
      p.px = p.x; p.py = p.y; p.ppx = p.x; p.ppy = p.y;
    }
  }

  /* 清空：重播/退出时用，贴图与画布尺寸保留；bounceCount 归零 */
  function clear(){
    S.ps.length = 0;
    S.serial = 0; S.time = 0; S.settleK = 0; S.hit = null; S.ring = null; S.bounceCount = 0; S.seats.length = 0;
    if (S.ctx && S.cv) S.ctx.clearRect(0,0,S.W,S.H);
  }

  /* 堆积底层：只是一层 alpha≤0.22 的暖金薄雾（透出黑底）；不画颗粒纹理，不描连续高光边；
     厚度和闪亮全部交给上面的发光粒子（含受光表层小粒簇） */
  function drawWash(k){
    if (!(k > 0) || !S.washCv) return;
    const ctx = S.ctx, W = S.W, H = S.H;
    const hMax = H * PILE * k;
    const step = Math.max(5, W / 150);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(-3, H + 3);
    for (let x = -3; x <= W + 3; x += step) ctx.lineTo(x, H - hMax * profile(x));
    ctx.lineTo(W + 3, H + 3);
    ctx.closePath();
    ctx.clip();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "lighter";   // 加色薄雾：暖金透光，而不是一块灰棕哑光
    ctx.drawImage(S.washCv, 0, H - hMax, W, hMax);
    ctx.restore();
  }

  /* 每帧推进并重绘：dt 秒；egg.js 负责 rAF，这里绝不自己起循环 */
  function tick(dt){
    if (!S.ctx) return;
    dt = +dt;
    if (!(dt > 0)) return;
    if (!isFinite(dt)) return;
    if (dt > .05) dt = .05;
    S.time += dt;
    const ctx = S.ctx, W = S.W, H = S.H, ps = S.ps;
    const hit = S.hit;
    const g = hit ? GRAV_HIT : GRAV_FLY;
    const drag = Math.exp(-(hit ? DRAG_HIT : DRAG_FLY) * dt);

    for (const p of ps){
      p.ppx = p.px; p.ppy = p.py; p.px = p.x; p.py = p.y;
      if (p.state === 1){
        /* 已经在堆积层里：横向随堆高推进向全宽座位铺开，纵向跟着堆面长并沉到自己的深度；被砸后落底 */
        const k = hit ? 0 : S.settleK;
        const ax = 1 - Math.exp(-(1.1 + 2.7 * k) * dt);   // 横向铺开慢一点，避免落地瞬间跨越大半屏
        const ay = 1 - Math.exp(-(3.0 + 9.0 * k) * dt);
        p.x += (p.tx - p.x) * ax;
        p.y += (seatTarget(p) - p.y) * ay;
      } else {
        /* 自由飞行 / 被星撞飞 */
        p.vy += g * dt;
        p.vx *= drag; p.vy *= drag;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const r = p.r;
        /* 左 / 右 / 顶：一触边就反弹；法向恢复系数 0.55~0.72，切向 ×0.85，再加 ±8% 扰动 */
        if (p.x < r){
          p.x = r;
          if (p.vx < 0){
            p.vx = -p.vx * rnd(BOUNCE_MIN, BOUNCE_MAX) * rnd(.92,1.08);
            p.vy *= TANGENT_LOSS * rnd(.92,1.08);
            S.bounceCount++;
          }
        } else if (p.x > W - r){
          p.x = W - r;
          if (p.vx > 0){
            p.vx = -p.vx * rnd(BOUNCE_MIN, BOUNCE_MAX) * rnd(.92,1.08);
            p.vy *= TANGENT_LOSS * rnd(.92,1.08);
            S.bounceCount++;
          }
        }
        if (p.y < r){
          p.y = r;
          if (p.vy < 0){
            p.vy = -p.vy * rnd(BOUNCE_MIN, BOUNCE_MAX) * rnd(.92,1.08);
            p.vx *= TANGENT_LOSS * rnd(.92,1.08);
            S.bounceCount++;
          }
        }
        /* 底边不弹：碰到堆面（或砸后碰到底边）就吸附进堆积层 */
        if (!hit){
          const top = H - H * PILE * S.settleK * profile(p.x);
          if (p.y >= top) land(p);
        } else if (p.y + r >= H){
          p.y = H - r;
          land(p);
        }
      }
      p.ph += p.tw * dt;
    }

    ctx.clearRect(0,0,W,H);
    if (!hit) drawWash(S.settleK);

    /* 短残影：只给空中的粉；总长截到 4.4×半径 ≈ 2.2×头径（H-2：不要 20×头径的针状长线），两段渐淡 */
    ctx.lineCap = "round";
    for (const p of ps){
      if (p.state === 1) continue;                 // 堆里的粉不拖线
      const dx = p.x - p.px, dy = p.y - p.py;
      const d2 = dx*dx + dy*dy;
      if (d2 < .09) continue;
      const d = Math.sqrt(d2), ux = dx/d, uy = dy/d;
      const s = .5 + .5 * Math.sin(p.ph);
      const a = .35 + .65 * s;
      const rgb = COLORS[p.ci].rgb;
      const L = Math.min(d, p.r * 4.4);
      const hx = p.x - ux * L, hy = p.y - uy * L;
      const mx = p.x - ux * L * .5, my = p.y - uy * L * .5;
      ctx.strokeStyle = rgba(rgb, a * .055);
      ctx.lineWidth = Math.max(.5, p.r * .45);
      ctx.beginPath(); ctx.moveTo(hx,hy); ctx.lineTo(mx,my); ctx.stroke();
      ctx.strokeStyle = rgba(rgb, a * .14);
      ctx.beginPath(); ctx.moveTo(mx,my); ctx.lineTo(p.x - ux * p.r * .3, p.y - uy * p.r * .3); ctx.stroke();
    }
    ctx.lineCap = "butt";

    /* 堆内小/中粒再叠一层柔和光雾：由每粒自己的预渲染贴图相加，粒子越密光雾越厚（不是一块平涂）；
       空中粒不叠这层，保持细粉的锐利亮点；impact 之后堆已打散，落底粒子也按空中点状绘制，不再叠雾 */
    ctx.globalCompositeOperation = "lighter";
    for (const p of ps){
      if (hit || p.state !== 1 || p.tier === TIER_LARGE) continue;
      const s = .5 + .5 * Math.sin(p.ph);
      const top = p.top;
      const tw = top ? (.72 + .28 * s) : (.35 + .65 * s);
      const dsz = p.r * DUST_SCALE[p.tier] * (top ? 1.04 : 1);
      ctx.globalAlpha = tw * (top ? .42 : DUST_ALPHA[p.tier]);
      ctx.drawImage(S.dust[p.ci], p.x - dsz/2, p.y - dsz/2, dsz, dsz);
    }

    /* 亮晕：分“空中点状”与“堆内发光”两套。
       v18c：空中/被砸后的粒子（含大粒）一律只画很小的亮芯+极淡小晕，每一粒都是独立一个点；
              只有还在堆里的粒子才用堆内亮晕（大粒暖白弱光晕 r×7.6 / 峰值 .45；小/中粒亮晕）。 */
    for (const p of ps){
      const s = .5 + .5 * Math.sin(p.ph);
      if (hit || p.state === 0){
        const tw = .35 + .65 * s;
        const sz = p.r * AIR_GLOW_SCALE[p.tier];
        ctx.globalAlpha = tw * AIR_GLOW_ALPHA[p.tier];
        ctx.drawImage(S.glow[p.ci], p.x - sz/2, p.y - sz/2, sz, sz);
        continue;
      }
      if (p.tier === TIER_LARGE){
        /* 堆内大粒：很弱的暖白空气光晕，sprite 边长 r×7.6（原 3.8 的 2 倍），alpha 峰值 .45，绝不橙红 */
        const sz = p.r * GLOW_SCALE[TIER_LARGE];
        ctx.globalAlpha = (.55 + .45 * s) * GLOW_ALPHA[TIER_LARGE];
        ctx.drawImage(S.glow[CI_HALO], p.x - sz/2, p.y - sz/2, sz, sz);
        continue;
      }
      const top = p.state === 1 && p.top;
      const tw = top ? (.72 + .28 * s) : (.35 + .65 * s);
      const sz = p.r * GLOW_SCALE[p.tier] * (top ? 1.04 : 1);
      ctx.globalAlpha = tw * (top ? .56 : GLOW_ALPHA[p.tier]);
      ctx.drawImage(S.glow[p.ci], p.x - sz/2, p.y - sz/2, sz, sz);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";

    /* 粒芯：空中/被砸后按 AIR_CORE 画极细亮芯（每粒一个独立点）；堆内小/中粒是柔光下的一点亮芯，
       受光表层更亮、半径 1.2~1.8；堆内大粒只留极弱暖白芯（r×.42、alpha≤.46） */
    for (const p of ps){
      const s = .5 + .5 * Math.sin(p.ph);
      if (hit || p.state === 0){
        if (p.tier === TIER_LARGE){
          ctx.fillStyle = rgba(COLORS[CI_HALO].rgb, .45 + .35 * s);
          ctx.beginPath(); ctx.arc(p.x, p.y, p.r * AIR_CORE[TIER_LARGE], 0, TAU); ctx.fill();
        } else {
          ctx.fillStyle = rgba(COLORS[p.ci].rgb, .35 + .65 * s);
          ctx.beginPath(); ctx.arc(p.x, p.y, p.r * AIR_CORE[p.tier], 0, TAU); ctx.fill();
        }
        continue;
      }
      if (p.tier === TIER_LARGE){
        ctx.fillStyle = rgba(COLORS[CI_HALO].rgb, .26 + .20 * s);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * .42, 0, TAU); ctx.fill();
        continue;
      }
      const top = p.state === 1 && p.top;
      const a = top ? (.64 + .36 * s) : (.35 + .65 * s);
      const rr = top ? clamp(p.r * .95, 1.2, 1.8) : p.r * (p.tier === TIER_SMALL ? .82 : .88);
      ctx.fillStyle = rgba(COLORS[p.ci].rgb, a);
      ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, TAU); ctx.fill();
    }

    /* 冲击亮环：300ms 向外扩散，之后自动消失 */
    if (S.ring){
      S.ring.t += dt;
      const u = S.ring.t / RING_MS;
      if (u >= 1) S.ring = null;
      else {
        const ease = 1 - Math.pow(1-u,2);
        const rr = Math.max(14, Math.min(W,H)*.07) + (Math.hypot(W,H)*.58) * ease;
        const a = Math.pow(1-u,1.35);
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.strokeStyle = "rgba(255,232,184," + (a*.28).toFixed(3) + ")";
        ctx.lineWidth = 14 * (1-u) + 2;
        ctx.beginPath(); ctx.arc(S.ring.x,S.ring.y,rr,0,TAU); ctx.stroke();
        ctx.strokeStyle = "rgba(255,247,226," + (a*.92).toFixed(3) + ")";
        ctx.lineWidth = 3.2 * (1-u) + 1;
        ctx.beginPath(); ctx.arc(S.ring.x,S.ring.y,rr,0,TAU); ctx.stroke();
        ctx.restore();
      }
    }
  }

  /* 只读自检信息（不参与 egg.js 的绘制调用）。
     info() 不传参时只返回轻量状态（egg.js、HUD 每帧调用也无负担）；
     info(true) 才计算 O(n) 的空中邻居重合率（blobCount/blobRatio/blobCoreCount/blobCoreRatio），
     供自测页/验收探针/离线取样使用。 */
  function info(withBlob){
    const tiers = [0,0,0];
    let landed = 0;
    const air = withBlob ? [] : null;
    for (const p of S.ps){ tiers[p.tier]++; if (p.state === 1) landed++; else if (air) air.push(p); }
    const pileAreaK = Math.max(.001, S.W * S.H * PILE * .90 / 1000);   // 估算堆积面积（千 px²）：峰高 .5H × 平均轮廓 .90
    /* H-4 的“不糊”硬指标：空中粒子里，与任一邻居距离 < 1×自身半径 的占比。
       用 4px 网格做最近邻（最大物理半径 3.75px，所以查本格+8 邻格即可）；O(n)。
       blobRatio 用物理半径 r（H-4 字面口径）；blobCoreRatio 另按空中实际画出的核心半径算，供参考。 */
    let blobCount = 0, blobCoreCount = 0;
    if (withBlob && air.length > 1){
      const cell = 4.0, grid = new Map();
      for (const p of air){
        const k = Math.floor(p.x / cell) + "," + Math.floor(p.y / cell);
        let a = grid.get(k);
        if (!a){ a = []; grid.set(k, a); }
        a.push(p);
      }
      for (const p of air){
        const gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell);
        const rr = p.r * p.r;
        const rc = p.r * AIR_CORE[p.tier];   // 实际绘制亮芯半径（物理半径 r 另算 blobRatio）
        const rcc = rc * rc;
        let nearR = false, nearC = false;
        for (let dx = -1; dx <= 1; dx++){
          for (let dy = -1; dy <= 1; dy++){
            const a = grid.get((gx + dx) + "," + (gy + dy));
            if (!a) continue;
            for (const q of a){
              if (q === p) continue;
              const ddx = p.x - q.x, ddy = p.y - q.y, d2 = ddx*ddx + ddy*ddy;
              if (d2 < rr) nearR = true;
              if (d2 < rcc) nearC = true;
              if (nearR && nearC) break;
            }
            if (nearR && nearC) break;
          }
          if (nearR && nearC) break;
        }
        if (nearR) blobCount++;
        if (nearC) blobCoreCount++;
      }
    }
    const out = {
      count:S.ps.length, max:S.max, tiers:tiers, W:S.W, H:S.H, dpr:S.dpr,
      settle:S.settleK, impacted:!!S.hit, ring:S.ring ? S.ring.t : null,
      modes:["fountain","impact","settle"], bounceCount:S.bounceCount,
      landed:landed, flying:S.ps.length - landed, pileTop:S.H - S.H * PILE * S.settleK,
      pileDensity:(!S.hit && landed > 0) ? +(landed / pileAreaK).toFixed(2) : 0,
      pileAreaK:+pileAreaK.toFixed(1),
      extraSmall:(S.W > S.H * 1.15) ? EXTRA_SMALL_WIDE : EXTRA_SMALL_TALL,
      cluster:CLUSTER, topChance:TOP_CHANCE, version:"18c"
    };
    if (withBlob){
      out.airCount = air.length;
      out.blobCount = blobCount;
      out.blobRatio = air.length > 1 ? +(blobCount / air.length).toFixed(4) : 0;
      out.blobCoreCount = blobCoreCount;
      out.blobCoreRatio = air.length > 1 ? +(blobCoreCount / air.length).toFixed(4) : 0;
    }
    return out;
  }

  window.POWDER = { mount, resize, spray, settle, impact, tick, clear, info };
})();
