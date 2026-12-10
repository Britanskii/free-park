"use strict";
const V = new URL(document.currentScript.src).searchParams.get("v") || ""; // версия релиза — для сброса кеша данных
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const MOSCOW = {lat: 55.7558, lon: 37.6176};
/* ключи Яндекса не лежат в репозитории: пользователь вводит их сам, храним в localStorage этого браузера */
const KEYS_KEY = "freeParking.keys.v1", UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEYS = (() => { try { const k = JSON.parse(lsGet(KEYS_KEY) || "{}"); return k && typeof k === "object" ? k : {}; } catch { return {}; } })();
const MAP_KEY = KEYS.map || "", GEO_KEY = KEYS.geocoder || MAP_KEY, SUG_KEY = KEYS.suggest || "";
const MINE_KEY = "freeParking.mine.v2", OSM_KEY = "freeParking.osmOn", PH_KEY = "freeParking.phOn", FAV_KEY = "freeParking.fav.v1";

let fav = new Set(loadJSON(FAV_KEY)), listMode = "near";
let PTS = [], OSM = [], osmOn = lsGet(OSM_KEY) === "1", phOn = lsGet(PH_KEY) !== "0", ptsState = "loading", mine = loadMine(), origin = null, sel = null, view = "list";
let map = null, Y = null, clusterer = null, meMarker = null, foundMarker = null;
const pinEls = new Map();

