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

function updateEvents(eventsData) {
  const list = document.getElementById("events-list");
  list.textContent = "";

  for (let i = 0; i < eventsData.events.length && i < 5; i++) {
    addEventItem(list, eventsData.events[i], false);
  }

  if (eventsData.events.length === 0) {
    addElement(list, "li", "events-empty", "Nog geen gebeurtenissen");
  }
}

async function loadOverview() {
  let modulesData;
  let eventsData;

  // mislukt het ophalen, dan blijft de oude data staan
  try {
    modulesData = await getModules();
    eventsData = await getEvents(100, modulesData);
  } catch (error) {
    console.error(error);
    showNoConnection();
    return;
  }

  updateConnectionStatus(modulesData);
  updateTiles(modulesData, eventsData);
  const alertCount = updateAlerts(modulesData);
  updateSituation(modulesData, alertCount);
  updateEvents(eventsData);
}

// meteen laden en daarna elke 5 seconden opnieuw
loadOverview();
setInterval(loadOverview, REFRESH_SECONDS * 1000);