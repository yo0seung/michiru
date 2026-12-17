"use strict";

const STORAGE_KEY = "michiru.exploration.v1";
const CENTER = [36.3493, 138.1595];
const MAX_GPS_ACCURACY = 40;
const MAX_GPS_STEP = 55;
const MAX_WALK_SPEED = 6;

const spots = [
  {
    id: "kitamuki",
    name: "北向観音",
    subtitle: "善光寺との両詣りで知られる観音堂",
    category: "お寺・文化財",
    coordinates: [36.3508, 138.1578],
    officialUrl: "https://www.kitamuki-kannon.com/",
    description: "現世利益を願う厄除観音として知られる北向観音堂。本堂が北を向き、長野市の善光寺（南向き）と向き合うことから「北向」と名付けられたと伝えられています。門前の大門通りは、別所温泉の参道です。",
    art: "temple",
  },
  {
    id: "anrakuji",
    name: "安楽寺",
    subtitle: "国宝・木造八角三重塔",
    category: "お寺・国宝",
    coordinates: [36.3494, 138.1638],
    officialUrl: "http://www.anrakuji.com/",
    description: "信州最古の禅寺とされる臨済宗の寺院です。境内にある木造八角三重塔は、八角塔としては日本で唯一の木造建築で、国宝に指定されています。",
    art: "pagoda",
  },
  {
    id: "jorakuji",
    name: "常楽寺",
    subtitle: "北向観音の本坊・石造多宝塔",
    category: "お寺・重要文化財",
    coordinates: [36.3535, 138.1647],
    officialUrl: "https://www.kitamuki-kannon.com/jorakuji/",
    description: "北向観音の本坊。境内には国の重要文化財に指定された石造多宝塔があり、樹齢約350年と紹介される「御船の松」も見どころです。",
    art: "pine",
  },
  {
    id: "bessho-shrine",
    name: "別所神社",
    subtitle: "温泉街を見渡す高台の神社",
    category: "神社・文化財",
    coordinates: [36.3517, 138.1605],
    officialUrl: "https://www.bessho-onsen.com/sightseeing.html",
    description: "別所温泉の高台にある神社です。18世紀の本殿は、瓦葺きの屋根や彫刻が特徴として紹介されています。境内から温泉街を見渡せます。",
    art: "shrine",
  },
];

const artBackgrounds = {
  temple: ["#e6e7d8", "#a5b39a", "#607662"],
  pagoda: ["#e9e1d1", "#bd9976", "#704f3c"],
  pine: ["#e4e8db", "#82977b", "#435b4c"],
  shrine: ["#e8e4d7", "#b99a73", "#746247"],
};

function initialState() {
  return { edges: {}, visited: [], lastLocation: null };
}

function loadState() {
  const legacySegments = [];
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!stored || typeof stored !== "object") return { ...initialState(), legacySegments };
    const edges = {};
    for (const [key, edge] of Object.entries(stored.edges || {})) {
      if (Array.isArray(edge?.ranges) && Array.isArray(edge?.coords) && Number.isFinite(edge.length)) {
        edges[key] = edge;
      } else if (Array.isArray(edge?.points) && edge.points.length === 2) {
        legacySegments.push(edge.points);
      }
    }
    return {
      edges,
      visited: Array.isArray(stored.visited) ? stored.visited.filter((id) => spots.some((spot) => spot.id === id)) : [],
      lastLocation: null,
      legacySegments,
    };
  } catch (error) {
    console.error("保存した散策データを読み込めませんでした。", error);
    return { ...initialState(), legacySegments };
  }
}

const loadedState = loadState();
const state = {
  edges: loadedState.edges,
  visited: loadedState.visited,
  lastLocation: null,
};
const legacySegments = loadedState.legacySegments;

let map;
let exploredLayer;
let roadGraph = null;
let markerById = new Map();
let userMarker = null;
let watchId = null;
let simTimeout = null;
let baseMapLoaded = false;

