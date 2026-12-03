function updateTiles(modulesData, eventsData) {
  const modules = modulesData.modules;
  const serverTime = modulesData.serverTime;

  // zonder modules is er niets uit te rekenen
  if (modules.length === 0) {
    setText("online-modules-value", "0 / 0");
    setText("online-modules-note", "Nog geen modules aangemeld");
    setText("lowest-battery-value", "-");
    setText("lowest-battery-note", "Geen modules");
    setText("detections-value", "-");
    setText("detections-note", "Geen modules");
    setText("last-detection-value", "-");
    setText("last-detection-note", "Geen modules");
    return;
  }

  // modules online
  const offlineNumbers = [];
  for (const module of modules) {
    if (getModuleStatus(module, serverTime) === "offline") {
      offlineNumbers.push(module.id);
    }
  }
  setText("online-modules-value", (modules.length - offlineNumbers.length) + " / " + modules.length);
  if (offlineNumbers.length === 0) {
    setText("online-modules-note", "Alle modules online");
  } else {
    setText("online-modules-note", offlineNumbers.length + " offline: module " + offlineNumbers.join(", "));
  }

  if (modules.some(module => getModuleStatus(module, serverTime) === "unknown")) {
    setText("online-modules-value", "—");
    setText("online-modules-note", "Geen contacttijd beschikbaar");
  }

  // laagste accu, modules zonder accu-waarde doen niet mee
  let lowest = null;
  for (const module of modules) {
    if (isNumber(module.battery) && (lowest === null || module.battery < lowest.battery)) {
      lowest = module;
    }
  }
  if (lowest === null) {
    setText("lowest-battery-value", "-");
    setText("lowest-battery-note", "Geen accudata");
  } else {
    setText("lowest-battery-value", lowest.battery + "%");
    if (lowest.battery < LOW_BATTERY_LIMIT) {
      setText("lowest-battery-note", "Module " + lowest.id + ", onder de grens van " + LOW_BATTERY_LIMIT + "%");
    } else {
      setText("lowest-battery-note", "Module " + lowest.id + ", boven de grens van " + LOW_BATTERY_LIMIT + "%");
    }
  }

  // detecties vandaag, "vandaag" is dezelfde dag als de servertijd
  let detections = 0;
  let deterrents = 0;
  let noAction = 0;
  for (const event of eventsData.events) {
    if (isSameDay(event.time, serverTime)) {
      if (event.type === "detection") {
        detections++;
        if (event.actionTaken === false) {
          noAction++;
        }
      }
      if (event.type === "deterrent_started") {
        deterrents++;
      }
    }
  }
  setText("detections-value", detections);
  setText("detections-note", deterrents + " verjagingen, " + noAction + " geen actie");

  // laatste detectie, de lijst is nieuwste eerst dus de eerste detectie is de laatste
  let lastDetection = null;
  for (const event of eventsData.events) {
    if (event.type === "detection") {
      lastDetection = event;
      break;
    }
  }
  if (lastDetection === null) {
    setText("last-detection-value", "-");
    setText("last-detection-note", "Nog geen detecties");
  } else {
    setText("last-detection-value", formatTime(lastDetection.time, false));
    let note = "Detectie geregistreerd";
    if (isNumber(lastDetection.confidence)) {
      note = note + ", zekerheid " + lastDetection.confidence + "%";
    }
    setText("last-detection-note", note);
  }
}

function updateSituation(modulesData, alertCount) {
  // een offline module telt niet mee: we weten niet of die nog actief is
  const onlineCount = modulesData.modules.filter(module => getModuleStatus(module, modulesData.serverTime) !== "offline").length;
  const active = modulesData.modules.some(module => module.isActive && getModuleStatus(module, modulesData.serverTime) !== "offline");
  const bar = document.getElementById("situation-bar");
  if (modulesData.modules.length === 0) {
    bar.className = "situation";
    setText("situation-text", "Nog geen modules verbonden");
  } else if (modulesData.modules.every(module => !module.lastContact)) {
    bar.className = "situation";
    setText("situation-text", "Modulestatus onbekend");
  } else if (onlineCount === 0) {
    bar.className = "situation";
    setText("situation-text", "■ Alle modules zijn offline");
  } else if (active) {
    bar.className = "situation situation-active";
    setText("situation-text", "▲ Recente bevestigde activering");
  } else {
    bar.className = "situation";
    setText("situation-text", "Alles rustig");
  }

  if (alertCount === 0) {
    setText("situation-alerts", "Geen meldingen");
  } else if (alertCount === 1) {
    setText("situation-alerts", "1 melding");
  } else {
    setText("situation-alerts", alertCount + " meldingen");
  }
}

