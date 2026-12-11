// 运行在被检查页面内：Agent 的可见指针。页面本身就是用户看到的画面，所以指针直接画在
// 页面坐标上，与 Playwright 的点击位置一致。指针只短暂停留，不响应鼠标、不抢焦点。
// 注意：这个函数由 Playwright 序列化后执行，不能引用模块作用域里的变量。
const paintAgentCursor = (_root, options) => {
  const KEY = "__antumi_agent_cursor";
  const { phase, x, y, fadeMs } = options;
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const accent = typeof options.accent === "string" && /^#[0-9a-f]{3,8}$/i.test(options.accent) ? options.accent : "#2563eb";

  let state = Reflect.get(window, KEY);
  if (!state || !state.host || !state.host.isConnected) {
    const host = document.createElement("div");
    host.setAttribute("data-antumi-agent-cursor", "");
    Object.assign(host.style, {
      position: "fixed",
      left: "0",
      top: "0",
      width: "0",
      height: "0",
      overflow: "visible",
      pointerEvents: "none",
      zIndex: "2147483647"
    });
    const shadow = host.attachShadow({ mode: "closed" });
    const pointer = document.createElement("div");
    pointer.style.cssText = "position:fixed;left:0;top:0;pointer-events:none;transition:transform 120ms ease-out;filter:drop-shadow(0 1px 2px rgba(15,23,42,.35));";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("width", "22");
    icon.setAttribute("height", "22");
    icon.setAttribute("viewBox", "0 0 22 22");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M3 2 L3 18 L7.5 14 L10.5 20.5 L13.5 19 L10.5 12.8 L18 12 Z");
    path.setAttribute("fill", accent);
    path.setAttribute("stroke", "#fff");
    path.setAttribute("stroke-width", "1.4");
    path.setAttribute("stroke-linejoin", "round");
    icon.append(path);
    pointer.append(icon);
    const dots = document.createElement("div");
    dots.style.cssText = "position:fixed;left:0;top:0;display:none;gap:3px;pointer-events:none;";
    for (let index = 0; index < 3; index += 1) {
      const dot = document.createElement("span");
      dot.style.cssText = `display:block;width:4px;height:4px;border-radius:50%;background:${accent};`;
      dots.append(dot);
    }
    shadow.append(pointer, dots);
    document.documentElement.append(host);
    state = { host, shadow, pointer, dots, at: null, timer: null };
    Reflect.set(window, KEY, state);
  }
  if (state.timer !== null) clearTimeout(state.timer);

  // 从一个动作位置滑到下一个位置时留一枚小残影，动作之间有连续的视觉线索。
  if (state.at && (Math.abs(state.at.x - x) > 1 || Math.abs(state.at.y - y) > 1)) {
    const left = state.at.x - 3;
    const top = state.at.y - 3;
    const trail = document.createElement("span");
    trail.style.cssText = `position:fixed;left:0;top:0;width:6px;height:6px;border-radius:50%;background:${accent};pointer-events:none;opacity:.45;`;
    trail.style.transform = `translate(${left}px, ${top}px)`;
    state.shadow.append(trail);
    const animation = trail.animate(
      [{ opacity: 0.45, transform: `translate(${left}px, ${top}px) scale(1)` }, { opacity: 0, transform: `translate(${left}px, ${top}px) scale(2.2)` }],
      { duration: 520, easing: "ease-out" }
    );
    animation.onfinish = () => trail.remove();
  }

  state.pointer.style.transform = `translate(${x}px, ${y}px)`;
  state.dots.style.display = phase === "type" ? "flex" : "none";
  state.dots.style.transform = `translate(${x + 14}px, ${y + 20}px)`;
  if (phase === "click") {
    const ring = document.createElement("span");
    ring.style.cssText = `position:fixed;left:0;top:0;width:30px;height:30px;border:2px solid ${accent};border-radius:50%;pointer-events:none;`;
    ring.style.transform = `translate(${x - 15}px, ${y - 15}px)`;
    state.shadow.append(ring);
    const animation = ring.animate(
      [{ opacity: 0.9, transform: `translate(${x - 15}px, ${y - 15}px) scale(.35)` }, { opacity: 0, transform: `translate(${x - 15}px, ${y - 15}px) scale(1.7)` }],
      { duration: 480, easing: "ease-out" }
    );
    animation.onfinish = () => ring.remove();
  }
  state.at = { x, y };
  state.timer = setTimeout(() => {
    const current = Reflect.get(window, KEY);
    if (current === state) {
      state.host.remove();
      Reflect.deleteProperty(window, KEY);
    }
  }, typeof fadeMs === "number" && fadeMs > 0 ? fadeMs : 900);
};

const clearAgentCursorPage = (_root, options) => {
  const key = options && typeof options.key === "string" ? options.key : "__antumi_agent_cursor";
  const state = Reflect.get(window, key);
  if (state && state.timer !== null) clearTimeout(state.timer);
  if (state && state.host) state.host.remove();
  Reflect.deleteProperty(window, key);
};

export {
  paintAgentCursor,
  clearAgentCursorPage
};
