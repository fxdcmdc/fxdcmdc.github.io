/* ============================================================
   fireworks.js —— 首屏烟花 + 第二页爆炸粒子，全部绘制
   谁能改：DeepSeek（烟花只归它，第二页重做就在这里做）
   依赖：core.js（#fw/#still/#ig 的画布元素与状态变量要先声明）
   ============================================================ */

/* ============================================================
   烟花
   ============================================================ */
const cv = $("fw");
const ctx = cv.getContext("2d");
const stillCv = $("still");
const sctx = stillCv.getContext("2d", { alpha: false });
const REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const PALETTE = [[240,192,96],[255,214,140],[224,86,60],[255,255,255],[126,206,196]];
const WHITE = "255,255,255";

let W = 0, H = 0, DPR = 1;
let rockets = [];
let sparks = [];
let rafId = null;
let lastLaunch = 0;
let nextGap = 900;


function resizeCanvas(){
  DPR = Math.min(2, window.devicePixelRatio || 1);
  W = cv.clientWidth; H = cv.clientHeight;
  [cv, stillCv].forEach((c) => {
    c.width = Math.max(1, Math.round(W * DPR));
    c.height = Math.max(1, Math.round(H * DPR));
  });
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  sctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, W, H);
  drawStill();
}

let igDust = [];
function makeDust(){
  igDust = [];
  const n = Math.round(Math.min(60, Math.max(24, igW / 22)));
  for (let i = 0; i < n; i++){
    igDust.push({
      x: Math.random() * igW,
      y: Math.random() * igH,
      r: rand(0.5, 1.7),
      vy: -rand(0.05, 0.26),
      vx: rand(-0.08, 0.08),
      ph: Math.random() * Math.PI * 2,
      sp: rand(0.5, 1.6)
    });
  }
}

function drawDust(now){
  if (!igDust.length) return;
  igCtx.globalCompositeOperation = "lighter";
  for (let i = 0; i < igDust.length; i++){
    const d = igDust[i];
    d.y += d.vy;
    d.x += d.vx;
    if (d.y < -6){ d.y = igH + 6; d.x = Math.random() * igW; }
    const a = 0.05 + 0.1 * (0.5 + 0.5 * Math.sin(now * 0.0009 * d.sp + d.ph));
    igCtx.fillStyle = "rgba(255,214,150," + a.toFixed(3) + ")";
    igCtx.beginPath();
    igCtx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
    igCtx.fill();
  }
  igCtx.globalCompositeOperation = "source-over";
}

function sizeIg(){
  igW = page2El.clientWidth || window.innerWidth;
  igH = page2El.clientHeight || window.innerHeight;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  igCv.width = Math.round(igW * dpr);
  igCv.height = Math.round(igH * dpr);
  igCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  makeDust();
  measureAnchors();
}

/* P0 第二页升空烟花（DeepSeek）：筒口喷发 → 顶点停顿 → 高空五层爆炸 */
const P0_COL = {
  white: [255,255,255], warm: [255,247,228],
  gold: [255,224,168], red: [255,90,74], core: [255,106,82], wand: [255,214,140], glow: [255,178,96]
};
const P0_SPR = new Map();
const P0_HALO = new Map();
let p0FlashSpr = null;
let p0Show = null;
let p0Dt = 1;

/* 64px 径向光点：中心白热、边缘透明，只在首次用到时离屏画一次 */
function p0Sprite(rgb){
  const key = rgb.join(",");
  let c = P0_SPR.get(key);
  if (c) return c;
  c = document.createElement("canvas"); c.width = c.height = 64;
  const x = c.getContext("2d"), g = x.createRadialGradient(32,32,0,32,32,32);
  if (key === "255,255,255"){
    g.addColorStop(0,"rgba(255,255,255,1)"); g.addColorStop(.28,"rgba(255,255,255,.85)");
    g.addColorStop(.65,"rgba(255,255,255,.22)"); g.addColorStop(1,"rgba(255,255,255,0)");
  } else {
    const s = rgb.join(",");
    g.addColorStop(0,"rgba(255,255,255,.98)"); g.addColorStop(.09,"rgba(" + s + ",1)");
    g.addColorStop(.36,"rgba(" + s + ",.9)"); g.addColorStop(.7,"rgba(" + s + ",.3)");
    g.addColorStop(1,"rgba(" + s + ",0)");
  }
  x.fillStyle = g; x.fillRect(0,0,64,64); P0_SPR.set(key,c);
  return c;
}

