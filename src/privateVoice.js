export const PRIVATE_VOICE_KEY = "private-voice-pack";

const DB_NAME = "ken-map-private-voice";
const STORE_NAME = "packs";
const PACK_ID = "current";
const REQUIRED_CUES = [
  "start", "left", "right", "slight_left", "slight_right", "uturn",
  "stay_left", "stay_right", "exit_left", "exit_right", "merge",
  "continue", "roundabout", "ferry", "arrive", "rerouting",
];

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function useStore(mode, action) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      const request = action(transaction.objectStore(STORE_NAME));
      let result;
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export function validateVoicePack(value) {
  if (value?.format !== "ken-map-voice-pack-v1" || typeof value.name !== "string"
      || !value.name.trim() || typeof value.cues !== "object" || !value.cues) {
    throw new Error("This is not a Ken Map voice pack.");
  }
  for (const cue of REQUIRED_CUES) {
    if (typeof value.cues[cue] !== "string"
        || !/^data:audio\/mpeg;base64,[A-Za-z0-9+/=]+$/.test(value.cues[cue])) {
      throw new Error(`Voice pack is missing the ${cue} cue.`);
    }
  }
  return {
    format: "ken-map-voice-pack-v1",
    name: value.name.trim().slice(0, 40),
    cues: Object.fromEntries(REQUIRED_CUES.map((cue) => [cue, value.cues[cue]])),
  };
}

export const loadPrivateVoicePack = () => useStore("readonly", (store) => store.get(PACK_ID));
export const savePrivateVoicePack = (pack) => useStore("readwrite", (store) => store.put(pack, PACK_ID));
export const removePrivateVoicePack = () => useStore("readwrite", (store) => store.delete(PACK_ID));