const distanceEl = document.getElementById("distance");
const visitedEl = document.getElementById("visited-count");
const progressBar = document.getElementById("progress-bar");
const progressCaption = document.getElementById("progress-caption");
const gpsMessage = document.getElementById("gps-message");
const trackingButton = document.getElementById("tracking-button");
const trackingLabel = document.getElementById("tracking-label");
const mapCaption = document.getElementById("map-caption");
const dialog = document.getElementById("spot-dialog");

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      edges: state.edges,
      visited: state.visited,
    }));
    return true;
  } catch (error) {
    console.error("散策データを保存できませんでした。", error);
    gpsMessage.textContent = "保存できませんでした。ブラウザの空き容量をご確認ください";
    return false;
  }
}

function formatDistance(meters) {
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${km.toFixed(km >= 10 ? 0 : 1)}<span>km</span>`;
  }
  return `${Math.round(meters / 10) * 10}<span>m</span>`;
}

function refresh() {
  distanceEl.innerHTML = formatDistance(MichiruRoadNetwork.totalDistance(state.edges));
  visitedEl.innerHTML = `${state.visited.length}<span>/${spots.length}</span>`;
  progressBar.style.width = `${(state.visited.length / spots.length) * 100}%`;
  progressCaption.textContent = state.visited.length === spots.length
    ? "別所温泉の見どころをすべて発見しました"
    : state.visited.length > 0
      ? `あと${spots.length - state.visited.length}か所で見どころを発見`
      : MichiruRoadNetwork.totalDistance(state.edges) > 0
        ? "道の記録が増えています"
        : "最初の一歩を記録しよう";

  document.querySelectorAll(".spot-row").forEach((row) => {
    row.classList.toggle("is-visited", state.visited.includes(row.dataset.spotId));
  });
  markerById.forEach((marker, id) => {
    const pin = marker.getElement()?.querySelector(".pin");
    if (pin) pin.parentElement.classList.toggle("visited", state.visited.includes(id));
  });

  renderExploredArea();
}

function renderExploredArea() {
  if (!exploredLayer) return;
  exploredLayer.clearLayers();
  const walkedLines = Object.values(state.edges)
    .flatMap((edge) => edge.ranges.map((range) => MichiruRoadNetwork.pointsForRange(edge.coords, range)));
  if (walkedLines.length === 0) return;

  const metersPerPixel = 156543.03392
    * Math.cos(map.getCenter().lat * Math.PI / 180)
    / (2 ** map.getZoom());
  const areaWidth = Math.max(2, 38 / metersPerPixel);
  const pathWidth = Math.max(2.5, 8 / metersPerPixel);

  L.polyline(walkedLines, {
    color: "#b7d0bb",
    weight: areaWidth,
    opacity: 0.62,
    lineCap: "round",
    lineJoin: "round",
    smoothFactor: 0,
    interactive: false,
  }).addTo(exploredLayer);
  L.polyline(walkedLines, {
    color: "#526e5d",
    weight: pathWidth,
    opacity: 0.96,
    lineCap: "round",
    lineJoin: "round",
    smoothFactor: 0,
    interactive: false,
  }).addTo(exploredLayer);
}

function iconSvg(kind) {
  const icons = {
    temple: '<path d="M5 11h14M7 11v9m10-9v9M4 20h16M12 3 3 9h18l-9-6Z"/><path d="M10 15h4"/>',
    pagoda: '<path d="M12 3 7 6h10l-5-3Zm-3 3-4 3h14l-4-3Zm-3 3-3 4h18l-3-4Zm3 4v7m6-7v7M4 20h16M10 16h4"/>',
    pine: '<path d="M12 3 7 9h3l-5 5h5l-4 5h12l-4-5h5l-5-5h3l-5-6Z"/><path d="M12 17v4"/>',
    shrine: '<path d="M4 9h16M6 9v11m12-11v11M4 20h16M3 6h18l-9-3-9 3Zm5 7h8v4H8z"/>',
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[kind]}</svg>`;
}