function addAlert(list, kind, symbol, title, detail) {
  const item = addElement(list, "li", "alert-item", "");

  // schermlezers lezen de titel, het symbool niet
  const icon = addElement(item, "span", "alert-icon alert-icon-" + kind, symbol);
  icon.setAttribute("aria-hidden", "true");

  const text = addElement(item, "div", "", "");
  addElement(text, "div", "alert-title", title);
  addElement(text, "div", "alert-detail", detail);
}

// geeft het aantal meldingen terug
function updateAlerts(modulesData) {
  const list = document.getElementById("alerts-list");
  // leegmaken, anders komen de meldingen er elke 5 seconden bij
  list.textContent = "";
  let count = 0;

  for (const module of modulesData.modules) {
    if (getModuleStatus(module, modulesData.serverTime) === "offline") {
      let detail = "Nog geen contact gehad";
      if (module.lastContact) {
        detail = "Geen data sinds " + formatTime(module.lastContact, false);
      }
      addAlert(list, "offline", "■", "Module " + module.id + " is offline", detail);
      count++;
    }
  }

  for (const module of modulesData.modules) {
    if (getModuleStatus(module, modulesData.serverTime) === "low-battery") {
      addAlert(list, "low-battery", "▼", "Accu van module " + module.id + " is " + module.battery + "%",
        "Onder de grens van " + LOW_BATTERY_LIMIT + "%");
      count++;
    }
  }

  if (count === 0) {
    addElement(list, "li", "events-empty", "Geen meldingen");
  }

  return count;
}


let visibleDays = 7;
let recentDetections = [];
let previousEvents;
function drawActivity() {
  const container = document.getElementById("activity-days");
  const now = new Date();
  const counts = new Map();
  for (const detection of recentDetections) {
    const key = browserDay(detection.time);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const days = Array.from({ length: visibleDays }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - visibleDays + index + 1);
    const key = browserDay(date);
    return { date, key, count: counts.get(key) || 0 };
  });
  const max = Math.max(1, ...days.map(day => day.count));
  for (const link of container.querySelectorAll("[data-day]")) {
    if (!days.some(day => day.key === link.dataset.day)) link.remove();
  }
  days.forEach(({ date, key, count }, index) => {
    let link = container.querySelector('[data-day="' + key + '"]');
    if (!link) {
      link = document.createElement("a");
      link.className = "activity-day";
      link.dataset.day = key;
      link.href = "gebeurtenissen.html?date=" + key;
      addElement(link, "strong", "", "");
      const track = addElement(link, "span", "activity-track", "");
      addElement(track, "span", "activity-bar", "");
      addElement(link, "small", "", "");
    }
    if (container.children[index] !== link) container.insertBefore(link, container.children[index] || null);
    link.setAttribute("aria-label", key + ": " + count + " detecties");
    link.querySelector("strong").textContent = count;
    link.querySelector("small").textContent = visibleDays === 7 ? date.toLocaleDateString("nl-NL", { weekday: "short" }) : date.getDate();
    link.querySelector(".activity-bar").style.height = (count / max * 100) + "%";
  });
}
for (const button of document.querySelectorAll("[data-activity-days]")) {
  button.addEventListener("click", () => {
    visibleDays = Number(button.dataset.activityDays);
    for (const option of document.querySelectorAll("[data-activity-days]")) option.setAttribute("aria-pressed", String(option === button));
    drawActivity();
  });
}

function updateEvents(eventsData) {
  const list = document.getElementById("events-list");
  const visible = eventsData.events.slice(0, 5);
  const keys = visible.map(event => event.type + ":" + event.id);
  const fingerprint = JSON.stringify(visible);
  if (list.dataset.fingerprint === fingerprint) return;
  list.dataset.fingerprint = fingerprint;
  list.textContent = "";
  visible.forEach((event, index) => {
    addEventItem(list, event, false);
    if (previousEvents && !previousEvents.has(keys[index])) list.lastElementChild.classList.add("event-new");
  });
  previousEvents = new Set(keys);

  if (eventsData.events.length === 0) {
    addElement(list, "li", "events-empty", "Nog geen gebeurtenissen");
  }
}

async function loadOverview() {
  const modulesData = await getModules();
  const eventsData = await getEvents(1000, modulesData, true);

  updateConnectionStatus(modulesData);
  updateTiles(modulesData, eventsData);
  const alertCount = updateAlerts(modulesData);
  updateSituation(modulesData, alertCount);
  updateEvents(eventsData);
  recentDetections = eventsData.events.filter(event => event.type === "detection");
  drawActivity();
}

startLiveUpdates(loadOverview);
