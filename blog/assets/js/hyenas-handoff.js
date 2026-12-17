for (const artwork of document.querySelectorAll("[data-hyenas-handoff]")) {
  const motion = matchMedia("(prefers-reduced-motion: no-preference)");
  const pointer = matchMedia("(hover: hover) and (pointer: fine)");
  const scene = artwork.querySelector(".hyenas-handoff-layers");
  const head = artwork.querySelector(".hyenas-handoff-head");
  const arm = artwork.querySelector(".hyenas-handoff-arm");
  let ready = false;
  let inView = false;
  let blurred = false;
  let targetX = 0;
  let targetY = 0;
  let x = 0;
  let y = 0;
  let frame = 0;
  let previousTime = 0;

  function enabled() {
    return ready && inView && motion.matches && pointer.matches && !document.hidden && !blurred;
  }

  function paint() {
    // The entire canvas shares a coordinate system. The wrist travels only
    // a few source pixels along the fixed timber; the elbow stays in its cuff.
    scene.style.transform = `translate(${x * 0.12}%, ${y * 0.08}%)`;
    head.style.transform = `rotate(${x * 0.65 + y * 1.05}deg)`;
    arm.style.transform = `rotate(${y * 1.05}deg) scaleX(${1 + x * 0.003})`;
  }

  function draw(time) {
    frame = 0;
    if (!enabled()) return sync();
    const elapsed = previousTime ? Math.min(time - previousTime, 64) : 16;
    previousTime = time;
    const easing = 1 - Math.exp(-elapsed / 155);
    x += (targetX - x) * easing;
    y += (targetY - y) * easing;
    const settled = Math.abs(targetX - x) + Math.abs(targetY - y) < 0.001;
    if (settled) { x = targetX; y = targetY; }
    paint();
    if (!settled) frame = requestAnimationFrame(draw);
    else previousTime = 0;
  }

  function animate() {
    if (!frame && enabled()) frame = requestAnimationFrame(draw);
  }

  function follow(event) {
    if (!enabled() || event.pointerType === "touch") return;
    const bounds = artwork.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    targetX = Math.max(-1, Math.min(1, (event.clientX - bounds.left) / bounds.width * 2 - 1));
    targetY = Math.max(-1, Math.min(1, (event.clientY - bounds.top) / bounds.height * 2 - 1));
    animate();
  }

  function rest() {
    targetX = targetY = 0;
    animate();
  }

  function sync() {
    cancelAnimationFrame(frame);
    frame = previousTime = targetX = targetY = x = y = 0;
    for (const layer of [scene, head, arm]) layer.style.removeProperty("transform");
    artwork.toggleAttribute("data-layered", enabled());
  }

  artwork.addEventListener("pointerenter", follow);
  artwork.addEventListener("pointermove", follow);
  artwork.addEventListener("pointerleave", rest);
  artwork.addEventListener("pointercancel", rest);
  window.addEventListener("blur", () => { blurred = true; sync(); });
  window.addEventListener("focus", () => { blurred = false; sync(); });
  window.addEventListener("resize", sync);
  document.addEventListener("visibilitychange", sync);
  motion.addEventListener("change", sync);
  pointer.addEventListener("change", sync);
  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    sync();
  }).observe(artwork);

  Promise.all([...scene.querySelectorAll("img")].map(image => image.decode()))
    .then(() => { ready = true; sync(); })
    .catch(() => { /* The complete still remains visible. */ });
}
