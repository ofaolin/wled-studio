// WLED Studio — app shell: header (pixel logo, nav, controller switcher,
// connection status), phone tab bar, and the page heading.
//
//   import { mountShell } from "./js/shell.js";
//   const main = mountShell({
//     page: "dashboard" | "layouts" | "schedules" | "settings" | "studio",
//     title: "Dashboard",                 // page heading (also the document title)
//     subtitle?: "…",                     // line under the heading
//     actions?: Node | Node[] | html string,   // buttons right of the heading
//     controllerSwitcher?: true | { current: id, href?: id => url },  // header menu of controllers
//     server?: true,                      // false: no server (studio ?host= mode) → no status/switcher
//     pageHead?: true,                    // false: no heading block (page draws its own)
//     wide?: false,                       // true: content uses the full window width
//   });
//   // `main` is the element to render the page into (an existing <main id="main"> is reused,
//   // keeping its children; otherwise one is created).
//
//   setPageTitle(title, subtitle?)  setPageActions(nodes)  setSwitcherCurrent(id)

import { icon, esc, h } from "./ui.js";
import { onConnection } from "./sse.js";
import { api } from "./api.js";

const NAV = [
  ["dashboard", "Dashboard", "index.html", "house"],
  ["layouts", "Layouts", "layout.html", "layout"],
  ["schedules", "Schedules", "schedules.html", "clock"],
  ["settings", "Settings", "settings.html", "settings"],
];
let headEl = null, switcher = null;

export function mountShell({ page = "", title = "", subtitle = "", actions = null, controllerSwitcher = false, server = true, pageHead = true, wide = false } = {}) {
  document.body.classList.add("has-tabbar", "page-" + (page || "x"));
  if (title) document.title = title + " · WLED Studio";

  const nav = NAV.map(([k, label, href, ic]) =>
    `<a class="nav-link" href="${href}"${k === page ? ' aria-current="page"' : ""}>${icon(ic)}<span>${label}</span></a>`).join("");
  const header = h("header", { class: "app-header" });
  header.innerHTML = `
    <div class="app-header-inner">
      <a class="brand" href="index.html" aria-label="WLED Studio, dashboard">
        <img class="brand-mark" src="brush.svg" alt="" width="38" height="18">
        <span class="brand-word"><b>WLED <span>STUDIO</span></b></span>
      </a>
      <nav class="app-nav" aria-label="Main">${nav}</nav>
      <div class="header-tools"></div>
    </div>`;
  const skip = h("a", { class: "skip-link", href: "#main" }, "Skip to content");
  document.body.prepend(skip, header);
  const tools = header.querySelector(".header-tools");

  // phone tab bar
  const tabbar = h("nav", { class: "tabbar", "aria-label": "Main" });
  tabbar.innerHTML = NAV.map(([k, label, href, ic]) =>
    `<a class="tab-link" href="${href}"${k === page ? ' aria-current="page"' : ""}><span class="tab-ind"></span>${icon(ic, { size: 16 })}<span>${label}</span></a>`).join("");
  document.body.append(tabbar);

  if (server && controllerSwitcher) { switcher = makeSwitcher(controllerSwitcher === true ? {} : controllerSwitcher); tools.append(switcher.el); }
  if (server) tools.append(makeConn());

  // main
  let main = document.getElementById("main");
  if (!main) { main = h("main", { id: "main" }); document.body.insertBefore(main, tabbar); }
  main.classList.add("app-main"); if (wide) main.classList.add("wide");
  main.tabIndex = -1;
  if (pageHead) {
    headEl = h("div", { class: "page-head" });
    headEl.innerHTML = `<div class="titles"><h1></h1><p class="sub"></p></div><div class="page-actions"></div>`;
    main.prepend(headEl);
    setPageTitle(title, subtitle);
    setPageActions(actions);
  }
  return main;
}

export function setPageTitle(title, subtitle = "") {
  if (!headEl) return;
  headEl.querySelector("h1").textContent = title || "";
  const sub = headEl.querySelector(".sub"); sub.textContent = subtitle || ""; sub.hidden = !subtitle;
}
export function setPageActions(actions) {
  if (!headEl) return;
  const box = headEl.querySelector(".page-actions");
  box.replaceChildren();
  if (typeof actions === "string") box.innerHTML = actions;
  else if (actions) box.append(...[].concat(actions));
  box.hidden = !box.childNodes.length;
}
export function setSwitcherCurrent(id) { switcher?.setCurrent(id); }

