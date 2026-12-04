const API_BASE_URL = "/api";

const ACTIVE_SECONDS = 60;
const FAILED_STATUS = "mislukt";

// de API stuurt UTC zonder Z, zonder Z leest de browser het als Nederlandse tijd
function toIsoUtc(value) {
  if (!value) {
    return null;
  }
  const date = String(value).replace(" ", "T");
  const time = Date.parse(/T[\d:.]+$/.test(date) ? date + "Z" : date);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function toNumberOrNull(value) {
  if (value === null || value === undefined) {
    return null;
  }
  const number = Number(value);
  return value !== "" && Number.isFinite(number) ? number : null;
}

async function fetchJson(path) {
  const response = await fetch(API_BASE_URL + path, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) {
    throw new Error(path + " ophalen mislukt: " + response.status);
  }
  return response.json();
}

async function getModules() {
  const data = await fetchJson("/modules");
  if (!Array.isArray(data.modules)) {
    throw new Error("Antwoord van /modules klopt niet");
  }

  const serverTime = toIsoUtc(data.serverTime) || new Date().toISOString();
  const selected = data.modules.length === 1 ? data.modules[0] : data.modules.find(module => module.module_code === "FS001");
  const query = selected ? "&module_id=" + encodeURIComponent(selected.module_id) : "";
  const actionsData = selected ? await fetchJson("/actions/history?limit=100" + query) : {};
  const actions = Array.isArray(actionsData.actions) ? actionsData.actions : [];

  const modules = [];
  for (const apiModule of selected ? [selected] : []) {
    const id = Number(apiModule.module_id);

    let isActive = false;
    for (const action of actions) {
      const secondsAgo = (new Date(serverTime) - new Date(toIsoUtc(action.opdracht_tijdstip))) / 1000;
      if (Number(action.module_id) === id && !action.foutmelding && String(action.status).toLowerCase() !== FAILED_STATUS && toIsoUtc(action.activering_bevestigd_op) && secondsAgo >= 0 && secondsAgo <= ACTIVE_SECONDS) {
        isActive = true;
        break;
      }
    }

    modules.push({
      id: id,

      battery: toNumberOrNull(apiModule.accu_procent),
      lastContact: toIsoUtc(apiModule.laatst_contact),
      isActive: isActive
    });
  }

  return { serverTime, modules, query };
}

function isTestDetection(detection) {
  const source = String(detection.invoerbron ?? "").trim().toLowerCase();
  const model = String(detection.model_versie ?? "").trim().toLowerCase();
  return ["test", "simulatie", "simulation", "demo", "mock"].includes(source) || /^dashboard-demo(?:-|$)/.test(model);
}

async function getEvents(limit, modulesData, includeAll = false, liveOnly = false) {
  const module = modulesData.modules[0];
  if (!module) return { events: [], actionRecords: [] };
  const detectionsData = await fetchJson("/detections?limit=" + limit + modulesData.query);
  const actionsData = await fetchJson("/actions/history?limit=" + limit + modulesData.query);
  if (!Array.isArray(detectionsData.detections) || !Array.isArray(actionsData.actions)) {
    throw new Error("Antwoord van /detections of /actions/history klopt niet");
  }

  const now = Date.parse(modulesData.serverTime);
  const detections = detectionsData.detections.filter(row =>
    Number(row.module_id) === module.id && toIsoUtc(row.detectie_tijdstip));
  const isLive = (row) => !isTestDetection(row) && Date.parse(toIsoUtc(row.detectie_tijdstip)) <= now;
  // kleine letters, want SQL Server geeft id's in hoofdletters
  const detectionsById = {};
  for (const detection of detections) {
    detectionsById[String(detection.detectie_id).toLowerCase()] = detection;
  }

  const actionsByDetection = {};
  const detectionsWithAction = {};
  const events = [];
  const actionRecords = [];

  for (const action of actionsData.actions.filter(row => Number(row.module_id) === module.id && toIsoUtc(row.opdracht_tijdstip))) {
    const detectionId = action.detectie_id ? String(action.detectie_id).toLowerCase() : String(action.afschrikactie_id);
    const detection = detectionsById[detectionId];
    if (liveOnly && ((detection && !isLive(detection)) || Date.parse(toIsoUtc(action.opdracht_tijdstip)) > now)) continue;
    detectionsWithAction[detectionId] = true;
    const failed = Boolean(action.foutmelding) || String(action.status).trim().toLowerCase() === FAILED_STATUS;
    const time = toIsoUtc(action.opdracht_tijdstip);
    const confirmation = toIsoUtc(action.activering_bevestigd_op);
    const detectionTime = detection && toIsoUtc(detection.detectie_tijdstip);
    const confirmed = !failed && confirmation && confirmation >= time;
    const reactionTimeMs = confirmed && detectionTime && time >= detectionTime
      ? Date.parse(confirmation) - Date.parse(detectionTime) : null;
    if (includeAll) actionRecords.push({ time, reactionTimeMs, status: failed ? "failed" : confirmed ? "confirmed" : "pending" });

    if (failed) {
      events.push({
        id: action.afschrikactie_id,
        time: toIsoUtc(action.opdracht_tijdstip),
        type: "action_failed",

      });
      continue;
    }

    if (!actionsByDetection[detectionId]) {
      actionsByDetection[detectionId] = [];
    }
    actionsByDetection[detectionId].push(action);
  }

  for (const detectionId in actionsByDetection) {
    const group = actionsByDetection[detectionId];
    const detection = detectionsById[detectionId];

    let first = group[0];
    for (const action of group) {
      if (action.opdracht_tijdstip < first.opdracht_tijdstip) {
        first = action;
      }
    }

    let responseTimeMs = null;
    if (detection) {
      for (const action of group) {
        if (action.activering_bevestigd_op) {
          const ms = new Date(toIsoUtc(action.activering_bevestigd_op)) - new Date(toIsoUtc(detection.detectie_tijdstip));
          if (ms >= 0 && (responseTimeMs === null || ms < responseTimeMs)) {
            responseTimeMs = ms;
          }
        }
      }
    }

    const moduleIds = [];
    for (const action of group) {
      moduleIds.push(Number(action.module_id));
    }

    events.push({
      id: first.afschrikactie_id,
      time: toIsoUtc(first.opdracht_tijdstip),
      type: group.some(action => toIsoUtc(action.activering_bevestigd_op)) ? "deterrent_started" : "action_pending",

      moduleIds: moduleIds,
      responseTimeMs: responseTimeMs
    });
  }

  for (const detection of detections) {
    if (liveOnly && !isLive(detection)) continue;
    const score = toNumberOrNull(detection.betrouwbaarheidsscore);
    events.push({
      id: detection.detectie_id,
      time: toIsoUtc(detection.detectie_tijdstip),
      type: "detection",
      test: isTestDetection(detection),

      moduleId: Number(detection.module_id),
      confidence: score === null ? null : Math.round(score * 100),
      actionTaken: detectionsWithAction[String(detection.detectie_id).toLowerCase()] === true
    });
  }

  events.sort(function (a, b) {
    return new Date(b.time) - new Date(a.time);
  });

  return { events: includeAll ? events : events.slice(0, limit), actionRecords };
}