/* L1 爆心白闪的 128px 贴图：同样只生成一次，之后靠 drawImage 缩放，禁止每帧建渐变 */
function p0Flash(){
  if (p0FlashSpr) return p0FlashSpr;
  const c = document.createElement("canvas"); c.width = c.height = 128;
  const x = c.getContext("2d"), g = x.createRadialGradient(64,64,0,64,64,64);
  g.addColorStop(0,"rgba(255,255,255,1)"); g.addColorStop(.18,"rgba(255,255,255,.98)");
  g.addColorStop(.45,"rgba(255,255,255,.55)"); g.addColorStop(.75,"rgba(255,255,255,.14)");
  g.addColorStop(1,"rgba(255,255,255,0)");
  x.fillStyle = g; x.fillRect(0,0,128,128); p0FlashSpr = c;
  return c;
}

function p0Alpha(rgb,a){ return "rgba(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + "," + Math.max(0,Math.min(1,a)).toFixed(3) + ")"; }

/* 彩色柔光晕（不带白芯）：垫在光点下面，让外圈看得见金/红而不是一片白点 */
function p0Halo(rgb){
  const k = rgb.join(","); let c = P0_HALO.get(k);
  if (c) return c;
  c = document.createElement("canvas"); c.width = c.height = 32;
  const x = c.getContext("2d"), g = x.createRadialGradient(16,16,0,16,16,16);
  g.addColorStop(0,p0Alpha(rgb,.62)); g.addColorStop(.42,p0Alpha(rgb,.28)); g.addColorStop(1,p0Alpha(rgb,0));
  x.fillStyle = g; x.fillRect(0,0,32,32); P0_HALO.set(k,c);
  return c;
}

/* 生成一颗粒子：字段集中在这里，拖尾用当前速度反推，不存整条 trail 数组省内存 */
function p0Particle(sh,o){
  o.rgb = o.rgb || P0_COL.gold; o.life = 1; o.age = 0; o.alpha = o.alpha || 1;
  o.tw = Math.random() < .15 ? rand(6,12) : 0; o.ph = Math.random() * 6.2832;
  o.head = o.layer === 3 ? P0_COL.warm : P0_COL.white;
  sh.parts.push(o); return o;
}

/* 生成一颗尾迹/筒口火星：用毫秒寿命换算帧衰减，慢速、带阻力 */
function p0Spark(sh,x,y,vx,vy,ms,size,rgb,grav){
  sh.sparks.push({x:x,y:y,vx:vx,vy:vy,life:1,decay:16.667/ms,size:size,rgb:rgb,grav:grav,drag:.965});
}

