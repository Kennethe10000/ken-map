import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";
import { layers, namedFlavor } from "@protomaps/basemaps";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import {
  PRIVATE_VOICE_KEY,
  loadPrivateVoicePack,
  savePrivateVoicePack,
  removePrivateVoicePack,
  validateVoicePack,
  loadStreetVoiceStatus,
  importStreetVoice,
  removeStreetVoice,
  getStreetVoiceClip,
} from "./privateVoice.js";
import { readersNearRoute } from "./routeAvoidance.js";

maplibregl.setWorkerUrl(workerUrl);
const protocol = new Protocol();
maplibregl.addProtocol("pmtiles", protocol.tile);

const PHONE_STATIC = import.meta.env.VITE_PHONE_STATIC === "true";
const assetBase = new URL(import.meta.env.BASE_URL, document.baseURI).href;
const assetUrl = (path) => `${assetBase}${path}`;
const TILES = `pmtiles://${assetUrl("nyc.pmtiles")}`;

const map = new maplibregl.Map({
  container: "map",
  center: [-73.84, 40.78],
  zoom: 12,
  dragPan: window.matchMedia("(pointer: coarse)").matches ? { maxSpeed: 0 } : true,
  style: {
    version: 8,
    glyphs: assetUrl("fonts/{fontstack}/{range}.pbf"),
    sprite: assetUrl("sprites/dark"),
    sources: {
      protomaps: {
        type: "vector",
        url: TILES,
        attribution: "© OpenStreetMap",
      },
    },
    layers: layers("protomaps", namedFlavor("dark"), { lang: "en" }),
  },
});

map.addControl(new maplibregl.NavigationControl());

const geolocate = new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 },
  trackUserLocation: true,
  showAccuracyCircle: true,
});
map.addControl(geolocate);

let geolocateFollowing = false;
geolocate.on("trackuserlocationstart", () => {
  geolocateFollowing = true;
  if (navActive && (!navCameraFollowing || drivingCameraStarted)) resumeDrivingFollow();
});
geolocate.on("trackuserlocationend", () => { geolocateFollowing = false; });
map.on("load", () => {
  geolocate.trigger();
  setTimeout(() => {
    if (!userPos && !lastLocationError) showLocationFailure();
  }, 30000);
});

let userPos = null;
let userPosAt = 0;
let lastLocationError = null;
let compassHeading = null;
let compassUpdatedAt = 0;
let gpsHeading = null;
let headingMarker = null;
let headingCone = null;

function renderHeading() {
  if (!userPos) return;
  const heading = Date.now() - compassUpdatedAt < 5000 ? compassHeading : gpsHeading;
  if (!Number.isFinite(heading)) {
    headingMarker?.getElement().style.setProperty("display", "none");
    return;
  }
  const position = [userPos.lon, userPos.lat];
  if (!headingMarker) {
    const element = document.createElement("div");
    element.className = "heading-marker";
    headingCone = document.createElement("div");
    headingCone.className = "heading-cone";
    const dot = document.createElement("div");
    dot.className = "heading-dot";
    element.append(headingCone, dot);
    headingMarker = new maplibregl.Marker({ element, anchor: "center" })
      .setLngLat(position)
      .addTo(map);
  } else {
    headingMarker.setLngLat(position);
  }
  headingMarker.getElement().style.removeProperty("display");
  headingCone.style.transform = `rotate(${heading - map.getBearing()}deg)`;
}

map.on("rotate", renderHeading);

function onOrientation(event) {
  let heading = event.webkitCompassHeading;
  if (!Number.isFinite(heading) && event.absolute && Number.isFinite(event.alpha)) {
    heading = 360 - event.alpha;
  }
  if (!Number.isFinite(heading)) return;
  compassHeading = (heading + 360) % 360;
  compassUpdatedAt = Date.now();
  renderHeading();
  if (navActive && carHeading == null) {
    carHeading = compassHeading;
    updateDrivingView();
  }
}

const compassControl = {
  onAdd() {
    const group = document.createElement("div");
    group.className = "maplibregl-ctrl maplibregl-ctrl-group";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "compass-button";
    button.textContent = "N";
    button.title = "Turn on direction glow";
    button.setAttribute("aria-label", "Turn on compass direction glow");
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", async () => {
      try {
        if (typeof DeviceOrientationEvent === "undefined") throw new Error("No compass sensor");
        if (typeof DeviceOrientationEvent.requestPermission === "function") {
          const permission = await DeviceOrientationEvent.requestPermission(true);
          if (permission !== "granted") throw new Error("Compass permission denied");
        }
        window.addEventListener("deviceorientation", onOrientation);
        window.addEventListener("deviceorientationabsolute", onOrientation);
        button.setAttribute("aria-pressed", "true");
        button.title = "Direction glow is on";
        button.setAttribute("aria-label", "Compass direction glow is on");
      } catch (error) {
        button.title = error.message;
        button.setAttribute("aria-label", error.message);
      }
    });
    group.appendChild(button);
    return group;
  },
  onRemove() {
    window.removeEventListener("deviceorientation", onOrientation);
    window.removeEventListener("deviceorientationabsolute", onOrientation);
  },
};
map.addControl(compassControl, "top-right");

geolocate.on("geolocate", (event) => {
  userPos = { lat: event.coords.latitude, lon: event.coords.longitude };
  userPosAt = Date.now();
  lastLocationError = null;
  gpsHeading = Number.isFinite(event.coords.heading) ? event.coords.heading : null;
  renderHeading();
});
geolocate.on("error", (event) => {
  lastLocationError = event;
  if (!userPos) showLocationFailure();
});

async function getUserPosition(force = false) {
  if (!force && userPos && Date.now() - userPosAt < 30000) return userPos;
  if (!navigator.geolocation) {
    lastLocationError = { code: 0 };
    return null;
  }

  try {
    const position = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true,
        maximumAge: 15000,
        timeout: 30000,
      });
    });
    userPos = { lat: position.coords.latitude, lon: position.coords.longitude };
    userPosAt = Date.now();
    lastLocationError = null;
    gpsHeading = Number.isFinite(position.coords.heading) ? position.coords.heading : null;
    renderHeading();
    updateDrivingView();
    return userPos;
  } catch (error) {
    lastLocationError = error;
    return null;
  }
}

