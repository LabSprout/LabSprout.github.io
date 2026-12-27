const map = new maplibregl.Map({
  container: 'map',
  style: 'style.json',
  center: [138.0000, 36.5000],
  zoom: 4.5
});

let selectedNodes = [];
let airportData = [];
let hoveredPopup = null;
let savedItinerary = []; // 保存された行程データ

const dayOfWeekNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// 起動時設定
document.addEventListener("DOMContentLoaded", () => {
  // デフォルト日付を本日に設定
  const today = new Date().toISOString().split('T')[0];
  const dateInput = document.getElementById("date-input");
  if (dateInput) {
    dateInput.value = today;
    dateInput.addEventListener("change", () => {
      if (selectedNodes.length > 0) {
        // 日付変更時に線とハイライト、情報パネルを更新
        drawConnections();
        updateConnectedAirportStates();
        showInfoPanel(selectedNodes);
      }
    });
  }
});

map.on('load', async () => {
  airportData = await loadAirportCSV("airports2.csv");

  map.addSource('airports', {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: airportData.map(airport => ({
        type: 'Feature',
        id: airport.id,
        geometry: {
          type: 'Point',
          coordinates: [parseFloat(airport.x), parseFloat(airport.y)]
        },
        properties: {
          id: airport.id,
          name: airport.name
        }
      }))
    }
  });

  // 空港ピン表示
  map.addLayer({
    id: 'airport-points',
    type: 'circle',
    source: 'airports',
    paint: {
      'circle-radius': 7,
      'circle-color': [
        'case',
        ["boolean", ["feature-state", "connected"], false],
        '#e60012', // 当日便がある目的地は赤
        '#333333'  // それ以外は黒
      ],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#ffffff'
    }
  });

  // 選択イベント
  map.on('click', 'airport-points', async (e) => {
    const feature = e.features[0];
    const clickedAirport = airportData.find(d => d.id === feature.properties.id);

    // リセット条件
    if (selectedNodes.length === 1 && selectedNodes[0].id === clickedAirport.id) {
      selectedNodes = [];
      clearConnections();
      showInfoPanel([]);
      return;
    }

    if (selectedNodes.length >= 2) {
      selectedNodes = [clickedAirport];
    } else {
      selectedNodes.push(clickedAirport);
    }

    if (selectedNodes.length === 1) {
      await fetchConnectionsFromAPI(clickedAirport);
      drawConnections();
      updateConnectedAirportStates();
    }

    showInfoPanel(selectedNodes);
  });

  // ホバーポップアップ
  map.on('mouseenter', 'airport-points', (e) => {
    map.getCanvas().style.cursor = 'pointer';
    const coordinates = e.features[0].geometry.coordinates.slice();
    const name = e.features[0].properties.name;
    const id = e.features[0].properties.id;

    if (hoveredPopup) hoveredPopup.remove();
    hoveredPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false })
      .setLngLat(coordinates)
      .setHTML(`<strong>${name} (${id})</strong>`)
      .addTo(map);
  });

  map.on('mouseleave', 'airport-points', () => {
    map.getCanvas().style.cursor = '';
    if (hoveredPopup) hoveredPopup.remove();
  });
});

// CSVロード関数
async function loadAirportCSV(path) {
  try {
    const res = await fetch(path);
    const text = await res.text();
    const lines = text.trim().split("\n").slice(1);

    return lines.map(line => {
      const parts = line.split(",").map(s => s.trim());
      const name2 = parts[1] || parts[0];
      const IATA = parts[2];
      const lat = parts[4];
      const long = parts[5];
      return {
        id: IATA,
        name: name2,
        x: long,
        y: lat,
        connections: []
      };
    }).filter(a => a.id && !isNaN(parseFloat(a.x)) && !isNaN(parseFloat(a.y)));
  } catch (err) {
    console.error("CSV読み込みエラー:", err);
    return [];
  }
}

// API接続
async function fetchConnectionsFromAPI(node) {
  const token = "xr9gtdr4zu06mchaxd8qrrw56a44p5enj0ycc0pmu7h5qyhbyx7o6phuhbkk2jji";
  const url = `https://api.odpt.org/api/v4/odpt:FlightSchedule?odpt:operator=odpt.Operator:JAL&odpt:originAirport=odpt.Airport:${node.id}&acl:consumerKey=${token}`;

  try {
    const res = await fetch(url);
    const json = await res.json();
    node.flightSchedules = json;
  } catch (err) {
    console.error("API取得失敗:", err);
    node.flightSchedules = [];
  }
}

