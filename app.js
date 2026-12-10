"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const MOSCOW = {lat: 55.7558, lon: 37.6176};
const GEO_KEY = (typeof YANDEX_GEOCODER_KEY !== "undefined" && YANDEX_GEOCODER_KEY) || YANDEX_API_KEY;
const SUG_KEY = typeof YANDEX_SUGGEST_KEY !== "undefined" ? YANDEX_SUGGEST_KEY : "";
const KEY_OK = k => k && !/ВСТАВЬ/.test(k);
const MINE_KEY = "freeParking.mine.v2";

let PTS = [], mine = loadMine(), origin = null, sel = null, view = "list";
let map = null, Y = null, clusterer = null, meMarker = null, foundMarker = null;
const pinEls = new Map();

/* ---------- утилиты ---------- */
function loadMine() { try { return JSON.parse(localStorage.getItem(MINE_KEY) || "[]"); } catch { return []; } }
function saveMine() { try { localStorage.setItem(MINE_KEY, JSON.stringify(mine)); } catch {} }
const all = () => [...mine, ...PTS];
function dist(a, b) { // км, гаверсинус
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
const fmt = km => km < 1 ? Math.round(km * 100) * 10 + " м" : km.toFixed(km < 10 ? 1 : 0).replace(".", ",") + " км";
const routeUrl = p => `https://yandex.ru/maps/?rtext=~${p.lat},${p.lon}&rtt=auto`;
const naviUrl = p => `yandexnavi://build_route_on_map?lat_to=${p.lat}&lon_to=${p.lon}`;
function from() { // точка отсчёта расстояний
  if (origin) return origin;
  if (map) { const [lon, lat] = map.center; return {lat, lon, label: "центра карты", kind: "center"}; }
  return {...MOSCOW, label: "центра Москвы", kind: "center"};
}
const short = p => (p.conditions || "").replace(p.address, "").replace(/^[\s.,]+/, ""); // в списке без повтора адреса; в карточке — дословно
const fromText = o => o.kind === "me" ? "от вас" : `от «${o.label}»`;

/* ---------- лист снизу ---------- */
const sheet = $("sheet"), body = $("sheetBody");
function setOpen(open) { sheet.classList.toggle("peek", !open); }
function renderList() {
  view = "list";
  const o = from();
  const rows = all().map(p => ({p, d: dist(o, p)})).sort((a, b) => a.d - b.d).slice(0, 40);
  body.innerHTML = `<div class="hd"><div class="t"><h2>Бесплатные места рядом</h2>
    <div class="sub">${PTS.length ? `${PTS.length} мест${mine.length ? ` + ${mine.length} своих` : ""} · расстояние ${o.kind === "center" ? "от " + o.label : fromText(o)}` : "Загрузка…"}</div></div></div>
    <div>${rows.map(({p, d}) => `<button class="row" data-id="${esc(p.id)}"><span class="ic${p.type === "mine" ? " y" : ""}">P</span>
      <span class="t"><b>${esc(p.name)}</b><span>${esc(short(p) || (p.type === "mine" ? "Моё место" : ""))}</span></span><span class="d">${fmt(d)}</span></button>`).join("")}</div>`;
  body.scrollTop = 0;
}
body.addEventListener("click", e => {
  const r = e.target.closest(".row");
  if (r) { const p = all().find(x => x.id === r.dataset.id); if (p) openCard(p, true); }
});

function openCard(p, fly) {
  view = "card";
  selectPin(p);
  const mineP = p.type === "mine";
  body.innerHTML = `<div class="hd"><span class="ic big${mineP ? " y" : ""}">P</span>
    <div class="t"><h2>${esc(p.name)}</h2><div class="sub">${origin ? `${fmt(dist(origin, p))} ${fromText(origin)}` : (mineP ? "Моё место" : "Бесплатная парковка")}</div></div>
    <button class="x" id="cardClose" aria-label="Закрыть">✕</button></div>
    <div class="note"><em>${mineP ? "Моя заметка" : "Условия · Parking Hack"}</em>${esc(p.conditions || "—")}</div>
    <div class="acts">
      <a class="btn p wide" href="${routeUrl(p)}" target="_blank" rel="noopener">Маршрут в Яндекс Картах</a>
      <a class="btn" href="${naviUrl(p)}">Навигатор</a>
      <button class="btn" id="cardBack">Список рядом</button>
      ${mineP ? `<button class="btn del wide" id="cardDel">Удалить моё место</button>` : ""}
    </div>`;
  $("cardClose").onclick = $("cardBack").onclick = () => { selectPin(null); renderList(); setOpen(false); };
  if (mineP) $("cardDel").onclick = () => {
    mine = mine.filter(m => m.id !== p.id); saveMine(); refreshMarkers(); selectPin(null); renderList(); setOpen(false);
  };
  setOpen(true);
  if (fly) flyTo(p, Math.max(map ? map.zoom : 15, 15));
}

function renderAdd(msg = "") {
  view = "add";
  body.innerHTML = `<div class="hd"><span class="ic big y">P</span><div class="t"><h2>Своё бесплатное место</h2>
    <div class="sub">Хранится только на этом телефоне</div></div><button class="x" id="addClose" aria-label="Закрыть">✕</button></div>
    <label class="field"><span>Адрес</span><input id="addAddr" placeholder="Например, Тверская 7" enterkeyhint="done"></label>
    <label class="field"><span>Заметка</span><input id="addNote" placeholder="Где именно, сколько мест" enterkeyhint="done"></label>
    <div class="acts"><button class="btn p" id="addByAddr">По адресу</button><button class="btn" id="addByGeo">Где я сейчас</button></div>
    <div class="msg" id="addMsg">${esc(msg)}</div>`;
  const note = () => $("addNote").value.trim();
  $("addClose").onclick = () => { renderList(); setOpen(false); };
  $("addByAddr").onclick = async () => {
    const q = $("addAddr").value.trim();
    if (!q) return void ($("addMsg").textContent = "Введите адрес");
    $("addMsg").textContent = "Ищу адрес…";
    try { const g = await geocode({geocode: q}); addMine(g.lat, g.lon, g.label, note()); }
    catch (e) { $("addMsg").textContent = errText(e); }
  };
  $("addByGeo").onclick = async () => {
    $("addMsg").textContent = "Определяю местоположение…";
    try {
      const c = await myPos();
      let label = "Моё место";
      try { label = (await geocode({geocode: `${c.lon},${c.lat}`, kind: "house"})).label; } catch {}
      addMine(c.lat, c.lon, label, note());
    } catch (e) { $("addMsg").textContent = errText(e); }
  };
  setOpen(true);
}
function addMine(lat, lon, name, note) {
  const p = {id: "my-" + Date.now(), name, address: name, lat, lon, type: "mine", conditions: note, source: "Моё"};
  mine.unshift(p); saveMine(); refreshMarkers(); openCard(p, true);
}

/* логотип Яндекса держим над листом */
function syncSheet() {
  const h = innerHeight - sheet.getBoundingClientRect().top + 4;
  document.documentElement.style.setProperty("--sheet-h", h + "px");
  if (map) map.update({margin: [$("searchForm").getBoundingClientRect().bottom + 8, 0, h, 0]}); // центр карты — в видимой части
}
new ResizeObserver(syncSheet).observe(sheet);

/* перетаскивание листа */
(() => {
  const g = $("grab"); let y0 = null;
  g.addEventListener("pointerdown", e => { y0 = e.clientY; g.setPointerCapture(e.pointerId); });
  g.addEventListener("pointerup", e => {
    if (y0 === null) return; const dy = e.clientY - y0; y0 = null;
    if (Math.abs(dy) < 6) setOpen(sheet.classList.contains("peek")); else setOpen(dy < 0);
  });
  g.addEventListener("pointercancel", () => { y0 = null; });
})();

/* ---------- геолокация ---------- */
function myPos() {
  return new Promise((ok, fail) => {
    if (!navigator.geolocation) return fail(new Error("geo"));
    navigator.geolocation.getCurrentPosition(
      p => ok({lat: p.coords.latitude, lon: p.coords.longitude}),
      e => fail(new Error(e.code === 1 ? "denied" : "geo")),
      {enableHighAccuracy: true, timeout: 12000, maximumAge: 30000});
  });
}
function errText(e) {
  return ({denied: "Нет доступа к геопозиции. Разрешите её: Настройки → Конфиденциальность → Службы геолокации → Safari.",
    geo: "Не удалось определить местоположение.", notfound: "Адрес не найден — уточните улицу и дом.",
    nokey: "Поиск не работает: не указан ключ в config.js."})[e.message] || "Ошибка сети — попробуйте ещё раз.";
}
$("locate").onclick = async () => {
  const b = $("locate"); b.classList.add("on");
  try {
    const c = await myPos();
    origin = {...c, label: "вас", kind: "me"};
    setPoint("me", c); flyTo(c, 15); selectPin(null); renderList(); setOpen(true);
  } catch (e) { b.classList.remove("on"); body.innerHTML = `<div class="msg">${esc(errText(e))}</div>`; setOpen(true); }
};
$("addBtn").onclick = () => renderAdd();

/* ---------- поиск: геосаджест + геокодер ---------- */
async function geocode(params) {
  if (!KEY_OK(GEO_KEY)) throw new Error("nokey");
  const u = new URL("https://geocode-maps.yandex.ru/1.x/");
  u.search = new URLSearchParams({apikey: GEO_KEY, format: "json", lang: "ru_RU", results: "1",
    ...(params.geocode && !params.kind ? {bbox: "36.8,55.1~38.3,56.1"} : {}), ...params});
  const r = await fetch(u); if (!r.ok) throw new Error("net");
  const g = (await r.json()).response?.GeoObjectCollection?.featureMember?.[0]?.GeoObject;
  if (!g) throw new Error("notfound");
  const [lon, lat] = g.Point.pos.split(" ").map(Number);
  return {lat, lon, label: g.name};
}
async function suggest(text) {
  if (!KEY_OK(SUG_KEY)) return [];
  const u = new URL("https://suggest-maps.yandex.ru/v1/suggest");
  u.search = new URLSearchParams({apikey: SUG_KEY, text, lang: "ru", results: "7", ll: `${MOSCOW.lon},${MOSCOW.lat}`,
    spn: "0.8,0.5", attrs: "uri", print_address: "1"});
  const r = await fetch(u); if (!r.ok) return [];
  return ((await r.json()).results || []).map(x => ({title: x.title?.text || "", sub: x.subtitle?.text || "", uri: x.uri || ""}));
}
const q = $("q"), sug = $("sug"); let sugItems = [], sugTimer = 0, sugSeq = 0;
q.addEventListener("input", () => {
  $("clearQ").hidden = !q.value; clearTimeout(sugTimer);
  const t = q.value.trim(); if (t.length < 2) return hideSug();
  sugTimer = setTimeout(async () => {
    const my = ++sugSeq; const items = await suggest(t).catch(() => []);
    if (my !== sugSeq) return;
    sugItems = items;
    sug.innerHTML = items.map((s, i) => `<li role="option" data-i="${i}"><span>${esc(s.title)}</span>${s.sub ? `<small>${esc(s.sub)}</small>` : ""}</li>`).join("");
    sug.hidden = !items.length;
  }, 220);
});
function hideSug() { sug.hidden = true; sugItems = []; sugSeq++; }
sug.addEventListener("pointerdown", e => e.preventDefault()); // не терять фокус до клика
sug.addEventListener("click", e => {
  const li = e.target.closest("li"); if (!li) return;
  const s = sugItems[+li.dataset.i]; q.value = s.title; hideSug();
  go(s.uri ? {uri: s.uri} : {geocode: [s.title, s.sub].join(", ")}, s.title);
});
$("searchForm").addEventListener("submit", e => {
  e.preventDefault(); const t = q.value.trim(); if (!t) return;
  hideSug(); go({geocode: t}, t);
});
$("clearQ").onclick = () => {
  q.value = ""; $("clearQ").hidden = true; hideSug();
  origin = null; setPoint("found", null); renderList(); q.focus();
};
q.addEventListener("blur", () => setTimeout(hideSug, 150));
async function go(params, label) {
  q.blur();
  try {
    const g = await geocode(params);
    origin = {lat: g.lat, lon: g.lon, label: label.length > 40 ? g.label : label, kind: "addr"};
    setPoint("found", g); flyTo(g, 15); selectPin(null); renderList(); setOpen(true);
  } catch (e) { body.innerHTML = `<div class="msg">${esc(errText(e))}</div>`; setOpen(true); }
}

/* ---------- карта (Яндекс Карты JS API v3) ---------- */
function flyTo(p, zoom) { if (map) map.update({location: {center: [p.lon, p.lat], zoom, duration: 400}}); }
function selectPin(p) {
  if (sel) pinEls.get(sel.id)?.classList.remove("sel");
  sel = p;
  if (p) pinEls.get(p.id)?.classList.add("sel");
}
function setPoint(kind, c) {
  if (!map) return;
  const cur = kind === "me" ? meMarker : foundMarker;
  if (cur) map.removeChild(cur);
  let m = null;
  if (c) {
    const el = document.createElement("div"); el.className = kind;
    m = new Y.YMapMarker({coordinates: [c.lon, c.lat], zIndex: 1000}, el); map.addChild(m);
  }
  if (kind === "me") meMarker = m; else foundMarker = m;
}
const features = () => all().map(p => ({type: "Feature", id: p.id, geometry: {type: "Point", coordinates: [p.lon, p.lat]}, properties: {p}}));
function refreshMarkers() { if (clusterer) clusterer.update({features: features()}); }

function loadScript(src) {
  return new Promise((ok, fail) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = fail; document.head.append(s); });
}
async function initMap() {
  if (!KEY_OK(YANDEX_API_KEY)) throw new Error("Вставьте ключ JavaScript API Яндекс Карт в config.js (YANDEX_API_KEY).");
  await loadScript(`https://api-maps.yandex.ru/v3/?apikey=${encodeURIComponent(YANDEX_API_KEY)}&lang=ru_RU`)
    .catch(() => { throw new Error("Не удалось загрузить Яндекс Карты. Проверьте интернет и ключ в config.js."); });
  await ymaps3.ready;
  Y = ymaps3;
  Y.import.registerCdn("https://cdn.jsdelivr.net/npm/{package}", "@yandex/ymaps3-clusterer@0.0.13");
  const {YMapClusterer, clusterByGrid} = await Y.import("@yandex/ymaps3-clusterer");
  const dark = matchMedia("(prefers-color-scheme: dark)");
  map = new Y.YMap($("map"), {location: {center: [MOSCOW.lon, MOSCOW.lat], zoom: 11}, theme: dark.matches ? "dark" : "light"},
    [new Y.YMapDefaultSchemeLayer({}), new Y.YMapDefaultFeaturesLayer({})]);
  dark.addEventListener("change", () => map.update({theme: dark.matches ? "dark" : "light"}));
  clusterer = new YMapClusterer({
    method: clusterByGrid({gridSize: 64}),
    features: features(),
    marker: f => {
      const p = f.properties.p, el = document.createElement("div");
      el.className = "pin" + (p.type === "mine" ? " y" : "") + (sel && sel.id === p.id ? " sel" : "");
      el.textContent = "P"; el.setAttribute("role", "button"); el.setAttribute("aria-label", p.name);
      pinEls.set(p.id, el);
      el.addEventListener("click", e => { e.stopPropagation(); openCard(p, false); });
      return new Y.YMapMarker({coordinates: f.geometry.coordinates}, el);
    },
    cluster: (coordinates, fs) => {
      const el = document.createElement("div"); el.className = "cl"; el.textContent = fs.length;
      el.setAttribute("role", "button"); el.setAttribute("aria-label", `${fs.length} мест — приблизить`);
      el.addEventListener("click", e => { e.stopPropagation(); map.update({location: {center: coordinates, zoom: map.zoom + 2, duration: 300}}); });
      return new Y.YMapMarker({coordinates}, el);
    }
  });
  map.addChild(clusterer);
  syncSheet();
  map.addChild(new Y.YMapListener({onActionEnd: () => { if (view === "list" && !origin) renderList(); }}));
}

/* ---------- старт ---------- */
setOpen(false); renderList();
fetch("data/parkings.json").then(r => r.json()).then(d => { PTS = d; refreshMarkers(); if (view === "list") renderList(); })
  .catch(() => { body.innerHTML = `<div class="msg">Не удалось загрузить список парковок.</div>`; });
initMap().catch(e => { const m = $("maperr"); m.textContent = e.message; m.hidden = false; console.error(e); });
