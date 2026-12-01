export const PRIVATE_VOICE_KEY = "private-voice-pack";

const DB_NAME = "ken-map-private-voice";
const STORE_NAME = "packs";
const STREET_STORE = "streetClips";
const STREET_META_STORE = "streetMeta";
const PACK_ID = "current";
const REQUIRED_CUES = [
  "start", "left", "right", "slight_left", "slight_right", "uturn",
  "stay_left", "stay_right", "exit_left", "exit_right", "merge",
  "continue", "roundabout", "ferry", "arrive", "rerouting",
];

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = () => {
      for (const name of [STORE_NAME, STREET_STORE, STREET_META_STORE]) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function useStore(mode, action, storeName = STORE_NAME) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = action(transaction.objectStore(storeName));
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

export const normalizeStreetName = (name) => name.trim().toLocaleLowerCase("en-US")
  .replace(/[.’]/g, "'").replace(/\s+/g, " ");

export const loadStreetVoiceStatus = () => useStore("readonly", (store) => store.get("current"), STREET_META_STORE);

export const getStreetVoiceClip = (kind, key) => useStore("readonly", (store) =>
  store.get(`${kind}:${kind === "street" ? normalizeStreetName(key) : key}`), STREET_STORE);

function writeStreetBatch(batch) {
  return openDatabase().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(STREET_STORE, "readwrite");
    const store = transaction.objectStore(STREET_STORE);
    for (const item of batch) {
      store.put(item.audio, `${item.kind}:${item.kind === "street" ? normalizeStreetName(item.key) : item.key}`);
    }
    transaction.oncomplete = () => { database.close(); resolve(); };
    transaction.onerror = () => { database.close(); reject(transaction.error); };
    transaction.onabort = () => { database.close(); reject(transaction.error); };
  }));
}

export async function removeStreetVoice() {
  const database = await openDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction([STREET_STORE, STREET_META_STORE], "readwrite");
    transaction.objectStore(STREET_STORE).clear();
    transaction.objectStore(STREET_META_STORE).delete("current");
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  }).finally(() => database.close());
}

export async function importStreetVoice(file, onProgress = () => {}) {
  await removeStreetVoice();
  const reader = file.stream().getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let header = null;
  let imported = 0;
  let batch = [];
  let receivedBytes = 0;
  let jsonArray = false;
  let arrayClosed = false;
  async function consume(line) {
    let item = line.trim();
    if (!item) return;
    if (item === "[") {
      if (header || jsonArray) throw new Error("Invalid street voice file.");
      jsonArray = true;
      return;
    }
    if (item === "]") {
      if (!jsonArray || !header || arrayClosed) throw new Error("Invalid street voice file.");
      arrayClosed = true;
      return;
    }
    if (arrayClosed) throw new Error("Invalid street voice file.");
    if (jsonArray && item.endsWith(",")) item = item.slice(0, -1);
    const value = JSON.parse(item);
    if (!header) {
      if (value.format !== "ken-map-street-voice-v1" || !Number.isSafeInteger(value.count)
          || value.count < 1 || value.count > 30_000) throw new Error("Invalid street voice file.");
      header = value;
      return;
    }
    if (!["template", "street"].includes(value.kind) || typeof value.key !== "string"
        || !value.key.trim() || typeof value.audio !== "string"
        || !/^data:audio\/mpeg;base64,[A-Za-z0-9+/=]+$/.test(value.audio)) {
      throw new Error("Invalid street voice clip.");
    }
    batch.push(value);
    imported += 1;
    if (batch.length >= 40) {
      await writeStreetBatch(batch);
      batch = [];
      onProgress(imported, header.count, receivedBytes, file.size);
    }
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      receivedBytes += value.byteLength;
      pending += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = pending.indexOf("\n")) !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        await consume(line);
      }
    }
    pending += decoder.decode();
    await consume(pending);
    if (batch.length) await writeStreetBatch(batch);
    if (!header || imported !== header.count || (jsonArray && !arrayClosed)) {
      throw new Error("Street voice file is incomplete.");
    }
    if (header.cues) {
      await savePrivateVoicePack(validateVoicePack({
        format: "ken-map-voice-pack-v1",
        name: header.name || "Private narrator NYC",
        cues: header.cues,
      }));
    }
    await useStore("readwrite", (store) => store.put({
      name: String(header.name || "NYC street voice").slice(0, 60),
      count: imported,
      streetCount: header.streetCount,
      bytes: file.size,
    }, "current"), STREET_META_STORE);
    onProgress(imported, header.count, file.size, file.size);
    return header;
  } catch (error) {
    await removeStreetVoice();
    throw error;
  } finally {
    reader.releaseLock();
  }
}