function renderSpots() {
  const list = document.getElementById("spot-list");
  list.innerHTML = spots.map((spot) => `
    <button class="spot-row" type="button" data-spot-id="${spot.id}" aria-label="${spot.name}の詳細を表示">
      <span class="spot-thumb" style="background:${artBackgrounds[spot.art][0]}">${iconSvg(spot.art)}</span>
      <span class="spot-copy"><span class="spot-name">${spot.name}</span><span class="spot-subtitle">${spot.subtitle}</span></span>
      <span class="spot-state" aria-hidden="true">＋</span>
    </button>
  `).join("");
  list.addEventListener("click", (event) => {
    const row = event.target.closest("[data-spot-id]");
    if (row) openSpot(row.dataset.spotId);
  });
}

function markerIcon(spot) {
  return L.divIcon({
    className: "",
    html: `<div class="michiru-marker" aria-hidden="true"><div class="pin"><span>${spot.name.slice(0, 1)}</span></div></div>`,
    iconSize: [34, 40],
    iconAnchor: [17, 36],
  });
}

function openSpot(id) {
  const spot = spots.find((item) => item.id === id);
  if (!spot) return;
  document.getElementById("dialog-category").textContent = spot.category;
  document.getElementById("dialog-title").textContent = spot.name;
  document.getElementById("dialog-description").textContent = spot.description;
  document.getElementById("official-link").href = spot.officialUrl;
  const [background, middle, foreground] = artBackgrounds[spot.art];
  document.getElementById("dialog-art").innerHTML = `
    <svg viewBox="0 0 420 165" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${spot.name}を表現したイラスト">
      <rect width="420" height="165" fill="${background}"/>
      <circle cx="335" cy="39" r="21" fill="#d6c6a5" opacity=".65"/>
      <path d="M0 123Q80 82 165 119T330 108T460 118v47H0Z" fill="${middle}" opacity=".72"/>
      <path d="M0 144Q89 112 186 140t234-6v31H0Z" fill="${foreground}" opacity=".58"/>
      <g transform="translate(210 90)" fill="none" stroke="${foreground}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${artShape(spot.art)}</g>
      <path d="M30 28h55M35 35h34" stroke="${foreground}" stroke-width="1" opacity=".4"/>
      <text x="24" y="146" fill="${foreground}" font-family="serif" font-size="12" letter-spacing="3">BESSHO ONSEN</text>
    </svg>`;
  dialog.showModal();
  map.flyTo(spot.coordinates, 17, { duration: 0.7 });
}

function artShape(kind) {
  const shapes = {
    temple: '<path d="M-51 8h102M-43 8V44m86-36v36M-58 44h116M0-40l-61 38h122L0-40Zm-37 0h74M-20 21h40v23h-40z"/>',
    pagoda: '<path d="M0-51-23-37h46L0-51Zm-15 14-21 17h72l-21-17Zm-21 17-17 19h106L38-20ZM-27-1v49m54-49v49M-48 48h96M-15 9h30v17h-30z"/>',
    pine: '<path d="M0-48-28-15h17L-40 8h21L-39 32h78L19 8h21L11-15h17L0-48Zm0 58v45"/>',
    shrine: '<path d="M-51-21h102L0-46l-51 25Zm8 0v67m86-67v67m-107 0h128M-24-5h48v28h-48zM-58-30h116"/>',
  };
  return shapes[kind];
}

function setupMap() {
  if (!window.L) {
    gpsMessage.textContent = "地図を読み込めません。インターネット接続をご確認ください";
    trackingButton.disabled = true;
    document.getElementById("simulate-button").disabled = true;
    return false;
  }
  map = L.map("map", { zoomControl: false, attributionControl: false, scrollWheelZoom: true }).setView(CENTER, 15);
  const baseMap = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  });
  baseMap.on("tileload", () => {
    if (baseMapLoaded) return;
    baseMapLoaded = true;
    if (!state.lastLocation) mapCaption.textContent = "未探索の道は薄いグレー、歩いた道は色付きで表示されます";
  });
  baseMap.on("tileerror", () => {
    if (baseMapLoaded) return;
    mapCaption.textContent = "背景地図を読み込めません。インターネット接続をご確認ください";
  });
  baseMap.addTo(map);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  exploredLayer = L.layerGroup().addTo(map);
  map.on("zoomend", renderExploredArea);
  spots.forEach((spot) => {
    const marker = L.marker(spot.coordinates, { icon: markerIcon(spot), title: spot.name, alt: spot.name }).addTo(map);
    marker.bindTooltip(spot.name, {
      permanent: true,
      direction: "right",
      offset: [9, -10],
      className: "spot-label",
    });
    marker.bindPopup(`${spot.name}<br><button type="button" data-open-spot="${spot.id}">見どころを見る →</button>`);
    marker.on("popupopen", (event) => {
      const button = event.popup.getElement().querySelector("[data-open-spot]");
      if (button) button.addEventListener("click", () => openSpot(button.dataset.openSpot));
    });
    markerById.set(spot.id, marker);
  });
  refresh();
  return true;
}