/* 从筒口开一发达标主弹：记录起点/炸点/缓动指数，主弹升空与顶点停顿都由时间驱动 */
function p0StartShow(now){
  const W = igW, H = igH, mobile = W < 720;
  const R = Math.min(W,H) * (mobile ? .34 : .30);
  const sx = mouthPt.x, sy = mouthPt.y;
  const wide = W > H * 1.15;
  let ty = H * (wide ? .17 : .26);
  if (ty > sy - 28) ty = sy - 28;
  const up = sy - ty, asc = wide && H <= 600 ? 760 : 950, hold = 65;
  const power = Math.max(1.8,Math.min(9.5,5.5 * asc / (up * 16.667)));
  const drift = rand(4,12) * (Math.random() < .5 ? -1 : 1);
  const sh = {
    t0: now, last: now, asc: asc, hold: hold, power: power,
    sx: sx, sy: sy, ex: sx + drift, ey: ty, x: sx, y: sy, px: sx, py: sy,
    phase: "up", parts: [], sparks: [], flashAt: 0, boomAt: 0,
    muzzleAt: now, continueAt: 0, continueShown: false, autoAt: 0
  };
  p0Show = sh;
  const n = Math.round(rand(46,58));
  for (let i = 0; i < n; i++){
    const a = -Math.PI/2 + rand(-1.25,1.25), sp = rand(1.1,4.3);
    p0Spark(sh, sx + rand(-4,4), sy + rand(-2,2), Math.cos(a)*sp, Math.sin(a)*sp,
      rand(220,620), rand(1.7,3.6), Math.random() < .18 ? P0_COL.red : (Math.random() < .55 ? P0_COL.gold : P0_COL.warm), .026);
  }
  hintEl.textContent = "升空了 · 抬头看";
  return sh;
}

/* 高空炸开：预算 400/650，主环55% + 内芯12% + 外散余烬28%，另 15% 粒子抽中星闪 */
function p0Burst(sh,now){
  const W = igW, H = igH, mobile = W < 720;
  const R = Math.min(W,H) * (mobile ? .34 : .30);
  const N = mobile ? 400 : 650;
  const nRing = Math.round(N * .55), nCore = Math.round(N * .12), nEmber = Math.round(N * .28);
  const x = sh.ex, y = sh.ey, V = R * .052, G = .062, TAU = Math.PI * 2;
  for (let i = 0; i < nRing; i++){
    const a = rand(0,TAU), f = .76 + .24 * Math.sqrt(Math.random()), v = f * V;
    p0Particle(sh, {x:x,y:y,vx:Math.cos(a)*v,vy:Math.sin(a)*v,layer:2,rgb:Math.random()<.08?P0_COL.warm:P0_COL.gold,
      size:rand(4.4,7.0),drag:.948,grav:G*.45,decay:1/(rand(1.5,2.2)*60),pow:rand(.55,.78),fade:.95});
  }
  for (let i = 0; i < nCore; i++){
    const a = rand(0,TAU), f = rand(.22,.42), v = f * R * .085;
    p0Particle(sh, {x:x,y:y,vx:Math.cos(a)*v,vy:Math.sin(a)*v,layer:3,rgb:P0_COL.core,
      size:rand(5.0,7.0),drag:.915,grav:G*.3,decay:1/(rand(.35,.5)*60),pow:rand(.42,.62),fade:1.05});
  }
  for (let i = 0; i < nEmber; i++){
    const a = rand(0,TAU), f = rand(1.0,1.30), v = f * V;
    p0Particle(sh, {x:x,y:y,vx:Math.cos(a)*v,vy:Math.sin(a)*v,layer:4,rgb:Math.random()<.66?P0_COL.gold:P0_COL.red,
      size:rand(4.2,7.0),drag:.955,grav:G*1.8,decay:1/(rand(2.8,4.2)*60),pow:rand(.9,1.15),fade:.9});
  }
  sh.phase = "boom"; sh.boomAt = now; sh.flashAt = now; sh.continueAt = now + 2600; sh.autoAt = now + 3800;
  hintEl.textContent = "炸开了 · 慢慢看";
  if (gestureSeen && navigator.vibrate){ try { navigator.vibrate([12,40,24]); } catch (e) {} }
  page3Timer = setTimeout(() => { if (page === 2) setPage(3); }, 3800);
}

