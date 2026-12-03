// accu onder dit percentage is "accu laag"
const LOW_BATTERY_LIMIT = 20;

// zoveel seconden zonder contact is "offline"
const OFFLINE_AFTER_SECONDS = 30;

const REFRESH_SECONDS = 5;

const STATUS_TEXT = {
  "calm": "Rustig",
  "active": "Actief",
  "low-battery": "Accu laag",
  "offline": "Offline",
  "unknown": "Onbekend"
};

// tijd van de laatste goede data, voor de melding bij geen verbinding
let lastDataTime = null;

// de volgorde telt: offline gaat voor accu laag, accu laag gaat voor actief
function getModuleStatus(module, serverTime) {
  // een module die nog nooit contact had telt als offline
  if (!module.lastContact) {
    return "unknown";
  }

  // we rekenen met de tijd van de server, niet met de klok van de computer
  const secondsSinceContact = (new Date(serverTime) - new Date(module.lastContact)) / 1000;

  if (secondsSinceContact > OFFLINE_AFTER_SECONDS) {
    return "offline";
  }
  if (isNumber(module.battery) && module.battery < LOW_BATTERY_LIMIT) {
    return "low-battery";
  }
  if (module.isActive) {
    return "active";
  }
  return "calm";
}

// null is in JavaScript kleiner dan 20, dus een lege accu-waarde moet je eerst uitsluiten
function isNumber(value) {
  return typeof value === "number";
}

function formatTime(isoString, withSeconds) {
  const options = { hour: "2-digit", minute: "2-digit" };
  if (withSeconds) {
    options.second = "2-digit";
  }
  return new Date(isoString).toLocaleTimeString("nl-NL", options);
}

function formatDate(isoString) {
  return new Date(isoString).toLocaleDateString("nl-NL", { day: "2-digit", month: "2-digit" });
}

function isSameDay(isoA, isoB) {
  return new Date(isoA).toDateString() === new Date(isoB).toDateString();
}

// textContent en nooit innerHTML, zodat tekst van de server nooit als HTML wordt gelezen
function setText(id, text) {
  document.getElementById(id).textContent = text;
}

function addElement(parent, tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  parent.appendChild(element);
  return element;
}

function getNewestContact(modules) {
  let newest = null;
  for (const module of modules) {
    if (module.lastContact && (newest === null || new Date(module.lastContact) > new Date(newest))) {
      newest = module.lastContact;
    }
  }
  return newest;
}

function updateConnectionStatus(modulesData) {
  const connection = document.getElementById("connection-status");
  connection.classList.remove("connection-lost");

  const newest = getNewestContact(modulesData.modules);
  if (newest === null) {
    lastDataTime = modulesData.serverTime;
    connection.textContent = "API verbonden · bijgewerkt om " + formatTime(lastDataTime, true);
  } else {
    lastDataTime = newest;
    connection.textContent = "Verbonden · laatste data " + formatTime(newest, true);
  }
}

// de oude gegevens blijven op het scherm staan
function showNoConnection() {
  const connection = document.getElementById("connection-status");
  connection.classList.add("connection-lost");

  if (lastDataTime === null) {
    connection.textContent = "■ Geen verbinding";
  } else {
    connection.textContent = "■ Geen verbinding, laatste gegevens van " + formatTime(lastDataTime, true);
  }
}

function describeEvent(event) {
  // een onbekend soort laten we gewoon zo zien
  let title = event.type;
  let detail = "";

  if (event.type === "detection") {
    title = "Detectie";
    // zekerheid en modules tonen we alleen als de API ze meestuurt
    if (isNumber(event.confidence)) {
      detail = detail + ", zekerheid " + event.confidence + "%";
    }
    if (event.actionTaken === false) {
      detail = detail + ", geen actie";
    }
  } else if (event.type === "deterrent_started") {
    title = "Verjaging gestart";
    if (Array.isArray(event.moduleIds)) {
      detail = detail + ", module " + event.moduleIds.join(", ");
    }
    if (isNumber(event.responseTimeMs)) {
      // de API geeft milliseconden, wij laten seconden zien
      detail = detail + ", reactietijd " + (event.responseTimeMs / 1000) + " s";
    }
  } else if (event.type === "module_offline") {
    title = "Module " + event.moduleId + " offline";
    detail = "geen verbinding meer";
  } else if (event.type === "action_pending") {
    title = "Afschrikopdracht";
    detail = "Activering onbevestigd";
  } else if (event.type === "action_failed") {
    title = "Actie mislukt";
  }

  return { title: title, detail: detail.replace(/^, /, "") };
}

function addEventItem(list, event, withDate) {
  const description = describeEvent(event);
  const item = addElement(list, "li", "event-item", "");

  let timeText = formatTime(event.time, true);
  if (withDate) {
    timeText = formatDate(event.time) + " " + timeText;
  }
  addElement(item, "span", "event-time", timeText);

  const text = addElement(item, "div", "", "");
  addElement(text, "span", "event-title", description.title);
  addElement(text, "span", "event-detail", " " + description.detail);
}
function browserDay(value) {
  const date = new Date(value);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, "0")).join("-");
}

function startLiveUpdates(load) {
  const toggle = document.getElementById("live-toggle");
  const button = document.getElementById("live-refresh");
  const status = document.getElementById("live-update");
  let paused = false;
  let busy = false;
  let last = "";
  let failed = false;
  function show() {
    status.dataset.state = failed ? "failed" : paused ? "paused" : last ? "live" : "loading";
    const text = paused ? "Live updates gepauzeerd" : failed ? "Verversen mislukt" :
      last ? "Live · bijgewerkt om " + last : "Gegevens laden…";
    if (status.textContent !== text) status.textContent = text;
  }
  async function refresh() {
    if (busy) return;
    busy = true;
    button.disabled = true;
    try {
      await load();
      last = formatTime(new Date(), true);
      failed = false;
    } catch {
      failed = true;
      showNoConnection();
    } finally {
      busy = false;
      button.disabled = false;
      show();
    }
  }
  toggle.addEventListener("click", () => {
    paused = !paused;
    toggle.textContent = paused ? "Hervatten" : "Pauzeren";
    toggle.setAttribute("aria-pressed", String(paused));
    show();
    if (!paused) refresh();
  });
  button.addEventListener("click", refresh);
  const whenVisible = () => { if (!paused && !document.hidden) refresh(); };
  document.addEventListener("visibilitychange", whenVisible);
  setInterval(whenVisible, REFRESH_SECONDS * 1000);
  show();
  refresh();
}