function setUserMarker(point) {
  if (userMarker) {
    userMarker.setLatLng(point);
    return;
  }
  userMarker = L.marker(point, {
    icon: L.divIcon({ className: "", html: '<div class="user-marker"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
    title: "現在地",
    zIndexOffset: 1000,
  }).addTo(map);
}

function discoverSpots(point) {
  let discovered = false;
  for (const spot of spots) {
    if (!state.visited.includes(spot.id) && MichiruRoadNetwork.metersBetween(point, spot.coordinates) <= 45) {
      state.visited.push(spot.id);
      gpsMessage.textContent = `${spot.name}を見つけました`;
      mapCaption.textContent = `${spot.name}を見つけました`;
      discovered = true;
    }
  }
  return discovered;
}

function recordPosition(point, accuracy, timestamp) {
  setUserMarker(point);
  if (!roadGraph) {
    gpsMessage.textContent = "道路データを準備中です。少し待ってからお試しください";
    return;
  }
  if (!Number.isFinite(accuracy) || accuracy > MAX_GPS_ACCURACY) {
    state.lastLocation = null;
    gpsMessage.textContent = `GPSの精度が低いため記録を保留しています · 精度 約${Math.round(accuracy)}m`;
    return;
  }

  const maxSnapDistance = Math.max(14, Math.min(45, accuracy + 7));
  const snapped = MichiruRoadNetwork.snapPoint(point, roadGraph, maxSnapDistance);
  if (!snapped) {
    state.lastLocation = null;
    gpsMessage.textContent = "近くの道路を確認できないため、この位置は記録しません";
    return;
  }

  const previous = state.lastLocation;
  let recorded = false;
  if (previous) {
    const straightDistance = MichiruRoadNetwork.metersBetween(previous.point, point);
    if (straightDistance >= 2.5) {
      const elapsedSeconds = (timestamp - previous.timestamp) / 1000;
      if (!MichiruRoadNetwork.isPlausibleStep(previous.point, point, elapsedSeconds, MAX_GPS_STEP, MAX_WALK_SPEED)) {
        state.lastLocation = null;
        gpsMessage.textContent = "位置の大きな変化を検知したため、線をつなぎませんでした";
        return;
      }

      const route = MichiruRoadNetwork.findRoute(previous.snapped, snapped, roadGraph, 120);
      const maxPlausibleRoute = Math.max(75, straightDistance * 3 + accuracy);
      if (!route || route.length > maxPlausibleRoute) {
        state.lastLocation = null;
        gpsMessage.textContent = "道路のつながりを確認できないため、線をつなぎませんでした";
        return;
      }
      recorded = MichiruRoadNetwork.addRoute(state.edges, route) > 0;
    }
  }

  state.lastLocation = { point, snapped, timestamp };
  const discovered = discoverSpots(point);
  if (recorded || discovered) {
    saveState();
    refresh();
  }
  if (!recorded && !discovered) gpsMessage.textContent = "現在地を記録中 · 道路に沿って探索しています";
  mapCaption.textContent = "歩いた道だけを道路に沿って記録しています";
}

function showPosition(position) {
  const point = [position.coords.latitude, position.coords.longitude];
  if (!point.every(Number.isFinite)) {
    gpsMessage.textContent = "現在地を取得できませんでした";
    return;
  }
  recordPosition(point, position.coords.accuracy, position.timestamp);
}

function handleLocationError(error) {
  const messages = {
    1: "位置情報が許可されていません。ブラウザの設定をご確認ください",
    2: "現在地を取得できません。屋外で再度お試しください",
    3: "位置情報の取得がタイムアウトしました。再度お試しください",
  };
  gpsMessage.textContent = messages[error.code] || "位置情報を取得できませんでした";
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
    state.lastLocation = null;
    trackingLabel.textContent = "散策をはじめる";
  }
}

function toggleTracking() {
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
    state.lastLocation = null;
    trackingLabel.textContent = "散策をはじめる";
    gpsMessage.textContent = "散策の記録を一時停止しました";
    mapCaption.textContent = "歩いた道だけを地図に記録します";
    return;
  }
  if (!navigator.geolocation) {
    gpsMessage.textContent = "このブラウザでは位置情報を利用できません。デモ散策をお試しください";
    return;
  }
  gpsMessage.textContent = "位置情報の許可を確認しています…";
  watchId = navigator.geolocation.watchPosition(showPosition, handleLocationError, {
    enableHighAccuracy: true,
    maximumAge: 1000,
    timeout: 15000,
  });
  trackingLabel.textContent = "散策を一時停止";
}

