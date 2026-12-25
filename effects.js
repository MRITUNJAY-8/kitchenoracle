// KitchenOracle visual effects: decoration only, it never touches the predictions.
// Parts: particle crystal ball and star field, scroll animations, number count-up, sparks, on/off button.
(() => {
  const root = document.documentElement, KEY = "ko-effects";
  const saved = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
  let on = saved ? saved === "on" : !matchMedia("(prefers-reduced-motion: reduce)").matches;
  root.classList.toggle("fx", on); // before the first paint, so nothing jumps

  const COLORS = ["#a993ff", "#5b8cff", "#2dd4bf", "#ffcf7a", "#ff5e9e"];
  const FOOD = ["🍛", "☕", "🍔", "🥘", "🧋", "🍰"];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const mouse = { x: -999, y: -999 };
  let canvas, ctx, W, H, orb, bar, glow, ribbon, dots = [], stars = [], raf = 0, last = 0, turn = 0, kick = 0, slow = 0, nextStar = 1500;

  const sprites = COLORS.map(color => { // one soft glowing dot per colour, drawn once and reused
    const c = document.createElement("canvas"); c.width = c.height = 32; const g = c.getContext("2d");
    const r = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    r.addColorStop(0, "#fff"); r.addColorStop(.18, color); r.addColorStop(.45, color + "55"); r.addColorStop(1, color + "00");
    g.fillStyle = r; g.fillRect(0, 0, 32, 32); return c;
  });

  function resize() {
    const scale = Math.min(devicePixelRatio || 1, 1.5);
    W = innerWidth; H = innerHeight; canvas.width = W * scale; canvas.height = H * scale; ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const n = !orb ? (W < 700 ? 45 : 100) : W < 700 ? 240 : 520;
    if (dots.length === n) return;
    dots = Array.from({ length: n }, (_, i) => { // even points on a ball, each with its own place in the star field
      const y = 1 - 2 * (i + .5) / n, r = Math.sqrt(1 - y * y), a = i * 2.39996;
      return { sx: Math.cos(a) * r, sy: y, sz: Math.sin(a) * r, x: Math.random(), y: Math.random(), depth: .3 + Math.random() * .7,
        speed: .004 + Math.random() * .012, sway: Math.random() * 6.3, size: 5 + Math.random() * 9, c: i % COLORS.length, ox: 0, oy: 0 };
    });
    for (let i = dots.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [dots[i], dots[j]] = [dots[j], dots[i]]; } // the ones that stay are spread all over the ball
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(now - last, 60) / 1000, t = now / 1000; if (last) slow = slow * .97 + (now - last) * .03; last = now;
    if (slow > 45 && dots.length > 60) { dots.length = dots.length >> 1; slow = 16; } // slow computer: use fewer dots
    ctx.clearRect(0, 0, W, H);
    const y0 = scrollY, box = orb && orb.getBoundingClientRect(), field = W < 700 ? 32 : 95;
    const p = orb ? clamp(y0 / (H * .75), 0, 1) : 1, e = p * p * (3 - 2 * p); // 0 = crystal ball, 1 = star field
    turn += dt * (.35 + kick); kick *= .96;
    const R = box ? Math.min(box.width, box.height) * .40 * (1 + Math.sin(t * 1.4) * .02 + kick * .03) : 0;
    const cx = box ? box.left + box.width / 2 : 0, cy = box ? box.top + box.height / 2 : 0;
    const tilt = .35 + (mouse.y > 0 ? (mouse.y / H - .5) * .5 : 0), ct = Math.cos(tilt), st = Math.sin(tilt);

    if (e < 1) { // light inside the ball and the rings round it
      const g = ctx.createRadialGradient(cx - R * .25, cy - R * .3, 0, cx, cy, R * 1.25);
      g.addColorStop(0, "rgba(255,227,163,.40)"); g.addColorStop(.4, "rgba(139,108,255,.30)"); g.addColorStop(.8, "rgba(255,94,158,.10)"); g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.globalAlpha = 1 - e; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 1.25, 0, 7); ctx.fill();
      [[1.2, .30, -.35, 0], [1.32, .34, .5, 3]].forEach(([w, h, rot, c], i) => {
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(rot); ctx.globalAlpha = (1 - e) * .75; ctx.strokeStyle = COLORS[c]; ctx.lineWidth = 1.4;
        ctx.setLineDash([R * .5, R * .16]); ctx.lineDashOffset = -t * 40 * (i ? -1 : 1); ctx.beginPath(); ctx.ellipse(0, 0, R * w, R * h, 0, 0, 7); ctx.stroke(); ctx.restore();
      });
    }
    ctx.globalCompositeOperation = "lighter";
    const cos = Math.cos(turn), sin = Math.sin(turn), linked = [];
    dots.forEach((d, i) => {
      d.y -= d.speed * dt; if (d.y < -.05) d.y = 1.05;
      let fx = (d.x + Math.sin(t * .25 + d.sway) * .02) * W, fy = ((d.y - y0 * d.depth * .00025) % 1.1 + 1.1) % 1.1 * H; // near dots move more when you scroll
      const dx = fx - mouse.x, dy = fy - mouse.y, m = Math.hypot(dx, dy); // dots step aside for the mouse
      const push = m < 130 && m > 0 ? (130 - m) * .5 : 0; d.ox += ((push ? dx / m * push : 0) - d.ox) * .1; d.oy += ((push ? dy / m * push : 0) - d.oy) * .1;
      fx += d.ox; fy += d.oy;
      let x = fx, y = fy, a = (.35 + .35 * Math.sin(t * 1.6 + d.sway)) * (i < field ? 1 : 0), s = d.size * d.depth * 1.3;
      if (e < 1) {
        const rx = d.sx * cos - d.sz * sin, rz = d.sx * sin + d.sz * cos, ry = d.sy * ct - rz * st, z = d.sy * st + rz * ct;
        const k = 1 + z * .18, wave = 1 + Math.sin(t * 2 + d.sy * 5) * .03, burst = 1 + e * 1.5;
        x = cx + rx * R * k * wave * burst; y = cy + ry * R * k * wave * burst;
        const ba = .25 + (z + 1) * .36, bs = (3 + (z + 1) * 3.6);
        x += (fx - x) * e; y += (fy - y) * e; a = ba + (a - ba) * e; s = bs + (s - bs) * e;
      }
      if (a <= .02) return;
      ctx.globalAlpha = clamp(a, 0, 1); ctx.drawImage(sprites[d.c], x - s, y - s, s * 2, s * 2);
      if (i < field && e > .5) linked.push([x, y, d.c]);
    });
    if (e > .5) for (let i = 0; i < linked.length; i++) for (let j = i + 1; j < linked.length; j++) { // thin lines join close dots
      const q = Math.hypot(linked[i][0] - linked[j][0], linked[i][1] - linked[j][1]); if (q > 125) continue;
      ctx.globalAlpha = (1 - q / 125) * .32 * (e - .5) * 2; ctx.strokeStyle = COLORS[linked[i][2]]; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(linked[i][0], linked[i][1]); ctx.lineTo(linked[j][0], linked[j][1]); ctx.stroke();
    }
    nextStar -= dt * 1000; // shooting stars
    if (nextStar < 0) { nextStar = 2500 + Math.random() * 4500; const dir = Math.random() < .5 ? 1 : -1; stars.push({ x: dir > 0 ? -50 : W + 50, y: Math.random() * H * .5, vx: dir * (650 + Math.random() * 400), vy: 200 + Math.random() * 160, c: Math.random() * COLORS.length | 0 }); }
    stars = stars.filter(s => s.x > -300 && s.x < W + 300 && s.y < H + 100);
    stars.forEach(s => {
      s.x += s.vx * dt; s.y += s.vy * dt; const tx = s.x - s.vx * .16, ty = s.y - s.vy * .16, g = ctx.createLinearGradient(s.x, s.y, tx, ty);
      g.addColorStop(0, "#fff"); g.addColorStop(.2, COLORS[s.c]); g.addColorStop(1, COLORS[s.c] + "00");
      ctx.globalAlpha = .9; ctx.strokeStyle = g; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(tx, ty); ctx.stroke();
    });
    ctx.globalCompositeOperation = "source-over";
    if (e < 1) FOOD.forEach((f, i) => { // food circling the ball
      const a = t * .45 + i * Math.PI * 2 / FOOD.length, z = Math.sin(a), ux = Math.cos(a) * R * 1.32, uy = z * R * .34, rot = i % 2 ? .5 : -.35;
      ctx.globalAlpha = (1 - e) * (.55 + (z + 1) * .22); ctx.font = `${R * (.17 + z * .04)}px serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(f, cx + ux * Math.cos(rot) - uy * Math.sin(rot), cy + ux * Math.sin(rot) + uy * Math.cos(rot));
    });
    ctx.globalAlpha = 1;
    bar.style.transform = `scaleX(${clamp(y0 / Math.max(1, root.scrollHeight - H), 0, 1)})`;
    if (ribbon) ribbon.style.transform = `translateX(${-((t * 28 + y0 * .5) % (ribbon.scrollWidth / 2))}px)`;
  }
  const play = () => { cancelAnimationFrame(raf); raf = 0; last = 0; if (on && !document.hidden) raf = requestAnimationFrame(frame); };

  // numbers count up to their value; the exact text is always put back at the end
  const written = new WeakMap();
  function countUp(n) {
    const text = n.textContent; if (!on || n.children.length || written.get(n) === text) return;
    const m = text.match(/^(\D*)([\d,]+(?:\.\d+)?)(\D*)$/); if (!m) return;
    const goal = +m[2].replace(/,/g, ""), places = (m[2].split(".")[1] || "").length, begin = performance.now(); if (!goal) return;
    const put = v => { written.set(n, v); n.textContent = v; };
    const mine = () => n.textContent === written.get(n);
    put(m[1] + "0" + m[3]);
    const step = now => { const k = (now - begin) / 900; if (k >= 1 || !mine()) return;
      put(m[1] + (goal * (1 - (1 - Math.max(0, k)) ** 3)).toLocaleString("en", { minimumFractionDigits: places, maximumFractionDigits: places }) + m[3]); requestAnimationFrame(step); };
    requestAnimationFrame(step); setTimeout(() => { if (mine()) put(text); }, 950);
  }
  const countIn = box => box.querySelectorAll(".n, .kpi .v").forEach(countUp);

  function sparks(x, y, n = 16, reach = 90) {
    for (let i = 0; i < n; i++) {
      const s = document.createElement("i"), a = Math.random() * 6.3, r = reach * (.4 + Math.random() * .8), c = COLORS[i % COLORS.length];
      s.className = "fx-spark"; s.style.cssText = `left:${x}px;top:${y}px;background:${c};box-shadow:0 0 12px ${c}`; document.body.append(s);
      s.animate([{ transform: "scale(1.2)", opacity: 1 }, { transform: `translate(${Math.cos(a) * r}px,${Math.sin(a) * r + 30}px) scale(0)`, opacity: 0 }], { duration: 600 + Math.random() * 500, easing: "cubic-bezier(.1,.7,.3,1)" }).onfinish = () => s.remove();
    }
  }

  addEventListener("DOMContentLoaded", () => {
    const add = (tag, id, cls) => { const n = document.createElement(tag); if (id) n.id = id; if (cls) n.className = cls; n.setAttribute("aria-hidden", "true"); document.body.prepend(n); return n; };
    canvas = add("canvas", "fxCanvas"); add("div", "", "fx-aurora").innerHTML = "<i></i><i></i><i></i>"; bar = add("div", "fxBar"); glow = add("div", "fxGlow");
    ctx = canvas.getContext("2d"); orb = document.querySelector(".hero-orb"); ribbon = document.querySelector(".ribbon div");
    if (ribbon) ribbon.innerHTML += ribbon.innerHTML; // twice, so it can loop without a gap
    if (ribbon) ribbon.innerHTML += ribbon.innerHTML;

    // scroll reveal: every card comes in from a different side, and its charts grow at that moment
    const ways = ["flip", "up", "zoom"]; let k = 0;
    const seen = new IntersectionObserver(list => list.forEach(x => {
      if (!x.isIntersecting) return; seen.unobserve(x.target); x.target.classList.add("in"); if (!on) return;
      countIn(x.target); if (window.Chart) x.target.querySelectorAll("canvas").forEach(c => { const chart = Chart.getChart(c); if (chart) { chart.reset(); chart.update(); } });
    }), { rootMargin: "0px 0px -7% 0px" });
    document.querySelectorAll(".card, .stats").forEach(c => {
      const pair = c.parentNode.matches(".grid2, .present") && [...c.parentNode.children].indexOf(c);
      c.classList.add("rv", c.id === "itemDetail" ? "zoom" : pair === 0 ? "left" : pair === 1 ? "right" : ways[k++ % 3]); seen.observe(c);
    });
    // app.js fills these boxes later and again after every prediction
    document.querySelectorAll(".stats, #kpis, #btKpis").forEach(b => new MutationObserver(() => { if (b.closest(".rv").classList.contains("in")) countIn(b); }).observe(b, { childList: true, subtree: true }));

    addEventListener("pointermove", ev => {
      if (!on || ev.pointerType === "touch") return; mouse.x = ev.clientX; mouse.y = ev.clientY; glow.style.transform = `translate(${mouse.x}px,${mouse.y}px)`;
      const c = ev.target.closest?.(".stat, .kpi, .ex"); if (!c) return; const b = c.getBoundingClientRect(); // boxes lean towards the mouse
      c.style.transform = `perspective(600px) rotateY(${((mouse.x - b.left) / b.width - .5) * 14}deg) rotateX(${(.5 - (mouse.y - b.top) / b.height) * 14}deg) translateY(-3px)`;
      if (!c.dataset.tilt) { c.dataset.tilt = 1; c.addEventListener("pointerleave", () => c.style.transform = ""); }
    }, { passive: true });
    root.addEventListener("pointerleave", () => { mouse.x = mouse.y = -999; });
    document.addEventListener("click", ev => {
      if (!on) return; const b = ev.target.closest?.("button, .btn-cta, .btn-ghost, .chip, a.pill, .hero-orb"); if (!b) return;
      const r = b.getBoundingClientRect(), x = ev.clientX || r.left + r.width / 2, y = ev.clientY || r.top + r.height / 2, big = b.matches("#go, #upcoming .chip, .hero-orb");
      sparks(x, y, big ? 36 : 14, big ? 170 : 80); if (b === orb) kick = 6;
    });

    const toggle = document.createElement("button"); toggle.id = "fxToggle"; toggle.type = "button";
    const label = () => { toggle.textContent = `✨ Effects: ${on ? "on" : "off"}`; toggle.setAttribute("aria-pressed", on); };
    toggle.onclick = () => { on = !on; try { localStorage.setItem(KEY, on ? "on" : "off"); } catch {} root.classList.toggle("fx", on); label(); play(); };
    label(); (document.querySelector(".nav") || document.querySelector("header .wrap")).append(toggle);

    resize(); addEventListener("resize", resize); document.addEventListener("visibilitychange", play); play();
  });
})();