/* 逐帧推进：主弹缓动上升到 H*.26 → 顶点停 65ms → 炸开 → 五层粒子各自阻尼/重力衰减 */
function p0Update(now){
  const sh = p0Show;
  if (!sh) return;
  const dt = Math.min(2.5,(now - sh.last) / 16.667) || 1;
  p0Dt = dt;
  sh.last = now;
  const age = now - sh.t0;
  if (sh.phase === "up"){
    if (age < sh.asc){
      const u = age / sh.asc, p = 1 - Math.pow(1 - u, sh.power);
      sh.px = sh.x; sh.py = sh.y;
      sh.x = sh.sx + (sh.ex - sh.sx) * p; sh.y = sh.sy + (sh.ey - sh.sy) * p;
      const rate = 3 + ((Math.random() * 3) | 0);
      for (let i = 0; i < rate; i++){
        p0Spark(sh, sh.x + rand(-2,2), sh.y + rand(-2,2), rand(-.36,.36), rand(-.18,.48),
          rand(260,420), rand(1.35,2.9), Math.random() < .38 ? P0_COL.warm : P0_COL.gold, .03);
      }
    } else {
      sh.px = sh.x; sh.py = sh.y; sh.x = sh.ex; sh.y = sh.ey; sh.phase = "hold";
      if (age >= sh.asc + sh.hold) p0Burst(sh,now);
    }
  } else if (sh.phase === "hold"){
    if (age >= sh.asc + sh.hold) p0Burst(sh,now);
  }
  for (let i = sh.sparks.length - 1; i >= 0; i--){
    const s = sh.sparks[i];
    s.life -= s.decay * dt;
    if (s.life <= 0){ sh.sparks.splice(i,1); continue; }
    s.x += s.vx * dt; s.y += s.vy * dt;
    const d = Math.pow(s.drag,dt);
    s.vx *= d; s.vy = s.vy * d + s.grav * dt;
  }
  for (let i = sh.parts.length - 1; i >= 0; i--){
    const p = sh.parts[i];
    p.life -= p.decay * dt; p.age += dt;
    if (p.life <= 0){ sh.parts.splice(i,1); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt;
    const d = Math.pow(p.drag,dt);
    p.vx *= d; p.vy = p.vy * d + p.grav * dt;
  }
  if (sh.phase === "boom" && !sh.continueShown && now >= sh.continueAt){
    sh.continueShown = true;
    if (page === 2) hintEl.textContent = "点一下继续";
  }
}

/* 绘制：全程 lighter；光点用缓存贴图；每条拖尾两层（长淡 + 短亮）+ 亮头 + 2px 实心亮点 */
function p0Render(now){
  const sh = p0Show, ctx = igCtx;
  if (!sh) return;
  ctx.globalCompositeOperation = "lighter";
  if (sh.muzzleAt){
    const u = (now - sh.muzzleAt) / 190;
    if (u < 1){
      const sz = 34 + 110 * u;
      ctx.globalAlpha = (1 - u) * .62;
      ctx.drawImage(p0Sprite(P0_COL.wand), sh.sx - sz/2, sh.sy - sz/2, sz, sz);
      ctx.globalAlpha = 1;
    }
  }
  for (let i = 0; i < sh.sparks.length; i++){
    const s = sh.sparks[i], sz = Math.max(1.2,s.size * (.55 + .45 * s.life));
    ctx.globalAlpha = Math.min(1,s.life * 1.15);
    ctx.drawImage(p0Sprite(s.rgb), s.x - sz/2, s.y - sz/2, sz, sz);
  }
  ctx.globalAlpha = 1;
  if (sh.phase === "up" || sh.phase === "hold"){
    const up = sh.phase === "up", holdU = up ? 0 : Math.min(1,(now - sh.t0 - sh.asc) / sh.hold);
    const ga = up ? .92 : .86 - .34 * holdU;
    if (up){
      ctx.strokeStyle = "rgba(255,236,190,.58)"; ctx.lineWidth = 2.2; ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(sh.px,sh.py); ctx.lineTo(sh.x,sh.y); ctx.stroke();
    }
    let sz = up ? 23 : 19 - 5 * holdU;
    ctx.globalAlpha = ga;
    ctx.drawImage(p0Sprite(P0_COL.warm), sh.x - sz/2, sh.y - sz/2, sz, sz);
    ctx.globalAlpha = Math.min(1,ga + .05);
    ctx.drawImage(p0Sprite(P0_COL.white), sh.x - 5, sh.y - 5, 10, 10);
    ctx.globalAlpha = 1;
    ctx.fillStyle = "rgba(255,255,255,.98)"; ctx.fillRect(sh.x-1.5,sh.y-1.5,3,3);
  }
  if (sh.flashAt){
    const u = (now - sh.flashAt) / 66;
    if (u < 1){
      const rr = 18 + 132 * u, sz = rr * 2;
      ctx.globalAlpha = .95 * Math.pow(1 - u,1.1);
      ctx.drawImage(p0Flash(), sh.ex - rr, sh.ey - rr, sz, sz);
      ctx.globalAlpha = 1;
    }
  }
  if (sh.parts.length){
    const sec = (now - sh.boomAt) / 1000, TAU = Math.PI * 2;
    ctx.lineCap = "round";
    for (let i = 0; i < sh.parts.length; i++){
      const p = sh.parts[i];
      let a = p.fade * Math.pow(p.life,p.pow);
      if (p.tw) a *= .44 + .56 * (.5 + .5 * Math.sin(sec * p.tw * TAU + p.ph));
      if (a < .008) continue;
      const sp = Math.hypot(p.vx,p.vy);
      const sz = Math.max(3,p.size * (.72 + .28 * p.life));
      const hs = sz * (p.layer === 3 ? 3.3 : 3.1);
      ctx.globalAlpha = Math.min(1,a * (p.layer === 2 ? .56 : p.layer === 4 ? .44 : .54));
      ctx.drawImage(p0Halo(p.rgb === P0_COL.red || p.rgb === P0_COL.core ? p.rgb : P0_COL.glow), p.x - hs/2, p.y - hs/2, hs, hs);
      ctx.globalAlpha = 1;
      if (sp > .06){
        const mul = p0Dt;
        ctx.strokeStyle = p0Alpha(p.rgb,a * .30);
        ctx.lineWidth = Math.max(.7,p.size * .42);
        ctx.beginPath(); ctx.moveTo(p.x,p.y); ctx.lineTo(p.x - p.vx * mul * 3.5,p.y - p.vy * mul * 3.5); ctx.stroke();
        ctx.strokeStyle = p0Alpha(P0_COL.warm,a * .78);
        ctx.lineWidth = Math.max(.65,p.size * .33);
        ctx.beginPath(); ctx.moveTo(p.x,p.y); ctx.lineTo(p.x - p.vx * mul * 1.45,p.y - p.vy * mul * 1.45); ctx.stroke();
      }
      ctx.globalAlpha = Math.min(1,a);
      ctx.drawImage(p0Sprite(p.rgb), p.x - sz/2, p.y - sz/2, sz, sz);
      ctx.globalAlpha = 1;
      ctx.fillStyle = p0Alpha(p.head,a * 1.12);
      ctx.fillRect(p.x - 1,p.y - 1,2,2);
    }
    ctx.lineCap = "butt";
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
}

/* G6：爆炸后 2600ms 才允许“点一下继续”；返回键/齿轮等按钮不抢，交还给原逻辑 */
document.addEventListener("pointerdown", (e) => {
  if (page !== 2 || litState !== 2 || !p0Show || !p0Show.continueShown) return;
  if (e.target && e.target.closest && e.target.closest("button,input,textarea")) return;
  clearTimeout(page3Timer);
  setPage(3);
}, { passive: true });
window.addEventListener("keydown", (e) => {
  if (page !== 2 || litState !== 2 || !p0Show || !p0Show.continueShown) return;
  if (document.activeElement && /BUTTON|INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (e.key === "Enter" || e.key === " "){
    e.preventDefault(); clearTimeout(page3Timer); setPage(3);
  }
});

function igLoop(now){
  if (litState === 0 && p0Show) p0Show = null;
  igCtx.clearRect(0, 0, igW, igH);
  igCtx.globalAlpha = 1;
  drawDust(now);

  /* 棒端的小火 */
  if (litState < 2){
    const rate = litState === 0 ? 2 : 1;
    for (let i = 0; i < rate; i++){
      const a = -Math.PI / 2 + rand(-1.1, 1.1);
      const sp = rand(0.4, 2.0);
      igSparks.push({
        x: wandTip.x + rand(-1, 1), y: wandTip.y + rand(-1, 1),
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - rand(0, 1.1),
        life: 1, decay: rand(0.02, 0.055),
        s: Math.random() < 0.28 ? 2.2 : 1.3
      });
    }
  }

  igCtx.globalCompositeOperation = "lighter";
  for (let i = igSparks.length - 1; i >= 0; i--){
    const p = igSparks[i];
    p.x += p.vx; p.y += p.vy;
    p.vy += 0.028;
    p.life -= p.decay;
    if (p.life <= 0){ igSparks.splice(i, 1); continue; }
    igCtx.fillStyle = "rgba(255,206,120," + p.life.toFixed(3) + ")";
    igCtx.fillRect(p.x, p.y, p.s, p.s);
  }

  /* 引线烧到头 → 筒口喷火星并把主弹打上天；真正的高空炸开在 p0Update 的顶点停顿之后 */
  if (litState === 1 && now >= boomAt){
    litState = 2;
    fwEl.classList.remove("lit");
    fwEl.classList.add("spent");
    p0StartShow(now);
  }
  if (litState === 2 && p0Show) p0Update(now);

  /* 棒端光晕也用缓存光点贴图，不再每帧 createRadialGradient */
  const wa = litState === 2 ? .05 : .30;
  igCtx.globalAlpha = wa;
  igCtx.drawImage(p0Sprite(P0_COL.wand), wandTip.x - 26, wandTip.y - 26, 52, 52);
  igCtx.globalAlpha = 1;

  if (litState === 2 && p0Show) p0Render(now);
  else igCtx.globalCompositeOperation = "source-over";

  igRaf = requestAnimationFrame(igLoop);
}

function startIgLoop(){
  if (!igRaf) igRaf = requestAnimationFrame(igLoop);
}
function stopIgLoop(){
  if (igRaf){ cancelAnimationFrame(igRaf); igRaf = null; }
}

function launch(){
  rockets.push({
    x: rand(W * 0.1, W * 0.9),
    y: H + 8,
    vx: rand(-0.55, 0.55),
    vy: -rand(8.2, 11.4),
    ty: rand(H * 0.1, H * 0.44),
    c: pick(PALETTE).join(",")
  });
}

function explode(x, y, color){
  const n = Math.round(rand(120, 175));
  const power = rand(5.0, 7.6);
  for (let i = 0; i < n; i++){
    const a = Math.random() * Math.PI * 2;
    const sp = Math.random() * power + rand(0.8, 1.9);
    const white = Math.random() < 0.16;
    sparks.push({
      x, y,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp,
      life: 1,
      decay: rand(0.0062, 0.0140),
      c: white ? WHITE : color,
      s: Math.random() < 0.28 ? 3.6 : 2.5
    });
  }
  ctx.globalCompositeOperation = "lighter";
  const g = ctx.createRadialGradient(x, y, 0, x, y, 116);
  g.addColorStop(0, "rgba(" + color + ",.9)");
  g.addColorStop(0.35, "rgba(" + color + ",.34)");
  g.addColorStop(1, "rgba(" + color + ",0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, 116, 0, Math.PI * 2);
  ctx.fill();

  const core = ctx.createRadialGradient(x, y, 0, x, y, 26);
  core.addColorStop(0, "rgba(255,255,255,.92)");
  core.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(x, y, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
}

function step(now){
  const dt = Math.min(2.2, (now - (step.last || now)) / 16.667) || 1;
  step.last = now;

  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "rgba(0,0,0,.14)";
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = "source-over";

  if (now - lastLaunch > nextGap){
    lastLaunch = now;
    nextGap = rand(300, 760);
    if (rockets.length < 9) launch();
  }

  ctx.globalCompositeOperation = "lighter";
  for (let i = rockets.length - 1; i >= 0; i--){
    const r = rockets[i];
    r.x += r.vx * dt;
    r.y += r.vy * dt;
    r.vy += 0.12 * dt;
    ctx.fillStyle = "rgba(" + r.c + ",1)";
    ctx.fillRect(r.x - 1.6, r.y - 8, 3.2, 9);
    ctx.fillStyle = "rgba(" + r.c + ",.42)";
    ctx.fillRect(r.x - 2, r.y + 1, 4, 16);
    if (r.y <= r.ty || r.vy >= -1.2){
      explode(r.x, r.y, r.c);
      rockets.splice(i, 1);
    }
  }

  for (let i = sparks.length - 1; i >= 0; i--){
    const p = sparks[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= Math.pow(0.985, dt);
    p.vy = p.vy * Math.pow(0.985, dt) + 0.052 * dt;
    p.life -= p.decay * dt;
    if (p.life <= 0){ sparks.splice(i, 1); continue; }
    ctx.fillStyle = "rgba(" + p.c + "," + Math.min(1, p.life * 1.25).toFixed(3) + ")";
    ctx.fillRect(p.x, p.y, p.s, p.s);
  }
  ctx.globalCompositeOperation = "source-over";

  rafId = requestAnimationFrame(step);
}

function startFireworks(){
  if (REDUCED || rafId) return;
  step.last = 0;
  rafId = requestAnimationFrame(step);
  /* 一进来先放几发，不要空场 */
  [80, 460, 900].forEach((d) => setTimeout(() => { if (!fwPaused) launch(); }, d));
}
function stopFireworks(){
  if (rafId){ cancelAnimationFrame(rafId); rafId = null; }
}

function drawStill(){
  if (!W || !H) return;
  const ctx = sctx;
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#05070d";
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = "lighter";

  const spots = [
    [W * 0.21, H * 0.16, "240,192,96", 0.8, 78],
    [W * 0.78, H * 0.13, "224,86,60", 0.75, 70],
    [W * 0.45, H * 0.27, "255,255,255", 0.5, 56],
    [W * 0.86, H * 0.37, "126,206,196", 0.55, 60],
    [W * 0.11, H * 0.42, "255,214,140", 0.5, 58]
  ];

  spots.forEach(([x, y, c, k, R]) => {
    /* 中心一点点光，不要大光球 */
    const g = ctx.createRadialGradient(x, y, 0, x, y, R * 0.42);
    g.addColorStop(0, "rgba(" + c + "," + (0.14 * k).toFixed(2) + ")");
    g.addColorStop(1, "rgba(" + c + ",0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, R * 0.42, 0, Math.PI * 2);
    ctx.fill();

    /* 放射状星芒：一段一段的线，像刚炸开的一瞬 */
    for (let i = 0; i < 120; i++){
      const a = Math.random() * Math.PI * 2;
      const r0 = R * (0.26 + Math.random() * 0.52);
      const len = R * (0.06 + Math.random() * 0.28);
      const white = Math.random() < 0.16;
      ctx.strokeStyle = "rgba(" + (white ? "255,255,255" : c) + "," + ((0.32 + Math.random() * 0.52) * k).toFixed(2) + ")";
      ctx.lineWidth = Math.random() < 0.22 ? 2 : 1.2;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
      ctx.lineTo(x + Math.cos(a) * (r0 + len), y + Math.sin(a) * (r0 + len));
      ctx.stroke();
    }

    ctx.fillStyle = "rgba(255,255,255," + (0.9 * k).toFixed(2) + ")";
    ctx.beginPath();
    ctx.arc(x, y, 2.2, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.globalCompositeOperation = "source-over";
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopFireworks();
  else if (!fwPaused) startFireworks();
});