function densifyRoute(route, maxStepMeters = 18) {
  const points = [route[0]];
  for (let index = 1; index < route.length; index += 1) {
    const start = route[index - 1];
    const end = route[index];
    const distance = MichiruRoadNetwork.metersBetween(start, end);
    const steps = Math.max(1, Math.ceil(distance / maxStepMeters));
    for (let step = 1; step <= steps; step += 1) {
      const fraction = step / steps;
      points.push([
        start[0] + (end[0] - start[0]) * fraction,
        start[1] + (end[1] - start[1]) * fraction,
      ]);
    }
  }
  return points;
}

function buildDemoRoute() {
  const anchors = [spots[0].coordinates, spots[3].coordinates, spots[0].coordinates]
    .map((point) => MichiruRoadNetwork.snapPoint(point, roadGraph, 45));
  if (anchors.some((anchor) => !anchor)) throw new Error("デモ散策の開始地点を道路に合わせられません");

  const roadPath = [anchors[0].point];
  for (let index = 1; index < anchors.length; index += 1) {
    const route = MichiruRoadNetwork.findRoute(anchors[index - 1], anchors[index], roadGraph, 1200);
    if (!route) throw new Error("デモ散策の道路ルートを作成できません");
    route.segments.forEach(({ edge, fromT, toT }) => {
      const pointAt = (fraction) => [
        edge.a[0] + (edge.b[0] - edge.a[0]) * fraction,
        edge.a[1] + (edge.b[1] - edge.a[1]) * fraction,
      ];
      const start = pointAt(fromT);
      const end = pointAt(toT);
      if (MichiruRoadNetwork.metersBetween(roadPath[roadPath.length - 1], start) > 0.2) roadPath.push(start);
      roadPath.push(end);
    });
  }
  return densifyRoute(roadPath);
}

function simulateWalk() {
  const button = document.getElementById("simulate-button");
  if (simTimeout !== null) {
    clearTimeout(simTimeout);
    simTimeout = null;
    state.lastLocation = null;
    button.innerHTML = '<span aria-hidden="true">▷</span> 散策を試してみる';
    gpsMessage.textContent = "デモ散策を停止しました";
    return;
  }
  if (watchId !== null) toggleTracking();
  let points;
  try {
    points = buildDemoRoute();
  } catch (error) {
    console.error(error);
    gpsMessage.textContent = "道路ルートを作れません。道路データを再読み込みしてください";
    return;
  }
  button.innerHTML = '<span aria-hidden="true">Ⅱ</span> デモ散策を停止';
  gpsMessage.textContent = "デモ散策中 · 道路に沿って記録しています";
  mapCaption.textContent = "デモ散策を再生中";
  map.fitBounds(points, { padding: [55, 55], maxZoom: 16 });

  let index = 0;
  let timestamp = Date.now();
  const advance = () => {
    const point = points[index];
    if (index > 0) timestamp += Math.max(5000, MichiruRoadNetwork.metersBetween(points[index - 1], point) / 1.3 * 1000);
    recordPosition(point, 5, timestamp);
    index += 1;
    if (index < points.length) simTimeout = window.setTimeout(advance, 250);
    else {
      simTimeout = null;
      state.lastLocation = null;
      button.innerHTML = '<span aria-hidden="true">▷</span> もう一度試す';
      gpsMessage.textContent = "デモ散策が完了しました。記録はこの端末に保存されています";
      mapCaption.textContent = "デモ散策の道を道路に沿って記録しました";
      saveState();
    }
  };
  advance();
}