function decodePolyline(shape) {
  let index = 0;
  let lat = 0;
  let lon = 0;
  const coordinates = [];

  while (index < shape.length) {
    const deltas = [];
    for (let axis = 0; axis < 2; axis += 1) {
      let byte;
      let shift = 0;
      let value = 0;
      do {
        byte = shape.charCodeAt(index) - 63;
        index += 1;
        value |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      deltas.push(value & 1 ? ~(value >> 1) : value >> 1);
    }
    lat += deltas[0];
    lon += deltas[1];
    coordinates.push([lon / 1e6, lat / 1e6]);
  }

  return coordinates;
}

const info = document.createElement("div");
info.setAttribute("role", "status");
info.style.cssText =
  "position:absolute;top:60px;left:56px;max-width:calc(100vw - 80px);padding:8px 12px;background:#000c;color:#fff;font:14px sans-serif;border-radius:6px;display:none;pointer-events:none;z-index:6";
document.body.appendChild(info);

const gpsRetryButton = document.createElement("button");
gpsRetryButton.type = "button";
gpsRetryButton.textContent = "Try GPS again";
gpsRetryButton.style.cssText =
  "position:absolute;top:150px;left:56px;z-index:6;padding:8px 12px;border:0;border-radius:6px;background:#2563eb;color:#fff;font:bold 14px sans-serif;display:none";
document.body.appendChild(gpsRetryButton);

function locationErrorMessage() {
  switch (lastLocationError?.code) {
    case 1: return "Location blocked. In Settings > Privacy & Security > Location Services, allow Ken Map or Safari Websites.";
    case 2: return "Location unavailable. Check iPhone Location Services and try again.";
    case 3: return "GPS timed out. Try again where your phone can get a clear signal.";
    default: return "No GPS location yet. Check location access and try again.";
  }
}

function showLocationFailure() {
  const message = locationErrorMessage();
  info.style.display = "block";
  info.textContent = message;
  gpsRetryButton.style.display = "block";
  if (navActive) {
    navInstruction.textContent = message;
    navDetails.textContent = "Tap Try GPS again after checking location access";
  }
}

map.on("load", () => {
  map.addSource("route", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer({
    id: "route-line",
    type: "line",
    source: "route",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#3b9dff", "line-width": 6 },
  });
});

const SETTING_DEFS = [
  { key: "avoidTolls", label: "Avoid tolls", on: true, costingOption: "use_tolls" },
  { key: "avoidHighways", label: "Avoid highways", on: false, costingOption: "use_highways" },
  { key: "avoidFerries", label: "Avoid ferries", on: true, costingOption: "use_ferry" },
  { key: "avoidAlpr", label: "Avoid mapped plate readers (incl. Flock)", on: false },
];

let savedSettings = {};
try {
  savedSettings = JSON.parse(localStorage.getItem("settings") || "{}") ?? {};
} catch {
  // Ignore invalid saved settings and use the defaults.
}
const settings = Object.fromEntries(
  SETTING_DEFS.map(({ key, on }) => [
    key,
    typeof savedSettings[key] === "boolean" ? savedSettings[key] : on,
  ]),
);
let lastDest = null;

const panel = document.createElement("div");
panel.id = "route-settings-list";
panel.setAttribute("role", "group");
panel.setAttribute("aria-label", "Route settings");
panel.style.cssText =
  "display:none;padding:10px 14px;border-top:1px solid #fff3;max-height:40vh;overflow-y:auto;font:14px sans-serif";
for (const def of SETTING_DEFS) {
  const label = document.createElement("label");
  label.style.cssText = "display:block;margin:4px 0;cursor:pointer";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = settings[def.key];
  box.addEventListener("change", () => {
    settings[def.key] = box.checked;
    localStorage.setItem("settings", JSON.stringify(settings));
    if (lastDest) routeTo(lastDest);
  });
  label.append(box, " " + def.label);
  panel.appendChild(label);
}
const readerCoverageNote = document.createElement("div");
readerCoverageNote.style.cssText = "max-width:210px;margin-top:4px;font-size:11px;opacity:.8";
readerCoverageNote.textContent = "Plate-reader avoidance uses volunteer-mapped locations. Unmapped cameras may remain.";
panel.appendChild(readerCoverageNote);

const voicePanel = document.createElement("div");
voicePanel.id = "navigation-voice-list";
voicePanel.setAttribute("role", "group");
voicePanel.setAttribute("aria-label", "Navigation voice");
voicePanel.style.cssText =
  "display:none;padding:10px 14px;border-top:1px solid #fff3;max-height:40vh;overflow-y:auto;font:14px sans-serif";

const voiceSetting = document.createElement("label");
voiceSetting.style.cssText = "display:block";
voiceSetting.textContent = "Navigation voice";
const voiceSelect = document.createElement("select");
voiceSelect.setAttribute("aria-label", "Navigation voice");
voiceSelect.style.cssText =
  "display:block;width:190px;max-width:100%;margin-top:5px;padding:7px;border:1px solid #667085;border-radius:6px;background:#1f2937;color:#fff;font:14px sans-serif";
voiceSetting.appendChild(voiceSelect);
voicePanel.appendChild(voiceSetting);

const testVoiceButton = document.createElement("button");
testVoiceButton.type = "button";
testVoiceButton.textContent = "Test voice";
testVoiceButton.style.cssText =
  "margin-top:7px;padding:7px 10px;border:1px solid #667085;border-radius:6px;background:#334155;color:#fff;font:14px sans-serif";
testVoiceButton.addEventListener("click", () => {
  populateVoices();
  if (usingPrivateVoice() && streetVoiceReady) {
    playPrivateManeuver({ type: 10, street_names: ["College Point Boulevard"] }, 800, false, true);
  } else if (usingPrivateVoice()) playPrivateCue("right", true);
  else speak("In one mile, turn right onto Main Street.", true);
});
voicePanel.appendChild(testVoiceButton);

const importVoiceInput = document.createElement("input");
importVoiceInput.type = "file";
importVoiceInput.accept = ".json,application/json";
importVoiceInput.style.display = "none";
const importVoiceButton = document.createElement("button");
importVoiceButton.type = "button";
importVoiceButton.textContent = "Import private voice";
importVoiceButton.style.cssText = testVoiceButton.style.cssText + ";margin-left:6px";
importVoiceButton.addEventListener("click", () => importVoiceInput.click());
const removeVoiceButton = document.createElement("button");
removeVoiceButton.type = "button";
removeVoiceButton.textContent = "Remove voice";
removeVoiceButton.style.cssText = testVoiceButton.style.cssText + ";margin-left:6px;display:none";
const privateVoiceStatus = document.createElement("div");
privateVoiceStatus.setAttribute("role", "status");
privateVoiceStatus.style.cssText = "margin-top:5px;font-size:11px;opacity:.85";
voicePanel.append(importVoiceInput, importVoiceButton, removeVoiceButton, privateVoiceStatus);

const importStreetsInput = document.createElement("input");
importStreetsInput.type = "file";
importStreetsInput.style.display = "none";
const importStreetsButton = document.createElement("button");
importStreetsButton.type = "button";
importStreetsButton.textContent = "Import NYC street voice";
importStreetsButton.style.cssText = testVoiceButton.style.cssText + ";margin-top:6px";
importStreetsButton.addEventListener("click", () => importStreetsInput.click());
const removeStreetsButton = document.createElement("button");
removeStreetsButton.type = "button";
removeStreetsButton.textContent = "Remove streets";
removeStreetsButton.style.cssText = testVoiceButton.style.cssText + ";margin-left:6px;display:none";
const streetVoiceStatus = document.createElement("div");
streetVoiceStatus.setAttribute("role", "status");
streetVoiceStatus.style.cssText = privateVoiceStatus.style.cssText;
voicePanel.append(importStreetsInput, importStreetsButton, removeStreetsButton, streetVoiceStatus);

const voiceKey = (voice) => `${voice.voiceURI}|${voice.name}|${voice.lang}`;
let selectedVoiceKey = localStorage.getItem("ken-map-voice") || "";
let availableVoices = [];
let privateVoicePack = null;
let streetVoiceReady = false;

function populateVoices() {
  availableVoices = window.speechSynthesis?.getVoices().filter((voice) =>
    voice.lang.toLowerCase().startsWith("en"),
  ) ?? [];
  voiceSelect.replaceChildren();
  const defaultOption = document.createElement("option");
  defaultOption.value = "";
  defaultOption.textContent = "Phone default";
  voiceSelect.appendChild(defaultOption);
  if (privateVoicePack) {
    const privateOption = document.createElement("option");
    privateOption.value = PRIVATE_VOICE_KEY;
    privateOption.textContent = privateVoicePack.name;
    voiceSelect.appendChild(privateOption);
  }
  for (const voice of availableVoices) {
    const option = document.createElement("option");
    option.value = voiceKey(voice);
    option.textContent = `${voice.name} (${voice.lang})`;
    voiceSelect.appendChild(option);
  }
  const privateSelected = selectedVoiceKey === PRIVATE_VOICE_KEY && privateVoicePack;
  const systemSelected = availableVoices.some((voice) => voiceKey(voice) === selectedVoiceKey);
  voiceSelect.value = privateSelected || systemSelected ? selectedVoiceKey : "";
}

voiceSelect.addEventListener("focus", populateVoices);
voiceSelect.addEventListener("change", () => {
  stopVoice();
  selectedVoiceKey = voiceSelect.value;
  localStorage.setItem("ken-map-voice", selectedVoiceKey);
});
window.speechSynthesis?.addEventListener?.("voiceschanged", populateVoices);
populateVoices();

loadPrivateVoicePack().then((stored) => {
  if (!stored) return;
  privateVoicePack = validateVoicePack(stored);
  removeVoiceButton.style.display = "inline-block";
  populateVoices();
}).catch(() => { privateVoiceStatus.textContent = "Private voice could not be loaded on this device."; });

loadStreetVoiceStatus().then((status) => {
  if (!status) return;
  streetVoiceReady = true;
  removeStreetsButton.style.display = "inline-block";
  streetVoiceStatus.textContent = `${status.streetCount} NYC street names ready on this device.`;
}).catch(() => { streetVoiceStatus.textContent = "Street voice could not be loaded."; });

async function installStreetFile(file) {
  importStreetsButton.disabled = true;
  importVoiceButton.disabled = true;
  removeStreetsButton.disabled = true;
  streetVoiceReady = false;
  try {
    const header = await importStreetVoice(file, (done, total) => {
      streetVoiceStatus.textContent = `Importing voice: ${done} of ${total} clips…`;
    });
    streetVoiceReady = true;
    removeStreetsButton.style.display = "inline-block";
    streetVoiceStatus.textContent = `${header.streetCount} NYC street names ready on this device.`;
    if (header.cues) {
      privateVoicePack = validateVoicePack(await loadPrivateVoicePack());
      stopVoice();
      selectedVoiceKey = PRIVATE_VOICE_KEY;
      localStorage.setItem("ken-map-voice", selectedVoiceKey);
      removeVoiceButton.style.display = "inline-block";
      populateVoices();
      privateVoiceStatus.textContent = "Private narrator selected.";
    }
  } catch (error) {
    removeStreetsButton.style.display = "none";
    streetVoiceStatus.textContent = error.message || "Could not import street voice.";
    throw error;
  } finally {
    importStreetsButton.disabled = false;
    importVoiceButton.disabled = false;
    removeStreetsButton.disabled = false;
  }
}

importStreetsInput.addEventListener("change", async () => {
  const file = importStreetsInput.files?.[0];
  if (!file) return;
  try {
    await installStreetFile(file);
  } catch {
    // installStreetFile reports the reason in the voice panel.
  } finally {
    importStreetsInput.value = "";
  }
});

removeStreetsButton.addEventListener("click", async () => {
  try {
    await removeStreetVoice();
    streetVoiceReady = false;
    removeStreetsButton.style.display = "none";
    streetVoiceStatus.textContent = "NYC street voice removed.";
  } catch {
    streetVoiceStatus.textContent = "Could not remove street voice.";
  }
});

importVoiceInput.addEventListener("change", async () => {
  const file = importVoiceInput.files?.[0];
  if (!file) return;
  try {
    const beginning = (await file.slice(0, 512).text()).trimStart();
    if (beginning.startsWith("[") || beginning.includes('"ken-map-street-voice-v1"')) {
      await installStreetFile(file);
      return;
    }
    if (file.size > 8_000_000) throw new Error("Voice pack is too large.");
    const pack = validateVoicePack(JSON.parse(await file.text()));
    await savePrivateVoicePack(pack);
    stopVoice();
    privateVoicePack = pack;
    selectedVoiceKey = PRIVATE_VOICE_KEY;
    localStorage.setItem("ken-map-voice", selectedVoiceKey);
    removeVoiceButton.style.display = "inline-block";
    populateVoices();
    privateVoiceStatus.textContent = "Private voice saved. Import NYC street voice for spoken street names.";
  } catch (error) {
    privateVoiceStatus.textContent = error.message || "Could not import voice pack.";
  } finally {
    importVoiceInput.value = "";
  }
});

removeVoiceButton.addEventListener("click", async () => {
  try {
    await removePrivateVoicePack();
    stopVoice();
    privateVoicePack = null;
    if (selectedVoiceKey === PRIVATE_VOICE_KEY) selectedVoiceKey = "";
    localStorage.setItem("ken-map-voice", selectedVoiceKey);
    removeVoiceButton.style.display = "none";
    populateVoices();
    privateVoiceStatus.textContent = "Private voice removed from this device.";
  } catch {
    privateVoiceStatus.textContent = "Could not remove private voice.";
  }
});

if (PHONE_STATIC) {
  const note = document.createElement("div");
  note.style.cssText = "margin-top:6px;font-size:11px;opacity:.8";
  note.textContent = "Online routing needs cellular data";
  panel.appendChild(note);
}

let routeRequest = null;
let routeSequence = 0;
let lastPhoneRouteAt = 0;
let routeShape = [];
let routeMeasures = [];
let routeManeuvers = [];
let routeDuration = 0;
let navActive = false;
const OFF_ROUTE_CONFIRMATION_MS = 1500;
const ROUTE_RETRY_MS = 10000;
let offRouteSince = null;
let lastRouteRequestAt = -Infinity;
let lastRerouteAt = -Infinity;
let spokenManeuver = -1;
let spokenApproach = -1;
let voiceEnabled = true;
let carOverlay = null;
let carMarker = null;
let headingPosition = null;
let carHeading = null;
let navCameraFollowing = false;
let drivingCameraStarted = false;

function followDrivingCamera() {
  if (!navCameraFollowing) return;
  const firstMove = !drivingCameraStarted;
  drivingCameraStarted = true;
  map.easeTo({
    center: [userPos.lon, userPos.lat],
    zoom: 16.5,
    pitch: 52,
    bearing: carHeading ?? map.getBearing(),
    duration: firstMove ? 1200 : 850,
    easeId: "driving-follow",
    easing: (fraction) => fraction * (2 - fraction),
  });
}

function resumeDrivingFollow() {
  navCameraFollowing = true;
  drivingCameraStarted = false;
  updateDrivingView();
}

function pauseDrivingFollow() {
  if (!navCameraFollowing) return;
  navCameraFollowing = false;
  updateDrivingView();
}

map.on("dragstart", pauseDrivingFollow);

function createDrivingCar() {
  const element = document.createElement("div");
  element.className = "driving-car-marker";
  element.setAttribute("aria-hidden", "true");
  element.innerHTML = '<div class="driving-car"><svg viewBox="0 0 32 40"><path d="M16 2 6 9 4 33q0 5 5 5h14q5 0 5-5L26 9Z" fill="#1683f8" stroke="white" stroke-width="2.5"/><path d="M9 13h14l2 12H7Z" fill="#b9e3ff"/><path d="M10 29h12" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg></div>';
  return element;
}

function renderDrivingCar() {
  if (!carOverlay) {
    const container = map.getContainer();
    carOverlay = createDrivingCar();
    carOverlay.classList.add("driving-car-overlay");
    container.appendChild(carOverlay);
    container.classList.add("has-driving-car");
  }
  carOverlay.hidden = !navCameraFollowing;
  if (navCameraFollowing) {
    carMarker?.remove();
    carMarker = null;
    return;
  }
  const position = [userPos.lon, userPos.lat];
  if (carMarker) {
    carMarker.setLngLat(position).setRotation(carHeading ?? map.getBearing());
  } else {
    carMarker = new maplibregl.Marker({
      element: createDrivingCar(),
      rotationAlignment: "map",
      pitchAlignment: "viewport",
      rotation: carHeading ?? map.getBearing(),
    }).setLngLat(position).addTo(map);
  }
}

function updateDrivingView() {
  if (!navActive) return;
  updateDestinationMarker();
  if (!userPos) return;
  if (Number.isFinite(gpsHeading)) {
    carHeading = gpsHeading;
    headingPosition = userPos;
  } else if (headingPosition && distanceM(headingPosition, userPos) >= 8) {
    carHeading = bearingDeg(headingPosition, userPos);
    headingPosition = userPos;
  } else if (carHeading == null && Date.now() - compassUpdatedAt < 5000) {
    carHeading = compassHeading;
  }
  headingPosition ??= userPos;
  renderDrivingCar();
  followDrivingCamera();
}

function hideDrivingCar() {
  carOverlay?.remove();
  carMarker?.remove();
  carOverlay = null;
  carMarker = null;
  headingPosition = null;
  carHeading = null;
  map.getContainer().classList.remove("has-driving-car");
}

geolocate.on("geolocate", updateDrivingView);

const navPanel = document.createElement("div");
navPanel.setAttribute("role", "status");
navPanel.style.cssText =
  "position:absolute;bottom:30px;left:50%;transform:translateX(-50%);width:340px;max-width:calc(100% - 20px);box-sizing:border-box;padding:12px 14px;background:#10243d;color:#fff;font:16px sans-serif;border-radius:10px;box-shadow:0 2px 12px #0009;display:none;z-index:6";
const navInstruction = document.createElement("div");
navInstruction.style.cssText = "font-weight:bold;font-size:18px";
const navDetails = document.createElement("div");
navDetails.style.cssText = "font-size:13px;margin-top:5px;opacity:.85";
const navButtons = document.createElement("div");
navButtons.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-top:10px";
const recenterButton = document.createElement("button");
recenterButton.type = "button";
recenterButton.textContent = "Recenter";
recenterButton.style.cssText = "padding:7px 10px;border:0;border-radius:6px;background:#2563eb;color:#fff";
recenterButton.addEventListener("click", resumeDrivingFollow);
const voiceButton = document.createElement("button");
voiceButton.type = "button";
voiceButton.textContent = "Mute voice";
voiceButton.style.cssText = "padding:7px 10px;border:0;border-radius:6px;background:#334b68;color:#fff";
voiceButton.addEventListener("click", () => {
  voiceEnabled = !voiceEnabled;
  voiceButton.textContent = voiceEnabled ? "Mute voice" : "Unmute voice";
  if (!voiceEnabled) stopVoice();
});
const stopButton = document.createElement("button");
stopButton.type = "button";
stopButton.textContent = "Stop navigation";
stopButton.style.cssText = "padding:7px 10px;border:0;border-radius:6px;background:#e24b4b;color:#fff";
stopButton.addEventListener("click", () => cancelButton.click());
navButtons.append(recenterButton, voiceButton, stopButton);
const navCredit = document.createElement("div");
navCredit.style.cssText = "font-size:11px;margin-top:8px;opacity:.7";
navCredit.append("Routing © OpenStreetMap contributors · ");
const fixMapLink = document.createElement("a");
fixMapLink.href = "https://www.openstreetmap.org/fixthemap";
fixMapLink.target = "_blank";
fixMapLink.rel = "noopener noreferrer";
fixMapLink.style.color = "inherit";
fixMapLink.textContent = "Fix the map";
navCredit.appendChild(fixMapLink);
navPanel.append(navInstruction, navDetails, navButtons, navCredit);
document.body.appendChild(navPanel);

let privateAudio = null;
let voiceGeneration = 0;

function usingPrivateVoice() {
  return selectedVoiceKey === PRIVATE_VOICE_KEY && Boolean(privateVoicePack);
}

function stopVoice() {
  voiceGeneration += 1;
  window.speechSynthesis?.cancel();
  if (privateAudio) {
    privateAudio.onended = null;
    privateAudio.pause();
  }
}

function playPrivateCue(cue, preview = false) {
  if ((!preview && (!navActive || !voiceEnabled)) || !privateVoicePack?.cues[cue]) return;
  stopVoice();
  privateAudio ??= new Audio();
  privateAudio.onended = null;
  privateAudio.src = privateVoicePack.cues[cue];
  privateAudio.play().catch(() => {
    privateVoiceStatus.textContent = "Audio was blocked. Tap Test voice to enable it.";
  });
}

async function playPrivateManeuver(maneuver, distanceMeters, approaching = false, preview = false) {
  const cue = privateManeuverCues[maneuver.type];
  const template = privateManeuverTemplates[maneuver.type];
  const names = [...(maneuver.street_names ?? []), ...(maneuver.begin_street_names ?? [])];
  if (!streetVoiceReady || !template || !names.length) {
    if (cue) playPrivateCue(cue, preview);
    return;
  }
  stopVoice();
  const generation = voiceGeneration;
  try {
    const prefix = await getStreetVoiceClip("template", template);
    let street = null;
    for (const name of names) {
      street = await getStreetVoiceClip("street", name);
      if (street) break;
    }
    if (generation !== voiceGeneration || (!preview && (!navActive || !voiceEnabled))) return;
    if (!prefix || !street) {
      if (cue) playPrivateCue(cue, preview);
      return;
    }
    const distance = approaching ? null : await getStreetVoiceClip("template", distanceTemplate(distanceMeters));
    if (generation !== voiceGeneration || (!preview && (!navActive || !voiceEnabled))) return;
    const clips = [distance, prefix, street].filter(Boolean);
    privateAudio ??= new Audio();
    let index = 0;
    const playNext = () => {
      if (generation !== voiceGeneration || index >= clips.length) return;
      privateAudio.src = clips[index++];
      privateAudio.play().catch(() => {
        streetVoiceStatus.textContent = "Audio was blocked. Tap Test voice to enable it.";
      });
    };
    privateAudio.onended = playNext;
    playNext();
  } catch {
    if (generation === voiceGeneration && cue) playPrivateCue(cue, preview);
  }
}

function speak(text, preview = false, cue = null) {
  if ((!preview && (!navActive || !voiceEnabled))) return;
  if (usingPrivateVoice()) {
    if (cue) playPrivateCue(cue, preview);
    return;
  }
  if (!window.speechSynthesis) return;
  stopVoice();
  const utterance = new SpeechSynthesisUtterance(text);
  const selectedVoice = availableVoices.find((voice) => voiceKey(voice) === selectedVoiceKey);
  if (selectedVoice) utterance.voice = selectedVoice;
  utterance.lang = selectedVoice?.lang || "en-US";
  utterance.rate = 1;
  window.speechSynthesis.speak(utterance);
}

// Valhalla maneuver.type values from its route API.
const privateManeuverCues = {
  7: "continue", 8: "continue", 9: "slight_right", 10: "right", 11: "right",
  12: "uturn", 13: "uturn", 14: "left", 15: "left", 16: "slight_left",
  17: "continue", 18: "exit_right", 19: "exit_left", 20: "exit_right",
  21: "exit_left", 22: "continue", 23: "stay_right", 24: "stay_left",
  25: "merge", 26: "roundabout", 27: "roundabout", 28: "ferry", 29: "ferry",
};

const privateManeuverTemplates = {
  7: "continue_on", 8: "continue_on", 9: "slight_right_onto",
  10: "turn_right_onto", 11: "turn_right_onto", 12: "uturn_onto",
  13: "uturn_onto", 14: "turn_left_onto", 15: "turn_left_onto",
  16: "slight_left_onto", 17: "continue_on", 18: "exit_right_toward",
  19: "exit_left_toward", 20: "exit_right_toward", 21: "exit_left_toward",
  22: "continue_on", 23: "keep_right_toward", 24: "keep_left_toward",
  25: "merge_onto",
};

function distanceTemplate(meters) {
  if (meters >= 2400) return "distance_two_miles";
  if (meters >= 1000) return "distance_one_mile";
  if (meters >= 450) return "distance_half_mile";
  if (meters >= 230) return "distance_quarter_mile";
  return "distance_five_hundred_feet";
}

function setRouteData(coordinates, maneuvers, duration) {
  routeShape = coordinates;
  routeManeuvers = maneuvers;
  routeDuration = duration;
  routeMeasures = [0];
  for (let i = 1; i < coordinates.length; i += 1) {
    routeMeasures.push(routeMeasures[i - 1] + distanceM(
      { lon: coordinates[i - 1][0], lat: coordinates[i - 1][1] },
      { lon: coordinates[i][0], lat: coordinates[i][1] },
    ));
  }
  spokenManeuver = -1;
  spokenApproach = -1;
  offRouteSince = null;
}

async function fetchRoute(body, controller, sequence) {
  if (PHONE_STATIC) {
    const wait = lastPhoneRouteAt + 1100 - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if (sequence !== routeSequence) return null;
    lastPhoneRouteAt = Date.now();
  }
  const response = await fetch(PHONE_STATIC ? "https://valhalla1.openstreetmap.de/route" : "/valhalla/route", {
    method: "POST",
    headers: PHONE_STATIC
      ? { "Content-Type": "application/json", "X-Client-Id": "kennethe10000.github.io/ken-map" }
      : { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: controller.signal,
  });
  if (!response.ok) throw new Error(`Routing returned ${response.status}`);
  return (await response.json()).trip;
}

async function routeTo(destination, { rerouting = false } = {}) {
  lastDest = destination;
  const sequence = ++routeSequence;
  routeRequest?.controller.abort();
  const controller = new AbortController();
  const request = { controller, rerouting };
  routeRequest = request;
  if (rerouting) lastRerouteAt = Date.now();
  gpsRetryButton.style.display = "none";
  info.style.display = "block";
  info.textContent = rerouting ? "Recalculating route…" : "Getting location…";

  try {
    const start = await getUserPosition();
    if (sequence !== routeSequence) return;
    if (!start) {
      showLocationFailure();
      return;
    }
    gpsRetryButton.style.display = "none";
    if (!rerouting) info.textContent = "Finding route…";
    lastRouteRequestAt = Date.now();
    const body = {
      locations: [start, { lat: destination.lat, lon: destination.lng }],
      costing: "auto",
      costing_options: {
        auto: Object.fromEntries(
          SETTING_DEFS.filter(({ costingOption }) => costingOption)
            .map(({ key, costingOption }) => [costingOption, settings[key] ? 0 : 0.5]),
        ),
      },
      units: "miles",
    };
    let trip = await fetchRoute(body, controller, sequence);
    if (sequence !== routeSequence) return;
    let coordinates = decodePolyline(trip.legs[0].shape);
    let avoidanceNote = "";
    if (settings.avoidAlpr) {
      try {
        await loadAlprs();
        if (sequence !== routeSequence) return;
        const nearby = readersNearRoute(coordinates, alprs);
        if (nearby.length) {
          info.textContent = `Checking a route around ${nearby.length} mapped readers…`;
          const exclusions = nearby
            .filter(({ reader }) => distanceM(start, reader) > 120 &&
              distanceM({ lat: destination.lat, lon: destination.lng }, reader) > 120)
            .slice(0, 25)
            .map(({ reader }) => ({ lat: reader.lat, lon: reader.lon }));
          if (exclusions.length) {
            try {
              const alternate = await fetchRoute({ ...body, exclude_locations: exclusions }, controller, sequence);
              if (sequence !== routeSequence) return;
              const alternateCoordinates = decodePolyline(alternate.legs[0].shape);
              if (readersNearRoute(alternateCoordinates, alprs).length < nearby.length) {
                trip = alternate;
                coordinates = alternateCoordinates;
              }
            } catch (error) {
              if (error.name === "AbortError") throw error;
              console.warn("Plate-reader avoidance route unavailable:", error);
            }
          }
        }
        const remaining = readersNearRoute(coordinates, alprs).length;
        avoidanceNote = remaining
          ? ` · ${remaining} mapped reader${remaining === 1 ? "" : "s"} still near route`
          : " · no mapped readers within 80 m";
      } catch (error) {
        if (error.name === "AbortError") throw error;
        avoidanceNote = " · reader data unavailable";
      }
    }
    setRouteData(coordinates, trip.legs[0].maneuvers ?? [], trip.summary.time);
    map.getSource("route").setData({
      type: "Feature",
      geometry: { type: "LineString", coordinates },
    });
    info.textContent = `${trip.summary.length.toFixed(1)} mi · ${Math.round(trip.summary.time / 60)} min${avoidanceNote}`;
    routeRequest = null;
    if (navActive) updateNavigation();
  } catch (error) {
    if (sequence === routeSequence && error.name !== "AbortError") {
      info.textContent = PHONE_STATIC
        ? "Route unavailable. Check cellular data and try again."
        : "Route failed. Check Valhalla.";
      if (navActive) {
        navInstruction.textContent = rerouting ? "Couldn’t recalculate route" : info.textContent;
        if (rerouting) navDetails.textContent = "Will retry with the next available location updates";
      }
    }
  } finally {
    if (routeRequest === request) routeRequest = null;
  }
}

gpsRetryButton.addEventListener("click", async () => {
  gpsRetryButton.disabled = true;
  gpsRetryButton.textContent = "Locating…";
  info.textContent = "Getting location…";
  try {
    if (!geolocateFollowing) geolocate.trigger();
    const position = await getUserPosition(true);
    if (position && lastDest) {
      gpsRetryButton.style.display = "none";
      routeTo(lastDest);
    } else if (position) {
      gpsRetryButton.style.display = "none";
      info.style.display = "none";
    } else if (!position) {
      showLocationFailure();
    }
  } finally {
    gpsRetryButton.disabled = false;
    gpsRetryButton.textContent = "Try GPS again";
  }
});

geolocate.on("geolocate", () => {
  gpsRetryButton.style.display = "none";
  if (!lastDest) info.style.display = "none";
  if (lastDest && !routeShape.length && !routeRequest && Date.now() - lastRouteRequestAt >= ROUTE_RETRY_MS) {
    routeTo(lastDest);
  }
});

function routeProgress(position) {
  if (routeShape.length < 2) return null;
  const metersPerLon = 111320 * Math.cos((position.lat * Math.PI) / 180);
  let closest = { offRoute: Infinity, along: 0, shapeIndex: 0 };
  for (let i = 0; i < routeShape.length - 1; i += 1) {
    const ax = (routeShape[i][0] - position.lon) * metersPerLon;
    const ay = (routeShape[i][1] - position.lat) * 111320;
    const bx = (routeShape[i + 1][0] - position.lon) * metersPerLon;
    const by = (routeShape[i + 1][1] - position.lat) * 111320;
    const dx = bx - ax;
    const dy = by - ay;
    const fraction = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    const offRoute = Math.hypot(ax + fraction * dx, ay + fraction * dy);
    if (offRoute < closest.offRoute) {
      closest = {
        offRoute,
        along: routeMeasures[i] + fraction * (routeMeasures[i + 1] - routeMeasures[i]),
        shapeIndex: i + fraction,
      };
    }
  }
  return closest;
}

function formatDistance(meters) {
  return meters < 160 ? `${Math.round(meters / 10) * 10} m` : `${(meters / 1609.34).toFixed(1)} mi`;
}

function updateNavigation(fix) {
  if (!navActive) return;
  navPanel.style.display = "block";
  if (!userPos) {
    if (lastLocationError) {
      showLocationFailure();
    } else {
      navInstruction.textContent = "Getting location…";
      navDetails.textContent = "Keep location access on";
    }
    return;
  }
  if (routeShape.length < 2) {
    navInstruction.textContent = routeRequest ? "Finding route…" : "Waiting for a route…";
    navDetails.textContent = "Keep location access on";
    return;
  }
  if (routeRequest?.rerouting) return;

  const progress = routeProgress(userPos);
  if (fix) {
    const accuracy = Number.isFinite(fix.coords.accuracy) ? fix.coords.accuracy : 30;
    const offRouteLimit = Math.max(30, accuracy * 1.5);
    if (progress.offRoute <= offRouteLimit) {
      offRouteSince = null;
    } else {
      const fixTime = Number.isFinite(fix.timestamp) ? fix.timestamp : Date.now();
      offRouteSince ??= fixTime;
      if (fixTime - offRouteSince >= OFF_ROUTE_CONFIRMATION_MS) {
        if (lastDest && !routeRequest && Date.now() - lastRerouteAt >= ROUTE_RETRY_MS) {
          navInstruction.textContent = "Recalculating route…";
          navDetails.textContent = "Finding directions from your current location";
          speak("Recalculating route", false, "rerouting");
          routeTo(lastDest, { rerouting: true });
        }
        return;
      }
    }
  }

  const nextIndex = routeManeuvers.findIndex((maneuver, index) =>
    index > 0 && maneuver.begin_shape_index > progress.shapeIndex + 0.2,
  );
  const maneuverIndex = nextIndex < 0 ? routeManeuvers.length - 1 : nextIndex;
  const maneuver = routeManeuvers[maneuverIndex];
  const remaining = Math.max(0, (routeMeasures.at(-1) ?? 0) - progress.along);
  const minutes = Math.max(1, Math.round((remaining / (routeMeasures.at(-1) || 1)) * routeDuration / 60));
  navDetails.textContent = `${formatDistance(remaining)} remaining · about ${minutes} min`;

  if (!maneuver || remaining < 30) {
    navInstruction.textContent = "Arriving at destination";
    if (spokenManeuver !== -2) { speak("Arriving at destination", false, "arrive"); spokenManeuver = -2; }
    return;
  }
  const distanceToTurn = Math.max(0, (routeMeasures[maneuver.begin_shape_index] ?? progress.along) - progress.along);
  navInstruction.textContent = `${formatDistance(distanceToTurn)} · ${maneuver.instruction}`;
  if (usingPrivateVoice()) {
    if (maneuverIndex !== spokenManeuver && distanceToTurn < 3400) {
      spokenManeuver = maneuverIndex;
      spokenApproach = -1;
      if (streetVoiceReady && distanceToTurn >= 150) {
        playPrivateManeuver(maneuver, distanceToTurn);
      }
    }
    const cue = privateManeuverCues[maneuver.type];
    const earlyCue = cue === "exit_left" || cue === "exit_right" || cue === "merge";
    const approachDistance = streetVoiceReady ? (earlyCue ? 180 : 120) : (earlyCue ? 600 : 300);
    if (cue && distanceToTurn < approachDistance && maneuverIndex !== spokenApproach) {
      if (streetVoiceReady) playPrivateManeuver(maneuver, distanceToTurn, true);
      else playPrivateCue(cue);
      spokenApproach = maneuverIndex;
    }
  } else if (maneuverIndex !== spokenManeuver) {
    speak(`In ${formatDistance(distanceToTurn)}, ${maneuver.instruction}`);
    spokenManeuver = maneuverIndex;
  } else if (distanceToTurn < 160 && maneuverIndex !== spokenApproach) {
    speak(maneuver.instruction);
    spokenApproach = maneuverIndex;
  }
}

geolocate.on("geolocate", updateNavigation);

function updateDestinationMarker() {
  if (!destMarker) return;
  const nearDestination = userPos && lastDest &&
    distanceM(userPos, { lat: lastDest.lat, lon: lastDest.lng }) < 500;
  destMarker.getElement().style.visibility =
    navActive && navCameraFollowing && !nearDestination ? "hidden" : "";
}

function startNavigation() {
  navActive = true;
  navCameraFollowing = true;
  drivingCameraStarted = false;
  setMenuOpen(false);
  placeCard.style.display = "none";
  if (!geolocateFollowing) geolocate.trigger();
  updateDrivingView();
  offRouteSince = null;
  lastRerouteAt = -Infinity;
  spokenManeuver = -1;
  spokenApproach = -1;
  if (usingPrivateVoice()) playPrivateCue("start");
  if (!routeShape.length && !routeRequest && lastDest) routeTo(lastDest);
  updateNavigation();
}

let infoPopup = null;

function showPopup(feature) {
  const properties = feature.properties ?? {};
  const isPlateReader = feature.layer.id === "alpr-dots";
  const cameraTitles = {
    speed: "Speed camera",
    school_zone: "School-zone speed camera",
    red_light: "Red-light camera",
  };
  const fields = isPlateReader
    ? [
        ["manufacturer", "Manufacturer"],
        ["model", "Model"],
        ["operator", "Operator"],
        ["camera:mount", "Mount"],
        ["camera:type", "Camera type"],
        ["direction", "Direction"],
        ["surveillance:zone", "Zone"],
      ]
    : [
        ["name", "Location"],
        ["direction", "Direction"],
        ["speedLimit", "Posted limit"],
        ["source", "Source"],
      ];

  const box = document.createElement("div");
  box.style.cssText = "font:14px sans-serif;color:#111;max-width:260px";
  const title = document.createElement("div");
  title.style.cssText = "font-weight:bold;margin-bottom:6px";
  title.textContent = isPlateReader
    ? "Plate reader (ALPR)"
    : cameraTitles[properties.kind] ?? "Traffic camera";
  box.appendChild(title);

  let details = 0;
  for (const [key, label] of fields) {
    const value = properties[key];
    if (value === "" || value == null) continue;
    const row = document.createElement("div");
    row.textContent = `${label}: ${value}`;
    box.appendChild(row);
    details += 1;
  }
  if (!details) {
    const row = document.createElement("div");
    row.textContent = "No additional details mapped";
    box.appendChild(row);
  }

  infoPopup?.remove();
  infoPopup = new maplibregl.Popup({ maxWidth: "280px" })
    .setLngLat(feature.geometry.coordinates)
    .setDOMContent(box)
    .addTo(map);
}

map.on("click", (event) => {
  setMenuOpen(false);
  const dotLayers = ["alpr-dots", "camera-dots"].filter((id) => map.getLayer(id));
  const { x, y } = event.point;
  const hits = dotLayers.length
    ? map.queryRenderedFeatures([[x - 10, y - 10], [x + 10, y + 10]], { layers: dotLayers })
    : [];
  if (hits.length) {
    showPopup(hits[0]);
    return;
  }
  infoPopup?.remove();
  infoPopup = null;
  selectDestination(event.lngLat, "Dropped pin");
});

// --- Speed camera alerts ---
let cameras = [];
const CAMERA_KINDS = new Set(["speed", "school_zone", "red_light"]);
const CAMERA_DIRECTION_DEGREES = { NB: 0, EB: 90, SB: 180, WB: 270 };

map.on("load", async () => {
  try {
    const response = await fetch(assetUrl("cameras.json"));
    if (!response.ok) throw new Error(`Camera data returned ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.elements)) throw new Error("Invalid camera data");
    cameras = data.elements
      .filter((element) =>
        CAMERA_KINDS.has(element.kind) &&
        Number.isFinite(element.lat) &&
        Number.isFinite(element.lon),
      )
      .map((element) => ({
        id: element.id,
        lat: element.lat,
        lon: element.lon,
        kind: element.kind,
        name: element.name,
        direction: element.direction,
        speedLimit: element.speedLimit,
        source: element.source,
      }));
  } catch (error) {
    console.error("Could not load speed cameras:", error);
    return;
  }

  map.addSource("cameras", {
    type: "geojson",
    attribution: 'Camera locations: <a href="https://speedcams.us/city/new-york/new-york/" target="_blank" rel="noopener">SpeedCams.us</a>',
    data: {
      type: "FeatureCollection",
      features: cameras.map((camera) => ({
        type: "Feature",
        properties: {
          kind: camera.kind,
          name: camera.name,
          direction: camera.direction,
          speedLimit: camera.speedLimit,
          source: camera.source,
        },
        geometry: { type: "Point", coordinates: [camera.lon, camera.lat] },
      })),
    },
  });
  map.addLayer({
    id: "camera-dots",
    type: "circle",
    source: "cameras",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 3, 14, 6],
      "circle-color": ["match", ["get", "kind"], "red_light", "#ffb347", "#ff4d4d"],
      "circle-stroke-color": "#fff",
      "circle-stroke-width": 1,
    },
  });
});

const toRad = (degrees) => (degrees * Math.PI) / 180;

function distanceM(from, to) {
  const latDiff = toRad(to.lat - from.lat);
  const lonDiff = toRad(to.lon - from.lon);
  const h =
    Math.sin(latDiff / 2) ** 2 +
    Math.cos(toRad(from.lat)) * Math.cos(toRad(to.lat)) *
      Math.sin(lonDiff / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function bearingDeg(from, to) {
  const lonDiff = toRad(to.lon - from.lon);
  const y = Math.sin(lonDiff) * Math.cos(toRad(to.lat));
  const x =
    Math.cos(toRad(from.lat)) * Math.sin(toRad(to.lat)) -
    Math.sin(toRad(from.lat)) * Math.cos(toRad(to.lat)) * Math.cos(lonDiff);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

let audioCtx = null;
document.addEventListener("pointerdown", () => {
  audioCtx ??= new AudioContext();
  audioCtx.resume().catch((error) => console.warn("Sound is unavailable:", error));
});

function beep() {
  if (!audioCtx || audioCtx.state !== "running") return;
  for (const delay of [0, 0.25]) {
    const oscillator = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    const start = audioCtx.currentTime + delay;
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.25, start + 0.01);
    gain.gain.linearRampToValueAtTime(0, start + 0.15);
    oscillator.connect(gain).connect(audioCtx.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.15);
    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
    };
  }
}

const banner = document.createElement("div");
banner.setAttribute("role", "alert");
banner.style.cssText =
  "position:absolute;top:10px;left:50%;transform:translateX(-50%);padding:10px 18px;background:#c00;color:#fff;font:bold 16px sans-serif;border-radius:6px;display:none;pointer-events:none";
document.body.appendChild(banner);

const ALERT_RADIUS_M = 250;
const COOLDOWN_MS = 5 * 60 * 1000;
const MIN_ALERT_GAP_MS = 30 * 1000;
const lastAlert = new Map();
let lastAnyAlert = -Infinity;
let hideTimer = null;

function checkCameras(lat, lon, heading) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (Date.now() - lastAnyAlert < MIN_ALERT_GAP_MS) return false;
  const here = { lat, lon };
  let closest = null;
  let closestDistance = Infinity;

  for (const camera of cameras) {
    if (camera.kind === "red_light") continue;
    const distance = distanceM(here, camera);
    if (distance > ALERT_RADIUS_M) continue;
    if (Number.isFinite(heading)) {
      const difference = Math.abs(bearingDeg(here, camera) - heading);
      if (Math.min(difference, 360 - difference) > 60) continue;
      const direction = CAMERA_DIRECTION_DEGREES[camera.direction?.toUpperCase()];
      if (direction != null) {
        const approachDifference = Math.abs(direction - heading);
        if (Math.min(approachDifference, 360 - approachDifference) > 60) continue;
      }
    }
    if (Date.now() - (lastAlert.get(camera.id) ?? -Infinity) < COOLDOWN_MS) continue;
    if (distance < closestDistance) {
      closest = camera;
      closestDistance = distance;
    }
  }

  if (!closest) return false;
  lastAlert.set(closest.id, Date.now());
  lastAnyAlert = Date.now();
  beep();
  const label = closest.kind === "school_zone" ? "School-zone speed camera" : "Speed camera";
  banner.textContent = `${label} ahead · ${Math.round(closestDistance)} m`;
  banner.style.display = "block";
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => (banner.style.display = "none"), 6000);
  return true;
}

geolocate.on("geolocate", (event) =>
  checkCameras(event.coords.latitude, event.coords.longitude, event.coords.heading),
);

window.checkCameras = checkCameras;

// --- Plate reader (ALPR) layer and alerts ---
let alprs = [];
let alprLoadPromise = null;

function loadAlprs() {
  alprLoadPromise ??= fetch(assetUrl("alpr.json"))
    .then((response) => {
      if (!response.ok) throw new Error(`ALPR data returned ${response.status}`);
      return response.json();
    })
    .then((data) => {
      if (!Array.isArray(data.elements)) throw new Error("Invalid ALPR data");
      alprs = data.elements
        .filter((element) =>
          element.type === "node" &&
          Number.isFinite(element.lat) &&
          Number.isFinite(element.lon),
        )
        .map((element) => ({
          id: element.id,
          lat: element.lat,
          lon: element.lon,
          tags: element.tags ?? {},
        }));
      return alprs;
    })
    .catch((error) => {
      alprLoadPromise = null;
      throw error;
    });
  return alprLoadPromise;
}

map.on("load", async () => {
  try {
    await loadAlprs();
  } catch (error) {
    console.error("Could not load plate readers:", error);
    return;
  }

  map.addSource("alpr", {
    type: "geojson",
    attribution: 'ALPR locations: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>',
    data: {
      type: "FeatureCollection",
      features: alprs.map((camera) => ({
        type: "Feature",
        properties: camera.tags,
        geometry: { type: "Point", coordinates: [camera.lon, camera.lat] },
      })),
    },
  });
  map.addLayer({
    id: "alpr-dots",
    type: "circle",
    source: "alpr",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 3, 14, 6],
      "circle-color": "#a855f7",
      "circle-stroke-color": "#fff",
      "circle-stroke-width": 1,
    },
  });
});

function alprBeep() {
  if (!audioCtx || audioCtx.state !== "running") return;
  const oscillator = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  const start = audioCtx.currentTime;
  oscillator.frequency.value = 440;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(0.25, start + 0.02);
  gain.gain.linearRampToValueAtTime(0, start + 0.4);
  oscillator.connect(gain).connect(audioCtx.destination);
  oscillator.start(start);
  oscillator.stop(start + 0.4);
  oscillator.onended = () => {
    oscillator.disconnect();
    gain.disconnect();
  };
}

const alprBanner = document.createElement("div");
alprBanner.setAttribute("role", "alert");
alprBanner.style.cssText =
  "position:absolute;top:60px;left:50%;transform:translateX(-50%);padding:10px 18px;background:#7c3aed;color:#fff;font:bold 16px sans-serif;border-radius:6px;display:none;pointer-events:none";
document.body.appendChild(alprBanner);

const ALPR_RADIUS_M = 200;
const ALPR_GAP_MS = 20 * 1000;
const ALPR_NODE_COOLDOWN_MS = 5 * 60 * 1000;
let lastAlprAlert = -Infinity;
const lastAlprById = new Map();
let alprHideTimer = null;

function checkAlpr(lat, lon, heading) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const now = Date.now();
  if (now - lastAlprAlert < ALPR_GAP_MS) return false;

  const here = { lat, lon };
  let closest = null;
  let closestDistance = Infinity;
  for (const camera of alprs) {
    const distance = distanceM(here, camera);
    if (distance > ALPR_RADIUS_M) continue;
    if (Number.isFinite(heading)) {
      const difference = Math.abs(bearingDeg(here, camera) - heading);
      if (Math.min(difference, 360 - difference) > 60) continue;
    }
    if (now - (lastAlprById.get(camera.id) ?? -Infinity) < ALPR_NODE_COOLDOWN_MS) continue;
    if (distance < closestDistance) {
      closest = camera;
      closestDistance = distance;
    }
  }

  if (!closest) return false;
  lastAlprAlert = now;
  lastAlprById.set(closest.id, now);
  alprBeep();
  alprBanner.textContent = `Mapped plate reader ahead · ${Math.round(closestDistance)} m`;
  alprBanner.style.display = "block";
  clearTimeout(alprHideTimer);
  alprHideTimer = setTimeout(() => (alprBanner.style.display = "none"), 6000);
  return true;
}

geolocate.on("geolocate", (event) =>
  checkAlpr(event.coords.latitude, event.coords.longitude, event.coords.heading),
);

window.checkAlpr = checkAlpr;

// --- Address search: only submit on Enter ---
const searchForm = document.createElement("form");
searchForm.setAttribute("role", "search");
searchForm.style.cssText =
  "position:absolute;top:10px;left:10px;width:300px;max-width:calc(100vw - 20px);z-index:5";

const searchInput = document.createElement("input");
searchInput.type = "search";
searchInput.setAttribute("aria-label", "Search address");
searchInput.autocomplete = "off";
searchInput.placeholder = "Search address…";
searchInput.style.cssText =
  "flex:1;min-width:0;box-sizing:border-box;padding:10px 12px;font:16px sans-serif;border:none;border-radius:6px;background:#000c;color:#fff";

const cancelButton = document.createElement("button");
cancelButton.type = "button";
cancelButton.setAttribute("aria-label", "Cancel route");
cancelButton.title = "Cancel route";
cancelButton.textContent = "×";
cancelButton.style.cssText =
  "flex:0 0 42px;border:0;border-radius:6px;background:#000c;color:#fff;font:26px sans-serif;cursor:pointer";

const searchRow = document.createElement("div");
searchRow.style.cssText = "display:flex;gap:6px";
searchRow.append(searchInput, cancelButton);

const searchResults = document.createElement("div");
searchResults.style.cssText =
  "display:none;margin-top:4px;max-height:50vh;overflow:auto;background:#000e;color:#fff;font:14px sans-serif;border-radius:6px";
searchForm.append(searchRow, searchResults);
document.body.appendChild(searchForm);

let savedSearches = {};
if (PHONE_STATIC) {
  try { savedSearches = JSON.parse(localStorage.getItem("ken-map-search-cache") || "{}"); }
  catch { /* Ignore a damaged cache. */ }
}
const searchCache = new Map(Object.entries(savedSearches));
let searchSequence = 0;
let destMarker = null;

cancelButton.addEventListener("click", () => {
  gpsRetryButton.style.display = "none";
  navActive = false;
  navCameraFollowing = false;
  drivingCameraStarted = false;
  hideDrivingCar();
  map.easeTo({ pitch: 0, bearing: 0, duration: 650 });
  navPanel.style.display = "none";
  stopVoice();
  routeSequence += 1;
  routeRequest?.controller.abort();
  routeRequest = null;
  lastDest = null;
  routeShape = [];
  routeMeasures = [];
  routeManeuvers = [];
  map.getSource("route")?.setData({ type: "FeatureCollection", features: [] });
  destMarker?.remove();
  destMarker = null;
  info.textContent = "";
  info.style.display = "none";
  searchSequence += 1;
  searchInput.value = "";
  searchResults.replaceChildren();
  searchResults.style.display = "none";
  placeCard.style.display = "none";
  selectedPlace = null;
});

let lastSearchAt = Number(localStorage.getItem("ken-map-last-search-at")) || 0;
let searchGate = Promise.resolve();

async function geocode(query) {
  const key = query.toLowerCase();
  if (searchCache.has(key)) return searchCache.get(key);
  if (PHONE_STATIC) {
    const turn = searchGate.then(async () => {
      const wait = lastSearchAt + 1100 - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      lastSearchAt = Date.now();
      try { localStorage.setItem("ken-map-last-search-at", String(lastSearchAt)); }
      catch { /* Keep searching if storage is unavailable. */ }
    });
    searchGate = turn.catch(() => {});
    await turn;
  }
  const params = new URLSearchParams({
    q: query, format: "jsonv2", limit: "5", countrycodes: "us",
    viewbox: "-74.30,40.95,-73.65,40.48", bounded: "1",
  });
  const geocoderBase = localStorage.getItem("ken-map-geocoder-url") || "https://nominatim.openstreetmap.org";
  const url = PHONE_STATIC ? `${geocoderBase}/search?${params}` : `/geocode/search?q=${encodeURIComponent(query)}`;
  const response = await fetch(url, { referrerPolicy: "no-referrer-when-downgrade" });
  if (!response.ok) throw new Error(`Geocoder returned ${response.status}`);
  const items = await response.json();
  searchCache.set(key, items);
  if (PHONE_STATIC) {
    try {
      const saved = JSON.parse(localStorage.getItem("ken-map-search-cache") || "{}");
      saved[key] = items;
      const recent = Object.fromEntries(Object.entries(saved).slice(-100));
      localStorage.setItem("ken-map-search-cache", JSON.stringify(recent));
    } catch { /* Search still works if storage is full. */ }
  }
  return items;
}

function showResults(items, message = "") {
  searchResults.replaceChildren();
  searchResults.style.display = "block";

  if (message) {
    const row = document.createElement("div");
    row.style.padding = "10px 12px";
    row.textContent = message;
    searchResults.appendChild(row);
  }

  for (const item of items) {
    const row = document.createElement("button");
    row.type = "button";
    row.style.cssText =
      "display:block;width:100%;padding:10px 12px;text-align:left;cursor:pointer;border:0;border-top:1px solid #fff3;background:transparent;color:#fff;font:14px sans-serif";
    row.textContent = item.display_name;
    row.addEventListener("click", () => {
      const dest = new maplibregl.LngLat(item.lon, item.lat);
      selectDestination(dest, item.display_name, true);
    });
    searchResults.appendChild(row);
  }

  const credit = document.createElement("div");
  credit.style.cssText = "padding:6px 12px;font-size:11px;opacity:.7";
  credit.textContent = "Search © OpenStreetMap contributors";
  searchResults.appendChild(credit);
}

searchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = searchInput.value.trim().replace(/\s+/g, " ");
  if (!query) return;
  const sequence = ++searchSequence;
  showResults([], "Searching…");
  try {
    const items = await geocode(query);
    if (sequence === searchSequence) showResults(items, items.length ? "" : "No results");
  } catch {
    if (sequence === searchSequence) showResults([], PHONE_STATIC
      ? "Search unavailable. Check cellular data."
      : "Offline search unavailable. Start the geocoder server.");
  }
});

// --- Favorites menu and selected place card ---
const FAVORITES_KEY = "favorites";
const HEART_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';
const GEAR_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.14 12.94c.04-.31.06-.62.06-.94s-.02-.63-.07-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.61-.22l-2.39.96a7.5 7.5 0 0 0-1.63-.94l-.36-2.54a.5.5 0 0 0-.5-.42h-3.84a.5.5 0 0 0-.5.42l-.36 2.54c-.59.23-1.14.54-1.63.94L5.15 5.3a.5.5 0 0 0-.61.22L2.62 8.84a.5.5 0 0 0 .12.64l2.03 1.58a6.7 6.7 0 0 0 0 1.88l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.13.22.39.31.61.22l2.39-.96c.49.4 1.04.71 1.63.94l.36 2.54c.04.24.25.42.5.42h3.84c.25 0 .46-.18.5-.42l.36-2.54c.59-.23 1.14-.54 1.63-.94l2.39.96a.5.5 0 0 0 .61-.22l1.92-3.32a.5.5 0 0 0-.12-.64zM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"/></svg>';
const SPEAKER_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9H3zm11.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.5 4.5 0 0 0 14.5 12zm-2.5-9v2.06a7 7 0 0 1 0 13.88V21a9 9 0 0 0 0-18z"/></svg>';

function loadFavorites() {
  try {
    const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) || "[]");
    return Array.isArray(saved)
      ? saved.filter((place) =>
          typeof place.name === "string" &&
          Number.isFinite(place.lat) && Number.isFinite(place.lon),
        )
      : [];
  } catch {
    return [];
  }
}

function saveFavorites(favorites) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
    return true;
  } catch {
    return false;
  }
}

function sameSpot(a, b) {
  return Math.abs(a.lat - b.lat) < 0.000001 && Math.abs(a.lon - b.lon) < 0.000001;
}

const menuButton = document.createElement("button");
menuButton.type = "button";
menuButton.textContent = "☰";
menuButton.setAttribute("aria-label", "Menu");
menuButton.setAttribute("aria-expanded", "false");
menuButton.setAttribute("aria-controls", "main-menu");
menuButton.style.cssText =
  "position:absolute;top:60px;left:10px;width:38px;height:38px;border:0;border-radius:6px;background:#000c;color:#fff;font-size:20px;cursor:pointer;z-index:8";

const menu = document.createElement("div");
menu.id = "main-menu";
menu.style.cssText =
  "position:absolute;top:104px;left:10px;display:none;width:280px;max-width:calc(100vw - 20px);max-height:calc(100vh - 118px);overflow-y:auto;background:#000e;color:#fff;font:15px sans-serif;border-radius:6px;z-index:8";

const favoritesButton = document.createElement("button");
favoritesButton.type = "button";
favoritesButton.setAttribute("aria-expanded", "false");
favoritesButton.setAttribute("aria-controls", "favorites-list");
favoritesButton.style.cssText =
  "display:flex;align-items:center;gap:10px;width:100%;padding:12px 14px;border:0;background:none;color:#fff;text-align:left;font:15px sans-serif;cursor:pointer";
favoritesButton.innerHTML = `${HEART_SVG}<span>Favorites</span>`;

const favoritesList = document.createElement("div");
favoritesList.id = "favorites-list";
favoritesList.style.cssText =
  "display:none;border-top:1px solid #fff3;max-height:40vh;overflow-y:auto";
const settingsMenuButton = document.createElement("button");
settingsMenuButton.type = "button";
settingsMenuButton.setAttribute("aria-expanded", "false");
settingsMenuButton.setAttribute("aria-controls", panel.id);
settingsMenuButton.style.cssText = favoritesButton.style.cssText;
settingsMenuButton.innerHTML = `${GEAR_SVG}<span>Route settings</span>`;

const voiceMenuButton = document.createElement("button");
voiceMenuButton.type = "button";
voiceMenuButton.setAttribute("aria-expanded", "false");
voiceMenuButton.setAttribute("aria-controls", voicePanel.id);
voiceMenuButton.style.cssText = favoritesButton.style.cssText;
voiceMenuButton.innerHTML = `${SPEAKER_SVG}<span>Navigation voice</span>`;

menu.append(favoritesButton, favoritesList, settingsMenuButton, panel, voiceMenuButton, voicePanel);
document.body.append(menuButton, menu);

function setMenuOpen(open) {
  menu.style.display = open ? "block" : "none";
  menuButton.setAttribute("aria-expanded", String(open));
}

menuButton.addEventListener("click", () => setMenuOpen(menu.style.display === "none"));
const menuSections = [
  [favoritesButton, favoritesList, renderFavorites],
  [settingsMenuButton, panel],
  [voiceMenuButton, voicePanel, populateVoices],
];
for (const [button, content] of menuSections) {
  button.addEventListener("click", () => {
    const opening = content.style.display === "none";
    for (const [otherButton, otherContent, onOpen] of menuSections) {
      const show = opening && button === otherButton;
      if (show) onOpen?.();
      otherContent.style.display = show ? "block" : "none";
      otherButton.setAttribute("aria-expanded", String(show));
    }
  });
}

function renderFavorites() {
  favoritesList.replaceChildren();
  const favorites = loadFavorites();
  if (!favorites.length) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:12px 14px;opacity:.7";
    empty.textContent = "No favorites yet";
    favoritesList.appendChild(empty);
    return;
  }

  favorites.forEach((favorite, index) => {
    const row = document.createElement("div");
    row.style.cssText =
      "display:flex;align-items:center;gap:8px;border-top:1px solid #fff2";
    const destinationButton = document.createElement("button");
    destinationButton.type = "button";
    destinationButton.textContent = favorite.name;
    destinationButton.style.cssText =
      "flex:1;min-width:0;padding:10px 14px;border:0;background:none;color:#fff;text-align:left;font:14px sans-serif;cursor:pointer";
    destinationButton.addEventListener("click", () => {
      setMenuOpen(false);
      selectDestination(new maplibregl.LngLat(favorite.lon, favorite.lat), favorite.name, true);
    });

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.textContent = "×";
    removeButton.setAttribute("aria-label", `Remove ${favorite.name} from favorites`);
    removeButton.style.cssText =
      "flex:0 0 40px;border:0;background:none;color:#fff;font:22px sans-serif;cursor:pointer";
    removeButton.addEventListener("click", () => {
      const updated = loadFavorites();
      updated.splice(index, 1);
      if (saveFavorites(updated)) {
        renderFavorites();
        updateFavoriteButton();
      }
    });
    row.append(destinationButton, removeButton);
    favoritesList.appendChild(row);
  });
}

const placeCard = document.createElement("div");
placeCard.className = "place-card";
placeCard.style.cssText =
  "position:absolute;bottom:30px;left:50%;transform:translateX(-50%);width:300px;max-width:calc(100% - 20px);box-sizing:border-box;padding:12px 14px;background:#fff;color:#111;font:14px sans-serif;border-radius:8px;box-shadow:0 2px 10px #0006;display:none;z-index:5";
document.body.appendChild(placeCard);

let selectedPlace = null;
let favoriteButton = null;

function updateFavoriteButton() {
  if (!favoriteButton || !selectedPlace) return;
  favoriteButton.textContent = loadFavorites().some((favorite) => sameSpot(favorite, selectedPlace))
    ? "♥ Saved to favorites"
    : "♡ Add to favorites";
}

function showPlaceCard(destination, name) {
  selectedPlace = { lat: destination.lat, lon: destination.lng, name };
  const [title, ...addressParts] = name.split(", ");
  placeCard.replaceChildren();

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.textContent = "×";
  closeButton.setAttribute("aria-label", "Close place card");
  closeButton.style.cssText =
    "position:absolute;top:6px;right:8px;border:0;background:none;color:#111;font:22px sans-serif;cursor:pointer";
  closeButton.addEventListener("click", () => { placeCard.style.display = "none"; });

  const titleElement = document.createElement("div");
  titleElement.style.cssText = "font-weight:bold;font-size:16px;margin-right:24px";
  titleElement.textContent = title;
  placeCard.append(closeButton, titleElement);

  if (addressParts.length) {
    const addressElement = document.createElement("div");
    addressElement.textContent = addressParts.join(", ");
    placeCard.appendChild(addressElement);
  }

  const coordinates = document.createElement("div");
  coordinates.style.cssText = "opacity:.65;margin-top:4px";
  coordinates.textContent = `${selectedPlace.lat.toFixed(5)}, ${selectedPlace.lon.toFixed(5)}`;
  placeCard.appendChild(coordinates);

  if (userPos) {
    const distance = document.createElement("div");
    distance.style.opacity = ".65";
    distance.textContent =
      `${(distanceM(userPos, selectedPlace) / 1609.34).toFixed(1)} mi away (straight line)`;
    placeCard.appendChild(distance);
  }

  favoriteButton = document.createElement("button");
  favoriteButton.type = "button";
  favoriteButton.style.cssText =
    "margin-top:10px;padding:8px 12px;border:1px solid #ccc;border-radius:6px;background:#f5f5f5;font:14px sans-serif;cursor:pointer";
  favoriteButton.addEventListener("click", () => {
    const favorites = loadFavorites();
    const index = favorites.findIndex((favorite) => sameSpot(favorite, selectedPlace));
    if (index >= 0) {
      favorites.splice(index, 1);
      if (saveFavorites(favorites)) {
        updateFavoriteButton();
        renderFavorites();
      }
      return;
    }

    const save = (label) => {
      favorites.push({ name: label, lat: selectedPlace.lat, lon: selectedPlace.lon });
      if (saveFavorites(favorites)) {
        updateFavoriteButton();
        renderFavorites();
      }
    };
    if (selectedPlace.name !== "Dropped pin") {
      save(selectedPlace.name);
      return;
    }

    const nameForm = document.createElement("form");
    nameForm.style.cssText = "display:flex;gap:6px;margin-top:10px";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.value = "Dropped pin";
    nameInput.setAttribute("aria-label", "Favorite name");
    nameInput.style.cssText = "flex:1;min-width:0;padding:7px;border:1px solid #ccc;border-radius:6px;font:14px sans-serif";
    const saveButton = document.createElement("button");
    saveButton.type = "submit";
    saveButton.textContent = "Save";
    saveButton.style.cssText = "border:0;border-radius:6px;background:#2563eb;color:#fff;padding:7px 10px;cursor:pointer";
    const cancelNameButton = document.createElement("button");
    cancelNameButton.type = "button";
    cancelNameButton.textContent = "Cancel";
    cancelNameButton.style.cssText = "border:0;border-radius:6px;background:#eee;padding:7px 10px;cursor:pointer";
    const closeNameForm = () => {
      nameForm.remove();
      favoriteButton.style.display = "block";
    };
    cancelNameButton.addEventListener("click", closeNameForm);
    nameForm.addEventListener("submit", (event) => {
      event.preventDefault();
      save(nameInput.value.trim() || "Dropped pin");
      closeNameForm();
    });
    nameForm.append(nameInput, saveButton, cancelNameButton);
    favoriteButton.style.display = "none";
    placeCard.appendChild(nameForm);
    nameInput.focus();
  });
  updateFavoriteButton();
  placeCard.appendChild(favoriteButton);
  {
    const navigateButton = document.createElement("button");
    navigateButton.type = "button";
    navigateButton.textContent = "Start navigation";
    navigateButton.style.cssText =
      "display:block;margin-top:8px;padding:10px 12px;border-radius:6px;background:#2563eb;color:#fff;text-align:center;text-decoration:none;font:bold 14px sans-serif";
    navigateButton.addEventListener("click", startNavigation);
    placeCard.appendChild(navigateButton);
  }
  placeCard.style.display = "block";
}

function selectDestination(destination, name, flyTo = false) {
  gpsRetryButton.style.display = "none";
  navActive = false;
  navCameraFollowing = false;
  drivingCameraStarted = false;
  hideDrivingCar();
  map.easeTo({ pitch: 0, bearing: 0, duration: 650 });
  navPanel.style.display = "none";
  stopVoice();
  routeShape = [];
  routeMeasures = [];
  routeManeuvers = [];
  map.getSource("route")?.setData({ type: "FeatureCollection", features: [] });
  searchSequence += 1;
  searchResults.replaceChildren();
  searchResults.style.display = "none";
  searchInput.value = name === "Dropped pin" ? "" : name;
  destMarker?.remove();
  destMarker = new maplibregl.Marker({ color: "#22c55e" }).setLngLat(destination).addTo(map);
  if (flyTo) map.flyTo({ center: destination, zoom: 15 });
  showPlaceCard(destination, name);
  routeTo(destination);
}