/**
 * カレンダー条件（曜日・特定日など）が選択された日付（dispDate）に適合しているか厳密判定
 */
function isScheduleValidForDate(schedule, dispDate) {
  const calVal = schedule["odpt:calendar"] || "";
  const calClean = calVal.replace("odpt.Calendar:", "").trim();
  const dayIdx = dispDate.getDay(); // 0: Sun, 1: Mon, ..., 6: Sat
  const dayName = dayOfWeekNames[dayIdx];
  const dateStr = dispDate.toISOString().split("T")[0];

  let matchesCalendar = false;

  // 1. 完全な曜日名・カレンダー区分チェック
  if (calClean === dayName || calClean === "Everyday" || calClean === "AllDay") {
    matchesCalendar = true;
  } else if (calClean === "Weekday" && dayIdx >= 1 && dayIdx <= 5) {
    matchesCalendar = true;
  } else if ((calClean === "Weekend" || calClean === "SaturdayAndSunday") && (dayIdx === 0 || dayIdx === 6)) {
    matchesCalendar = true;
  } else if (calClean === dateStr) {
    // 特定日付指定の場合
    matchesCalendar = true;
  }

  return matchesCalendar;
}

// 選択された日付に「実際に運航のある目的地IDのリスト」を取得する関数
function getActiveDestinationsForDate(node) {
  if (!node || !node.flightSchedules) return new Set();

  const dispDateString = document.getElementById("date-input").value;
  const dispDate = new Date(dispDateString);
  const destinations = new Set();

  node.flightSchedules.forEach(schedule => {
    if (isScheduleValidForDate(schedule, dispDate)) {
      const destId = schedule["odpt:destinationAirport"]?.replace("odpt.Airport:", "");

      (schedule["odpt:flightScheduleObject"] || []).forEach(obj => {
        const fromStr = obj["odpt:isValidFrom"]?.split("T")[0];
        const toStr = obj["odpt:isValidTo"]?.split("T")[0];

        let isValid = true;
        if (fromStr && toStr) {
          const fromDate = new Date(fromStr);
          const toDate = new Date(toStr);
          if (dispDate < fromDate || dispDate > toDate) isValid = false;
        }

        if (isValid && destId) {
          destinations.add(destId);
        }
      });
    }
  });

  return destinations;
}

// 接続線描画（指定日付に便がある路線のみ）
function drawConnections() {
  if (selectedNodes.length < 1) return;

  const from = selectedNodes[0];
  const activeDestinations = getActiveDestinationsForDate(from);

  const features = Array.from(activeDestinations).map(destId => {
    const to = airportData.find(d => d.id === destId);
    if (!to) return null;
    return {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [
          [parseFloat(from.x), parseFloat(from.y)],
          [parseFloat(to.x), parseFloat(to.y)]
        ]
      }
    };
  }).filter(Boolean);

  const geojson = { type: 'FeatureCollection', features };

  if (map.getSource('connections')) {
    map.getSource('connections').setData(geojson);
  } else {
    map.addSource('connections', { type: 'geojson', data: geojson });
    map.addLayer({
      id: 'connection-lines',
      type: 'line',
      source: 'connections',
      paint: {
        'line-color': '#e60012',
        'line-width': 2,
        'line-opacity': 0.8
      }
    });
  }
}

function clearConnections() {
  if (map.getSource('connections')) {
    map.getSource('connections').setData({ type: 'FeatureCollection', features: [] });
  }
  airportData.forEach(ap => {
    map.setFeatureState({ source: 'airports', id: ap.id }, { connected: false });
  });
}

function updateConnectedAirportStates() {
  airportData.forEach(ap => {
    map.setFeatureState({ source: 'airports', id: ap.id }, { connected: false });
  });

  const from = selectedNodes[0];
  if (from) {
    const activeDestinations = getActiveDestinationsForDate(from);
    activeDestinations.forEach(destId => {
      map.setFeatureState({ source: 'airports', id: destId }, { connected: true });
    });
  }
}