function locateUser() {
  if (userMarker) {
    map.flyTo(userMarker.getLatLng(), 17, { duration: 0.6 });
    return;
  }
  if (!navigator.geolocation) {
    gpsMessage.textContent = "このブラウザでは位置情報を利用できません";
    return;
  }
  gpsMessage.textContent = "現在地を取得しています…";
  navigator.geolocation.getCurrentPosition((position) => {
    const point = [position.coords.latitude, position.coords.longitude];
    if (!point.every(Number.isFinite)) {
      gpsMessage.textContent = "現在地を取得できませんでした";
      return;
    }
    setUserMarker(point);
    map.flyTo(point, 17, { duration: 0.6 });
    gpsMessage.textContent = `現在地を表示しました · 精度 約${Math.round(position.coords.accuracy)}m`;
  }, handleLocationError, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
}

function resetProgress() {
  if (!window.confirm("この端末に保存した歩いた道と発見した場所を削除しますか？")) return;
  if (simTimeout !== null) {
    clearTimeout(simTimeout);
    simTimeout = null;
  }
  state.edges = {};
  state.visited = [];
  state.lastLocation = null;
  saveState();
  refresh();
  document.getElementById("simulate-button").innerHTML = '<span aria-hidden="true">▷</span> 散策を試してみる';
  gpsMessage.textContent = watchId === null ? "記録をリセットしました" : "記録をリセットしました · GPS記録中";
}

function migrateLegacySegments() {
  if (!roadGraph || legacySegments.length === 0) return;
  let migrated = false;
  legacySegments.forEach((points) => {
    const start = MichiruRoadNetwork.snapPoint(points[0], roadGraph, 45);
    const end = MichiruRoadNetwork.snapPoint(points[1], roadGraph, 45);
    if (!start || !end || MichiruRoadNetwork.metersBetween(points[0], points[1]) > MAX_GPS_STEP) return;
    const route = MichiruRoadNetwork.findRoute(start, end, roadGraph, 120);
    if (route) migrated = MichiruRoadNetwork.addRoute(state.edges, route) > 0 || migrated;
  });
  if (migrated) saveState();
  legacySegments.length = 0;
}

async function loadRoadData() {
  trackingButton.disabled = true;
  document.getElementById("simulate-button").disabled = true;
  gpsMessage.textContent = "道路データを読み込んでいます…";
  try {
    const response = await fetch("./roads.json");
    if (!response.ok) throw new Error(`道路データの読み込みに失敗しました: ${response.status}`);
    const data = await response.json();
    roadGraph = MichiruRoadNetwork.buildGraph(data.elements || []);
    if (roadGraph.edges.length === 0) throw new Error("道路データに有効な道路がありません");
    migrateLegacySegments();
    trackingButton.disabled = false;
    document.getElementById("simulate-button").disabled = false;
    gpsMessage.textContent = "GPS情報は端末内だけで処理されます";
    if (baseMapLoaded) mapCaption.textContent = "未探索の道は薄いグレー、歩いた道は色付きで表示されます";
    map.invalidateSize();
    refresh();
  } catch (error) {
    console.error(error);
    gpsMessage.textContent = "道路データを読み込めません。ページを再読み込みしてください";
    mapCaption.textContent = "道路データを読み込めませんでした";
  }
}

renderSpots();
const mapReady = setupMap();
if (mapReady) {
  trackingButton.addEventListener("click", toggleTracking);
  document.getElementById("simulate-button").addEventListener("click", simulateWalk);
  document.getElementById("locate-button").addEventListener("click", locateUser);
  document.getElementById("reset-button").addEventListener("click", resetProgress);
  document.getElementById("dialog-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  loadRoadData();
}
