/* ============================================================
   wand.js —— 仙女棒：摆放、拖动、点火判定、启动
   谁能改：豆包 / DeepSeek
   依赖：core.js + fireworks.js（调 sizeIg / startIgLoop / startFireworks）
   ============================================================ */

function resetIgnite(){
  clearTimeout(page3Timer);
  litState = 0;
  dragging = false;
  dragPointerId = null;
  dragGuardUntil = 0;
  igSparks = [];
  igBurst = [];
  igFlashAt = 0;
  fwEl.classList.remove("lit", "spent");
  hintEl.textContent = "按住仙女棒，拖到烟花上点着它";
  hintEl.classList.remove("hot");
  sizeIg();
  placeWandStart();
  startIgLoop();
  /* 第二页推上来的动画（.82s）结束后，坐标才准；
     量完再摆一次 —— 首帧 fuseTip 还是默认值，量过之后才贴得准 */
  clearTimeout(anchorTimer);
  anchorTimer = setTimeout(() => {
    measureAnchors();
    if (litState === 0 && !dragging) placeWandStart();
  }, 900);
}

/* 初始落点。竖屏照旧按比例（左下 28%/66%，拇指自然落点）；
   横屏左右宽、上下只有 390 高，按比例的落点离引线太远，
   改成贴着引线左下角放：一伸手就够到，不用横跨半个屏。
   距离必须大于判定半径（hitR），否则一进第二页就自动点着。 */
function placeWandStart(){
  const hitR = Math.min(72, window.innerWidth * 0.12);
  if (igW > igH * 1.15){
    let x = fuseTip.x - hitR * 1.55;
    let y = fuseTip.y + hitR * 0.75;
    /* 夹回屏内：左边留 26px 给手柄，底部避开点火提示与「回去」按钮 */
    x = Math.max(26, Math.min(igW - 26, x));
    y = Math.max(70, Math.min(igH - 104, y));
    placeWand(x, y);
    return;
  }
  placeWand(igW * 0.28, igH * 0.66);
}

/* 摆仙女棒并做命中判断：屏幕越窄点着半径越小（≤72px 且 ≤屏宽 12%）；
   进入 2 倍判定半径内先亮引线、提示“就这里”，真正贴到判定圈才点着。
   参数 x/y 为第二页内坐标；副作用：写 wand 位置、切换 near/lit 类、改提示文案。 */
function placeWand(x, y){
  wandTip = { x, y };
  wandEl.style.left = x + "px";
  wandEl.style.top = y + "px";
  if (litState !== 0) return;
  const d = Math.hypot(x - fuseTip.x, y - fuseTip.y);
  const hitR = Math.min(72, window.innerWidth * 0.12);
  if (d < hitR){
    fwEl.classList.remove("near");
    hintEl.classList.remove("near");
    lightIt();
    return;
  }
  const near = d < hitR * 2;
  fwEl.classList.toggle("near", near);
  hintEl.classList.toggle("near", near);
  hintEl.textContent = near ? "就这里" : "按住仙女棒，拖到烟花上点着它";
}

function lightIt(){
  litState = 1;
  fwEl.classList.add("lit");
  hintEl.textContent = "点着了，退后一点";
  hintEl.classList.add("hot");
  boomAt = performance.now() + 1150;
  if (gestureSeen && navigator.vibrate){ try { navigator.vibrate(18); } catch (e) {} }
}

/* 拖仙女棒：整页按住就能拖，小白也不用瞄准；只认一根手指，并用指针捕获防移出画布丢事件 */
function evPoint(e){
  const r = page2El.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

document.addEventListener("pointerdown", (e) => {
  if (page !== 2 || litState !== 0) return;
  /* v17：身份门已删，不再挡这一下；彩蛋层开着的时候也别拖仙女棒 */
  if (document.body.classList.contains("egging")) return;
  if (e.button !== undefined && e.button > 0) return;
  if (e.isPrimary === false || (dragPointerId !== null && e.pointerId !== dragPointerId)) return;
  const tag = (e.target && e.target.tagName) || "";
  if (/BUTTON|INPUT|TEXTAREA/.test(tag)) return;
  dragging = true;
  dragPointerId = e.pointerId;
  try { page2El.setPointerCapture(e.pointerId); } catch (err) {}
  const p = evPoint(e);
  placeWand(p.x, p.y);
}, { passive: true });

document.addEventListener("pointermove", (e) => {
  if (!dragging || litState !== 0 || e.pointerId !== dragPointerId) return;
  const p = evPoint(e);
  placeWand(p.x, p.y);
}, { passive: true });

/* 抬手只结束当前这根指针的拖动，并留一小段时间给紧随其后的 touchend 让路 */
function endDrag(e){
  if (dragPointerId !== null && e && e.pointerId !== undefined && e.pointerId !== dragPointerId) return;
  dragging = false;
  dragPointerId = null;
  dragGuardUntil = performance.now() + 200;
}
["pointerup", "pointercancel"].forEach((t) => {
  document.addEventListener(t, endDrag, { passive: true });
});
["blur", "pagehide"].forEach((t) => {
  window.addEventListener(t, () => { dragging = false; dragPointerId = null; });
});

wandEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " "){
    e.preventDefault();
    placeWand(fuseTip.x, fuseTip.y);
  }
});

/* ============ 启动 ============ */
syncViewportVars();
resizeCanvas();
startFireworks();

/* 刷新就是重新来一遍：不记上次是谁，滚动位置也归零 */
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
window.scrollTo(0, 0);

/* v17：不再弹身份门，进页就是普通版首屏（彩蛋改由左上齿轮输口令进） */
applyIdentity("guest");