/* ---------- утилиты ---------- */
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } } // хранилище может быть запрещено
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch {} }
function loadJSON(k) { try { const v = JSON.parse(lsGet(k) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } }
const SPIN = '<span class="spin" aria-hidden="true"></span>';
async function getJSON(url, ms = 20000) { // fetch с таймаутом и проверкой статуса
  const r = await fetch(url, {signal: AbortSignal.timeout?.(ms)});
  if (!r.ok) throw new Error("net");
  return r.json();
}
function loadMine() { return loadJSON(MINE_KEY); }
function saveFav() { lsSet(FAV_KEY, JSON.stringify([...fav])); }
const byId = id => [...mine, ...PTS, ...OSM].find(p => p.id === id);
function toggleFav(p) {
  fav.has(p.id) ? fav.delete(p.id) : fav.add(p.id); saveFav();
  pinEls.get(p.id)?.classList.toggle("fav", fav.has(p.id));
}
function saveMine() { lsSet(MINE_KEY, JSON.stringify(mine)); }
const all = () => [...mine, ...(phOn ? PTS : []), ...(osmOn ? OSM : [])];
const ICON = {mine: " y", osm_free: " b"};
const SRC_COLOR = {free: "#1f9e45", osm_free: "#0a84ff", mine: "#ffcc00"}; // цвет точки = источник данных
function legend() {
  // источники — переключатели: тап включает/выключает их метки на карте
  const chip = (t, n, on) => `<button class="chip" data-src="${t}" aria-pressed="${on}"><i class="dot" style="background:${SRC_COLOR[t]}"></i>${n}</button>`;
  return `<div class="legend">${chip("free", "Parking Hack", phOn)}${chip("osm_free", "OpenStreetMap", osmOn).replace("<i ", osmLoading ? SPIN + "<i hidden " : "<i ")}${mine.length ? `<span class="chip"><i class="dot" style="background:${SRC_COLOR.mine}"></i>Мои места</span>` : ""}</div>`;
}
function dist(a, b) { // км, гаверсинус
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
const fmt = km => km < 1 ? Math.round(km * 100) * 10 + " м" : km.toFixed(km < 10 ? 1 : 0).replace(".", ",") + " км";
const routeUrl = p => `https://yandex.ru/maps/?rtext=~${p.lat},${p.lon}&rtt=auto`;
const naviUrl = p => `yandexnavi://build_route_on_map?lat_to=${p.lat}&lon_to=${p.lon}`;
const placeUrl = p => `https://yandex.ru/maps/?pt=${p.lon},${p.lat}&z=17&l=map&whatshere%5Bpoint%5D=${p.lon}%2C${p.lat}&whatshere%5Bzoom%5D=17`;
/* «Маршрут»: сначала Навигатор (обычная ссылка), если приложение не открылось — маршрут в Яндекс Картах */
function routeWithFallback(e, p) {
  const btn = e.currentTarget;
  if (btn.classList.contains("busy")) { e.preventDefault(); return; } // повторный тап, пока ждём
  btn.classList.add("busy"); btn.textContent = "Открываем маршрут…";
  const done = () => { btn.classList.remove("busy"); btn.textContent = "Маршрут"; };
  // Навигатор открылся ⇔ страница ушла в фон надолго. Короткое мигание (Chrome скрывает страницу на ~10 мс,
  // пробуя открыть yandexnavi://) не считается.
  // iOS замораживает таймеры, пока открыт Навигатор, поэтому снимаем индикатор сразу при возврате на страницу.
  let hiddenAt = null, hiddenMs = 0, left = false, timer = 0;
  const finish = () => { clearTimeout(timer); document.removeEventListener("visibilitychange", vis); removeEventListener("pagehide", gone); done(); };
  const vis = () => {
    if (document.visibilityState === "hidden") hiddenAt = performance.now();
    else if (hiddenAt !== null) { hiddenMs += performance.now() - hiddenAt; hiddenAt = null; if (hiddenMs >= 400) finish(); } // вернулись из Навигатора
  };
  const gone = () => { left = true; };
  document.addEventListener("visibilitychange", vis);
  addEventListener("pagehide", gone, {once: true});
  timer = setTimeout(() => {
    if (!left && document.visibilityState === "visible" && hiddenMs < 400) {
      document.removeEventListener("visibilitychange", vis); removeEventListener("pagehide", gone);
      location.href = routeUrl(p); // кнопка крутится до перехода
    } else finish();
  }, 1500);
  // переход по href="yandexnavi://…" делает сама ссылка, без window.open
}
function from() { // точка отсчёта расстояний
  if (origin) return origin;
  if (map) { const [lon, lat] = map.center; return {lat, lon, label: "центра карты", kind: "center"}; }
  return {...MOSCOW, label: "центра Москвы", kind: "center"};
}
// текст условий без служебного: у OSM убираем «Бесплатно (в OSM: fee=no).» и тип, если он уже в названии
function cond(p) {
  let c = p.conditions || "";
  if (p.type === "osm_free") c = c.replace(/^Бесплатно \(в OSM: fee=no\)\.\s*/, "").replace(/Тип: ([^.]+)\.\s*/, (m, t) => p.name.includes(t) ? "" : m)
    .replace(/Мест: (\d+)\.\s*/, (m, n) => p.name.includes(n + " мест") ? "" : m);
  return c.trim();
}
const short = p => cond(p).replace(p.address, "").replace(/^[\s.,]+/, ""); // в списке без повтора адреса; в карточке — дословно
const fromText = o => o.kind === "me" ? "от вас" : `от «${esc(o.label)}»`; // label — ввод пользователя

/* ---------- лист снизу ---------- */
const sheet = $("sheet"), body = $("sheetBody");
// три состояния листа: open — развёрнут, peek — заголовок и источники, mini — только ручка
function setOpen(open) { sheet.classList.remove("mini"); sheet.classList.toggle("peek", !open); }
const sheetState = () => sheet.classList.contains("mini") ? "mini" : sheet.classList.contains("peek") ? "peek" : "open";
function setSheet(st) { if (st === "mini") sheet.classList.add("peek", "mini"); else setOpen(st === "open"); }
function renderList() {
  view = "list";
  const o = from(), favMode = listMode === "fav";
  if (favMode && !OSM.length && [...fav].some(id => id.startsWith("osm-"))) loadOsm().then(() => view === "list" && listMode === "fav" && renderList());
  const src = favMode ? [...mine, ...PTS, ...OSM].filter(p => fav.has(p.id)) : all();
  const rows = src.map(p => ({p, d: dist(o, p)})).sort((a, b) => a.d - b.d).slice(0, favMode ? 500 : 40);
  const tabs = `<div class="seg" role="tablist"><button role="tab" data-mode="near" aria-selected="${!favMode}">Рядом</button><button role="tab" data-mode="fav" aria-selected="${favMode}">★ Избранное${fav.size ? " " + fav.size : ""}</button></div>`;
  if (favMode) {
    body.innerHTML = `${tabs}
      ${rows.length ? rows.map(row).join("") : `<div class="msg">Пока пусто. Откройте парковку и нажмите ☆, чтобы добавить её сюда.</div>`}`;
    body.scrollTop = 0; return;
  }
  body.innerHTML = `${tabs}<div class="hd"><div class="t">
    <div class="sub">${ptsState === "loading" ? `${SPIN} Загружаем парковки…` : ptsState === "error" ? `Не удалось загрузить парковки. <button class="link" id="retryPts">Повторить</button>` : ""}</div>${osmErr ? `<div class="sub">Не удалось загрузить OSM. <button class="link" id="retryOsm">Повторить</button></div>` : ""}${legend()}</div></div>
    <div>${rows.map(row).join("")}</div>`;
  body.scrollTop = 0;
}
const row = ({p, d}) => `<button class="row" data-id="${esc(p.id)}"><span class="ic${ICON[p.type] || ""}">P</span>
      <span class="t"><b>${fav.has(p.id) ? '<i class="star">★</i> ' : ""}${esc(p.name)}</b><span>${esc(short(p) || (p.type === "mine" ? "Моё место" : ""))}</span></span><span class="d">${fmt(d)}</span></button>`;
body.addEventListener("click", e => {
  if (e.target.id === "retryPts") return loadPts();
  if (e.target.id === "retryOsm") return setOsm(true);
  const c = e.target.closest(".chip[data-src]");
  if (c) { c.dataset.src === "free" ? setPh(!phOn) : setOsm(!osmOn); return; }
  const t = e.target.closest(".seg button");
  if (t) { listMode = t.dataset.mode; renderList(); setOpen(true); return; }
  const r = e.target.closest(".row");
  if (r) { const p = byId(r.dataset.id); if (p) openCard(p, true); }
});

function openCard(p, fly) {
  view = "card";
  selectPin(p);
  const mineP = p.type === "mine", osmP = p.type === "osm_free";
  body.innerHTML = `<div class="hd"><span class="ic big${ICON[p.type] || ""}">P</span>
    <div class="t"><h2>${esc(p.name)}</h2>${osmP && !p.address ? `<div class="sub" id="cardNear"></div>` : ""}${origin ? `<div class="sub">${fmt(dist(origin, p))} ${fromText(origin)}</div>` : ""}</div>
    <button class="x favb${fav.has(p.id) ? " on" : ""}" id="cardFav" aria-pressed="${fav.has(p.id)}" aria-label="${fav.has(p.id) ? "Убрать из избранного" : "В избранное"}">${fav.has(p.id) ? "★" : "☆"}</button>
    <button class="x" id="cardClose" aria-label="Закрыть">✕</button></div>
    <div class="acts">
      <a class="btn p wide" id="cardRoute" href="${naviUrl(p)}">Маршрут</a>
      <a class="btn" href="${placeUrl(p)}" target="_blank" rel="noopener">В Яндекс Картах</a>
      <button class="btn" id="cardBack">Список рядом</button>
    </div>
    ${cond(p) ? `<div class="note">${esc(cond(p))}</div>` : ""}
    ${mineP ? `<div class="acts"><button class="btn del wide" id="cardDel">Удалить моё место</button></div>` : ""}`;
  $("cardClose").onclick = $("cardBack").onclick = () => { selectPin(null); renderList(); setOpen(false); };
  $("cardRoute").onclick = e => routeWithFallback(e, p);
  $("cardFav").onclick = () => {
    toggleFav(p); const on = fav.has(p.id), b = $("cardFav");
    b.textContent = on ? "★" : "☆"; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on);
    b.setAttribute("aria-label", on ? "Убрать из избранного" : "В избранное");
  };
  if (mineP) $("cardDel").onclick = () => {
    mine = mine.filter(m => m.id !== p.id); saveMine(); fav.delete(p.id); saveFav(); refreshMarkers(); selectPin(null); renderList(); setOpen(false);
  };
  setOpen(true);
  if (fly) flyTo(p, Math.max(map ? map.zoom : 15, 15));
  if (osmP && !p.address) nearAddr(p).then(a => { const el = $("cardNear"); if (a && el && sel === p) el.textContent = a; });
}
const addrCache = new Map(); // адреса для точек OSM — только в памяти страницы, по одному запросу на открытую карточку
async function nearAddr(p) {
  if (!addrCache.has(p.id)) addrCache.set(p.id, geocode({geocode: `${p.lon},${p.lat}`, kind: "house"}).then(g => g.label).catch(() => ""));
  return addrCache.get(p.id);
}

function renderAdd(msg = "") {
  view = "add";
  body.innerHTML = `<div class="hd"><span class="ic big y">P</span><div class="t"><h2>Своё место</h2></div><button class="x" id="addClose" aria-label="Закрыть">✕</button></div>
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
// iOS 26, сайт на экране «Домой»: fixed-элементы с bottom:0 заканчиваются выше низа экрана. Меряем разницу и сдвигаем низ.
function fixGap() {
  if (!(navigator.standalone || matchMedia("(display-mode: standalone)").matches)) return;
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;bottom:0;width:1px;visibility:hidden;pointer-events:none";
  document.body.append(probe);
  const h = probe.getBoundingClientRect().height; probe.remove();
  const full = innerWidth > innerHeight ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
  const gap = Math.round(full - h);
  document.documentElement.style.setProperty("--gap", gap > 0 && gap < 120 ? gap + "px" : "0px");
}
fixGap(); addEventListener("resize", () => { fixGap(); syncSheet(); });
function syncSheet() {
  const h = $("map").getBoundingClientRect().bottom - sheet.getBoundingClientRect().top + 4; // от низа карты, а не innerHeight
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
    const st = sheetState();
    if (Math.abs(dy) < 6) setSheet(st === "peek" ? "open" : "peek");          // тап: мини/развёрнут → средний, средний → развёрнут
    else if (dy < 0) setSheet(st === "mini" ? "peek" : "open");              // вверх
    else setSheet(st === "open" ? "peek" : "mini");                          // вниз
  });
  g.addEventListener("click", e => { if (e.detail === 0) setSheet(sheetState() === "peek" ? "open" : "peek"); }); // клавиатура/VoiceOver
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
    nokey: "Поиск не работает: не введён ключ геокодера (внизу — «Ключи API»)."})[e.message] || "Ошибка сети — попробуйте ещё раз.";
}
$("locate").onclick = async () => {
  const b = $("locate"); b.classList.add("on");
  view = "msg"; body.innerHTML = `<div class="msg">${SPIN} Определяю местоположение…</div>`; setOpen(true);
  try {
    const c = await myPos();
    origin = {...c, label: "вас", kind: "me"};
    setPoint("me", c); flyTo(c, 15); selectPin(null); renderList(); setOpen(true);
  } catch (e) { b.classList.remove("on"); body.innerHTML = `<div class="msg">${esc(errText(e))}</div>`; setOpen(true); }
};
$("addBtn").onclick = () => renderAdd();

/* ---------- слой OpenStreetMap (fee=no), по умолчанию выключен ---------- */
let osmLoading = false, osmErr = false, osmReq = null;
async function setOsm(on) {
  if (osmLoading) return;
  osmErr = false;
  if (on && !OSM.length) {
    osmLoading = true; if (view === "list") renderList();
    try { await loadOsm(); }
    catch { osmLoading = false; osmErr = true; if (view === "list") renderList(); return; } // слой остаётся выключенным
    osmLoading = false;
  }
  osmOn = on; lsSet(OSM_KEY, on ? "1" : "0");
  if (sel && sel.type === "osm_free" && !on) selectPin(null);
  refreshMarkers(); if (view === "list") renderList();
}
function setPh(on) {
  phOn = on;
  lsSet(PH_KEY, on ? "1" : "0");
  if (sel && sel.type === "free" && !on) selectPin(null);
  refreshMarkers(); renderList();
}
function loadOsm() { // один запрос на всех: повторный тап и избранное ждут тот же промис
  if (OSM.length) return Promise.resolve();
  return osmReq ??= getJSON(`data/osm-free.json?v=${V}`, 40000).then(d => { OSM = d; }).finally(() => { osmReq = null; });
}

/* ---------- поиск: геосаджест + геокодер ---------- */
async function geocode(params) {
  if (!GEO_KEY) throw new Error("nokey");
  const u = new URL("https://geocode-maps.yandex.ru/1.x/");
  u.search = new URLSearchParams({apikey: GEO_KEY, format: "json", lang: "ru_RU", results: "1",
    ...(params.geocode && !params.kind ? {bbox: "36.8,55.1~38.3,56.1"} : {}), ...params});
  const g = (await getJSON(u, 10000)).response?.GeoObjectCollection?.featureMember?.[0]?.GeoObject;
  if (!g) throw new Error("notfound");
  const [lon, lat] = g.Point.pos.split(" ").map(Number);
  return {lat, lon, label: g.name};
}
async function suggest(text) {
  if (!SUG_KEY) return [];
  const u = new URL("https://suggest-maps.yandex.ru/v1/suggest");
  u.search = new URLSearchParams({apikey: SUG_KEY, text, lang: "ru", results: "7", ll: `${MOSCOW.lon},${MOSCOW.lat}`,
    spn: "0.8,0.5", attrs: "uri", print_address: "1"});
  return ((await getJSON(u, 6000)).results || []).map(x => ({title: x.title?.text || "", sub: x.subtitle?.text || "", uri: x.uri || ""}));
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
  view = "msg"; body.innerHTML = `<div class="msg">${SPIN} Ищу «${esc(label)}»…</div>`; setOpen(true);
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
  return new Promise((ok, fail) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => { s.remove(); fail(); }; document.head.append(s); });
}
async function loadScriptRetry(src, tries = 3) { // Яндекс иногда отвечает 429 — пробуем ещё раз с паузой
  for (let i = 1; ; i++) {
    try { return await loadScript(src); }
    catch (e) { if (i >= tries) throw e; await new Promise(r => setTimeout(r, 1500 * i)); }
  }
}
async function initMap() {
  await loadScriptRetry(`https://api-maps.yandex.ru/v3/?apikey=${encodeURIComponent(MAP_KEY)}&lang=ru_RU`);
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
      el.className = "pin" + (ICON[p.type] || "") + (sel && sel.id === p.id ? " sel" : "") + (fav.has(p.id) ? " fav" : "");
      el.textContent = "P"; el.setAttribute("role", "button"); el.setAttribute("aria-label", p.name);
      pinEls.set(p.id, el);
      return new Y.YMapMarker({coordinates: f.geometry.coordinates, onClick: () => openCard(p, false)}, el);
    },
    cluster: (coordinates, fs) => {
      const el = document.createElement("div"); el.className = "cl"; el.textContent = fs.length;
      const n = {}; for (const f of fs) { const t = f.properties.p.type; n[t] = (n[t] || 0) + 1; }
      let acc = 0; const stops = Object.entries(n).map(([t, c]) => `${SRC_COLOR[t]} ${acc / fs.length * 360}deg ${(acc += c) / fs.length * 360}deg`);
      el.style.background = `conic-gradient(${stops.join(",")})`; // сектора по источникам
      el.setAttribute("role", "button"); el.setAttribute("aria-label", `${fs.length} мест — приблизить`);
      return new Y.YMapMarker({coordinates, onClick: () => map.update({location: {center: coordinates, zoom: map.zoom + 2, duration: 300}})}, el);
    }
  });
  map.addChild(clusterer);
  syncSheet();
  map.addChild(new Y.YMapListener({onActionEnd: () => { if (view === "list" && !origin) renderList(); }}));
}

