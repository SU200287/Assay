// 运行在被检查页面内：真实页面上的标注调色板。页面由宿主的 WebContentsView 直接显示，
// 渲染进程无法盖在它上面，所以标注界面与标记都画在页面自己的 DOM 里。
// 返回值只描述标记区域与备注，截图由宿主按这些坐标完成。
const annotateBrowserPage = async (_root, { key, accent, timeoutMs }) => {
  const color = typeof accent === "string" && /^#[0-9a-f]{3,8}$/i.test(accent) ? accent : "#2563eb";
  const viewport = { width: Math.max(1, innerWidth), height: Math.max(1, innerHeight) };
  const host = document.createElement("div");
  host.setAttribute("data-antumi-annotation", "");
  Object.assign(host.style, {
    position: "fixed",
    inset: "0",
    width: "auto",
    height: "auto",
    margin: "0",
    border: "0",
    padding: "0",
    background: "transparent",
    overflow: "visible",
    pointerEvents: "none",
    zIndex: "2147483647"
  });
  const shadow = host.attachShadow({ mode: "closed" });
  const root = document.createElement("div");
  root.style.cssText = "position:fixed;inset:0;pointer-events:none;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#18181b;";
  shadow.append(root);

  // 标记层只负责显示；页面元素由穿透到页面的事件来选取。
  const marksLayer = document.createElement("div");
  marksLayer.style.cssText = "position:fixed;inset:0;pointer-events:none;";
  root.append(marksLayer);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute("viewBox", `0 0 ${viewport.width} ${viewport.height}`);
  svg.style.cssText = "position:fixed;inset:0;overflow:visible;pointer-events:none;";
  marksLayer.append(svg);

  const hover = document.createElement("div");
  hover.style.cssText = `position:fixed;pointer-events:none;display:none;box-sizing:border-box;border:2px dashed ${color};background:color-mix(in srgb, ${color} 8%, transparent);border-radius:3px;`;
  root.append(hover);

  // ---- 浮动调色板：可拖动，避免挡住正在标注的区域。
  const palette = document.createElement("div");
  palette.style.cssText = "position:fixed;display:flex;flex-direction:column;gap:6px;width:min(360px,calc(100vw - 24px));padding:8px;box-sizing:border-box;border:1px solid #d4d4d8;border-radius:12px;background:rgba(255,255,255,.98);box-shadow:0 14px 36px rgba(15,23,42,.24);pointer-events:auto;font-size:12px;line-height:1.4;";
  palette.style.left = `${Math.max(8, Math.round(viewport.width / 2 - 180))}px`;
  palette.style.top = "14px";
  root.append(palette);

  const head = document.createElement("div");
  head.style.cssText = "display:flex;align-items:center;gap:6px;";
  const handle = document.createElement("button");
  handle.type = "button";
  handle.textContent = "⠿";
  handle.title = "拖动标注面板";
  handle.setAttribute("aria-label", "拖动标注面板");
  handle.style.cssText = "flex:none;width:26px;height:26px;border:0;border-radius:6px;background:#f4f4f5;color:#52525b;font-size:15px;font-weight:700;cursor:grab;";
  head.append(handle);
  const title = document.createElement("strong");
  title.textContent = "页面标注";
  title.style.cssText = "font-size:12.5px;";
  head.append(title);
  const owner = document.createElement("span");
  owner.textContent = "你操作 · Agent 暂停";
  owner.style.cssText = "margin-left:auto;color:#71717a;font-size:10.5px;white-space:nowrap;";
  head.append(owner);
  palette.append(head);

  const tools = document.createElement("div");
  tools.style.cssText = "display:flex;align-items:center;gap:4px;flex-wrap:wrap;";
  palette.append(tools);
  const toolButtons = new Map();
  const toolLabels = [
    ["element", "取元素", "点击页面元素（V）"],
    ["region", "框选", "拖动框出一块区域（R）"],
    ["draw", "画笔", "按住拖动画线（D）"]
  ];
  for (const [name, label, hint] of toolLabels) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = hint;
    button.style.cssText = "height:26px;padding:0 9px;border:1px solid #d4d4d8;border-radius:7px;background:#fff;color:#18181b;font-size:11.5px;cursor:pointer;";
    button.addEventListener("click", () => setTool(name));
    toolButtons.set(name, button);
    tools.append(button);
  }
  const clear = document.createElement("button");
  clear.type = "button";
  clear.textContent = "清空";
  clear.title = "清除所有标记";
  clear.style.cssText = "margin-left:auto;height:26px;padding:0 8px;border:1px solid #d4d4d8;border-radius:7px;background:#fff;color:#52525b;font-size:11px;cursor:pointer;";
  clear.addEventListener("click", () => clearMarks());
  tools.append(clear);

  const note = document.createElement("textarea");
  note.rows = 2;
  note.maxLength = 4000;
  note.placeholder = "补充说明（可选），会随标注截图插入聊天输入框";
  note.setAttribute("aria-label", "标注备注");
  note.style.cssText = "width:100%;min-height:44px;max-height:110px;box-sizing:border-box;resize:vertical;border:1px solid #d4d4d8;border-radius:8px;background:#fff;color:#18181b;padding:6px 8px;font:inherit;";
  palette.append(note);

  const foot = document.createElement("div");
  foot.style.cssText = "display:flex;align-items:center;gap:6px;";
  const hint = document.createElement("span");
  hint.textContent = "Esc 取消 · Ctrl/⌘+Enter 发送";
  hint.style.cssText = "min-width:0;flex:1;color:#71717a;font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
  foot.append(hint);
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "取消";
  cancel.style.cssText = "height:28px;padding:0 10px;border:1px solid #d4d4d8;border-radius:8px;background:#fff;color:#3f3f46;font-size:11.5px;cursor:pointer;";
  foot.append(cancel);
  const send = document.createElement("button");
  send.type = "button";
  send.textContent = "发送";
  send.style.cssText = `height:28px;padding:0 12px;border:1px solid ${color};border-radius:8px;background:${color};color:#fff;font-size:11.5px;font-weight:600;cursor:pointer;opacity:.45;`;
  foot.append(send);
  palette.append(foot);

  // ---- 状态
  let tool = "region";
  let finished = false;
  let submitting = false;
  let start = null;
  let activeStroke = null;
  let drag = null;
  let timer = null;
  const marks = [];
  const previousCursor = document.documentElement.style.getPropertyValue("cursor");
  const previousPriority = document.documentElement.style.getPropertyPriority("cursor");

  const setTool = (next) => {
    tool = next;
    hover.style.display = "none";
    for (const [name, button] of toolButtons) {
      const active = name === next;
      button.style.background = active ? color : "#fff";
      button.style.color = active ? "#fff" : "#18181b";
      button.style.borderColor = active ? color : "#d4d4d8";
    }
    document.documentElement.style.setProperty("cursor", next === "element" ? "default" : "crosshair", "important");
  };

  const markRect = (rect) => {
    const box = document.createElement("div");
    box.setAttribute("data-antumi-annotation-mark", "");
    Object.assign(box.style, {
      position: "fixed",
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      boxSizing: "border-box",
      border: `2px solid ${color}`,
      borderRadius: "3px",
      background: `color-mix(in srgb, ${color} 9%, transparent)`,
      pointerEvents: "none"
    });
    marksLayer.append(box);
    return box;
  };

  const addRect = (rect) => {
    if (rect.width < 3 || rect.height < 3) return;
    const left = Math.max(0, rect.x);
    const top = Math.max(0, rect.y);
    const right = Math.min(viewport.width, rect.x + rect.width);
    const bottom = Math.min(viewport.height, rect.y + rect.height);
    const safe = { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
    if (safe.width < 3 || safe.height < 3) return;
    markRect(safe);
    marks.push(safe);
    updateSend();
  };

  const updateSend = () => {
    const empty = marks.length === 0;
    send.disabled = empty || submitting;
    send.style.opacity = empty || submitting ? ".45" : "1";
    send.style.cursor = empty || submitting ? "default" : "pointer";
  };

  const clearMarks = () => {
    for (const node of marksLayer.querySelectorAll("[data-antumi-annotation-mark]")) node.remove();
    for (const path of svg.querySelectorAll("polyline")) path.remove();
    marks.length = 0;
    updateSend();
  };

  const pickAt = (x, y) => {
    const element = document.elementFromPoint(x, y);
    if (!element || element === document.documentElement || element === document.body) return null;
    if (element === host || element.closest("[data-antumi-annotation]")) return null;
    return element;
  };

  const visibleRect = (element) => {
    const box = element.getBoundingClientRect();
    const left = Math.max(0, box.left);
    const top = Math.max(0, box.top);
    const right = Math.min(viewport.width, box.right);
    const bottom = Math.min(viewport.height, box.bottom);
    return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  };

  const onPointerMove = (event) => {
    if (finished || submitting || event.target === host) return;
    event.preventDefault();
    event.stopPropagation();
    if (tool === "element" && start === null) {
      const element = pickAt(event.clientX, event.clientY);
      if (element) {
        const rect = visibleRect(element);
        Object.assign(hover.style, { display: "block", left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      } else {
        hover.style.display = "none";
      }
      return;
    }
    if (tool === "region" && start) {
      const rect = {
        x: Math.min(start.x, event.clientX),
        y: Math.min(start.y, event.clientY),
        width: Math.abs(event.clientX - start.x),
        height: Math.abs(event.clientY - start.y)
      };
      Object.assign(hover.style, { display: "block", left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      return;
    }
    if (tool === "draw" && activeStroke) {
      activeStroke.points.push({ x: event.clientX, y: event.clientY });
      activeStroke.line.setAttribute("points", activeStroke.points.map((point) => `${point.x},${point.y}`).join(" "));
      activeStroke.bounds = strokeBounds(activeStroke.points);
    }
  };

  const onPointerDown = (event) => {
    if (finished || submitting || event.button !== 0 || event.target === host) return;
    event.preventDefault();
    event.stopPropagation();
    if (tool === "element") {
      const element = pickAt(event.clientX, event.clientY);
      if (element) {
        addRect(visibleRect(element));
      }
      return;
    }
    start = { x: event.clientX, y: event.clientY };
    if (tool === "draw") {
      if (activeStroke) {
        activeStroke.line.remove();
      }
      const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
      line.setAttribute("fill", "none");
      line.setAttribute("stroke", color);
      line.setAttribute("stroke-width", "4");
      line.setAttribute("stroke-linecap", "round");
      line.setAttribute("stroke-linejoin", "round");
      svg.append(line);
      activeStroke = { line, points: [start], bounds: { x: start.x, y: start.y, width: 1, height: 1 } };
    }
  };

  const strokeBounds = (points) => {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const point of points) {
      left = Math.min(left, point.x);
      top = Math.min(top, point.y);
      right = Math.max(right, point.x);
      bottom = Math.max(bottom, point.y);
    }
    if (left === Infinity) return { x: 0, y: 0, width: 0, height: 0 };
    // 线宽的一半加一点余量，裁剪时不会切断笔迹。
    return { x: left - 3, y: top - 3, width: right - left + 6, height: bottom - top + 6 };
  };

  const onPointerUp = (event) => {
    if (finished || submitting || event.target === host) return;
    if (tool === "region" && start) {
      event.preventDefault();
      event.stopPropagation();
      const rect = {
        x: Math.min(start.x, event.clientX),
        y: Math.min(start.y, event.clientY),
        width: Math.abs(event.clientX - start.x),
        height: Math.abs(event.clientY - start.y)
      };
      addRect(rect);
    } else if (tool === "draw" && activeStroke) {
      event.preventDefault();
      event.stopPropagation();
      if (activeStroke.points.length > 1) {
        addRect(activeStroke.bounds);
      } else {
        activeStroke.line.remove();
      }
      activeStroke = null;
    }
    hover.style.display = "none";
    start = null;
  };

  const onWheel = (event) => {
    if (event.target === host) return;
    event.preventDefault();
    event.stopPropagation();
  };

  // 面板自身的事件不能被页面快捷键或点击处理看到。
  const onClick = (event) => {
    if (event.target !== host) return;
    event.stopPropagation();
  };

  const onKeyDown = (event) => {
    if (finished) return;
    const typing = shadow.activeElement instanceof HTMLTextAreaElement;
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      event.stopImmediatePropagation();
      finish(null);
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      event.stopImmediatePropagation();
      void submit();
      return;
    }
    if (typing) return;
    // 标注期间页面按键只服务调色板，不再触发页面自己的快捷键。
    if (event.target !== host) event.stopPropagation();
    const key = event.key.toLowerCase();
    if (key === "v") setTool("element");
    else if (key === "r") setTool("region");
    else if (key === "d") setTool("draw");
    else if (key === "c") clearMarks();
  };

  const removeListeners = () => {
    window.removeEventListener("pointermove", onPointerMove, true);
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("pointerup", onPointerUp, true);
    window.removeEventListener("wheel", onWheel, { capture: true });
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("keydown", onKeyDown, true);
  };

  const detach = () => {
    removeListeners();
    if (timer !== null) clearTimeout(timer);
    timer = null;
    document.documentElement.style.removeProperty("cursor");
    if (previousCursor) document.documentElement.style.setProperty("cursor", previousCursor, previousPriority);
    host.remove();
    Reflect.deleteProperty(window, key);
    Reflect.deleteProperty(window, key + "_cleanup");
  };

  const finish = (result) => {
    if (finished) return;
    finished = true;
    detach();
    resolve(result);
  };

  const submit = async () => {
    if (submitting || finished || marks.length === 0) return;
    submitting = true;
    updateSend();
    hint.textContent = "正在截图…";
    // 先隐藏调色板与悬停框，但保留标记；等两帧让页面画出最终效果，再由宿主截图。
    palette.style.display = "none";
    hover.style.display = "none";
    document.documentElement.style.removeProperty("cursor");
    removeListeners();
    if (timer !== null) clearTimeout(timer);
    timer = null;
    await new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(next)));
    if (finished) return;
    finished = true;
    resolve({
      context: {
        url: location.href.slice(0, 4096),
        title: document.title.slice(0, 500),
        text: "",
        selector: null,
        html: "",
        styles: {},
        note: note.value.trim().slice(0, 4000)
      },
      marks: marks.map((rect) => ({ ...rect })),
      viewport: { width: viewport.width, height: viewport.height }
    });
    // 宿主截图完成后会调用 _cleanup；若它没有回来，这里兜底移除标记层。
    timer = setTimeout(() => detach(), 15_000);
  };

  // 取消钩子供宿主在面板卸载、切标签时调用。
  let resolve;
  const picked = new Promise((next) => {
    resolve = next;
  });
  const cancelSession = () => finish(null);
  Reflect.set(window, key, cancelSession);
  Reflect.set(window, key + "_cleanup", () => {
    finished = true;
    detach();
  });

  // 拖动面板：只改 left/top，保持固定定位；范围限制在可视区域内。
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const rect = palette.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
    handle.setPointerCapture(event.pointerId);
    handle.style.cursor = "grabbing";
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const width = palette.offsetWidth;
    const height = palette.offsetHeight;
    palette.style.left = `${Math.max(4, Math.min(viewport.width - width - 4, event.clientX - drag.x))}px`;
    palette.style.top = `${Math.max(4, Math.min(viewport.height - height - 4, event.clientY - drag.y))}px`;
    event.preventDefault();
  });
  const endDrag = () => {
    drag = null;
    handle.style.cursor = "grab";
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  cancel.addEventListener("click", () => finish(null));
  send.addEventListener("click", () => void submit());

  window.addEventListener("pointermove", onPointerMove, true);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointerup", onPointerUp, true);
  window.addEventListener("wheel", onWheel, { capture: true, passive: false });
  window.addEventListener("click", onClick, true);
  window.addEventListener("keydown", onKeyDown, true);
  document.documentElement.append(host);
  setTool(tool);
  updateSend();
  timer = setTimeout(() => finish(null), typeof timeoutMs === "number" && timeoutMs > 0 ? Math.min(timeoutMs, 300_000) : 300_000);
  // 从页面内点击的路径不经过面板时，焦点仍留在页面；标注不主动抢焦点。
  return await picked;
};
export {
  annotateBrowserPage
};