// 情報パネル表示 ＆ 保存機能
function showInfoPanel(selected) {
  const panel = document.getElementById('info-panel');
  if (!panel) return;

  if (selected.length === 0) {
    panel.innerHTML = `<p>地図上の空港ピンをクリックすると発便を表示します。</p>`;
    return;
  }

  const dispDateString = document.getElementById("date-input").value;
  const dispDate = new Date(dispDateString);

  const origin = selected[0];
  let scheduleList = [];

  // スケジュール抽出処理
  origin.flightSchedules?.forEach(schedule => {
    if (isScheduleValidForDate(schedule, dispDate)) {
      const destId = schedule["odpt:destinationAirport"]?.replace("odpt.Airport:", "");
      const destApObj = airportData.find(a => a.id === destId);
      const destName = destApObj ? destApObj.name : destId;

      (schedule["odpt:flightScheduleObject"] || []).forEach(obj => {
        const flightNumbers = obj["odpt:flightNumber"]?.join(", ") || "";
        const originTime = obj["odpt:originTime"];
        const destTime = obj["odpt:destinationTime"];
        const fromStr = obj["odpt:isValidFrom"]?.split("T")[0];
        const toStr = obj["odpt:isValidTo"]?.split("T")[0];

        // 運航期間内か判定
        let isValid = true;
        if (fromStr && toStr) {
          const fromDate = new Date(fromStr);
          const toDate = new Date(toStr);
          if (dispDate < fromDate || dispDate > toDate) isValid = false;
        }

        if (isValid) {
          scheduleList.push({
            flightNumbers,
            originTime,
            destTime,
            originId: origin.id,
            originName: origin.name,
            destId,
            destName
          });
        }
      });
    }
  });

  // 2空港選択時は目的地でフィルタリング
  if (selected.length === 2) {
    const dest = selected[1];
    scheduleList = scheduleList.filter(s => s.destId === dest.id);
  }

  // 時間順ソート
  scheduleList.sort((a, b) => a.originTime.localeCompare(b.originTime));

  // HTML生成
  let html = "";
  if (selected.length === 1) {
    html += `<h4>🛫 ${origin.name} (${origin.id}) 発便一覧</h4>`;
  } else {
    html += `<h4>🛫 ${selected[0].name} 🛬 ${selected[1].name} 時刻表</h4>`;
  }

  if (scheduleList.length === 0) {
    html += `<p>該当日に利用可能な便はありません。</p>`;
  } else {
    html += `<table>
      <thead>
        <tr>
          <th>便名</th>
          <th>発</th>
          <th>着</th>
          <th>行先</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>`;

    scheduleList.forEach((item, idx) => {
      html += `<tr>
        <td>${item.flightNumbers}</td>
        <td>${item.originTime}</td>
        <td>${item.destTime}</td>
        <td>${item.destName}</td>
        <td><button class="add-btn" onclick="saveFlight(${idx})">+ 保存</button></td>
      </tr>`;
    });

    html += `</tbody></table>`;
  }

  // 一時データを保持
  window.currentScheduleList = scheduleList;
  panel.innerHTML = html;
}

// 行程への追加と削除
window.saveFlight = function(index) {
  const flight = window.currentScheduleList[index];
  if (!flight) return;

  const dispDateString = document.getElementById("date-input").value;
  savedItinerary.push({
    ...flight,
    date: dispDateString
  });

  updateItineraryUI();
};

window.removeFlight = function(index) {
  savedItinerary.splice(index, 1);
  updateItineraryUI();
};

function updateItineraryUI() {
  const listEl = document.getElementById("itinerary-list");
  if (!listEl) return;

  if (savedItinerary.length === 0) {
    listEl.innerHTML = `<p style="color:#888; text-align:center;">保存された便はありません</p>`;
    return;
  }

  let html = "";
  savedItinerary.forEach((item, idx) => {
    html += `<div class="itinerary-item">
      <div>
        <strong>[${item.date}] ${item.flightNumbers}</strong><br>
        ${item.originName}(${item.originTime}) ➔ ${item.destName}(${item.destTime})
      </div>
      <button class="del-btn" onclick="removeFlight(${idx})">削除</button>
    </div>`;
  });

  listEl.innerHTML = html;
}