/* ---------- старт ---------- */
function loadPts() {
  ptsState = "loading"; if (view === "list") renderList();
  getJSON(`data/parkings.json?v=${V}`)
    .then(d => { PTS = d; ptsState = "ok"; refreshMarkers(); })
    .catch(() => { ptsState = "error"; })
    .finally(() => { if (view === "list") renderList(); });
}
function mapError(text) {
  $("maperr").innerHTML = `<div><p>${esc(text)}</p><div class="acts"><button class="btn p" id="retryMap">Повторить</button><button class="btn" id="errKeys">Ключи API</button></div></div>`;
  $("maperr").hidden = false; $("retryMap").onclick = startMap; $("errKeys").onclick = openKeys;
}
function startMap() {
  if (!MAP_KEY) { $("maploader").hidden = true; mapError("Чтобы показать карту, введите ключ JavaScript API Яндекс Карт."); openKeys(); return; }
  $("maperr").hidden = true; $("maploader").hidden = false;
  initMap()
    .catch(e => { console.error(e); if (!map) mapError("Не удалось загрузить карту. Проверьте интернет и ключ JavaScript API."); })
    .finally(() => { $("maploader").hidden = true; });
}

/* ---------- ключи API ---------- */
function openKeys() {
  const d = $("keysDlg");
  for (const k of ["map", "suggest", "geocoder"]) d.querySelector(`[name=${k}]`).value = KEYS[k] || "";
  $("keysMsg").textContent = "";
  if (!d.open) d.showModal();
}
$("keysForm").addEventListener("submit", e => {
  const f = new FormData(e.target), k = {};
  for (const n of ["map", "suggest", "geocoder"]) { const v = String(f.get(n) || "").trim(); if (v) k[n] = v; }
  const bad = Object.values(k).some(v => !UUID.test(v));
  if (!k.map || bad) { e.preventDefault(); $("keysMsg").textContent = !k.map ? "Ключ карты обязателен." : "Ключ выглядит как 8-4-4-4-12 символов (UUID)."; return; }
  lsSet(KEYS_KEY, JSON.stringify(k));
  location.reload(); // ключ карты подставляется в скрипт Яндекса при загрузке
});
$("keysCancel").onclick = () => $("keysDlg").close();
$("keysBtn").onclick = () => { $("infoDlg").close(); openKeys(); };
$("infoBtn").onclick = () => $("infoDlg").showModal();

setOpen(false); renderList(); loadPts(); startMap();
if (osmOn) { osmOn = false; setOsm(true); } // слой был включён в прошлый раз
// вернулись «Назад» из Яндекс Карт (bfcache) — снять индикатор
addEventListener("pageshow", () => document.querySelectorAll(".busy").forEach(b => { b.classList.remove("busy"); b.textContent = "Маршрут"; }));