/* ---------------- connection indicator ---------------- */
function makeConn() {
  const el = h("div", { class: "conn", role: "status", "aria-live": "polite" });
  el.innerHTML = `<span class="status-dot" data-state="connecting"></span><span class="conn-text">Connecting…</span>`;
  const dot = el.firstElementChild, text = el.lastElementChild;
  let t = 0, t2 = 0, wasOpen = false;
  const show = s => {
    const [st, label, tip] = s === "open" ? ["live", "Live", "Connected to the studio server: changes show up live"]
      : s === "connecting" ? ["connecting", "Connecting…", "Connecting to the studio server…"]
      : ["error", "Offline", "Can't reach the studio server. Retrying…"];
    dot.dataset.state = st; text.textContent = label; el.title = tip; el.setAttribute("aria-label", tip);
  };
  onConnection(s => {
    clearTimeout(t); clearTimeout(t2);
    if (s === "open") { wasOpen = true; show("open"); return; }
    // a short blip while reconnecting shouldn't flash red…
    t = setTimeout(() => show(s), s === "closed" ? 1500 : 800);
    // …but the browser keeps an EventSource "connecting" forever while the server is down:
    // after losing a connection, 5 s without getting it back is offline
    if (s === "connecting" && wasOpen) t2 = setTimeout(() => show("closed"), 5000);
  });
  return el;
}

/* ---------------- controller switcher ---------------- */
function makeSwitcher({ current = null, href = id => "studio.html?c=" + encodeURIComponent(id) } = {}) {
  const wrap = h("div", { class: "switcher", style: { position: "relative", minWidth: "0" } });
  const btn = h("button", { class: "btn btn-subtle btn-sm switcher-btn", type: "button", "aria-haspopup": "menu", "aria-expanded": "false" });
  wrap.append(btn);
  let list = [], cur = current, menu = null;
  const render = () => {
    const c = list.find(x => x.id === cur);
    btn.innerHTML = `<span class="swatch" style="background:${esc(c?.color || "#5d6574")}"></span><span class="truncate" style="max-width:150px">${esc(c ? c.name : "Controllers")}</span>${icon("chevron-down")}`;
    btn.setAttribute("aria-label", (c ? "Controller: " + c.name : "Choose a controller") + ". Switch controller");
  };
  render();
  const load = () => api.controllers.list().then(d => { list = d.controllers.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); render(); }).catch(() => {});
  load();
  import("./sse.js").then(({ subscribe }) => subscribe("controllers", d => { list = (Array.isArray(d) ? d : d?.controllers || list).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); render(); }));

  function close(focusBtn) {
    if (!menu) return; menu.remove(); menu = null; btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    if (focusBtn) btn.focus();
  }
  function outside(e) { if (!wrap.contains(e.target)) close(); }
  btn.onclick = () => {
    if (menu) return close();
    menu = h("div", { class: "menu", role: "menu", style: { right: "0", top: "calc(100% + 6px)" } });
    menu.innerHTML = `<div class="menu-label px-label">Controllers</div>` +
      (list.map(c => `<a class="menu-item" role="menuitem" href="${esc(href(c.id))}"${c.id === cur ? ' aria-current="true"' : ""}>
        <span class="swatch" style="background:${esc(c.color || "#6aa8ff")}"></span><span class="truncate grow">${esc(c.name)}</span>${c.id === cur ? icon("check") : ""}</a>`).join("")
      || `<div class="menu-item dim" style="cursor:default">No controllers yet</div>`) +
      `<div class="menu-sep"></div><a class="menu-item" role="menuitem" href="index.html">${icon("house")}<span>All controllers</span></a>
       <a class="menu-item" role="menuitem" href="settings.html#controllers">${icon("plus")}<span>Add a controller</span></a>`;
    wrap.append(menu); btn.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    (menu.querySelector('[aria-current="true"]') || menu.querySelector(".menu-item[href]"))?.focus();
    menu.addEventListener("keydown", e => {
      const items = [...menu.querySelectorAll("a.menu-item")], i = items.indexOf(document.activeElement);
      if (e.key === "Escape") { e.preventDefault(); close(true); }
      else if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
      else if (e.key === "Tab") close();
    });
  };
  return { el: wrap, setCurrent(id) { cur = id; render(); }, reload: load };
}
