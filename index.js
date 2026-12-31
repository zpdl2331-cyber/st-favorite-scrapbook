import { extension_settings, getContext } from "../../../extensions.js";
import { POPUP_TYPE, callGenericPopup } from "../../../popup.js";
import {
  saveSettingsDebounced,
  characters,
  this_chid,
  getRequestHeaders,
  getThumbnailUrl,
  chat,
  eventSource,
  event_types,
} from "../../../../script.js";

const MODULE_NAME = "favorite_scrapbook";
const STORAGE_KEY = "fsb_data_v1";

const DEFAULT_SETTINGS = {
  showInWandMenu: true,
  showMesButton: true,
  showFloatSelectionBtn: true,
  showMemoryWidget: true,
  sfxEnabled: true,
  typingSfxMode: "note", // note | all | off
  autoDiaryOnDateChange: false,
  autoRandomLetter: false,
  profileId: "",
  povProfileId: "",
  savedTags: null,
  turnDisplayMode: "total", // total | chat | off
};

const PRESET_TAGS = ["#심쿵", "#명대사", "#명서술", "#감정선", "#긴장감", "#웃참"];
const ACCENT_PRESETS = [
  { name: "기본", color: "" },
  { name: "로즈", color: "#e87aa4" },
  { name: "딥블루", color: "#4e7fc9" },
  { name: "라벤더", color: "#9b7bd4" },
  { name: "세이지", color: "#589e7a" },
  { name: "모카", color: "#a47a5b" },
  { name: "버건디", color: "#b84b5c" },
  { name: "앰버", color: "#d6923d" },
];

function hexToRgba(hex, alpha = 0.22) {
  const m = String(hex || "").trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return `rgba(255, 130, 175, ${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function applyAccentVars(el, accentColor) {
  if (!el) return;
  const col = String(accentColor || "").trim();
  if (col) {
    el.style.setProperty("--fsb-accent", col);
    el.style.setProperty("--fsb-accent-soft", hexToRgba(col, 0.22));
  } else {
    el.style.removeProperty("--fsb-accent");
    el.style.removeProperty("--fsb-accent-soft");
  }
}

let widgetHiddenSession = false;
let currentQuoteIndex = 0;
let chatObserver = null;
let audioCtx = null;
let liveChatId = "";
const SFX_BASE_URL = new URL("./sounds/", import.meta.url).href;
const SFX_MAP = {
  blip: "blip.mp3",
  type: "type.mp3",
  open: "open.mp3",
  flip: "flip.mp3",
  next: "flip.mp3",
  save: "save.mp3",
  fanfare: "save.mp3",
};
const sfxSampleCache = new Map(); // filename -> { buffer, startSec, durSec, gainVal }
const sfxLoadingMap = new Map();
let sfxPreloadedAll = false;
let sfxLimiterNode = null;

function getSfxDestination() {
  if (!audioCtx) return null;
  if (!sfxLimiterNode || sfxLimiterNode.context !== audioCtx) {
    sfxLimiterNode = audioCtx.createDynamicsCompressor();
    sfxLimiterNode.threshold.setValueAtTime(-14, audioCtx.currentTime);
    sfxLimiterNode.knee.setValueAtTime(12, audioCtx.currentTime);
    sfxLimiterNode.ratio.setValueAtTime(8, audioCtx.currentTime);
    sfxLimiterNode.attack.setValueAtTime(0.003, audioCtx.currentTime);
    sfxLimiterNode.release.setValueAtTime(0.12, audioCtx.currentTime);
    sfxLimiterNode.connect(audioCtx.destination);
  }
  return sfxLimiterNode;
}

function getSettings() {
  if (!extension_settings[MODULE_NAME]) {
    extension_settings[MODULE_NAME] = { ...DEFAULT_SETTINGS };
  }
  const s = extension_settings[MODULE_NAME];
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (s[k] === undefined) s[k] = v;
  }
  return s;
}

function analyzeAudioSample(buffer, fileName) {
  const data = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  let firstIdx = -1;
  let lastIdx = data.length - 1;
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > peak) peak = a;
    if (firstIdx < 0 && a > 0.01) firstIdx = i;
    if (a > 0.006) lastIdx = i;
  }
  if (firstIdx < 0) firstIdx = 0;
  const startSec = Math.max(0, firstIdx / sr - 0.005);
  const endSec = Math.min(buffer.duration, lastIdx / sr + 0.04);
  const durSec = Math.max(0.05, endSec - startSec);

  // 활성 구간 RMS 계산 후 작은 소리도 또렷하게 평준화 (리미터로 피크 보호)
  let sumSq = 0;
  const count = Math.max(1, lastIdx - firstIdx);
  for (let i = firstIdx; i <= lastIdx; i++) {
    sumSq += data[i] * data[i];
  }
  const rms = Math.sqrt(sumSq / count) || 0.04;
  // 깜짝 놀라지 않도록 은은하고 포근한 ASMR 볼륨으로 평준화
  const targetRms = fileName === "type.mp3" ? 0.075 : 0.105;
  const maxSafeGain = peak > 0 ? 0.9 / peak : 1.4;
  const gainVal = Math.min(1.6, Math.min(maxSafeGain, Math.max(0.18, targetRms / rms)));

  return { buffer, startSec, durSec, gainVal };
}

async function loadSfxSample(fileName) {
  if (sfxSampleCache.has(fileName)) return sfxSampleCache.get(fileName);
  if (sfxLoadingMap.has(fileName)) return sfxLoadingMap.get(fileName);

  const p = (async () => {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!audioCtx) audioCtx = new AC();
      const res = await fetch(`${SFX_BASE_URL}${fileName}`);
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      const decoded = await audioCtx.decodeAudioData(arr);
      const analyzed = analyzeAudioSample(decoded, fileName);
      sfxSampleCache.set(fileName, analyzed);
      return analyzed;
    } catch {
      return null;
    } finally {
      sfxLoadingMap.delete(fileName);
    }
  })();
  sfxLoadingMap.set(fileName, p);
  return p;
}

function playDecodedSample(sample, fileName) {
  if (!sample || !audioCtx) return;
  const src = audioCtx.createBufferSource();
  src.buffer = sample.buffer;
  if (fileName === "type.mp3") {
    src.playbackRate.value = 0.96 + Math.random() * 0.08;
  }
  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(sample.gainVal, audioCtx.currentTime);
  src.connect(gain);
  gain.connect(getSfxDestination() || audioCtx.destination);
  src.start(0, sample.startSec, sample.durSec);
}

function playSfx(type = "blip") {
  try {
    const s = getSettings();
    if (!s.sfxEnabled) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === "suspended") audioCtx.resume();

    if (!sfxPreloadedAll) {
      sfxPreloadedAll = true;
      Object.values(SFX_MAP).forEach((fn) => loadSfxSample(fn));
    }

    const fileName = SFX_MAP[type] || SFX_MAP.blip;
    const cached = sfxSampleCache.get(fileName);
    if (cached) {
      playDecodedSample(cached, fileName);
    } else {
      loadSfxSample(fileName).then((sample) => {
        if (sample) playDecodedSample(sample, fileName);
      });
    }
  } catch {}
}

const MIGRATED_FLAG_KEY = "fsb_data_v1_migrated";
let storeInitialized = false;

function mergeCharEntries(srv, loc) {
  if (!srv) return loc;
  if (!loc) return srv;
  const mergeById = (a = [], b = []) => {
    const map = new Map();
    [...a, ...b].forEach((item) => {
      if (item?.id && !map.has(item.id)) map.set(item.id, item);
    });
    return Array.from(map.values()).sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0));
  };
  return {
    ...loc,
    ...srv,
    nickname: srv.nickname || loc.nickname || "",
    placeholder: srv.placeholder || loc.placeholder || "",
    lastWhisper: srv.lastWhisper || loc.lastWhisper || "",
    selectedPhotoId: srv.selectedPhotoId || loc.selectedPhotoId || "",
    relationSummary: srv.relationSummary || loc.relationSummary || "",
    totalTurnsSeen: Math.max(Number(srv.totalTurnsSeen) || 0, Number(loc.totalTurnsSeen) || 0),
    scraps: mergeById(srv.scraps, loc.scraps),
    diaries: mergeById(srv.diaries, loc.diaries),
    photos: mergeById(srv.photos, loc.photos),
    turnsideItems: mergeById(srv.turnsideItems, loc.turnsideItems),
    talkHistory: (srv.talkHistory?.length ? srv.talkHistory : loc.talkHistory) || [],
    chatAliases: { ...(loc.chatAliases || {}), ...(srv.chatAliases || {}) },
  };
}

function loadStore() {
  try {
    const s = getSettings();
    if (!s.charData || typeof s.charData !== "object") {
      s.charData = { chars: {} };
    }
    if (!s.charData.chars || typeof s.charData.chars !== "object") {
      s.charData.chars = {};
    }

    // 기존 localStorage에 남아있던 기록을 서버(extension_settings)와 1회 자동 병합
    if (!storeInitialized) {
      storeInitialized = true;
      const alreadyMigrated = localStorage.getItem(MIGRATED_FLAG_KEY) === "1";
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw && !alreadyMigrated) {
        try {
          const localParsed = JSON.parse(raw);
          if (localParsed?.chars && typeof localParsed.chars === "object") {
            let mergedAny = false;
            for (const [k, locEntry] of Object.entries(localParsed.chars)) {
              if (!locEntry) continue;
              s.charData.chars[k] = mergeCharEntries(s.charData.chars[k], locEntry);
              mergedAny = true;
            }
            if (mergedAny) saveSettingsDebounced();
          }
          localStorage.setItem(MIGRATED_FLAG_KEY, "1");
        } catch {}
      }
    }
    return s.charData;
  } catch {
    return { chars: {} };
  }
}

function saveStore(store) {
  try {
    const s = getSettings();
    s.charData = store && typeof store === "object" ? store : { chars: {} };
    saveSettingsDebounced();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(s.charData));
      localStorage.setItem(MIGRATED_FLAG_KEY, "1");
    } catch {}
  } catch (e) {
    console.warn("[정실노트] 저장 실패:", e);
  }
}

function getLiveCharacters() {
  const ctxChars = getContext?.()?.characters;
  if (Array.isArray(ctxChars) && ctxChars.length > 0) return ctxChars;
  return Array.isArray(characters) ? characters : [];
}

function getLiveChat() {
  const ctxChat = getContext?.()?.chat;
  if (Array.isArray(ctxChat)) return ctxChat;
  return Array.isArray(chat) ? chat : [];
}

function getLiveChid() {
  const ctxId = getContext?.()?.characterId;
  if (ctxId !== undefined && ctxId !== null && ctxId !== "") {
    const n = Number(ctxId);
    if (!Number.isNaN(n) && n >= 0) return n;
  }
  if (this_chid !== undefined && this_chid !== null && this_chid !== "") {
    const n = Number(this_chid);
    if (!Number.isNaN(n) && n >= 0) return n;
  }
  return null;
}

function getCurrentCharKey() {
  if (getContext?.()?.groupId) return null;
  const chid = getLiveChid();
  if (chid === null) return null;
  const chars = getLiveCharacters();
  const ch = chars[chid];
  if (!ch) return null;
  return ch.avatar || String(chid);
}

function getCurrentChatId() {
  const chid = getLiveChid();
  const chars = getLiveCharacters();
  const raw = getContext?.()?.chatId || liveChatId || (chid !== null ? chars?.[chid]?.chat : "") || "";
  return String(raw).replace(/\.jsonl$/i, "").trim();
}

function normalizeTag(raw) {
  const cleaned = String(raw || "").trim().replace(/^#+/, "").trim();
  return cleaned ? `#${cleaned}` : "";
}

function getSavedTags() {
  const s = getSettings();
  if (!Array.isArray(s.savedTags)) {
    s.savedTags = [...PRESET_TAGS];
    saveSettingsDebounced();
  }
  return s.savedTags;
}

function addSavedTags(tags) {
  const list = getSavedTags();
  let changed = false;
  (Array.isArray(tags) ? tags : [tags]).forEach((raw) => {
    const tag = normalizeTag(raw);
    if (tag && !list.includes(tag)) {
      list.push(tag);
      changed = true;
    }
  });
  if (changed) saveSettingsDebounced();
  return list;
}

function renameSavedTag(oldTag, newRaw, updateCards = true) {
  const oldNorm = normalizeTag(oldTag);
  const newNorm = normalizeTag(newRaw);
  if (!oldNorm || !newNorm || oldNorm === newNorm) return { ok: false, newTag: oldNorm };
  const list = getSavedTags();
  const idx = list.indexOf(oldNorm);
  if (idx !== -1) {
    if (list.includes(newNorm)) {
      list.splice(idx, 1);
    } else {
      list[idx] = newNorm;
    }
    saveSettingsDebounced();
  }
  if (updateCards) {
    const st = loadStore();
    let changed = false;
    Object.values(st.chars || {}).forEach((en) => {
      (en?.scraps || []).forEach((sc) => {
        if (!Array.isArray(sc.tags) || !sc.tags.includes(oldNorm)) return;
        const next = [];
        sc.tags.forEach((t) => {
          const mapped = t === oldNorm ? newNorm : t;
          if (mapped && !next.includes(mapped)) next.push(mapped);
        });
        sc.tags = next;
        changed = true;
      });
    });
    if (changed) saveStore(st);
  }
  return { ok: true, newTag: newNorm };
}

function deleteSavedTag(targetTag, removeFromCards = false) {
  const norm = normalizeTag(targetTag);
  if (!norm) return false;
  const s = getSettings();
  const list = getSavedTags();
  const next = list.filter((t) => t !== norm);
  const listChanged = next.length !== list.length;
  if (listChanged) {
    s.savedTags = next;
    saveSettingsDebounced();
  }
  if (removeFromCards) {
    const st = loadStore();
    let cardChanged = false;
    Object.values(st.chars || {}).forEach((en) => {
      (en?.scraps || []).forEach((sc) => {
        if (!Array.isArray(sc.tags) || !sc.tags.includes(norm)) return;
        sc.tags = sc.tags.filter((t) => t !== norm);
        cardChanged = true;
      });
    });
    if (cardChanged) saveStore(st);
  }
  return listChanged;
}

function restoreDefaultTags() {
  return addSavedTags(PRESET_TAGS);
}

async function openTagManagerPopup(onUpdated) {
  const box = document.createElement("div");
  box.className = "fsb_tag_mgr_wrap";
  box.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <b>🏷️ 태그 목록 관리</b>
      <span class="fsb_hint">직접 입력한 태그도 자동 저장돼요</span>
    </div>
    <div class="fsb_tag_mgr_add">
      <input id="fsb_tm_add_input" class="text_pole" type="text" placeholder="새 태그 입력 (예: #고백 #질투)" />
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_tm_add_btn">+ 추가</button>
    </div>
    <label class="fsb_tag_mgr_opt">
      <input id="fsb_tm_sync_del" type="checkbox" />
      <span>태그 삭제 시 이미 저장된 카드에서도 함께 빼기</span>
    </label>
    <div class="fsb_tag_mgr_list" id="fsb_tm_list"></div>
    <div style="display:flex;justify-content:flex-end;">
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_tm_restore">↺ 기본 태그 복원</button>
    </div>
  `;

  const listEl = box.querySelector("#fsb_tm_list");
  const addInput = box.querySelector("#fsb_tm_add_input");
  const syncDelChk = box.querySelector("#fsb_tm_sync_del");

  const renderList = () => {
    const tags = getSavedTags();
    if (tags.length === 0) {
      listEl.innerHTML = `<div class="fsb_hint" style="padding:12px;text-align:center;">저장된 태그가 없어요. 위에서 추가하거나 기본 태그를 복원해 보세요!</div>`;
      return;
    }
    listEl.innerHTML = tags
      .map(
        (t) => `
      <div class="fsb_tag_mgr_row" data-tag="${escapeHtml(t)}">
        <span class="fsb_tag_mgr_name">${escapeHtml(t)}</span>
        <div class="fsb_tag_mgr_btns">
          <button type="button" class="menu_button fsb_mini_btn fsb_tm_edit" title="이름 수정">✏️</button>
          <button type="button" class="menu_button fsb_mini_btn fsb_tm_del" title="목록에서 삭제">🗑️</button>
        </div>
      </div>`
      )
      .join("");

    listEl.querySelectorAll(".fsb_tm_edit").forEach((btn) => {
      btn.onclick = async () => {
        playSfx("blip");
        const row = btn.closest(".fsb_tag_mgr_row");
        const oldTag = row?.getAttribute("data-tag");
        if (!oldTag) return;
        const newVal = await callGenericPopup(`'${oldTag}' 태그의 새 이름을 입력해 주세요. (저장된 카드에도 함께 바뀌어요)`, POPUP_TYPE.INPUT, oldTag);
        if (newVal === null || newVal === undefined) return;
        const res = renameSavedTag(oldTag, newVal, true);
        if (res.ok) {
          playSfx("save");
          renderList();
          onUpdated?.({ type: "rename", oldTag, newTag: res.newTag });
        }
      };
    });

    listEl.querySelectorAll(".fsb_tm_del").forEach((btn) => {
      btn.onclick = () => {
        playSfx("blip");
        const row = btn.closest(".fsb_tag_mgr_row");
        const targetTag = row?.getAttribute("data-tag");
        if (!targetTag) return;
        deleteSavedTag(targetTag, Boolean(syncDelChk?.checked));
        renderList();
        onUpdated?.({ type: "delete", tag: targetTag });
      };
    });
  };

  const doAdd = () => {
    const raw = addInput.value.trim();
    if (!raw) return;
    const parts = raw.split(/[,\s]+/).map(normalizeTag).filter(Boolean);
    if (!parts.length) return;
    playSfx("save");
    addSavedTags(parts);
    addInput.value = "";
    renderList();
    onUpdated?.({ type: "add", tags: parts });
  };

  box.querySelector("#fsb_tm_add_btn").onclick = doAdd;
  addInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      doAdd();
    }
  });
  box.querySelector("#fsb_tm_restore").onclick = () => {
    playSfx("save");
    restoreDefaultTags();
    renderList();
    onUpdated?.({ type: "restore" });
  };

  renderList();
  await callGenericPopup(box, POPUP_TYPE.TEXT, "", {
    okButton: "닫기",
    allowOutsideClick: true,
  });
}

function getItemChatId(item) {
  return String(item?.chatId || item?.chatFile || "").replace(/\.jsonl$/i, "").trim();
}

function formatDefaultChatLabel(chatId) {
  const s = String(chatId || "").trim();
  if (!s) return "기본 채팅";
  const branchMatch = s.match(/Branch\s*#(\d+)/i);
  const tsMatch = s.match(/(\d{4})-(\d{2})-(\d{2})[@\s]+(\d{1,2})h\s*(\d{1,2})m(?:\s*(\d{1,2})s)?/i);
  if (branchMatch) {
    const timeStr = tsMatch
      ? ` · ${tsMatch[2]}/${tsMatch[3]} ${tsMatch[4].padStart(2, "0")}:${tsMatch[5].padStart(2, "0")}`
      : "";
    return `분기 #${branchMatch[1]}${timeStr}`;
  }
  if (tsMatch) {
    const secStr = tsMatch[6] ? `:${tsMatch[6].padStart(2, "0")}` : "";
    return `${tsMatch[2]}/${tsMatch[3]} ${tsMatch[4].padStart(2, "0")}:${tsMatch[5].padStart(2, "0")}${secStr} 채팅`;
  }
  return s.length > 24 ? `${s.slice(0, 22)}…` : s;
}

function getChatDisplayLabel(entry, chatId) {
  const alias = entry?.chatAliases?.[chatId];
  return alias && String(alias).trim() ? String(alias).trim() : formatDefaultChatLabel(chatId);
}

function getCharEntry(store, charKey) {
  if (!charKey) return null;
  if (!store.chars[charKey]) {
    const ch = characters.find((c) => (c.avatar || "") === charKey);
    store.chars[charKey] = {
      name: ch?.name || charKey.replace(/\.[^.]+$/, ""),
      avatar: ch?.avatar || charKey,
      nickname: "",
      placeholder: "",
      placeholderRotate: true,
      badgeMode: "both", // emoji | photo | both
      selectedPhotoId: "",
      totalTurnsSeen: 0,
      lastChatFile: "",
      lastChatLen: 0,
      scraps: [],
      diaries: [],
      photos: [],
      turnsideItems: [],
      relationSummary: "",
      currentMood: "normal",
      lastWhisper: "",
      talkHistory: [],
      chatAliases: {},
    };
  }
  const entry = store.chars[charKey];
  if (!Array.isArray(entry.scraps)) entry.scraps = [];
  if (!Array.isArray(entry.diaries)) entry.diaries = [];
  if (!Array.isArray(entry.photos)) entry.photos = [];
  if (!Array.isArray(entry.turnsideItems)) entry.turnsideItems = [];
  if (!Array.isArray(entry.talkHistory)) entry.talkHistory = [];
  if (!entry.chatAliases || typeof entry.chatAliases !== "object") entry.chatAliases = {};
  if (!entry.badgeMode) entry.badgeMode = "both";
  if (entry.placeholder === undefined) entry.placeholder = "";
  if (entry.placeholderRotate === undefined) entry.placeholderRotate = true;
  if (entry.selectedPhotoId === undefined) entry.selectedPhotoId = "";
  if (!entry.currentMood) entry.currentMood = "normal";
  if (typeof entry.totalTurnsSeen !== "number") entry.totalTurnsSeen = 0;
  return entry;
}

function getDisplayName(entry) {
  return (entry?.nickname || "").trim() || entry?.name || "캐릭터";
}

function formatTurnStatText(entry, isCurrentChar = true) {
  const mode = getSettings().turnDisplayMode || "total";
  if (mode === "off") return "";
  if (mode === "chat") {
    return isCurrentChar ? `현재 방 ${getLiveChat().length}턴` : "";
  }
  return `누적 ${entry?.totalTurnsSeen || 0}턴`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function wrapQuoteClean(str) {
  const s = String(str || "")
    .replace(/^[\s"'“”‘’「『]+|[\s"'“”‘’」』]+$/g, "")
    .trim();
  return s ? `“${s}”` : "";
}

function formatDateKo(ts) {
  const d = new Date(ts || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}.${m}.${day}`;
}

/* ==================== 초경량 IndexedDB 갤러리 ==================== */

const PHOTO_DB_NAME = "favorite_note_photos_v1";
const PHOTO_STORE_NAME = "photos";
const MAX_PHOTOS_PER_CHAR = 8;
const activePhotoCache = new Map();

function loadImgFromSrc(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function openPhotoDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB 미지원 브라우저"));
      return;
    }
    const req = indexedDB.open(PHOTO_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PHOTO_STORE_NAME)) {
        const store = db.createObjectStore(PHOTO_STORE_NAME, { keyPath: "id" });
        store.createIndex("charKey", "charKey", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB 열기 실패"));
  });
}

async function uploadPhotoToServer(dataUrl) {
  const m = String(dataUrl || "").match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!m) return "";
  const format = m[1] === "jpg" ? "jpeg" : m[1];
  const base64Only = m[2];
  try {
    const res = await fetch("/api/images/upload", {
      method: "POST",
      headers: getRequestHeaders(),
      body: JSON.stringify({
        image: base64Only,
        format,
        ch_name: "favorite_note",
      }),
    });
    if (!res.ok) return "";
    const json = await res.json().catch(() => null);
    let path = json?.path || "";
    if (!path) return "";
    if (!path.startsWith("/") && !path.startsWith("http")) path = `/${path}`;
    return path;
  } catch {
    return "";
  }
}

async function getIndexedDbPhotos(charKey) {
  if (!charKey) return [];
  try {
    const db = await openPhotoDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(PHOTO_STORE_NAME, "readonly");
      const idx = tx.objectStore(PHOTO_STORE_NAME).index("charKey");
      const req = idx.getAll(charKey);
      req.onsuccess = () => {
        const list = (req.result || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        resolve(list);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

async function getGalleryPhotos(charKey) {
  if (!charKey) return [];
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const serverPhotos = (entry?.photos || [])
    .filter((p) => p?.id && p?.url)
    .map((p) => ({ id: p.id, charKey, dataUrl: p.url, isServer: true, createdAt: p.createdAt || 0 }));
  const localPhotos = await getIndexedDbPhotos(charKey);
  const serverIds = new Set(serverPhotos.map((p) => p.id));
  const merged = [...serverPhotos, ...localPhotos.filter((p) => !serverIds.has(p.id))];
  return merged.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

async function addGalleryPhoto(charKey, dataUrl) {
  const existing = await getGalleryPhotos(charKey);
  if (existing.length >= MAX_PHOTOS_PER_CHAR) {
    throw new Error(`캐릭터당 사진은 최대 ${MAX_PHOTOS_PER_CHAR}장까지 저장할 수 있어요.`);
  }
  const id = `ph_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = Date.now();

  // 1순위: SillyTavern 서버 파일 업로드 (PC ↔ 폰 100% 자동 동기화)
  const serverUrl = await uploadPhotoToServer(dataUrl);
  if (serverUrl) {
    const st = loadStore();
    const en = getCharEntry(st, charKey);
    en.photos.unshift({ id, url: serverUrl, createdAt });
    saveStore(st);
    return { id, charKey, dataUrl: serverUrl, isServer: true, createdAt };
  }

  // 2순위 폴백: IndexedDB
  const db = await openPhotoDB();
  const item = { id, charKey, dataUrl, createdAt };
  await new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE_NAME, "readwrite");
    tx.objectStore(PHOTO_STORE_NAME).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("사진 저장 실패"));
  });
  toastr?.info?.("서버 사진 저장이 지원되지 않아 이 기기에만 저장했어요. (다른 기기로 옮길 땐 설정의 📤 백업 / 📥 복원 이용)", "기기 저장 안내");
  return item;
}

async function deleteGalleryPhoto(photoId, charKey = "") {
  if (charKey) {
    const st = loadStore();
    const en = getCharEntry(st, charKey);
    if (en?.photos?.length) {
      const next = en.photos.filter((p) => p.id !== photoId);
      if (next.length !== en.photos.length) {
        en.photos = next;
        saveStore(st);
      }
    }
  } else {
    const st = loadStore();
    let changed = false;
    Object.values(st.chars || {}).forEach((en) => {
      if (en?.photos?.length) {
        const next = en.photos.filter((p) => p.id !== photoId);
        if (next.length !== en.photos.length) {
          en.photos = next;
          changed = true;
        }
      }
    });
    if (changed) saveStore(st);
  }
  try {
    const db = await openPhotoDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE_NAME, "readwrite");
      tx.objectStore(PHOTO_STORE_NAME).delete(photoId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("사진 삭제 실패"));
    });
  } catch {}
}

let photoMigrating = false;
async function migrateLocalPhotosToServer() {
  if (photoMigrating) return;
  photoMigrating = true;
  try {
    const allLocal = await getAllGalleryPhotos().catch(() => []);
    if (!allLocal.length) return;
    let moved = 0;
    for (const lp of allLocal) {
      if (!lp?.charKey || !lp?.dataUrl) continue;
      const url = await uploadPhotoToServer(lp.dataUrl);
      if (!url) continue;
      const st = loadStore();
      const en = getCharEntry(st, lp.charKey);
      if (en && !en.photos.some((p) => p.id === lp.id) && en.photos.length < MAX_PHOTOS_PER_CHAR) {
        en.photos.unshift({ id: lp.id, url, createdAt: lp.createdAt || Date.now() });
        saveStore(st);
      }
      try {
        const db = await openPhotoDB();
        await new Promise((resolve) => {
          const tx = db.transaction(PHOTO_STORE_NAME, "readwrite");
          tx.objectStore(PHOTO_STORE_NAME).delete(lp.id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      } catch {}
      moved += 1;
    }
    if (moved > 0) {
      activePhotoCache.clear();
      renderMemoryWidget();
    }
  } catch {} finally {
    photoMigrating = false;
  }
}

async function clearCharacterPhotos(charKey) {
  if (!charKey) return;
  const photos = await getGalleryPhotos(charKey);
  if (!photos.length) return;
  const db = await openPhotoDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE_NAME, "readwrite");
    const store = tx.objectStore(PHOTO_STORE_NAME);
    photos.forEach((p) => store.delete(p.id));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("사진 정리 실패"));
  });
}

async function clearAllGalleryPhotos() {
  const db = await openPhotoDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE_NAME, "readwrite");
    tx.objectStore(PHOTO_STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("전체 사진 정리 실패"));
  });
}

async function getAllGalleryPhotos() {
  const db = await openPhotoDB();
  return new Promise((resolve) => {
    const tx = db.transaction(PHOTO_STORE_NAME, "readonly");
    const req = tx.objectStore(PHOTO_STORE_NAME).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([]);
  });
}

async function restoreGalleryPhotos(items) {
  if (!Array.isArray(items) || !items.length) return;
  const db = await openPhotoDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE_NAME, "readwrite");
    const store = tx.objectStore(PHOTO_STORE_NAME);
    items.forEach((it) => {
      if (it?.id && it?.charKey && it?.dataUrl) store.put(it);
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("사진 복원 실패"));
  });
}

async function preloadActivePhoto(charKey, entry) {
  if (!charKey || !entry?.selectedPhotoId) {
    activePhotoCache.delete(charKey);
    return;
  }
  const cached = activePhotoCache.get(charKey);
  if (cached && cached.photoId === entry.selectedPhotoId) return;
  const photos = await getGalleryPhotos(charKey);
  const found = photos.find((p) => p.id === entry.selectedPhotoId);
  if (found?.dataUrl) {
    activePhotoCache.set(charKey, { photoId: found.id, dataUrl: found.dataUrl });
    renderMemoryWidget();
  }
}

function getMoodEmoji(mood) {
  if (mood === "blush") return "😳";
  if (mood === "angry") return "💢";
  if (mood === "sad") return "💧";
  if (mood === "happy") return "✨";
  return "💌";
}

async function cropImageFileWithModal(file) {
  const url = URL.createObjectURL(file);
  const img = await loadImgFromSrc(url);
  if (!img) {
    URL.revokeObjectURL(url);
    throw new Error("이미지를 불러오지 못했습니다.");
  }

  const ratios = [
    { key: "3:4", label: "3:4 세로", w: 3, h: 4 },
    { key: "1:1", label: "1:1 정사각", w: 1, h: 1 },
    { key: "4:3", label: "4:3 가로", w: 4, h: 3 },
    { key: "orig", label: "원본 비율", w: img.width, h: img.height },
  ];
  let activeRatio = ratios[0];
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let stageW = 240;
  let stageH = 320;
  let baseScale = 1;

  const box = document.createElement("div");
  box.className = "fsb_crop_box";
  box.innerHTML = `
    <div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <b>✂️ 최애 사진 구도 맞추기</b>
      <span class="fsb_hint">드래그·확대로 얼굴 위치 조절</span>
    </div>
    <div class="fsb_crop_ratios" id="fsb_crop_ratios">
      ${ratios
        .map((r) => `<button type="button" class="fsb_chip ${r.key === activeRatio.key ? "active" : ""}" data-ratio="${r.key}">${r.label}</button>`)
        .join("")}
    </div>
    <div class="fsb_crop_stage" id="fsb_crop_stage">
      <img id="fsb_crop_img" src="${url}" alt="" />
      <div class="fsb_crop_grid"></div>
    </div>
    <div class="fsb_crop_controls">
      <label style="display:flex;align-items:center;gap:8px;font-size:0.86em;">
        <span>🔍 확대</span>
        <input id="fsb_crop_zoom" type="range" min="1" max="3.2" step="0.05" value="1" style="flex:1;" />
        <span id="fsb_crop_zoom_val">1.0x</span>
      </label>
    </div>
  `;

  const stage = box.querySelector("#fsb_crop_stage");
  const imgEl = box.querySelector("#fsb_crop_img");
  const zoomInput = box.querySelector("#fsb_crop_zoom");
  const zoomVal = box.querySelector("#fsb_crop_zoom_val");

  const clampPan = () => {
    const drawW = img.width * baseScale * zoom;
    const drawH = img.height * baseScale * zoom;
    const maxX = Math.max(0, (drawW - stageW) / 2);
    const maxY = Math.max(0, (drawH - stageH) / 2);
    panX = Math.max(-maxX, Math.min(maxX, panX));
    panY = Math.max(-maxY, Math.min(maxY, panY));
  };

  const applyLayout = (resetPan = false) => {
    const maxBoxW = Math.min(280, Math.max(200, window.innerWidth - 96));
    const maxBoxH = Math.min(310, Math.max(190, Math.floor(window.innerHeight * 0.42)));
    const ar = activeRatio.w / activeRatio.h;
    stageW = maxBoxW;
    stageH = Math.round(stageW / ar);
    if (stageH > maxBoxH) {
      stageH = maxBoxH;
      stageW = Math.round(stageH * ar);
    }
    stage.style.width = `${stageW}px`;
    stage.style.height = `${stageH}px`;
    baseScale = Math.max(stageW / img.width, stageH / img.height);
    if (resetPan) {
      panX = 0;
      panY = 0;
    }
    clampPan();
    const s = baseScale * zoom;
    imgEl.style.width = `${img.width}px`;
    imgEl.style.height = `${img.height}px`;
    imgEl.style.transform = `translate(-50%, -50%) translate(${panX}px, ${panY}px) scale(${s})`;
  };

  box.querySelectorAll("[data-ratio]").forEach((btn) => {
    btn.onclick = () => {
      playSfx("blip");
      const k = btn.getAttribute("data-ratio");
      activeRatio = ratios.find((r) => r.key === k) || ratios[0];
      box.querySelectorAll("[data-ratio]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-ratio") === k));
      applyLayout(true);
    };
  });

  zoomInput.oninput = () => {
    zoom = Number(zoomInput.value) || 1;
    zoomVal.textContent = `${zoom.toFixed(1)}x`;
    applyLayout(false);
  };

  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  stage.onpointerdown = (e) => {
    e.preventDefault();
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    stage.setPointerCapture?.(e.pointerId);
  };
  stage.onpointermove = (e) => {
    if (!dragging) return;
    panX += e.clientX - lastX;
    panY += e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    clampPan();
    const s = baseScale * zoom;
    imgEl.style.transform = `translate(-50%, -50%) translate(${panX}px, ${panY}px) scale(${s})`;
  };
  stage.onpointerup = () => {
    dragging = false;
  };
  stage.onpointercancel = () => {
    dragging = false;
  };

  applyLayout(true);
  const ok = await callGenericPopup(box, POPUP_TYPE.CONFIRM, "", {
    okButton: "✂️ 이 구도로 저장",
    cancelButton: "취소",
  });

  if (!ok) {
    URL.revokeObjectURL(url);
    return null;
  }

  // 크롭된 영역을 480px 기준으로 고화질 JPEG 출력
  const totalScale = baseScale * zoom;
  const cropW = stageW / totalScale;
  const cropH = stageH / totalScale;
  const sx = Math.max(0, img.width / 2 - cropW / 2 - panX / totalScale);
  const sy = Math.max(0, img.height / 2 - cropH / 2 - panY / totalScale);
  const sw = Math.min(img.width - sx, cropW);
  const sh = Math.min(img.height - sy, cropH);

  const maxSide = 480;
  const finalScale = maxSide / Math.max(stageW, stageH);
  const outW = Math.max(1, Math.round(stageW * finalScale));
  const outH = Math.max(1, Math.round(stageH * finalScale));

  const c = document.createElement("canvas");
  c.width = outW;
  c.height = outH;
  const ctx = c.getContext("2d");
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
  URL.revokeObjectURL(url);
  return c.toDataURL("image/jpeg", 0.88);
}

function pickImageFilesSafe({ multiple = false } = {}) {
  return new Promise((resolve) => {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "image/*";
    if (multiple) inp.multiple = true;
    inp.style.display = "none";
    const cleanup = () => {
      try { inp.remove(); } catch {}
    };
    inp.addEventListener("click", (e) => e.stopPropagation());
    inp.addEventListener("cancel", (e) => {
      e.stopPropagation();
      cleanup();
      resolve([]);
    });
    inp.addEventListener("change", (e) => {
      e.stopPropagation();
      const files = Array.from(inp.files || []);
      cleanup();
      resolve(files);
    });
    document.body.appendChild(inp);
    inp.click();
  });
}

function getCharacterVisualUrl(entry, charKey = "") {
  if (!entry) return "";
  const key = charKey || entry.avatar || "";
  if (entry.selectedPhotoId) {
    const srvFound = (entry.photos || []).find((p) => p.id === entry.selectedPhotoId && p.url);
    if (srvFound) return srvFound.url;
    const cached = activePhotoCache.get(key);
    if (cached && cached.photoId === entry.selectedPhotoId && cached.dataUrl) {
      return cached.dataUrl;
    }
  }
  if (entry.customAvatarUrl) {
    return entry.customAvatarUrl;
  }
  return entry.avatar ? getThumbnailUrl("avatar", entry.avatar) : "";
}

/* ==================== AI 통신 ==================== */

function getConnectionProfiles() {
  try {
    const cm = extension_settings?.connectionManager;
    if (cm?.profiles && Array.isArray(cm.profiles)) return cm.profiles;
  } catch {}
  return [];
}

function getActiveProfileId(overrideId = "") {
  if (overrideId) return overrideId;
  const s = getSettings();
  if (s.profileId) return s.profileId;
  return extension_settings?.connectionManager?.selectedProfile || "";
}

async function callProfileAI(messages, maxTokens = 2048, overrideProfileId = "", reqOpts = {}) {
  const ctx = getContext();
  const service = ctx?.ConnectionManagerRequestService;
  if (!service?.sendRequest) {
    throw new Error("Connection Manager를 찾을 수 없습니다. API 연결을 확인해주세요.");
  }
  const profileId = getActiveProfileId(overrideProfileId);
  if (!profileId) {
    throw new Error("연결된 API 프로필이 없습니다. 연결 설정을 확인해주세요.");
  }
  const safeMaxTokens = Math.max(Number(maxTokens) || 0, 4096);
  const res = await service.sendRequest(
    profileId,
    messages,
    safeMaxTokens,
    {
      stream: false,
      extractData: true,
      includePreset: Boolean(reqOpts.includePreset),
      includeInstruct: Boolean(reqOpts.includeInstruct),
    },
    {}
  );
  const text = typeof res === "string" ? res : res?.content || res?.text || "";
  return String(text || "").trim();
}

async function translateText(text, overrideProfileId = "") {
  const clean = String(text || "").trim();
  if (!clean) return "";
  const sys = [
    "당신은 한국어 소설·로맨스 감성 전문 번역가입니다.",
    "원문의 감정선, 말투, 호흡을 살려 자연스럽고 읽기 좋은 한국어로 번역하세요.",
    "번역문만 출력하고 설명이나 불필요한 따옴표는 덧붙이지 마세요.",
  ].join("\n");
  return await callProfileAI(
    [
      { role: "system", content: sys },
      { role: "user", content: clean },
    ],
    4096,
    overrideProfileId
  );
}

function extractDialoguesOnly(text) {
  const matches = String(text || "").match(/["“”'‘’]([^"“”'‘’\n]{2,})["“”'‘’]/g);
  if (!matches || matches.length === 0) return "";
  return matches.join("\n");
}

/* ==================== RP 양방향 연동 엔진 ==================== */

function getRecentChatSnippet(limit = 6) {
  if (!Array.isArray(chat) || chat.length === 0) return "";
  const slice = chat.slice(-limit);
  return slice
    .map((m, idx) => {
      const who = m.is_user ? "유저" : m.name || "캐릭터";
      const raw = m?.extra?.glm_translation || m?.extra?.display_text || m.mes || "";
      const maxLen = idx >= slice.length - 2 ? 900 : 450;
      const clean = (stripInfoBlocks(raw) || stripInfoBlocks(m.mes || "")).slice(0, maxLen);
      return `${who}: ${clean}`;
    })
    .filter((x) => x.length > 5)
    .join("\n\n");
}

function detectMoodFromText(text) {
  const t = String(text || "").toLowerCase();
  if (!t) return "normal";
  if (/(blush|fluster|heartbeat|kiss|warmth|whisper|붉히|설레|심장|입맞|키스|숨결|두근|얼굴이 달아|속삭)/.test(t)) return "blush";
  if (/(angry|glare|snarl|furious|coldly|scowl|화|분노|짜증|노려|차가운|으르렁|싸우|냉정)/.test(t)) return "angry";
  if (/(tear|cry|sorrow|rain|grief|ache|lonely|눈물|울|슬프|비|아프|외롭|쓸쓸|한숨)/.test(t)) return "sad";
  if (/(smile|laugh|chuckle|grin|happy|gentle|미소|웃|다정|행복|기쁘|편안)/.test(t)) return "happy";
  return "normal";
}

const WHISPER_ANGLES = [
  "지금 상황 속에서 상대(유저)의 사소한 표정·말투·버릇 하나에 문득 시선이 머무는 생각",
  "겉으로는 내색하지 않지만 마음 한구석에 숨기고 있는 솔직한 감정(서운함·애정·질투·걱정 등)",
  "현재 대화를 넘어서 문득 스친 과거의 기억이나, 앞으로 둘 사이에 바라는 소소한 바람",
  "상대에게 차마 입 밖으로 꺼내지 못하고 속으로만 삼킨 말 한마디",
  "지금 분위기에서 살짝 비껴난, 캐릭터 특유의 현실적이거나 엉뚱한 딴생각",
  "상대의 행동이나 반응이 의외로 귀엽거나 안쓰럽게 느껴지는 순간의 속마음",
  "이 상황이 끝나고 나면 무엇을 하고 싶은지, 혼자 속으로 계산하거나 기대하는 생각",
];

async function generateWhisperFromChat(charKey, prevWhispers = []) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const isCurrentRoom = charKey === getCurrentCharKey();
  const snippet = isCurrentRoom ? getRecentChatSnippet(6) : "";
  if (!snippet && !ch?.description && !ch?.personality) return "";

  const scrapsText = (entry.scraps || []).slice(0, 3).map((s) => (s.translatedText || s.originalText || "").slice(0, 80)).join(" / ");
  const lastDiary = (entry.diaries || [])[0]?.text?.slice(0, 100) || "";
  const angleIdx = (prevWhispers.length + Math.floor(Math.random() * 2)) % WHISPER_ANGLES.length;
  const angleGuide = WHISPER_ANGLES[angleIdx];
  const avoidText = prevWhispers.length
    ? `\n이미 나온 속마음 (단어·감정·결론이 비슷하면 절대 안 됨. 완전히 다른 내용으로 쓰세요):\n- ${prevWhispers.slice(-8).join("\n- ")}`
    : "";

  const prompt = [
    `당신은 '${ch?.name || entry.name}'입니다. 캐릭터의 성격·말투·서사가 살아있는 '속마음' 1~2문장(55자 이내)을 한국어로 적으세요.`,
    `이번 속마음의 초점: ${angleGuide}`,
    "중요 규칙: 방금 직전 대사의 단어만 똑같이 반복하지 말고, 캐릭터가 평소 품고 있을 법한 생각이나 다른 각도의 내면을 보여주세요.",
    `캐릭터 설명: ${(ch?.description || "").slice(0, 600)}`,
    `성격: ${(ch?.personality || "").slice(0, 300)}`,
    scrapsText ? `쌓인 기억: ${scrapsText}` : "",
    lastDiary ? `최근 기록: ${lastDiary}` : "",
    snippet ? `최근 대화 흐름:\n${snippet}` : ch?.first_mes ? `첫 인사/상황:\n${stripInfoBlocks(ch.first_mes).slice(0, 300)}` : "",
    avoidText,
    "설명이나 따옴표 없이 속마음 1~2문장만 출력:",
  ]
    .filter(Boolean)
    .join("\n");

  const raw = await callProfileAI([{ role: "user", content: prompt }], 150);
  return raw.replace(/^["'「]+|["'」]+$/g, "").trim();
}

async function generateInputReaction(charKey) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const lastUser = Array.isArray(chat) ? [...chat].reverse().find((m) => m.is_user && m.mes) : null;
  if (!lastUser?.mes) return "";
  const snippet = getRecentChatSnippet(4);

  const prompt = [
    `당신은 '${ch?.name || entry.name}'입니다. 유저가 방금 보낸 말/행동을 접한 **첫 0.5초의 내면 리액션(짧은 속마음 1문장, 45자 이내)**만 캐릭터 말투로 한국어로 적으세요.`,
    "중요 규칙:",
    "1) 앞으로 캐릭터가 어떤 대답이나 행동을 할지는 절대 미리 정하거나 쓰지 마세요 (본편 답변과 모순되지 않게, 방금 들은 순간의 멈칫함·시선·기분만 포착).",
    "2) 설명이나 따옴표 없이 속마음 1문장만 출력하세요.",
    `캐릭터 성격: ${(ch?.personality || "").slice(0, 280)}`,
    `직전 상황:\n${snippet}`,
    `방금 유저가 보낸 말/행동:\n${stripInfoBlocks(lastUser.mes).slice(0, 350)}`,
  ]
    .filter(Boolean)
    .join("\n");

  const raw = await callProfileAI([{ role: "user", content: prompt }], 100);
  return raw.replace(/^["'「]+|["'」]+$/g, "").trim();
}

async function pickStandoutNarrationIndices(narrations) {
  if (!Array.isArray(narrations) || narrations.length === 0) return [];
  const numbered = narrations
    .slice(0, 10)
    .map((it, i) => `[${i}] ${it.display.slice(0, 200)}`)
    .join("\n");
  const prompt = [
    "아래는 롤플레잉 한 턴의 서술 문단들입니다. 소설에서 독자가 형광펜으로 밑줄 긋고 간직하고 싶어지는 '진짜 명서술'만 고르세요.",
    "",
    "[무조건 제외 — 고르면 안 되는 문단]",
    "- 단순한 행동, 자세 변화, 신체 감각/피로(예: 팔이 마비되었다, 저렸다, 움직였다, 쳐다봤다, 숨을 쉬었다)",
    "- 평범한 시간 경과·장면 전환·일상 상황 설명",
    "",
    "[선정 기준 — 이 기준에 딱 맞는 문단만]",
    "- 인물의 깊은 감정선·애틋함·고독·체념·집착이 응축된 문장",
    "- 시적이고 여운이 남는 비유, 혹은 두 사람의 관계·서사가 깊어지는 결정적 내면 묘사",
    "",
    "기준에 맞는 문단이 없으면 절대 억지로 고르지 말고 반드시 NONE만 출력하세요. 있을 때만 최대 2개 번호를 쉼표로 출력하세요. (예: 2 또는 NONE)",
    "번호나 NONE 외에 다른 말은 절대 쓰지 마세요.",
    numbered,
  ].join("\n");
  const raw = await callProfileAI([{ role: "user", content: prompt }], 30);
  if (/NONE|없음/i.test(raw)) return [];
  const nums = (raw.match(/\d+/g) || []).map((n) => Number(n)).filter((n) => n >= 0 && n < narrations.length);
  return Array.from(new Set(nums)).slice(0, 2);
}

async function replyMiniTalk(charKey, userText, talkHistory = []) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const snippet = charKey === getCurrentCharKey() ? getRecentChatSnippet(6) : "";

  const sys = [
    `당신은 '${ch?.name || entry.name}'입니다. 본편 RP가 진행되는 바로 지금 순간, 유저가 짧게 건넨 한마디에 1~2문장(60자 이내)으로 짧고 자연스럽게 대답하세요.`,
    "중요 규칙:",
    "1) 초기 캐릭터 시트보다 아래 '방금 본편 RP 상황'에서 캐릭터가 유저를 대하는 현재 관계·말투·감정선을 최우선으로 따르세요.",
    "2) 제3자나 외부 일 때문에 속으로 짜증나 있더라도, 본편에서 유저에게 다정하고 친밀한 상태라면 유저에게는 그 다정하고 자연스러운 태도를 그대로 유지하세요.",
    "3) 본편 스토리에 없는 사건·고백·태도 급변을 임의로 지어내지 말고, 대화의 흐름에 맞게 담백하게 반응하세요.",
    "4) 행동 묘사·지문·괄호·3인칭 서술·따옴표는 절대 쓰지 말고, 캐릭터가 입으로 직접 말하는 순수 대사 1~2문장만 출력하세요.",
    entry.relationSummary ? `현재 두 사람의 관계: ${entry.relationSummary}` : "",
    `캐릭터 기본 정보: ${(ch?.description || "").slice(0, 400)}`,
    `성격: ${(ch?.personality || "").slice(0, 200)}`,
    entry.lastWhisper ? `참고용 속마음: "${entry.lastWhisper}"` : "",
    snippet ? `방금 본편 RP 상황:\n${snippet}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const msgs = [{ role: "system", content: sys }];
  for (const h of talkHistory.slice(-6)) {
    msgs.push({ role: h.role, content: h.text });
  }
  msgs.push({ role: "user", content: userText });

  const raw = await callProfileAI(msgs, 160);
  const cleaned = String(raw || "").trim();
  const quoted = cleaned.match(/[""「]([^""」]{2,})[""」]/g);
  if (quoted && quoted.length > 0) {
    return quoted.map((q) => q.replace(/^["'“”‘’「]+|["'“”‘’」]+$/g, "").trim()).join(" ").trim();
  }
  return cleaned.replace(/^[\s"'“”‘’「]+|[\s"'“”‘’」]+$/g, "").replace(/["“”]/g, "").trim();
}

async function rerollLastMiniTalk(charKey, btnEl, onDone) {
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const hist = entry.talkHistory || [];
  if (hist.length < 2 || hist[hist.length - 1]?.role === "user") return;
  let lastUserIdx = -1;
  for (let i = hist.length - 2; i >= 0; i--) {
    if (hist[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) return;

  const jobKey = `talk_reroll:${charKey}`;
  const job = beginCancellableJob(jobKey, () => {
    if (btnEl) btnEl.textContent = "🔄";
  });
  if (!job) return;
  playSfx("blip");
  if (btnEl) btnEl.textContent = "⏳";
  try {
    const userMsg = hist[lastUserIdx].text;
    const baseHist = hist.slice(0, lastUserIdx);
    const reply = await replyMiniTalk(charKey, userMsg, baseHist);
    if (job.cancelled) return;
    if (reply) {
      const st2 = loadStore();
      const en2 = getCharEntry(st2, charKey);
      if (en2.talkHistory?.length) {
        en2.talkHistory[en2.talkHistory.length - 1] = { role: "assistant", text: reply, ts: Date.now() };
        saveStore(st2);
      }
      playSfx("flip");
      onDone?.();
    }
  } catch (err) {
    if (!job.cancelled) toastr?.error?.(err?.message || "미니토크 리롤 실패");
  } finally {
    finishCancellableJob(jobKey, job);
    if (!job.cancelled && btnEl) btnEl.textContent = "🔄";
  }
}

function detectChatLanguageAndTranslation(liveChat, mesid) {
  const arr = Array.isArray(liveChat) ? liveChat : [];
  const endIdx = Math.min(arr.length, Number(mesid) + 1);
  const recentAi = [];
  for (let i = endIdx - 1; i >= 0 && recentAi.length < 3; i--) {
    const m = arr[i];
    if (m && !m.is_user && m.mes) recentAi.push(m);
  }
  const combinedRaw = recentAi
    .map((m) => stripInfoBlocks(m.mes || "") || String(m.mes || ""))
    .join("\n");
  const koCount = (combinedRaw.match(/[가-힣]/g) || []).length;
  const enCount = (combinedRaw.match(/[A-Za-z]/g) || []).length;
  const isKoreanOutput = koCount >= 15 && koCount >= enCount * 0.25;

  const hasTranslatedMsg = recentAi.some(
    (m) =>
      (m?.extra?.glm_translation && m.extra.glm_translation !== m.mes) ||
      (m?.extra?.display_text && m.extra.display_text !== m.mes)
  );
  const beignetEnabled = Boolean(extension_settings?.glm_fast_translator?.enabled);
  const usesTranslator = hasTranslatedMsg || (!isKoreanOutput && beignetEnabled);

  return { isKoreanOutput, usesTranslator };
}

function getPreferredTranslatorProfileId() {
  const beignetProf = extension_settings?.glm_fast_translator?.profileId;
  if (beignetProf) return beignetProf;
  return getSettings().profileId || "";
}

async function generatePovMirror(charKey, mesid) {
  const chars = getLiveCharacters();
  const liveChat = getLiveChat();
  const ch = chars.find((c) => (c.avatar || "") === charKey);
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const s = getSettings();
  const povProf = s.povProfileId || extension_settings?.connectionManager?.selectedProfile || "";

  const endIdx = Math.min(liveChat.length, Number(mesid) + 1);
  const startIdx = Math.max(0, endIdx - 8);
  const sceneText = liveChat
    .slice(startIdx, endIdx)
    .map((m) => {
      const who = m.is_user ? "User" : m.name || entry.name;
      return `${who}: ${stripInfoBlocks(m.mes || "").slice(0, 700)}`;
    })
    .join("\n\n");

  const { isKoreanOutput, usesTranslator } = detectChatLanguageAndTranslation(liveChat, mesid);

  const prompt = isKoreanOutput
    ? [
        `당신은 '${ch?.name || entry.name}' 본인입니다. RP를 잠깐 멈추고, 아래 장면에서의 속마음과 감각을 현재 프리셋의 문체·어조와 캐릭터의 성격 그대로 '1인칭 시점'으로 길고 깊이 있게 한국어 소설(외전)처럼 서술하세요.`,
        `캐릭터 설명: ${(ch?.description || "").slice(0, 900)}`,
        `성격: ${(ch?.personality || "").slice(0, 400)}`,
        "",
        `해당 장면:\n${sceneText}`,
        "",
        "중요: 상태창, 인포블럭, HUD, OOC 설명이나 메타 코멘트는 절대 출력하지 말고, 오직 캐릭터의 1인칭 내면 독백과 감정 묘사만 풍부하게 작성하세요.",
      ].join("\n")
    : [
        `You are '${ch?.name || entry.name}'. Pause the roleplay and write an in-depth, evocative first-person internal monologue (side-story POV) capturing your thoughts, emotions, and sensory reactions during the scene below.`,
        "Write strictly in the same language and prose style as the RP messages below (English) and follow the active preset's writing style and voice.",
        `Character Description: ${(ch?.description || "").slice(0, 900)}`,
        `Personality: ${(ch?.personality || "").slice(0, 400)}`,
        "",
        `Scene:\n${sceneText}`,
        "",
        "IMPORTANT: Do NOT output any status blocks, info blocks, HUD, HTML tags, OOC notes, or meta commentary. Output only the character's rich first-person inner monologue.",
      ].join("\n");

  const raw = await callProfileAI([{ role: "user", content: prompt }], 4096, povProf, { includePreset: true });
  const stripped = stripInfoBlocks(raw);
  const cleanPov = stripped || String(raw || "").trim();
  if (!cleanPov) return { content: "", originalContent: "", wasTranslated: false };

  if (!isKoreanOutput && usesTranslator) {
    try {
      const translated = await translateText(cleanPov, getPreferredTranslatorProfileId());
      if (translated) {
        return { content: translated, originalContent: cleanPov, wasTranslated: true };
      }
    } catch (e) {
      console.warn("[정실노트] 내면 독백 자동 번역 실패, 원문 표시:", e);
    }
  }

  return { content: cleanPov, originalContent: "", wasTranslated: false };
}

async function summarizePovMeta(displayName, povText) {
  if (!povText) return { summary: "", tags: [] };
  const prompt = [
    `아래는 '${displayName}'의 1인칭 속마음 외전입니다. 나중에 목록에서 한눈에 알아볼 수 있게 JSON으로만 요약하세요.`,
    "1) summary: 당시 상황과 감정이 드러나는 짧은 한 줄 제목/상황 (25자 이내)",
    "2) tags: 어울리는 #태그 2~3개 배열 (예: [\"#새벽\",\"#속마음\",\"#설렘\"])",
    '반드시 JSON만 출력: {"summary":"...","tags":["#태그1","#태그2"]}',
    "",
    povText.slice(0, 1200),
  ].join("\n");
  try {
    const raw = await callProfileAI([{ role: "user", content: prompt }], 140);
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return { summary: "", tags: [] };
    const parsed = JSON.parse(m[0]);
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags.map((t) => (String(t).startsWith("#") ? String(t).trim() : `#${String(t).trim()}`)).filter(Boolean).slice(0, 4)
      : [];
    return { summary: String(parsed.summary || "").trim(), tags };
  } catch {
    return { summary: "", tags: [] };
  }
}

async function generateDiaryOrLetter(charKey, kind = "diary", opts = {}) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const snippet = charKey === getCurrentCharKey() ? getRecentChatSnippet(8) : "";
  const scrapsPreview = (entry.scraps || [])
    .slice(0, 3)
    .map((s) => (s.translatedText || s.originalText || "").slice(0, 120))
    .join(" / ");
  const rpDateLabel = String(opts?.rpDateLabel || "").trim();
  const roleDesc =
    kind === "letter"
      ? "오랜 시간 함께하며 쌓인 감정과 기억을 담아 상대에게 진심으로 건네는 짧은 편지"
      : "오늘 일이 끝난 뒤 캐릭터 혼자 조용히 적어 둔 짧은 비밀 일기";

  const jsonSchema =
    kind === "letter"
      ? '{"title":"짧은 제목","content":"4~5문장의 편지 본문","relation":"현재 두 사람의 관계 한 줄"}'
      : '{"title":"짧은 제목","content":"4~5문장의 비밀 일기 본문","relation":"현재 두 사람의 관계 한 줄"}';

  const prompt = [
    `당신은 '${ch?.name || entry.name}'입니다. 캐릭터의 성격과 말투를 100% 유지해 한국어로 ${roleDesc}를 작성하세요.`,
    `캐릭터 설명: ${(ch?.description || "").slice(0, 700)}`,
    rpDateLabel ? `작중 오늘 날짜: ${rpDateLabel}` : "",
    scrapsPreview ? `함께 겪은 인상적인 순간들: ${scrapsPreview}` : "",
    snippet ? `최근 상황 및 대화:\n${snippet}` : "",
    "",
    "중요 규칙:",
    "1. 반드시 위 '최근 상황 및 대화'에서 실제로 있었던 구체적인 사건·장소·상대의 말이나 행동 중 1~2가지를 꼭 짚어서 쓰세요. 뭉뚱그린 추상적 감상문 대신, 그날 무슨 일이 있었는지 바로 떠오르는 담백한 글로 작성하세요.",
    "2. RP 세계관 안의 인물로만 몰입해 작성하세요. 'N턴', 'N번의 대화', '스크랩', '채팅', '유저' 같은 메타·시스템 단어나 제4의 벽을 깨는 표현은 절대 쓰지 마세요.",
    "반드시 아래 JSON 형식으로만 출력하세요(코드블록 금지):",
    jsonSchema,
  ]
    .filter(Boolean)
    .join("\n");

  const raw = await callProfileAI([{ role: "user", content: prompt }], 900);
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("일기/편지 생성 결과를 해석하지 못했습니다.");
  return JSON.parse(m[0]);
}

function extractRpDateFromText(rawText) {
  const txt = String(rawText || "");
  if (!txt) return "";
  const m =
    txt.match(/(?:^|\n|\|)\s*(?:Date|날짜|일시|DATE)\s*[:：]\s*([^\n|<]{2,45})/i) ||
    txt.match(/📅\s*([^\n|<]{2,40})/) ||
    txt.match(/(?:^|\n|\|)\s*(Day\s*\d+(?:\s*[-–]\s*[^\n|<]{1,20})?)/i);
  if (!m) return "";
  let val = m[1].trim();
  // 같은 날 시간만 바뀐 경우 중복 감지를 막기 위해 시:분·Time 이후 문자열 제거
  val = val
    .replace(/\s*(?:Time|시간)\s*[:：].*$/i, "")
    .replace(/\s*(?:오전|오후|AM|PM)?\s*\d{1,2}:\d{2}(?::\d{2})?.*$/i, "")
    .replace(/[|•·]\s*$/, "")
    .trim();
  return val.slice(0, 40);
}

const autoDiaryInFlight = new Set();
const autoLetterInFlight = new Set();

async function checkAutoDiaryAndLetter(charKey, lastMsg) {
  if (!charKey || !lastMsg || lastMsg.is_user) return;
  const s = getSettings();
  const st = loadStore();
  const en = getCharEntry(st, charKey);
  const displayName = getDisplayName(en);
  const rawMes = String(lastMsg.mes || "");

  // 1) RP 날짜 변경 감지 자동 일기
  if (s.autoDiaryOnDateChange) {
    const newDate = extractRpDateFromText(rawMes);
    if (newDate) {
      const prevDate = en.lastRpDate || "";
      if (!prevDate) {
        en.lastRpDate = newDate;
        saveStore(st);
      } else if (prevDate !== newDate && !autoDiaryInFlight.has(charKey)) {
        en.lastRpDate = newDate;
        saveStore(st);
        autoDiaryInFlight.add(charKey);
        generateDiaryOrLetter(charKey, "diary", { rpDateLabel: newDate })
          .then((res) => {
            if (!res?.content) return;
            const st2 = loadStore();
            const en2 = getCharEntry(st2, charKey);
            en2.diaries.unshift({
              id: `dr_${Date.now()}`,
              kind: "diary",
              title: res.title || `${newDate}의 일기`,
              content: res.content,
              turn: en2.totalTurnsSeen,
              createdAt: Date.now(),
              chatId: getCurrentChatId(),
            });
            if (res.relation) en2.relationSummary = res.relation;
            saveStore(st2);
            playSfx("save");
            toastr?.info?.(`📖 ${displayName}이(가) '${newDate}'의 비밀 일기를 남겼어요!`);
          })
          .catch((e) => console.warn("[정실노트] 자동 일기 실패:", e))
          .finally(() => autoDiaryInFlight.delete(charKey));
      }
    }
  }

  // 2) 랜덤 깜짝 편지 (최소 18턴 간격 + 감정/사건 가중치)
  if (s.autoRandomLetter && !autoLetterInFlight.has(charKey)) {
    const curTurn = Number(en.totalTurnsSeen) || 0;
    const lastTurn = Number(en.lastAutoLetterTurn) || 0;
    if (curTurn - lastTurn >= 18) {
      const body = stripInfoBlocks(rawMes);
      const isSpecial = /(사랑|고백|약속|눈물|기념|미안|고마워|love|promise|kiss|forever|sorry|thank)/i.test(body);
      const prob = isSpecial ? 0.25 : 0.1;
      if (Math.random() < prob) {
        en.lastAutoLetterTurn = curTurn;
        saveStore(st);
        autoLetterInFlight.add(charKey);
        generateDiaryOrLetter(charKey, "letter")
          .then((res) => {
            if (!res?.content) return;
            const st2 = loadStore();
            const en2 = getCharEntry(st2, charKey);
            en2.diaries.unshift({
              id: `dr_${Date.now()}`,
              kind: "letter",
              title: res.title || "깜짝 편지",
              content: res.content,
              turn: en2.totalTurnsSeen,
              createdAt: Date.now(),
              chatId: getCurrentChatId(),
            });
            if (res.relation) en2.relationSummary = res.relation;
            saveStore(st2);
            playSfx("save");
            toastr?.success?.(`💌 ${displayName}에게서 깜짝 편지가 도착했어요!`);
          })
          .catch((e) => console.warn("[정실노트] 깜짝 편지 실패:", e))
          .finally(() => autoLetterInFlight.delete(charKey));
      }
    }
  }
}

/* ==================== 채팅방 연동 & 위젯 ==================== */

function syncTurnCounter() {
  const charKey = getCurrentCharKey();
  if (!charKey) return;
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const ch = characters[this_chid];
  if (ch?.name) entry.name = ch.name;
  if (ch?.avatar) entry.avatar = ch.avatar;

  const ctx = getContext();
  const chatId = ctx?.chatId || "default";
  const curLen = Array.isArray(chat) ? chat.length : 0;

  if (entry.lastChatFile !== chatId) {
    entry.lastChatFile = chatId;
    entry.lastChatLen = curLen;
    if (entry.totalTurnsSeen < curLen) entry.totalTurnsSeen = curLen;
  } else if (curLen > entry.lastChatLen) {
    entry.totalTurnsSeen += curLen - entry.lastChatLen;
    entry.lastChatLen = curLen;
  } else if (curLen < entry.lastChatLen) {
    entry.lastChatLen = curLen;
  }
  if (entry.totalTurnsSeen < curLen) {
    entry.totalTurnsSeen = curLen;
  }
  saveStore(store);
}

let origPlaceholder = null;

const phCursorMap = new Map();

function applyInputPlaceholder(advance = false) {
  const textarea = document.getElementById("send_textarea");
  if (!textarea) return;
  if (origPlaceholder === null) {
    origPlaceholder = textarea.getAttribute("placeholder") || "";
  }
  const charKey = getCurrentCharKey();
  if (!charKey) {
    textarea.setAttribute("placeholder", origPlaceholder);
    return;
  }
  const store = loadStore();
  const entry = store.chars[charKey];
  const lines = String(entry?.placeholder || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    textarea.setAttribute("placeholder", origPlaceholder);
    return;
  }
  if (lines.length === 1 || entry.placeholderRotate === false) {
    textarea.setAttribute("placeholder", lines[0]);
    return;
  }
  let idx = phCursorMap.get(charKey) || 0;
  if (advance) {
    idx = (idx + 1) % lines.length;
    phCursorMap.set(charKey, idx);
  }
  textarea.setAttribute("placeholder", lines[idx % lines.length]);
}

const BOOKMARK_STATE_KEY = "fsb_bookmark_state_v1";
let widgetCollapsed = (() => {
  try {
    const raw = localStorage.getItem(BOOKMARK_STATE_KEY);
    if (!raw) return true;
    const p = JSON.parse(raw);
    return p?.collapsed !== false;
  } catch {
    return true;
  }
})();
let bookmarkTopPct = (() => {
  try {
    const raw = localStorage.getItem(BOOKMARK_STATE_KEY);
    if (!raw) return 22;
    const p = JSON.parse(raw);
    const v = Number(p?.topPct);
    return Number.isFinite(v) ? Math.max(10, Math.min(80, v)) : 22;
  } catch {
    return 22;
  }
})();

function saveBookmarkState() {
  try {
    localStorage.setItem(BOOKMARK_STATE_KEY, JSON.stringify({ collapsed: widgetCollapsed, topPct: Math.round(bookmarkTopPct) }));
  } catch {}
}

const aiJobMap = new Map();

function beginCancellableJob(jobKey, onCancel) {
  const existing = aiJobMap.get(jobKey);
  if (existing) {
    if (Date.now() - existing.startedAt < 450) return null;
    existing.cancelled = true;
    aiJobMap.delete(jobKey);
    try { onCancel?.(); } catch {}
    playSfx("blip");
    toastr?.info?.("작업을 취소했어요.");
    return null;
  }
  const job = { cancelled: false, startedAt: Date.now() };
  aiJobMap.set(jobKey, job);
  return job;
}

function finishCancellableJob(jobKey, job) {
  if (aiJobMap.get(jobKey) === job) aiJobMap.delete(jobKey);
}

let inlineTalkOpen = false;
let waitPanelOpen = false;
let waitTab = "dialogue";
let waitData = null;
let waitReactionText = "";
let justExpandedAt = 0;
const waitSavedKeys = new Set();
const waitHighlightCache = new Map();

function renderMemoryWidget() {
  const existingDock = document.getElementById("fsb_bookmark_dock");
  const s = getSettings();
  const charKey = getCurrentCharKey();

  if (!s.showMemoryWidget || widgetHiddenSession || !charKey) {
    existingDock?.remove();
    return;
  }

  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  preloadActivePhoto(charKey, entry);
  const displayName = getDisplayName(entry);
  const scraps = entry.scraps || [];
  const moodEmoji = getMoodEmoji(entry.currentMood);
  const visualUrl = getCharacterVisualUrl(entry, charKey);
  const badgeMode = entry.badgeMode || "both";

  const isPc = window.innerWidth >= 960;
  const dock = existingDock || document.createElement("div");
  dock.id = "fsb_bookmark_dock";
  dock.className = `fsb-mood-${entry.currentMood || "normal"} ${widgetCollapsed ? "is-collapsed" : "is-open"}`;
  dock.style.top = `${bookmarkTopPct}dvh`;
  dock.style.left = "";
  if (isPc && !widgetCollapsed) {
    try {
      const savedPos = JSON.parse(localStorage.getItem("fsb_dock_pos_pc_v1") || "null");
      if (savedPos && Number.isFinite(savedPos.leftPx) && Number.isFinite(savedPos.topPx)) {
        const clampedL = Math.max(0, Math.min(window.innerWidth - 260, savedPos.leftPx));
        const clampedT = Math.max(8, Math.min(window.innerHeight - 80, savedPos.topPx));
        dock.style.left = `${clampedL}px`;
        dock.style.top = `${clampedT}px`;
        if (clampedL > 8) dock.classList.add("is-floating");
      }
    } catch {}
  }
  applyAccentVars(dock, entry.accentColor);

  if (!existingDock) {
    ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "touchstart", "touchend"].forEach((evt) => {
      dock.addEventListener(evt, (e) => e.stopPropagation());
    });
    document.documentElement.appendChild(dock);
  }

  let widget = dock.querySelector("#fsb_memory_widget");
  if (!widget) {
    widget = document.createElement("div");
    widget.id = "fsb_memory_widget";
    dock.appendChild(widget);
  }
  widget.className = `fsb-mood-${entry.currentMood || "normal"}`;

  if (widgetCollapsed) {
    dock.style.width = "";
    widget.title = "오른쪽으로 끌거나 탭해서 정실노트 바 펼치기 (위아래 드래그로 위치 이동)";
    widget.innerHTML = `
      <div class="fsb-bookmark-tab" id="fsb_bookmark_handle">
        <span class="fsb-bm-bar"></span>
      </div>
    `;
    document.getElementById("fsb_inline_talk_panel")?.remove();
    document.getElementById("fsb_wait_panel")?.remove();

    const handle = widget.querySelector("#fsb_bookmark_handle");
    let startX = 0;
    let startY = 0;
    let startTop = bookmarkTopPct;
    let moved = false;
    let dragging = false;

    const expandDrawer = (e) => {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      justExpandedAt = Date.now();
      widgetCollapsed = false;
      saveBookmarkState();
      playSfx("flip");
      renderMemoryWidget();
    };

    handle.onpointerdown = (e) => {
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      startTop = bookmarkTopPct;
      dock.style.transition = "none";
      handle.setPointerCapture?.(e.pointerId);
    };
    handle.onpointermove = (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
      if (dx > 22 && Math.abs(dx) >= Math.abs(dy)) {
        dragging = false;
        dock.style.transition = "";
        expandDrawer(e);
        return;
      }
      if (Math.abs(dy) > 4) {
        const deltaPct = (dy / Math.max(300, window.innerHeight)) * 100;
        bookmarkTopPct = Math.max(8, Math.min(82, startTop + deltaPct));
        dock.style.top = `${bookmarkTopPct}dvh`;
      }
    };
    handle.onpointerup = (e) => {
      if (!dragging) return;
      dragging = false;
      dock.style.transition = "";
      if (!moved) {
        expandDrawer(e);
      } else {
        saveBookmarkState();
      }
    };
    handle.onpointercancel = () => {
      dragging = false;
      dock.style.transition = "";
    };
    widget.onclick = (e) => {
      e.stopPropagation();
      if (Date.now() - justExpandedAt < 300) return;
      expandDrawer(e);
    };
    return;
  }

  let leftBadgeHtml = `<div class="fsb-w-mood-badge" title="현재 분위기">${moodEmoji}</div>`;
  if ((badgeMode === "photo" || badgeMode === "both") && visualUrl) {
    leftBadgeHtml = `
      <div class="fsb-w-photo-wrap" title="클릭하면 사진을 크게 볼 수 있어요!">
        <img class="fsb-w-photo" src="${escapeHtml(visualUrl)}" alt="" />
        ${badgeMode === "both" ? `<span class="fsb-w-mini-mood">${moodEmoji}</span>` : ""}
      </div>
    `;
  }

  let quoteHtml = "마음에 남는 대사 옆 💌 버튼으로 순간을 간직해보세요";
  if (isGeneratingNow && waitReactionText) {
    quoteHtml = `💭 ${escapeHtml(wrapQuoteClean(waitReactionText))}`;
  } else if (isGeneratingNow) {
    quoteHtml = `⏳ 방금 보낸 말에 대한 ${escapeHtml(displayName)}의 반응을 기다리는 중…`;
  } else if (entry.lastWhisper) {
    quoteHtml = `💬 ${escapeHtml(wrapQuoteClean(entry.lastWhisper))}`;
  } else if (scraps.length > 0) {
    const idx = ((currentQuoteIndex % scraps.length) + scraps.length) % scraps.length;
    const picked = scraps[idx];
    const preview = (picked.translatedText || picked.originalText || "")
      .replace(/\s+/g, " ")
      .replace(/^[\s"'“”‘’「『]+|[\s"'“”‘’」』]+$/g, "")
      .trim();
    const short = preview.length > 72 ? preview.slice(0, 72) + "…" : preview;
    quoteHtml = escapeHtml(wrapQuoteClean(short));
  }

  widget.title = isPc
    ? "클릭하면 정실노트가 열립니다 (드래그로 위치 이동, 오른쪽 끝 막대로 너비 조절)"
    : "클릭하면 정실노트가 열립니다 (왼쪽으로 밀면 접히고, 위아래 드래그로 이동)";
  widget.innerHTML = `
    <div class="fsb-w-close-glow fsb-w-collapse" title="눌러서 왼쪽 책갈피로 접기"></div>
    <div class="fsb-w-top-row">
      <div class="fsb-w-left">
        ${leftBadgeHtml}
        <div class="fsb-w-stats">${escapeHtml([displayName, formatTurnStatText(entry, true), `💌 ${scraps.length}`].filter(Boolean).join(" · "))}</div>
      </div>
      <div class="fsb-w-actions">
        <button type="button" class="fsb-w-icon-btn fsb-w-pick-toggle" title="방금 턴 대사·명서술 골라 담기">✨</button>
        <button type="button" class="fsb-w-icon-btn fsb-w-talk-toggle" title="바로 미니토크 펼치기">✍️</button>
        <button type="button" class="fsb-w-icon-btn fsb-w-whisper" title="지금 캐릭터 속마음 1줄 듣기">💬</button>
        <button type="button" class="fsb-w-icon-btn fsb-w-collapse" title="왼쪽 색깔 막대로 접기">◀</button>
      </div>
    </div>
    <div class="fsb-w-quote">${quoteHtml}</div>
    <div class="fsb-dock-resize-x" id="fsb_dock_resize_x" title="좌우로 당겨 너비 조절"></div>
  `;

  if (isPc) {
    const savedPcW = Number(localStorage.getItem("fsb_dock_width_pc_v1")) || 0;
    dock.style.width = savedPcW >= 230 ? `${savedPcW}px` : "";
  } else {
    dock.style.width = "";
  }
  const dockResizeX = widget.querySelector("#fsb_dock_resize_x");
  if (dockResizeX) {
    let rxActive = false;
    let rxStartX = 0;
    let rxStartW = 370;
    let rxCurW = 370;
    dockResizeX.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      rxActive = true;
      rxStartX = e.clientX;
      rxStartW = dock.getBoundingClientRect().width || 370;
      rxCurW = rxStartW;
      dockResizeX.setPointerCapture?.(e.pointerId);
    };
    dockResizeX.onpointermove = (e) => {
      if (!rxActive) return;
      e.stopPropagation();
      const maxW = Math.min(640, window.innerWidth - (dock.getBoundingClientRect().left || 0) - 16);
      rxCurW = Math.max(230, Math.min(Math.max(230, maxW), Math.round(rxStartW + (e.clientX - rxStartX))));
      dock.style.width = `${rxCurW}px`;
    };
    const endRx = (e) => {
      if (!rxActive) return;
      e?.stopPropagation?.();
      rxActive = false;
      justExpandedAt = Date.now();
      try {
        localStorage.setItem("fsb_dock_width_pc_v1", String(rxCurW));
      } catch {}
    };
    dockResizeX.onpointerup = endRx;
    dockResizeX.onpointercancel = endRx;
    dockResizeX.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
  }

  renderInlineTalkPanel(widget, charKey, displayName);
  renderWaitHighlightPanel(widget, charKey, displayName);

  // PC는 자유 위치 이동, 모바일은 기존처럼 왼쪽 고정 + 위아래 이동 + 왼쪽 스와이프 접기
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartTop = bookmarkTopPct;
  let dragStartRectLeft = 0;
  let dragStartRectTop = 0;
  let openDragging = false;
  let openMoved = false;

  widget.onpointerdown = (e) => {
    if (e.target.closest("button, input, .fsb-dock-resize-x, .fsb-w-collapse")) return;
    openDragging = true;
    openMoved = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragStartTop = bookmarkTopPct;
    const rect = dock.getBoundingClientRect();
    dragStartRectLeft = rect.left;
    dragStartRectTop = rect.top;
    dock.style.transition = "none";
    widget.setPointerCapture?.(e.pointerId);
  };
  widget.onpointermove = (e) => {
    if (!openDragging) return;
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) openMoved = true;
    if (isPc) {
      if (!openMoved) return;
      const rect = dock.getBoundingClientRect();
      let nextL = Math.max(0, Math.min(window.innerWidth - Math.min(rect.width || 280, window.innerWidth - 20), Math.round(dragStartRectLeft + dx)));
      if (nextL <= 10) nextL = 0;
      const nextT = Math.max(8, Math.min(window.innerHeight - 64, Math.round(dragStartRectTop + dy)));
      dock.style.left = `${nextL}px`;
      dock.style.top = `${nextT}px`;
      dock.classList.toggle("is-floating", nextL > 8);
      return;
    }
    if (Math.abs(dy) > 4 && Math.abs(dy) >= Math.abs(dx)) {
      const deltaPct = (dy / Math.max(300, window.innerHeight)) * 100;
      bookmarkTopPct = Math.max(8, Math.min(82, dragStartTop + deltaPct));
      dock.style.top = `${bookmarkTopPct}dvh`;
    }
  };
  widget.onpointerup = (e) => {
    if (!openDragging) return;
    openDragging = false;
    dock.style.transition = "";
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;
    if (!isPc && dx < -40 && Math.abs(dy) < 40) {
      justExpandedAt = Date.now();
      widgetCollapsed = true;
      inlineTalkOpen = false;
      waitPanelOpen = false;
      saveBookmarkState();
      playSfx("flip");
      renderMemoryWidget();
      return;
    }
    if (openMoved) {
      justExpandedAt = Date.now();
      if (isPc) {
        const rect = dock.getBoundingClientRect();
        try {
          localStorage.setItem("fsb_dock_pos_pc_v1", JSON.stringify({
            leftPx: Math.round(rect.left <= 10 ? 0 : rect.left),
            topPx: Math.round(rect.top),
          }));
        } catch {}
      } else {
        saveBookmarkState();
      }
    }
  };
  widget.onpointercancel = () => {
    openDragging = false;
    dock.style.transition = "";
  };

  widget.onclick = async (e) => {
    if (Date.now() - justExpandedAt < 300 || e.target.closest(".fsb-dock-resize-x")) {
      e.stopPropagation();
      return;
    }
    if (e.target.closest(".fsb-w-photo-wrap")) {
      e.stopPropagation();
      openPhotoLightbox(charKey);
      return;
    }
    if (e.target.closest(".fsb-w-pick-toggle")) {
      e.stopPropagation();
      playSfx("blip");
      const fresh = extractLastTurnHighlights();
      if (!waitData || (fresh && waitData.mesid !== fresh.mesid)) {
        waitData = fresh;
      }
      waitPanelOpen = !waitPanelOpen;
      renderWaitHighlightPanel(widget, charKey, displayName);
      if (waitPanelOpen && waitData) evaluateWaitNarrations(waitData);
      return;
    }
    if (e.target.closest(".fsb-w-talk-toggle")) {
      e.stopPropagation();
      playSfx("blip");
      inlineTalkOpen = !inlineTalkOpen;
      renderInlineTalkPanel(widget, charKey, displayName);
      if (inlineTalkOpen) document.getElementById("fsb_w_talk_input")?.focus();
      return;
    }
    if (e.target.closest(".fsb-w-whisper")) {
      e.stopPropagation();
      const wBtn = e.target.closest(".fsb-w-whisper");
      const jobKey = `bar_whisper:${charKey}`;
      const job = beginCancellableJob(jobKey, () => {
        wBtn.textContent = "💬";
      });
      if (!job) return;
      playSfx("blip");
      wBtn.textContent = "⏳";
      try {
        const w = await generateWhisperFromChat(charKey);
        if (job.cancelled) return;
        if (w) {
          const st = loadStore();
          const en = getCharEntry(st, charKey);
          en.lastWhisper = w;
          en.talkHistory = [];
          saveStore(st);
          isGeneratingNow = false;
          playSfx("next");
        }
      } catch (err) {
        if (!job.cancelled) toastr?.error?.(err?.message || "속마음을 불러오지 못했습니다.");
      } finally {
        finishCancellableJob(jobKey, job);
        if (!job.cancelled) renderMemoryWidget();
      }
      return;
    }
    if (e.target.closest(".fsb-w-collapse")) {
      e.stopPropagation();
      playSfx("flip");
      widgetCollapsed = true;
      inlineTalkOpen = false;
      waitPanelOpen = false;
      saveBookmarkState();
      renderMemoryWidget();
      return;
    }
    playSfx("open");
    if (entry.pendingNotice) {
      const st = loadStore();
      const en = getCharEntry(st, charKey);
      en.pendingNotice = "";
      saveStore(st);
      openScrapbookModal("diary");
    } else {
      openScrapbookModal("cards");
    }
  };
}

function extractLastTurnHighlights() {
  if (!Array.isArray(chat) || chat.length === 0) return null;
  let lastIdx = -1;
  for (let i = chat.length - 1; i >= 0; i--) {
    const m = chat[i];
    if (!m || m.is_user || !m.mes) continue;
    // 생성 중인 마지막 빈/스트리밍 메시지("...")는 건너뛰고 직전 완성 턴을 잡음
    if (isGeneratingNow && i === chat.length - 1) continue;
    const stripped = stripInfoBlocks(m.mes).trim();
    if (!stripped || stripped === "..." || stripped.length < 15) continue;
    lastIdx = i;
    break;
  }
  if (lastIdx < 0) return null;

  const fullOrig = String(chat[lastIdx].mes || "").trim();
  const cacheKey = `${lastIdx}:${fullOrig.length}`;
  if (waitHighlightCache.has(cacheKey)) {
    return waitHighlightCache.get(cacheKey);
  }
  const cleanOrig = stripInfoBlocks(fullOrig) || fullOrig;
  let cleanTrans = "";
  const mesEl = document.querySelector(`#chat .mes[mesid="${lastIdx}"]`);
  if (mesEl) {
    const clone = mesEl.querySelector(".mes_text")?.cloneNode(true);
    if (clone) {
      clone.querySelectorAll('style, script, details, .glm_info_block, pre, .status, [class*="info" i], [class*="status" i], [class*="inner" i], [class*="scene" i], [class*="hud" i]').forEach((el) => el.remove());
      const domText = stripInfoBlocks(clone.innerText || "");
      if (domText && domText !== cleanOrig) cleanTrans = domText;
    }
  }

  const origQuotes = Array.from(cleanOrig.matchAll(/["“”]([^"“”\n]{4,})["“”]/g)).map((m) => m[0]);
  const transQuotes = cleanTrans
    ? Array.from(cleanTrans.matchAll(/["“”]([^"“”\n]{4,})["“”]/g)).map((m) => m[0])
    : [];

  const seenDlg = new Set();
  const dialogues = [];
  const srcQuotes = transQuotes.length ? transQuotes : origQuotes;
  srcQuotes.forEach((q, idx) => {
    const key = q.replace(/\s+/g, " ").trim();
    if (!key || seenDlg.has(key)) return;
    seenDlg.add(key);
    const matchedOrig = transQuotes.length
      ? origQuotes.length === transQuotes.length
        ? origQuotes[idx]
        : ""
      : q;
    dialogues.push({
      key: `${lastIdx}:d:${idx}`,
      display: q,
      originalText: matchedOrig || (transQuotes.length ? "" : q),
      translatedText: transQuotes.length ? q : "",
      aiPick: false,
    });
  });

  const origParas = cleanOrig.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const transParas = cleanTrans ? cleanTrans.split(/\n+/).map((p) => p.trim()).filter(Boolean) : [];
  const srcParas = transParas.length ? transParas : origParas;
  const narrationCandidates = [];
  srcParas.forEach((p, idx) => {
    if (/["“”][^"“”\n]{4,}["“”]/.test(p)) return;
    if (p.length < 24) return;
    let matchedOrig = "";
    if (transParas.length) {
      if (origParas.length === transParas.length) {
        matchedOrig = origParas[idx] || "";
      } else if (origParas.length > 0) {
        const oi = Math.round((idx * Math.max(0, origParas.length - 1)) / Math.max(1, transParas.length - 1));
        matchedOrig = origParas[oi] || "";
      }
    } else {
      matchedOrig = p;
    }
    narrationCandidates.push({
      key: `${lastIdx}:n:${idx}`,
      display: p,
      originalText: matchedOrig,
      translatedText: transParas.length ? p : "",
      aiPick: true,
    });
  });

  const result = {
    mesid: lastIdx,
    cacheKey,
    dialogues,
    narrationCandidates,
    narrations: [],
    narrationStatus: narrationCandidates.length ? "loading" : "empty",
  };
  waitHighlightCache.set(cacheKey, result);
  return result;
}

function evaluateWaitNarrations(data) {
  if (!data || data.narrationStatus !== "loading") return;
  const snapshotMesid = data.mesid;
  pickStandoutNarrationIndices(data.narrationCandidates)
    .then((idxs) => {
      if (!waitData || waitData.mesid !== snapshotMesid) return;
      waitData.narrations = idxs.map((i) => data.narrationCandidates[i]).filter(Boolean);
      waitData.narrationStatus = waitData.narrations.length ? "done" : "empty";
      renderMemoryWidget();
    })
    .catch(() => {
      if (!waitData || waitData.mesid !== snapshotMesid) return;
      waitData.narrations = [];
      waitData.narrationStatus = "empty";
      renderMemoryWidget();
    });
}

function renderWaitHighlightPanel(widget, charKey, displayName) {
  const old = document.getElementById("fsb_wait_panel");
  if (!waitPanelOpen || !widget?.parentElement) {
    old?.remove();
    return;
  }
  if (!waitData) waitData = extractLastTurnHighlights();
  if (!waitData || (!waitData.dialogues.length && !waitData.narrationCandidates?.length)) {
    old?.remove();
    return;
  }

  if (waitTab === "dialogue" && !waitData.dialogues.length && waitData.narrations.length) {
    waitTab = "narration";
  }
  const items = waitTab === "dialogue" ? waitData.dialogues : waitData.narrations;
  const narBadgeCount = waitData.narrationStatus === "loading" ? "…" : waitData.narrations.length;
  const emptyMsg =
    waitTab === "narration"
      ? waitData.narrationStatus === "loading"
        ? "⏳ 명서술이 있는지 살펴보는 중..."
        : "이 턴은 평범한 전개라서 따로 추천할 명서술이 없어요!"
      : "이 턴에는 추출된 대사가 없어요.";

  const panelHint =
    waitTab === "dialogue" ? "방금 턴 대사 전체 · 눌러서 전문 보기/담기" : "AI가 여운 있는 문장만 골라 추천해요";

  const panel = old || document.createElement("div");
  panel.id = "fsb_wait_panel";
  panel.innerHTML = `
    <div class="fsb_wait_head">
      <div class="fsb_wait_tabs">
        <button type="button" class="menu_button fsb_mini_btn ${waitTab === "dialogue" ? "active" : ""}" data-wtab="dialogue">💬 대사 전체 (${waitData.dialogues.length})</button>
        <button type="button" class="menu_button fsb_mini_btn ${waitTab === "narration" ? "active" : ""}" data-wtab="narration">✨ AI 명서술 추천 (${narBadgeCount})</button>
      </div>
      <button type="button" class="fsb-w-icon-btn" id="fsb_wait_close" title="접기">✕</button>
    </div>
    <div class="fsb_hint" style="font-size:0.73em;line-height:1.2;margin-top:-2px;">${panelHint}</div>
    <div class="fsb_wait_cards">
      ${
        items.length === 0
          ? `<div class="fsb_hint" style="padding:6px 4px;font-size:0.86em;">${emptyMsg}</div>`
          : items
              .map((it) => {
                const isSaved = waitSavedKeys.has(it.key);
                return `
                  <div class="fsb_wait_card ${it.aiPick ? "ai-pick" : ""}" data-key="${escapeHtml(it.key)}">
                    <div class="fsb_wait_card_text" data-key="${escapeHtml(it.key)}" title="눌러서 전체 내용 보기">
                      ${it.aiPick ? `<span class="fsb_wait_badge">⭐</span> ` : ""}${escapeHtml(it.display)}
                    </div>
                    <button type="button" class="menu_button fsb_mini_btn fsb_wait_save_btn ${isSaved ? "saved" : ""}" data-key="${escapeHtml(it.key)}" ${isSaved ? "disabled" : ""}>
                      ${isSaved ? "✅ 저장됨" : "💌 담기"}
                    </button>
                  </div>
                `;
              })
              .join("")
      }
    </div>
  `;

  if (!old) {
    const talkEl = document.getElementById("fsb_inline_talk_panel");
    const anchor = talkEl && talkEl.parentElement === widget.parentElement ? talkEl : widget;
    widget.parentElement.insertBefore(panel, anchor.nextSibling);
  }

  panel.querySelectorAll("[data-wtab]").forEach((btn) => {
    btn.onclick = () => {
      playSfx("blip");
      waitTab = btn.getAttribute("data-wtab");
      renderWaitHighlightPanel(widget, charKey, displayName);
    };
  });

  panel.querySelector("#fsb_wait_close").onclick = () => {
    playSfx("blip");
    waitPanelOpen = false;
    panel.remove();
  };

  const saveWaitItem = (k) => {
    const found = items.find((x) => x.key === k);
    if (!found || waitSavedKeys.has(k)) return;
    const st = loadStore();
    const en = getCharEntry(st, charKey);
    en.scraps.unshift({
      id: `sc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      mesid: waitData.mesid,
      originalText: found.originalText || found.display,
      translatedText: found.translatedText || "",
      tags: [waitTab === "dialogue" ? "#명대사" : "#명서술"],
      memo: "",
      createdAt: Date.now(),
      chatId: getCurrentChatId(),
    });
    saveStore(st);
    waitSavedKeys.add(k);
    playSfx("save");
    toastr?.success?.(`${displayName}의 ${waitTab === "dialogue" ? "명대사" : "명서술"}를 노트에 담았어요!`);
    renderMemoryWidget();
    injectMessageButtons();
  };

  panel.querySelectorAll(".fsb_wait_card_text").forEach((el) => {
    el.onclick = async (e) => {
      e.stopPropagation();
      const k = el.getAttribute("data-key");
      const found = items.find((x) => x.key === k);
      if (!found) return;
      playSfx("blip");
      const isSaved = waitSavedKeys.has(k);
      const primary = String(found.translatedText || found.originalText || found.display || "").trim();
      const secondary = found.translatedText && found.originalText ? String(found.originalText).trim() : "";
      const box = document.createElement("div");
      box.className = "fsb_pov_popup";
      box.innerHTML = `
        <div style="font-weight:700;font-size:0.95em;">${waitTab === "dialogue" ? "💬 대사 전체 보기" : "✨ 명서술 전체 보기"}</div>
        <div class="fsb_pov_popup_body">${escapeHtml(primary)}${secondary ? `<hr style="opacity:0.2;margin:10px 0;" /><div style="opacity:0.75;font-size:0.9em;">${escapeHtml(secondary)}</div>` : ""}</div>
      `;
      const ok = await callGenericPopup(box, POPUP_TYPE.CONFIRM, "", {
        okButton: isSaved ? "✅ 이미 저장됨" : "💌 담기",
        cancelButton: "닫기",
        allowOutsideClick: true,
      });
      if (ok && !isSaved) {
        saveWaitItem(k);
      }
    };
  });

  panel.querySelectorAll(".fsb_wait_save_btn").forEach((btn) => {
    btn.onclick = () => {
      saveWaitItem(btn.getAttribute("data-key"));
    };
  });
}

function renderInlineTalkPanel(widget, charKey, displayName) {
  const old = document.getElementById("fsb_inline_talk_panel");
  if (!inlineTalkOpen || !widget?.parentElement) {
    old?.remove();
    return;
  }
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const history = entry.talkHistory || [];

  const panel = old || document.createElement("div");
  panel.id = "fsb_inline_talk_panel";
  panel.innerHTML = `
    <div class="fsb_mini_talk_head">
      <span>💬 미니토크 ${history.length > 0 ? `(${history.length})` : ""}</span>
      <div style="display:flex;align-items:center;gap:4px;">
        ${history.length >= 2 && history[history.length - 1]?.role !== "user" ? `<button type="button" class="fsb-w-icon-btn" id="fsb_w_talk_reroll" title="마지막 대답 리롤">🔄</button>` : ""}
        ${history.length > 0 ? `<button type="button" class="fsb-w-icon-btn" id="fsb_w_talk_clear" title="미니토크 기록 비우기">🧹</button>` : ""}
        <button type="button" class="fsb-w-icon-btn" id="fsb_w_talk_close" title="미니토크 닫기">✕</button>
      </div>
    </div>
    ${
      history.length > 0
        ? `<div class="fsb_talk_log" id="fsb_w_talk_log">
            ${history
              .slice(-20)
              .map(
                (t) => `<div class="fsb_talk_line ${t.role === "user" ? "user" : "char"}">${escapeHtml(t.text)}</div>`
              )
              .join("")}
          </div>`
        : ""
    }
    <div class="fsb_talk_input_row">
      <input id="fsb_w_talk_input" class="text_pole" type="text" placeholder="여기서 바로 말 걸기 (본편 반영 X)" style="flex:1;" />
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_w_talk_send">전송</button>
    </div>
    <div class="fsb_talk_resize_handle" id="fsb_w_talk_resize" title="위아래로 당겨 크기 조절"></div>
  `;
  if (!old) {
    widget.parentElement.insertBefore(panel, widget.nextSibling);
  }
  const closeBtn = panel.querySelector("#fsb_w_talk_close");
  if (closeBtn) {
    closeBtn.onclick = () => {
      playSfx("blip");
      inlineTalkOpen = false;
      panel.remove();
    };
  }
  const logEl = panel.querySelector("#fsb_w_talk_log");
  const savedTalkH = Number(localStorage.getItem("fsb_talk_height_v1")) || 0;
  if (logEl) {
    if (savedTalkH >= 60) {
      logEl.style.maxHeight = `${savedTalkH}px`;
      logEl.style.height = `${savedTalkH}px`;
    }
    logEl.scrollTop = logEl.scrollHeight;
  }

  const resizeHandle = panel.querySelector("#fsb_w_talk_resize");
  if (resizeHandle) {
    let resizing = false;
    let startY = 0;
    let startH = savedTalkH >= 60 ? savedTalkH : logEl ? logEl.offsetHeight || 112 : 112;
    let curH = startH;
    resizeHandle.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      resizing = true;
      startY = e.clientY;
      startH = logEl ? logEl.offsetHeight || startH : startH;
      curH = startH;
      resizeHandle.setPointerCapture?.(e.pointerId);
    };
    resizeHandle.onpointermove = (e) => {
      if (!resizing) return;
      e.stopPropagation();
      const maxAllow = Math.max(180, Math.floor(window.innerHeight * 0.45));
      curH = Math.max(60, Math.min(maxAllow, Math.round(startH + (e.clientY - startY))));
      if (logEl) {
        logEl.style.maxHeight = `${curH}px`;
        logEl.style.height = `${curH}px`;
      }
    };
    const endResize = (e) => {
      if (!resizing) return;
      e?.stopPropagation?.();
      resizing = false;
      try {
        localStorage.setItem("fsb_talk_height_v1", String(curH));
      } catch {}
    };
    resizeHandle.onpointerup = endResize;
    resizeHandle.onpointercancel = endResize;
  }

  const rerollBtn = panel.querySelector("#fsb_w_talk_reroll");
  if (rerollBtn) {
    rerollBtn.onclick = () =>
      rerollLastMiniTalk(charKey, rerollBtn, () => {
        renderInlineTalkPanel(widget, charKey, displayName);
      });
  }

  const clearBtn = panel.querySelector("#fsb_w_talk_clear");
  if (clearBtn) {
    clearBtn.onclick = () => {
      playSfx("blip");
      const st = loadStore();
      const en = getCharEntry(st, charKey);
      en.talkHistory = [];
      saveStore(st);
      renderInlineTalkPanel(widget, charKey, displayName);
    };
  }

  const inp = panel.querySelector("#fsb_w_talk_input");
  const sendBtn = panel.querySelector("#fsb_w_talk_send");
  const doSend = async () => {
    const jobKey = `bar_talk:${charKey}`;
    if (aiJobMap.has(jobKey)) {
      beginCancellableJob(jobKey, () => {
        const stR = loadStore();
        const enR = getCharEntry(stR, charKey);
        if (enR.talkHistory.length && enR.talkHistory[enR.talkHistory.length - 1].role === "user") {
          enR.talkHistory.pop();
          saveStore(stR);
        }
        renderInlineTalkPanel(widget, charKey, displayName);
      });
      return;
    }
    const txt = inp?.value?.trim();
    if (!txt || !sendBtn) return;
    const job = beginCancellableJob(jobKey);
    if (!job) return;
    playSfx("blip");
    inp.value = "";
    sendBtn.textContent = "⏳ 취소";
    const st1 = loadStore();
    const en1 = getCharEntry(st1, charKey);
    en1.talkHistory.push({ role: "user", text: txt });
    saveStore(st1);
    try {
      const reply = await replyMiniTalk(charKey, txt, en1.talkHistory.slice(0, -1));
      if (job.cancelled) return;
      if (reply) {
        const st2 = loadStore();
        const en2 = getCharEntry(st2, charKey);
        en2.talkHistory.push({ role: "assistant", text: reply });
        if (en2.talkHistory.length > 20) en2.talkHistory = en2.talkHistory.slice(-20);
        saveStore(st2);
        playSfx("next");
      }
    } catch (err) {
      if (!job.cancelled) toastr?.error?.(err?.message || "대답을 불러오지 못했습니다.");
    } finally {
      finishCancellableJob(jobKey, job);
      if (!job.cancelled) {
        renderInlineTalkPanel(widget, charKey, displayName);
        document.getElementById("fsb_w_talk_input")?.focus();
      }
    }
  };
  if (sendBtn) sendBtn.onclick = doSend;
  if (inp) {
    inp.onkeydown = (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        doSend();
      }
    };
  }
}

let isGeneratingNow = false;
let genSafetyTimer = null;

function showGenBadge() {
  if (widgetCollapsed) return;
  isGeneratingNow = true;
  waitReactionText = "";
  const charKey = getCurrentCharKey();
  waitData = extractLastTurnHighlights();
  if (waitData && (waitData.dialogues.length || waitData.narrationCandidates?.length)) {
    waitPanelOpen = true;
    widgetCollapsed = false;
  }
  if (genSafetyTimer) clearTimeout(genSafetyTimer);
  genSafetyTimer = setTimeout(() => {
    isGeneratingNow = false;
    renderMemoryWidget();
  }, 90000);
  renderMemoryWidget();

  if (charKey) {
    generateInputReaction(charKey)
      .then((txt) => {
        if (!txt || !isGeneratingNow) return;
        waitReactionText = txt;
        renderMemoryWidget();
      })
      .catch(() => {});

    if (waitData) {
      evaluateWaitNarrations(waitData);
    }
  }
}

function removeGenBadge() {
  if (genSafetyTimer) {
    clearTimeout(genSafetyTimer);
    genSafetyTimer = null;
  }
  document.getElementById("fsb_gen_badge")?.remove();
  isGeneratingNow = false;
  renderMemoryWidget();
}

function isMessageScraped(entry, mesText, mesid = null) {
  if (!entry) return false;
  if (mesid !== null && entry.scraps.some((sc) => sc.mesid === mesid)) return true;
  if (!mesText) return false;
  const norm = mesText.replace(/\s+/g, " ").trim();
  return entry.scraps.some((sc) => {
    const orig = (sc.originalText || "").replace(/\s+/g, " ").trim();
    return orig && (norm === orig || norm.includes(orig) || orig.includes(norm));
  });
}

let lastChatSelection = { text: "", mesid: null, ts: 0 };
let floatScrapBtnTimer = null;

function hideFloatScrapBtn() {
  const btn = document.getElementById("fsb_float_scrap_btn");
  if (btn) btn.style.display = "none";
}

function getOrCreateFloatScrapBtn() {
  let btn = document.getElementById("fsb_float_scrap_btn");
  if (btn) return btn;
  btn = document.createElement("button");
  btn.id = "fsb_float_scrap_btn";
  btn.type = "button";
  btn.className = "fsb_float_scrap_btn";
  btn.textContent = "💌 이 문장 저장";
  btn.style.display = "none";
  btn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    captureChatSelection();
  });
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const selText = lastChatSelection.text;
    let mesid = lastChatSelection.mesid;
    hideFloatScrapBtn();
    const liveChat = getLiveChat();
    if (mesid == null || !liveChat[mesid]) {
      const sel = window.getSelection?.();
      const anchor = sel?.anchorNode;
      const el = anchor?.nodeType === 3 ? anchor.parentElement : anchor;
      const mesNode = el?.closest?.("#chat .mes");
      const fallbackId = Number(mesNode?.getAttribute("mesid"));
      if (!Number.isNaN(fallbackId)) mesid = fallbackId;
    }
    if (mesid == null || !selText) return;
    const mesEl = document.querySelector(`#chat .mes[mesid="${mesid}"]`);
    playSfx("open");
    openSaveScrapPopup(mesid, mesEl, selText);
  });
  document.body.appendChild(btn);
  return btn;
}

function positionFloatScrapBtn(sel) {
  try {
    if (!getSettings().showFloatSelectionBtn) {
      hideFloatScrapBtn();
      return;
    }
    if (!sel || sel.rangeCount === 0) {
      hideFloatScrapBtn();
      return;
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      hideFloatScrapBtn();
      return;
    }
    const btn = getOrCreateFloatScrapBtn();
    btn.style.display = "inline-flex";
    const btnW = btn.offsetWidth || 124;
    const left = Math.min(window.innerWidth - btnW - 10, Math.max(10, rect.left));
    let top = rect.bottom + 72;
    if (top + 42 > window.innerHeight) {
      top = Math.max(10, rect.top - 72);
    }
    btn.style.left = `${Math.round(left)}px`;
    btn.style.top = `${Math.round(top)}px`;
  } catch {}
}

function captureChatSelection() {
  try {
    const sel = window.getSelection?.();
    const txt = (sel?.toString() || "").trim();
    if (!txt || txt.length < 2) {
      hideFloatScrapBtn();
      return;
    }
    const anchorNode = sel?.anchorNode;
    const el = anchorNode?.nodeType === 3 ? anchorNode.parentElement : anchorNode;
    const mesNode = el?.closest?.("#chat .mes");
    const mesTextNode = el?.closest?.("#chat .mes .mes_text");
    if (!mesNode || !mesTextNode) {
      hideFloatScrapBtn();
      return;
    }
    const mesid = Number(mesNode.getAttribute("mesid"));
    if (!Number.isNaN(mesid)) {
      lastChatSelection = { text: txt, mesid, ts: Date.now() };
      positionFloatScrapBtn(sel);
    }
  } catch {}
}

if (typeof document !== "undefined" && !window.__fsbSelectionListenerBound) {
  window.__fsbSelectionListenerBound = true;
  document.addEventListener("selectionchange", () => {
    if (!getSettings().showFloatSelectionBtn) return;
    clearTimeout(floatScrapBtnTimer);
    floatScrapBtnTimer = setTimeout(captureChatSelection, 220);
  });
  let outDownX = 0;
  let outDownY = 0;
  let outCandidate = false;
  document.addEventListener("pointerdown", (e) => {
    if (widgetCollapsed || (!inlineTalkOpen && !waitPanelOpen)) {
      outCandidate = false;
      return;
    }
    const target = e.target;
    if (target?.closest?.("#fsb_bookmark_dock, .fsb_lightbox, .popup, dialog, .fsb_float_scrap_btn, #send_form, input, textarea, button, select, a, .fsb-mes-scrap-btn, .fsb-mes-pov-btn")) {
      outCandidate = false;
      return;
    }
    outCandidate = true;
    outDownX = e.clientX;
    outDownY = e.clientY;
  });
  document.addEventListener("pointerup", (e) => {
    setTimeout(captureChatSelection, 30);
    if (!outCandidate || widgetCollapsed) return;
    outCandidate = false;
    if (!inlineTalkOpen && !waitPanelOpen) return;
    if (Math.abs(e.clientX - outDownX) > 10 || Math.abs(e.clientY - outDownY) > 10) return;
    const selTxt = (window.getSelection?.()?.toString() || "").trim();
    if (selTxt.length > 0) return;
    inlineTalkOpen = false;
    waitPanelOpen = false;
    playSfx("blip");
    renderMemoryWidget();
  });
}

function injectMessageButtons() {
  const s = getSettings();
  if (!window.__fsbDrawerCollapseBound) {
    window.__fsbDrawerCollapseBound = true;
    document.addEventListener("click", (e) => {
      if (widgetCollapsed) return;
      const toggle = e.target?.closest?.("#top-settings-holder .drawer-toggle, #top-settings-holder .drawer-icon");
      if (!toggle) return;
      setTimeout(() => {
        const openedDrawer = document.querySelector("#top-settings-holder .drawer-content.openDrawer, #top-settings-holder .openDrawer");
        if (openedDrawer && !widgetCollapsed) {
          widgetCollapsed = true;
          inlineTalkOpen = false;
          waitPanelOpen = false;
          saveBookmarkState();
          renderMemoryWidget();
        }
      }, 60);
    });
  }

  const chatEl = document.getElementById("chat");
  if (!chatEl) return;

  if (!s.showMesButton) {
    chatEl.querySelectorAll(".fsb_scrap_btn").forEach((el) => el.remove());
    return;
  }

  const charKey = getCurrentCharKey();
  const store = loadStore();
  const entry = charKey ? store.chars[charKey] : null;
  const liveChat = getLiveChat();

  chatEl.querySelectorAll(".mes").forEach((mesEl) => {
    const mesid = Number(mesEl.getAttribute("mesid"));
    if (Number.isNaN(mesid) || !liveChat[mesid]) return;

    const btnHost = mesEl.querySelector(".extraMesButtons");
    if (!btnHost) return;

    let btn = btnHost.querySelector(".fsb_scrap_btn");
    if (!btn) {
      btn = document.createElement("div");
      btn.className = "mes_button fsb_scrap_btn";
      btn.innerHTML = `<span class="cat-emoji-icon">💌</span>`;
      btn.title = "정실노트에 저장";
      btn.addEventListener("pointerdown", () => captureChatSelection());
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const liveMesEl = e.currentTarget.closest(".mes") || mesEl;
        const liveMesId = Number(liveMesEl?.getAttribute("mesid"));
        playSfx("open");
        openSaveScrapPopup(Number.isNaN(liveMesId) ? mesid : liveMesId, liveMesEl);
      });
      btnHost.appendChild(btn);
    }

    let povBtn = btnHost.querySelector(".fsb_pov_btn");
    if (!povBtn && !liveChat[mesid].is_user) {
      povBtn = document.createElement("div");
      povBtn.className = "mes_button fsb_scrap_btn fsb_pov_btn";
      povBtn.innerHTML = `<span class="cat-emoji-icon">🪞</span>`;
      povBtn.title = "이 장면 캐릭터 내면 독백 보기";
      povBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const liveMesEl = e.currentTarget.closest(".mes") || mesEl;
        const liveMesId = Number(liveMesEl?.getAttribute("mesid"));
        playSfx("open");
        openPovMirrorPopup(Number.isNaN(liveMesId) ? mesid : liveMesId, e.currentTarget);
      });
      btnHost.appendChild(povBtn);
    }

    const scraped = isMessageScraped(entry, liveChat[mesid].mes || "", mesid);
    btn.classList.toggle("fsb_scraped", scraped);
  });
}

async function showPovResultPopup(charKey, displayName, mesid, initialText, initialMeta = null, savedPovId = null, initialOriginalText = "") {
  let generatedText = initialText || "";
  let generatedOriginalText = initialOriginalText || "";
  let showingOriginal = false;
  let meta = initialMeta || { summary: "", tags: [] };
  let activePovId = savedPovId || null;
  let deletedByUser = false;

  const box = document.createElement("div");
  box.className = "fsb_pov_popup";
  box.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <b>🪞 ${escapeHtml(displayName)}의 내면 독백</b>
        ${activePovId ? `<span style="font-size:0.78em;opacity:0.85;">✅ 자동 소장됨</span>` : ""}
      </div>
      <div class="fsb_btn_row">
        <button type="button" class="menu_button fsb_mini_btn" id="fsb_pov_orig_toggle" style="${generatedOriginalText ? "" : "display:none;"}">🔤 원문 보기</button>
        <button type="button" class="menu_button fsb_mini_btn" id="fsb_pov_ai_meta">✨ 상황·태그 자동추천</button>
        <button type="button" class="menu_button fsb_mini_btn" id="fsb_pov_regen">🔄 다시 쓰기</button>
        <button type="button" class="menu_button fsb_mini_btn" id="fsb_pov_fs">⛶ 크게 보기</button>
        ${activePovId ? `<button type="button" class="menu_button fsb_mini_btn" id="fsb_pov_delete">🗑️ 소장 취소</button>` : ""}
      </div>
    </div>
    <div class="fsb_pov_meta_inputs">
      <input id="fsb_pov_summary" class="text_pole" type="text" placeholder="그때 상황 한 줄 (예: 새벽 침실, 잠든 옆을 지키던 순간)" value="${escapeHtml(meta.summary || "")}" />
      <input id="fsb_pov_tags" class="text_pole" type="text" placeholder="태그 (예: #새벽 #속마음, 쉼표 구분)" value="${escapeHtml((meta.tags || []).join(" "))}" />
    </div>
    <div class="fsb_pov_popup_body" id="fsb_pov_body">${escapeHtml(generatedText)}</div>
  `;

  const origToggleBtn = box.querySelector("#fsb_pov_orig_toggle");
  if (origToggleBtn) {
    origToggleBtn.onclick = () => {
      if (!generatedOriginalText) return;
      playSfx("blip");
      showingOriginal = !showingOriginal;
      const bodyEl = box.querySelector("#fsb_pov_body");
      if (bodyEl) bodyEl.textContent = showingOriginal ? generatedOriginalText : generatedText;
      origToggleBtn.textContent = showingOriginal ? "🇰🇷 번역 보기" : "🔤 원문 보기";
    };
  }

  box.querySelector("#fsb_pov_fs").onclick = (e) => {
    playSfx("blip");
    const popupEl = box.closest("dialog, .popup, popup");
    if (!popupEl) return;
    const isFull = popupEl.classList.toggle("fsb_fullscreen_popup");
    e.currentTarget.textContent = isFull ? "🗗 원래 크기" : "⛶ 크게 보기";
  };

  const delBtn = box.querySelector("#fsb_pov_delete");
  if (delBtn) {
    delBtn.onclick = () => {
      if (!activePovId) return;
      const st = loadStore();
      const en = getCharEntry(st, charKey);
      const beforeLen = en.diaries.length;
      en.diaries = en.diaries.filter((d) => d.id !== activePovId);
      if (en.diaries.length !== beforeLen) {
        saveStore(st);
      }
      deletedByUser = true;
      activePovId = null;
      playSfx("blip");
      toastr?.info?.("내면 독백 소장을 취소했어요.");
      const popupEl = box.closest("dialog, .popup, popup");
      const cancelBtn = popupEl?.querySelector?.(".popup-button-cancel");
      if (cancelBtn) cancelBtn.click();
      else popupEl?.close?.();
    };
  }

  const sumInput = box.querySelector("#fsb_pov_summary");
  const tagInput = box.querySelector("#fsb_pov_tags");

  box.querySelector("#fsb_pov_ai_meta").onclick = async (e) => {
    const btn = e.currentTarget;
    const jobKey = `pov_meta:${charKey}:${mesid}`;
    const job = beginCancellableJob(jobKey, () => {
      btn.textContent = "✨ 상황·태그 자동추천";
    });
    if (!job) return;
    playSfx("blip");
    btn.textContent = "⏳ 취소";
    try {
      const res = await summarizePovMeta(displayName, generatedText);
      if (job.cancelled) return;
      if (res.summary && sumInput) sumInput.value = res.summary;
      if (res.tags?.length && tagInput) tagInput.value = res.tags.join(" ");
    } finally {
      finishCancellableJob(jobKey, job);
      if (!job.cancelled) btn.textContent = "✨ 상황·태그 자동추천";
    }
  };

  box.querySelector("#fsb_pov_regen").onclick = async (e) => {
    const regenBtn = e.currentTarget;
    const bodyEl = box.querySelector("#fsb_pov_body");
    const prevBody = bodyEl ? bodyEl.textContent : "";
    const jobKey = `pov_regen:${charKey}:${mesid}`;
    const job = beginCancellableJob(jobKey, () => {
      regenBtn.textContent = "🔄 다시 쓰기";
      if (bodyEl) bodyEl.textContent = prevBody;
    });
    if (!job) return;
    playSfx("blip");
    regenBtn.textContent = "⏳ 취소";
    if (bodyEl) bodyEl.textContent = `⏳ ${displayName}의 1인칭 속마음을 다시 쓰는 중입니다... (다시 누르면 취소)`;
    try {
      const nextRes = await generatePovMirror(charKey, mesid);
      if (job.cancelled) return;
      generatedText = nextRes?.content || "";
      generatedOriginalText = nextRes?.originalContent || "";
      showingOriginal = false;
      if (origToggleBtn) {
        origToggleBtn.style.display = generatedOriginalText ? "" : "none";
        origToggleBtn.textContent = "🔤 원문 보기";
      }
      if (bodyEl) bodyEl.textContent = generatedText || "내용을 생성하지 못했습니다.";
      if (activePovId && generatedText) {
        const st = loadStore();
        const en = getCharEntry(st, charKey);
        const found = en.diaries.find((d) => d.id === activePovId);
        if (found) {
          found.content = generatedText;
          found.originalContent = generatedOriginalText;
          saveStore(st);
        }
      }
      playSfx("next");
    } catch (err) {
      if (!job.cancelled && bodyEl) bodyEl.textContent = `생성 실패: ${err?.message || "오류"}`;
    } finally {
      finishCancellableJob(jobKey, job);
      if (!job.cancelled) regenBtn.textContent = "🔄 다시 쓰기";
    }
  };

  const saveIt = await callGenericPopup(box, POPUP_TYPE.CONFIRM, "", {
    okButton: activePovId ? "💾 제목·태그 저장" : "📖 내면 독백에 소장하기",
    cancelButton: "닫기",
    wide: true,
  });

  if (saveIt && !deletedByUser && generatedText) {
    const summaryVal = sumInput?.value?.trim() || "";
    const tagsVal = (tagInput?.value || "")
      .split(/[,\s]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => (t.startsWith("#") ? t : `#${t}`));
    const msg = getLiveChat()?.[mesid];
    const detectedTs = parseMessageSendDate(msg);
    const st = loadStore();
    const en = getCharEntry(st, charKey);
    const existing = activePovId ? en.diaries.find((d) => d.id === activePovId) : null;
    if (existing) {
      existing.title = summaryVal || `${displayName}의 내면 독백`;
      existing.summary = summaryVal;
      existing.tags = tagsVal;
      existing.content = generatedText;
      existing.originalContent = generatedOriginalText;
      saveStore(st);
      playSfx("save");
      toastr?.success?.("내면 독백 제목·태그를 저장했어요!");
    } else {
      en.diaries.unshift({
        id: `pov_${Date.now()}`,
        kind: "pov",
        title: summaryVal || `${displayName}의 내면 독백`,
        summary: summaryVal,
        tags: tagsVal,
        content: generatedText,
        originalContent: generatedOriginalText,
        turn: en.totalTurnsSeen,
        createdAt: detectedTs || Date.now(),
        chatId: getCurrentChatId(),
      });
      saveStore(st);
      playSfx("save");
      toastr?.success?.("[일기·연대기 → 내면 독백]에 소장했어요!");
    }
  }
}

const povInFlightMap = new Map();

async function openPovMirrorPopup(mesid, btnEl) {
  const iconEl = btnEl?.querySelector?.(".cat-emoji-icon") || btnEl;
  const charKey = getCurrentCharKey();
  const liveChat = getLiveChat();
  let resolvedMesId = Number(mesid);
  if ((!Number.isFinite(resolvedMesId) || !liveChat[resolvedMesId]) && btnEl) {
    const domId = Number(btnEl.closest?.(".mes")?.getAttribute("mesid"));
    if (!Number.isNaN(domId)) resolvedMesId = domId;
  }
  if (!charKey || !liveChat[resolvedMesId]) {
    toastr?.info?.("캐릭터 채팅방에서만 사용할 수 있어요.");
    return;
  }
  mesid = resolvedMesId;
  const jobKey = `${charKey}:${mesid}`;
  const existingJob = povInFlightMap.get(jobKey);
  if (existingJob) {
    if (Date.now() - existingJob.startedAt < 600) return;
    existingJob.cancelled = true;
    povInFlightMap.delete(jobKey);
    if (iconEl) iconEl.textContent = "🪞";
    playSfx("blip");
    toastr?.info?.("내면 독백 생성을 취소했어요.");
    return;
  }

  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const displayName = getDisplayName(entry);

  const job = { cancelled: false, startedAt: Date.now() };
  povInFlightMap.set(jobKey, job);
  if (iconEl) iconEl.textContent = "⏳";
  toastr?.info?.(`🪞 ${displayName}의 내면 독백을 뒤에서 작성 중이에요! (거울 아이콘을 다시 누르면 취소)`);

  try {
    const povRes = await generatePovMirror(charKey, mesid);
    if (job.cancelled) return;
    const text = povRes?.content || "";
    const origText = povRes?.originalContent || "";
    if (!text) {
      if (iconEl) iconEl.textContent = "🪞";
      toastr?.warning?.("내면 독백을 생성하지 못했습니다.");
      return;
    }
    const meta = await summarizePovMeta(displayName, text);
    if (job.cancelled) return;

    // 생성 완료 즉시 자동 소장 (알림을 놓치거나 팝업을 닫아도 안전하게 보존)
    const msg = getLiveChat()?.[mesid];
    const detectedTs = parseMessageSendDate(msg);
    const povId = `pov_${Date.now()}`;
    const st = loadStore();
    const en = getCharEntry(st, charKey);
    en.diaries.unshift({
      id: povId,
      kind: "pov",
      title: meta?.summary || `${displayName}의 내면 독백`,
      summary: meta?.summary || "",
      tags: Array.isArray(meta?.tags) ? meta.tags : [],
      content: text,
      originalContent: origText,
      turn: en.totalTurnsSeen,
      createdAt: detectedTs || Date.now(),
      chatId: getCurrentChatId(),
    });
    saveStore(st);

    if (iconEl) iconEl.textContent = "🪞";
    playSfx("save");
    if (typeof toastr !== "undefined") {
      toastr.success(
        `🪞 ${displayName}의 내면 독백 자동 소장 완료! (클릭해서 읽기)`,
        "",
        {
          timeOut: 15000,
          extendedTimeOut: 5000,
          onclick: () => showPovResultPopup(charKey, displayName, mesid, text, meta, povId, origText),
        }
      );
    } else {
      showPovResultPopup(charKey, displayName, mesid, text, meta, povId, origText);
    }
  } catch (err) {
    if (job.cancelled) return;
    if (iconEl) iconEl.textContent = "🪞";
    toastr?.error?.(err?.message || "내면 독백 생성에 실패했습니다.");
  } finally {
    if (povInFlightMap.get(jobKey) === job) {
      povInFlightMap.delete(jobKey);
    }
  }
}

function stripInfoBlocks(text) {
  let out = String(text || "");
  out = out.replace(/<!--[\s\S]*?-->/g, "");
  out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  out = out.replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, "");
  out = out.replace(/<([a-z0-9_-]*(?:info|status|stat|hud|thought|inner|scene|ooc|think)[a-z0-9_-]*)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  out = out.replace(/\[\[([a-z0-9_-]*(?:info|status|stat|hud|thought|inner|scene|ooc|think|rp_status)[a-z0-9_-]*)\]\][\s\S]*?\[\[\/\1\]\]/gi, "");
  out = out.replace(/<\/?(?:small|inner_info|scene_info|status|infoblock|info|hud|stats|ooc|think|thought)\b[^>]*>/gi, "");
  out = out.replace(/```(?:status|info|hud|css|html|yaml|json|markdown)?[\s\S]*?```/gi, "");
  out = out.replace(/(?:^|\n)[┌╔╭][─═\s\S]*?[┘╝╯](?=\n|$)/g, "");
  out = out.replace(/(?:^|\n)\s*[❖◈◆■▶]\s*(?:I\s*N\s*N\s*E\s*R|S\s*C\s*E\s*N\s*E|S\s*T\s*A\s*T\s*U\s*S|I\s*N\s*F\s*O|내면|속마음|상태|정보)[\s\S]*$/i, "");
  out = out.replace(/(?:^|\n)\[(?:Status|Info|Stats|System|Inner|Scene|상태창|정보)[^\]]*\][\s\S]*$/i, "");
  out = out.replace(/(?:^|\n)\s*(?:📅\s*)?Date\s*:\s*[^\n]*(?:\n\s*(?:Time|Season|Weather|Temperature|Location|Action|[^\n]*Outfit|Inner\s*Thought|Mood|Affection)\s*:[^\n]*){2,}[\s\S]*$/i, "");
  out = out.replace(/(?:\n\s*[-*_]{3,}\s*)+$/g, "");
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function parseMessageSendDate(msg) {
  const raw = msg?.send_date;
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ts = raw < 1e12 ? raw * 1000 : raw;
    return ts > 946684800000 ? ts : null;
  }
  const s = String(raw).trim();
  if (!s) return null;
  if (/^\d{10,13}$/.test(s)) {
    const num = Number(s);
    const ts = num < 1e12 ? num * 1000 : num;
    return ts > 946684800000 ? ts : null;
  }
  // 한국어 SillyTavern 포맷: "2026년 7월 4일 오전 1:31"
  const ko = s.match(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일(?:\s*(오전|오후)?\s*(\d{1,2}):(\d{2}))?/);
  if (ko) {
    const y = Number(ko[1]);
    const m = Number(ko[2]) - 1;
    const d = Number(ko[3]);
    let hh = ko[5] ? Number(ko[5]) : 12;
    const mm = ko[6] ? Number(ko[6]) : 0;
    if (ko[4] === "오후" && hh < 12) hh += 12;
    if (ko[4] === "오전" && hh === 12) hh = 0;
    const dt = new Date(y, m, d, hh, mm, 0);
    if (!Number.isNaN(dt.getTime())) return dt.getTime();
  }
  // SillyTavern JSONL 포맷: "2026-7-4 @01h 31m 00s 000ms"
  const stFmt = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})\s*@\s*(\d{1,2})h\s*(\d{1,2})m(?:\s*(\d{1,2})s)?/);
  if (stFmt) {
    const dt = new Date(
      Number(stFmt[1]),
      Number(stFmt[2]) - 1,
      Number(stFmt[3]),
      Number(stFmt[4]),
      Number(stFmt[5]),
      Number(stFmt[6] || 0),
    );
    if (!Number.isNaN(dt.getTime())) return dt.getTime();
  }
  // 일반 Date.parse (예: "July 4, 2026 1:31 AM", ISO 등)
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed) && parsed > 946684800000) return parsed;
  return null;
}

function toDateInputValue(ts) {
  const dt = new Date(ts || Date.now());
  if (Number.isNaN(dt.getTime())) return "";
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function fromDateInputValue(str, fallbackTs) {
  const m = String(str || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return fallbackTs || Date.now();
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
  return Number.isNaN(dt.getTime()) ? fallbackTs || Date.now() : dt.getTime();
}

async function openSaveScrapPopup(mesid, mesEl, explicitSelectedText = "") {
  const charKey = getCurrentCharKey();
  const liveChat = getLiveChat();
  let resolvedMesId = Number(mesid);
  if ((!Number.isFinite(resolvedMesId) || !liveChat[resolvedMesId]) && mesEl) {
    const domId = Number(mesEl.getAttribute?.("mesid"));
    if (!Number.isNaN(domId)) resolvedMesId = domId;
  }
  if (!charKey || !liveChat[resolvedMesId]) {
    toastr?.info?.("캐릭터 채팅방에서만 저장할 수 있어요.");
    return;
  }

  mesid = resolvedMesId;
  const msg = liveChat[resolvedMesId];
  const fullOriginal = String(msg.mes || "").trim();
  const cleanOriginal = stripInfoBlocks(fullOriginal) || fullOriginal;
  const liveSel = (window.getSelection?.()?.toString() || "").trim();
  const cachedSel =
    lastChatSelection.mesid === mesid && Date.now() - lastChatSelection.ts < 60000
      ? lastChatSelection.text
      : "";
  const selectedText = explicitSelectedText || (liveSel.length >= 2 ? liveSel : cachedSel);

  let cleanTranslated = "";
  if (mesEl) {
    const clone = mesEl.querySelector(".mes_text")?.cloneNode(true);
    if (clone) {
      clone.querySelectorAll('style, script, details, .glm_info_block, pre, .status, [class*="info" i], [class*="status" i], [class*="inner" i], [class*="scene" i], [class*="hud" i]').forEach((el) => el.remove());
      const domText = stripInfoBlocks(clone.innerText || "");
      if (domText && domText !== cleanOriginal) {
        cleanTranslated = domText;
      }
    }
  }

  const origParas = cleanOriginal.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const transParas = cleanTranslated ? cleanTranslated.split(/\n+/).map((p) => p.trim()).filter(Boolean) : [];

  let initialOriginal = cleanOriginal;
  let initialTranslated = cleanTranslated;
  if (selectedText) {
    // 드래그로 직접 고른 문장일 때는 엉뚱한 문단/상태창이 섞이지 않게 선택 텍스트만 사용
    initialOriginal = selectedText;
    initialTranslated = "";
  }

  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const displayName = getDisplayName(entry);
  const initialSavedTags = getSavedTags();
  const selectedTags = new Set(initialSavedTags.includes("#명대사") ? ["#명대사"] : []);
  const detectedMsgTs = parseMessageSendDate(msg);
  const defaultDateVal = toDateInputValue(detectedMsgTs || Date.now());

  const wrap = document.createElement("div");
  wrap.className = "fsb_save_popup";
  wrap.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <b>💌 ${escapeHtml(displayName)} — 순간 저장</b>
      <span class="fsb_hint">${selectedText ? "드래그한 문장이 자동 선택됨" : "인포블럭 자동 제외됨"}</span>
    </div>

    <div class="fsb_btn_row">
      <button type="button" class="menu_button fsb_mini_btn fsb_pick_btn ${selectedText ? "" : "active"}" id="fsb_pick_clean">✨ 본문만 (인포블럭 제외)</button>
      <button type="button" class="menu_button fsb_mini_btn fsb_pick_btn" id="fsb_pick_full">📄 인포블럭 포함 전체</button>
      <button type="button" class="menu_button fsb_mini_btn fsb_pick_btn" id="fsb_pick_dlg">💬 대사만 추출</button>
      <button type="button" class="menu_button fsb_mini_btn fsb_pick_btn" id="fsb_pick_para">✂️ 문단 골라 담기</button>
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_trans_now">🌐 번역해서 담기</button>
    </div>

    <div class="fsb_para_picker" id="fsb_para_picker" style="display:none;"></div>

    <div class="fsb_field">
      <label for="fsb_save_orig">원문 / 간직할 문장</label>
      <textarea id="fsb_save_orig" class="text_pole" rows="5"></textarea>
    </div>

    <div class="fsb_field">
      <label for="fsb_save_trans">한글 번역 (선택)</label>
      <textarea id="fsb_save_trans" class="text_pole" rows="4" placeholder="번역본을 같이 남기려면 직접 적거나 위 [🌐 번역해서 담기]를 누르세요"></textarea>
    </div>

    <div class="fsb_field">
      <div class="fsb_tag_label_row">
        <label style="margin:0;">태그</label>
        <button type="button" class="menu_button fsb_mini_btn" id="fsb_save_tag_mgr">🏷️ 관리</button>
      </div>
      <div class="fsb_tag_chips" id="fsb_save_tag_chips"></div>
      <input id="fsb_save_custom_tag" class="text_pole" type="text" placeholder="직접 입력 (예: #고백 #비오는날, 자동 저장됨)" style="margin-top:4px;" />
    </div>

    <div class="fsb_field">
      <label for="fsb_save_memo">그날의 메모 (선택)</label>
      <input id="fsb_save_memo" class="text_pole" type="text" placeholder="예: 이 대사 보자마자 저장 눌렀다" />
    </div>
    <div class="fsb_field">
      <label for="fsb_save_date">대화 날짜 ${detectedMsgTs ? "<span class=\"fsb_hint\">(실제 대화 날짜 자동 인식됨)</span>" : "<span class=\"fsb_hint\" style=\"color:#d9534f;\">⚠️ 날짜 정보 없음 — 직접 수정 가능</span>"}</label>
      <input id="fsb_save_date" class="text_pole" type="date" value="${escapeHtml(defaultDateVal)}" />
    </div>
  `;

  const origTa = wrap.querySelector("#fsb_save_orig");
  const transTa = wrap.querySelector("#fsb_save_trans");
  const paraPicker = wrap.querySelector("#fsb_para_picker");
  origTa.value = initialOriginal;
  transTa.value = initialTranslated;

  const setActivePickBtn = (activeId) => {
    wrap.querySelectorAll(".fsb_pick_btn").forEach((b) => {
      b.classList.toggle("active", b.id === activeId);
    });
  };

  wrap.querySelector("#fsb_pick_clean").onclick = () => {
    playSfx("blip");
    setActivePickBtn("fsb_pick_clean");
    if (paraPicker) paraPicker.style.display = "none";
    origTa.value = cleanOriginal;
    if (cleanTranslated) transTa.value = cleanTranslated;
  };
  wrap.querySelector("#fsb_pick_full").onclick = () => {
    playSfx("blip");
    setActivePickBtn("fsb_pick_full");
    if (paraPicker) paraPicker.style.display = "none";
    origTa.value = fullOriginal;
  };
  wrap.querySelector("#fsb_pick_dlg").onclick = () => {
    playSfx("blip");
    const dlg = extractDialoguesOnly(cleanOriginal || fullOriginal);
    const dlgTr = cleanTranslated ? extractDialoguesOnly(cleanTranslated) : "";
    if (!dlg && !dlgTr) {
      toastr?.info?.("따옴표로 묶인 대사를 찾지 못했어요.");
      return;
    }
    setActivePickBtn("fsb_pick_dlg");
    if (paraPicker) paraPicker.style.display = "none";
    if (dlg) origTa.value = dlg;
    if (dlgTr) transTa.value = dlgTr;
  };
  wrap.querySelector("#fsb_pick_para").onclick = () => {
    playSfx("blip");
    const isOpen = paraPicker.style.display !== "none";
    if (isOpen) {
      paraPicker.style.display = "none";
      return;
    }
    setActivePickBtn("fsb_pick_para");
    const displayParas = transParas.length ? transParas : origParas;
    if (!displayParas.length) {
      toastr?.info?.("나눌 수 있는 문단이 없어요.");
      return;
    }
    const chosen = new Set();
    paraPicker.innerHTML = `
      <div class="fsb_hint" style="margin-bottom:4px;">원하는 문단만 터치하세요 (원문·한글번역 함께 골라집니다)</div>
      ${displayParas
        .map(
          (p, i) => `
          <div class="fsb_para_item" data-idx="${i}">
            <span class="fsb_para_check">☐</span>
            <span class="fsb_para_text">${escapeHtml(p)}</span>
          </div>`
        )
        .join("")}
    `;
    paraPicker.querySelectorAll(".fsb_para_item").forEach((item) => {
      item.onclick = () => {
        playSfx("blip");
        const idx = Number(item.getAttribute("data-idx"));
        if (chosen.has(idx)) {
          chosen.delete(idx);
          item.classList.remove("active");
          item.querySelector(".fsb_para_check").textContent = "☐";
        } else {
          chosen.add(idx);
          item.classList.add("active");
          item.querySelector(".fsb_para_check").textContent = "☑";
        }
        const sortedIdx = Array.from(chosen).sort((a, b) => a - b);
        if (!sortedIdx.length) {
          origTa.value = cleanOriginal;
          transTa.value = cleanTranslated;
          return;
        }
        if (transParas.length) {
          transTa.value = sortedIdx.map((i) => transParas[i]).filter(Boolean).join("\n\n");
          if (origParas.length === transParas.length) {
            origTa.value = sortedIdx.map((i) => origParas[i]).filter(Boolean).join("\n\n");
          } else {
            const mappedOrig = sortedIdx
              .map((i) => {
                const oi = Math.round((i * Math.max(0, origParas.length - 1)) / Math.max(1, transParas.length - 1));
                return origParas[oi];
              })
              .filter(Boolean);
            origTa.value = Array.from(new Set(mappedOrig)).join("\n\n");
          }
        } else {
          origTa.value = sortedIdx.map((i) => origParas[i]).filter(Boolean).join("\n\n");
        }
      };
    });
    paraPicker.style.display = "flex";
  };
  wrap.querySelector("#fsb_trans_now").onclick = async (e) => {
    const btn = e.currentTarget;
    const jobKey = `scrap_trans:${mesid}`;
    const job = beginCancellableJob(jobKey, () => {
      btn.textContent = "🌐 번역해서 담기";
    });
    if (!job) return;
    const src = origTa.value.trim();
    if (!src) {
      finishCancellableJob(jobKey, job);
      return;
    }
    playSfx("blip");
    btn.textContent = "⏳ 취소";
    try {
      const tr = await translateText(src);
      if (job.cancelled) return;
      if (tr) transTa.value = tr;
      playSfx("next");
    } catch (err) {
      if (!job.cancelled) toastr?.error?.(err?.message || "번역에 실패했습니다.");
    } finally {
      finishCancellableJob(jobKey, job);
      if (!job.cancelled) btn.textContent = "🌐 번역해서 담기";
    }
  };

  const saveTagChipsEl = wrap.querySelector("#fsb_save_tag_chips");
  const renderSaveTagChips = () => {
    const tags = getSavedTags();
    saveTagChipsEl.innerHTML = tags.length
      ? tags.map((t) => `<span class="fsb_chip ${selectedTags.has(t) ? "active" : ""}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</span>`).join("")
      : `<span class="fsb_hint">등록된 태그가 없어요. [🏷️ 관리]나 아래 입력창으로 추가해 보세요!</span>`;
    saveTagChipsEl.querySelectorAll(".fsb_chip").forEach((chip) => {
      chip.onclick = () => {
        playSfx("blip");
        const tag = chip.getAttribute("data-tag");
        if (selectedTags.has(tag)) {
          selectedTags.delete(tag);
          chip.classList.remove("active");
        } else {
          selectedTags.add(tag);
          chip.classList.add("active");
        }
      };
    });
  };
  renderSaveTagChips();

  wrap.querySelector("#fsb_save_tag_mgr").onclick = () => {
    playSfx("blip");
    openTagManagerPopup((ev) => {
      if (ev?.type === "rename" && selectedTags.has(ev.oldTag)) {
        selectedTags.delete(ev.oldTag);
        selectedTags.add(ev.newTag);
      } else if (ev?.type === "delete") {
        selectedTags.delete(ev.tag);
      }
      renderSaveTagChips();
    });
  };

  const confirmed = await callGenericPopup(wrap, POPUP_TYPE.CONFIRM, "", {
    okButton: "💌 저장하기",
    cancelButton: "취소",
    wide: true,
  });

  if (!confirmed) return;

  const finalOrig = origTa.value.trim();
  const finalTrans = transTa.value.trim();
  if (!finalOrig && !finalTrans) {
    toastr?.warning?.("저장할 문장이 비어있어요.");
    return;
  }

  const customTagRaw = wrap.querySelector("#fsb_save_custom_tag").value.trim();
  const newCustomTags = [];
  if (customTagRaw) {
    customTagRaw.split(/[,\s]+/).forEach((t) => {
      const clean = normalizeTag(t);
      if (!clean) return;
      selectedTags.add(clean);
      newCustomTags.push(clean);
    });
  }
  if (newCustomTags.length) addSavedTags(newCustomTags);

  const finalCreatedAt = fromDateInputValue(wrap.querySelector("#fsb_save_date")?.value, detectedMsgTs || Date.now());
  const liveChid = getLiveChid();
  const curChatFile = String((liveChid !== null ? getLiveCharacters()?.[liveChid]?.chat : "") || "").replace(/\.jsonl$/i, "");
  const latestStore = loadStore();
  const latestEntry = getCharEntry(latestStore, charKey);
  latestEntry.scraps.unshift({
    id: `sc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: finalCreatedAt,
    isUser: Boolean(msg.is_user),
    originalText: finalOrig,
    translatedText: finalTrans,
    memo: wrap.querySelector("#fsb_save_memo").value.trim(),
    tags: Array.from(selectedTags),
    chatFile: curChatFile,
    chatId: getCurrentChatId() || curChatFile,
    mesid: Number.isFinite(resolvedMesId) ? resolvedMesId : null,
  });
  saveStore(latestStore);

  playSfx("save");
  injectMessageButtons();
  renderMemoryWidget();
  toastr?.success?.(`${displayName} 노트에 저장했어요! (${formatDate(finalCreatedAt)} 기록)`);
}

/* ==================== 사진 크게 보기 라이트박스 ==================== */

const LIGHTBOX_POS_KEY = "fsb_lightbox_pos_v1";

function loadLightboxPos() {
  try {
    const raw = localStorage.getItem(LIGHTBOX_POS_KEY);
    if (!raw) return { x: 0, y: 0 };
    const p = JSON.parse(raw);
    return { x: Number(p?.x) || 0, y: Number(p?.y) || 0 };
  } catch {
    return { x: 0, y: 0 };
  }
}

function saveLightboxPos(x, y) {
  try {
    localStorage.setItem(LIGHTBOX_POS_KEY, JSON.stringify({ x: Math.round(x), y: Math.round(y) }));
  } catch {}
}

async function openPhotoLightbox(charKey, hostEl = null) {
  document.querySelectorAll(".fsb_lightbox").forEach((el) => el.remove());
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  if (!entry) return;
  const photos = await getGalleryPhotos(charKey);
  const items = [];
  if (entry.avatar) {
    items.push({
      id: "",
      url: `/characters/${encodeURIComponent(entry.avatar)}`,
      fallbackUrl: getThumbnailUrl("avatar", entry.avatar),
      label: "기본 프사",
    });
  }
  photos.forEach((p, idx) => {
    items.push({ id: p.id, url: p.dataUrl, label: `갤러리 ${idx + 1} / ${photos.length}` });
  });
  if (items.length === 0) {
    toastr?.info?.("표시할 사진이 없어요.");
    return;
  }

  let curIdx = entry.selectedPhotoId ? items.findIndex((it) => it.id === entry.selectedPhotoId) : 0;
  if (curIdx < 0) curIdx = 0;

  // 마지막 위치 불러오되, 화면 밖으로 벗어나지 않게 안전 범위 보정
  const savedPos = loadLightboxPos();
  const maxX = Math.max(40, Math.floor(window.innerWidth * 0.35));
  const maxY = Math.max(40, Math.floor(window.innerHeight * 0.32));
  let dragX = Math.max(-maxX, Math.min(maxX, savedPos.x));
  let dragY = Math.max(-maxY, Math.min(maxY, savedPos.y));

  playSfx("open");
  const overlay = document.createElement("div");
  overlay.className = "fsb_lightbox";

  const close = (e) => {
    if (e) e.stopPropagation();
    playSfx("blip");
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("pointercancel", onPointerUp);
    overlay.remove();
  };

  let dragging = false;
  let startX = 0;
  let startY = 0;
  let baseX = 0;
  let baseY = 0;
  let pinchStartDist = 0;
  let pinchScale = 1;
  let pinchStartMidX = 0;
  let pinchStartMidY = 0;
  let panX = 0;
  let panY = 0;

  const applyTransform = () => {
    const inner = overlay.querySelector(".fsb_lightbox_inner");
    if (inner) inner.style.transform = `translate3d(calc(-50% + ${dragX}px), calc(-50% + ${dragY}px), 0)`;
  };

  const applyPinchTransform = (scale, px, py, smooth = false) => {
    const imgEl = overlay.querySelector(".fsb_lightbox_img");
    if (!imgEl) return;
    imgEl.style.transition = smooth ? "transform 0.24s ease" : "none";
    imgEl.style.transform = `translate3d(${px}px, ${py}px, 0) scale(${scale})`;
  };

  const onPointerMove = (e) => {
    if (!dragging) return;
    dragX = Math.max(-maxX, Math.min(maxX, baseX + (e.clientX - startX)));
    dragY = Math.max(-maxY, Math.min(maxY, baseY + (e.clientY - startY)));
    applyTransform();
  };

  const onPointerUp = () => {
    if (!dragging) return;
    dragging = false;
    saveLightboxPos(dragX, dragY);
    const inner = overlay.querySelector(".fsb_lightbox_inner");
    if (inner) inner.classList.remove("dragging");
  };

  document.addEventListener("pointermove", onPointerMove);
  document.addEventListener("pointerup", onPointerUp);
  document.addEventListener("pointercancel", onPointerUp);

  const render = () => {
    const it = items[curIdx];
    const multi = items.length > 1;
    overlay.innerHTML = `
      <div class="fsb_lightbox_inner" style="transform:translate3d(calc(-50% + ${dragX}px), calc(-50% + ${dragY}px), 0);">
        <div class="fsb_lightbox_img_wrap">
          ${multi ? `<button type="button" class="fsb_lightbox_nav" id="fsb_lb_prev" title="이전 사진">◀</button>` : ""}
          <img class="fsb_lightbox_img" src="${escapeHtml(it.url)}" alt="" draggable="false" />
          ${multi ? `<button type="button" class="fsb_lightbox_nav" id="fsb_lb_next" title="다음 사진">▶</button>` : ""}
        </div>
        <div class="fsb_lightbox_footer">
          <span>${escapeHtml(getDisplayName(entry))} · ${escapeHtml(it.label)} (${curIdx + 1}/${items.length})</span>
          <button type="button" class="fsb_lightbox_close" id="fsb_lb_close">❌ 닫기</button>
        </div>
      </div>
    `;
    const imgEl = overlay.querySelector(".fsb_lightbox_img");
    if (imgEl && it.fallbackUrl) {
      imgEl.onerror = () => {
        if (imgEl.src !== it.fallbackUrl) imgEl.src = it.fallbackUrl;
      };
    }
    const inner = overlay.querySelector(".fsb_lightbox_inner");
    inner.onclick = (e) => e.stopPropagation();

    // 두 손가락 핀치 줌 (짚은 지점 중심으로 확대 + 요리조리 이동, 손가락 떼면 원상복구)
    inner.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 2) {
          dragging = false;
          const dx = e.touches[0].clientX - e.touches[1].clientX;
          const dy = e.touches[0].clientY - e.touches[1].clientY;
          pinchStartDist = Math.hypot(dx, dy) || 1;
          pinchStartMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          pinchStartMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          pinchScale = 1;
          panX = 0;
          panY = 0;
          if (imgEl) {
            const r = imgEl.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
              const ox = Math.max(0, Math.min(100, ((pinchStartMidX - r.left) / r.width) * 100));
              const oy = Math.max(0, Math.min(100, ((pinchStartMidY - r.top) / r.height) * 100));
              imgEl.style.transformOrigin = `${ox.toFixed(1)}% ${oy.toFixed(1)}%`;
            }
          }
        }
      },
      { passive: true }
    );
    inner.addEventListener(
      "touchmove",
      (e) => {
        if (e.touches.length === 2 && pinchStartDist > 0) {
          e.preventDefault();
          const dx = e.touches[0].clientX - e.touches[1].clientX;
          const dy = e.touches[0].clientY - e.touches[1].clientY;
          const dist = Math.hypot(dx, dy);
          const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          pinchScale = Math.max(1, Math.min(3.6, dist / pinchStartDist));
          panX = midX - pinchStartMidX;
          panY = midY - pinchStartMidY;
          applyPinchTransform(pinchScale, panX, panY, false);
        }
      },
      { passive: false }
    );
    inner.addEventListener(
      "touchend",
      (e) => {
        if (e.touches.length < 2 && (pinchScale > 1 || panX !== 0 || panY !== 0)) {
          pinchScale = 1;
          pinchStartDist = 0;
          panX = 0;
          panY = 0;
          applyPinchTransform(1, 0, 0, true);
        }
      },
      { passive: true }
    );

    inner.onpointerdown = (e) => {
      if (e.target.closest("button") || pinchScale > 1.02) return;
      e.preventDefault();
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      baseX = dragX;
      baseY = dragY;
      inner.classList.add("dragging");
    };
    overlay.querySelector("#fsb_lb_close").onclick = close;
    const prevBtn = overlay.querySelector("#fsb_lb_prev");
    const nextBtn = overlay.querySelector("#fsb_lb_next");
    if (prevBtn) {
      prevBtn.onclick = (e) => {
        e.stopPropagation();
        playSfx("flip");
        curIdx = (curIdx - 1 + items.length) % items.length;
        render();
      };
    }
    if (nextBtn) {
      nextBtn.onclick = (e) => {
        e.stopPropagation();
        playSfx("flip");
        curIdx = (curIdx + 1) % items.length;
        render();
      };
    }
  };

  const onKey = (e) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft" && items.length > 1) {
      playSfx("flip");
      curIdx = (curIdx - 1 + items.length) % items.length;
      render();
    } else if (e.key === "ArrowRight" && items.length > 1) {
      playSfx("flip");
      curIdx = (curIdx + 1) % items.length;
      render();
    }
  };

  overlay.onclick = (e) => {
    e.stopPropagation();
    if (e.target === overlay) close(e);
  };
  overlay.onmousedown = (e) => e.stopPropagation();
  overlay.onpointerdown = (e) => e.stopPropagation();
  document.addEventListener("keydown", onKey);
  const dialogHost = hostEl && hostEl.closest("dialog, .popup");
  const mountTarget = dialogHost || document.documentElement;
  mountTarget.appendChild(overlay);
  render();
}

/* ==================== 앞뒤 장면 소설 회상 뷰어 ==================== */

function normalizeSearchPiece(text) {
  return stripInfoBlocks(String(text || ""))
    .replace(/[*_`~“”"'‘’]/g, "")
    .replace(/^\s*[.,!?·…]+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildSearchNeedles(sc) {
  const out = [];
  const push = (str) => {
    const s = normalizeSearchPiece(str);
    if (s.length >= 6 && !out.includes(s)) out.push(s);
  };
  for (const src of [sc?.originalText, sc?.translatedText]) {
    if (!src) continue;
    const raw = String(src);
    // 병기된 괄호 한글/영문 제거 버전도 후보에 추가
    const noParenKo = raw.replace(/\([^)]*[가-힣][^)]*\)/g, " ");
    for (const variant of [raw, noParenKo]) {
      const norm = normalizeSearchPiece(variant);
      if (!norm) continue;
      push(norm.slice(0, 44));
      push(norm.slice(0, 20));
      if (norm.length > 36) push(norm.slice(10, 34));
      variant
        .split(/\n+/)
        .map((l) => l.trim())
        .filter((l) => l.length >= 12)
        .slice(0, 2)
        .forEach((l) => push(normalizeSearchPiece(l).slice(0, 28)));
    }
    // 괄호 안의 영어/원문 조각도 추출 (예: "말도 안 돼. (Unbelievable.)")
    const engMatches = raw.match(/\(([A-Za-z][^)]{5,60})\)/g) || [];
    for (const em of engMatches) {
      push(em.slice(1, -1));
    }
  }
  return out;
}

function findIndexInMessages(msgs, sc, checkDom = false) {
  if (!Array.isArray(msgs) || msgs.length === 0) return -1;
  const needles = buildSearchNeedles(sc);

  const matchBody = (_idx, bodyText) => {
    if (!bodyText) return false;
    return needles.some((n) => bodyText.includes(n));
  };

  const getMsgTexts = (idx) => {
    const m = msgs[idx];
    const list = [
      normalizeSearchPiece(m?.mes || ""),
      normalizeSearchPiece(m?.extra?.glm_translation || ""),
      normalizeSearchPiece(m?.extra?.display_text || ""),
    ];
    if (checkDom) {
      const domEl = document.querySelector(`#chat .mes[mesid="${idx}"] .mes_text`);
      if (domEl) list.push(normalizeSearchPiece(domEl.innerText || ""));
    }
    return list.filter(Boolean);
  };

  const mid = Number(sc?.mesid);
  if (Number.isInteger(mid) && mid >= 0 && mid < msgs.length) {
    if (needles.length === 0 || getMsgTexts(mid).some((b) => matchBody(mid, b))) return mid;
  }
  if (needles.length === 0) return -1;

  for (let i = msgs.length - 1; i >= 0; i--) {
    if (getMsgTexts(i).some((b) => matchBody(i, b))) {
      return i;
    }
  }
  return -1;
}

async function fetchChatMessagesByFile(charKey, chName, fileName) {
  const cleanFile = String(fileName || "").replace(/\.jsonl$/i, "");
  if (!cleanFile) return null;
  const res = await fetch("/api/chats/get", {
    method: "POST",
    headers: getRequestHeaders(),
    body: JSON.stringify({
      ch_name: chName || "",
      file_name: cleanFile,
      avatar_url: charKey,
    }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (!Array.isArray(data)) return null;
  return data.filter((m) => m && typeof m.mes === "string");
}

async function findScrapContextMessages(charKey, sc) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  const chName = ch?.name || "";
  const curKey = getCurrentCharKey();
  const curChatFile = String(characters?.[this_chid]?.chat || "").replace(/\.jsonl$/i, "");

  // 1순위: 현재 열린 채팅방 (DOM 번역문까지 포함해 매칭)
  if (charKey === curKey && Array.isArray(chat) && chat.length) {
    const idx = findIndexInMessages(chat, sc, true);
    if (idx >= 0) return { msgs: chat, idx, chatFile: curChatFile, sourceLabel: "현재 채팅방" };
  }

  // 2순위: 스크랩에 기록된 채팅 파일 1개만 바로 열기
  const savedFile = String(sc?.chatFile || "").replace(/\.jsonl$/i, "");
  if (savedFile && savedFile !== curChatFile) {
    try {
      const msgs = await fetchChatMessagesByFile(charKey, chName, savedFile);
      const idx = findIndexInMessages(msgs, sc, false);
      if (idx >= 0) return { msgs, idx, chatFile: savedFile, sourceLabel: savedFile };
    } catch {}
  }

  // 3순위: 해당 캐릭터의 다른 채팅방들 순서대로 검색 (배열/객체 응답 모두 지원, 찾는 즉시 중단)
  try {
    const listRes = await fetch("/api/characters/chats", {
      method: "POST",
      headers: getRequestHeaders(),
      body: JSON.stringify({ avatar_url: charKey }),
    });
    if (listRes.ok) {
      const rawFiles = await listRes.json();
      const entries = Array.isArray(rawFiles)
        ? rawFiles
        : rawFiles && typeof rawFiles === "object"
          ? Object.values(rawFiles)
          : [];
      entries.sort((a, b) => (Number(b?.last_activity) || 0) - (Number(a?.last_activity) || 0));
      for (const f of entries) {
        const fname = String(f?.file_name || f || "").replace(/\.jsonl$/i, "");
        if (!fname || fname === curChatFile || fname === savedFile) continue;
        const msgs = await fetchChatMessagesByFile(charKey, chName, fname);
        const idx = findIndexInMessages(msgs, sc, false);
        if (idx >= 0) {
          return { msgs, idx, chatFile: fname, sourceLabel: fname };
        }
      }
    }
  } catch (e) {
    console.warn("[정실노트] 과거 채팅방 검색 오류:", e);
  }
  return null;
}

async function openContextViewerPopup(charKey, sc, onUpdated) {
  playSfx("open");
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const displayName = getDisplayName(entry);

  const box = document.createElement("div");
  box.className = "fsb_ctx_popup";
  applyAccentVars(box, entry.accentColor);

  const ranges = [
    { key: "prev3", label: "직전 3턴", before: 3, after: 0 },
    { key: "both2", label: "전후 2턴", before: 2, after: 2 },
    { key: "both3", label: "전후 3턴", before: 3, after: 3 },
    { key: "both5", label: "전후 5턴", before: 5, after: 5 },
    { key: "next3", label: "직후 3턴", before: 0, after: 3 },
  ];

  let activeRange = sc.contextSnapshot?.rangeKey || "both3";
  let foundCtx = null;
  let currentItems = [];
  let isDarkPaper = localStorage.getItem("fsb_ctx_dark_v1") === "1";
  let showTranslated = true;
  let isCtxFullscreen = false;

  const renderLoading = (msg) => {
    box.innerHTML = `
      <div class="fsb_ctx_head"><b>📖 ${escapeHtml(displayName)} — 그날의 장면 회상</b></div>
      <div class="fsb_hint" style="padding:24px 8px;text-align:center;">${escapeHtml(msg)}</div>
    `;
  };

  const buildItemsFromFound = (ctx, rangeObj) => {
    const start = Math.max(0, ctx.idx - rangeObj.before * 2);
    const end = Math.min(ctx.msgs.length - 1, ctx.idx + rangeObj.after * 2);
    const isCurChat = ctx.sourceLabel === "현재 채팅방";
    const items = [];
    for (let i = start; i <= end; i++) {
      const m = ctx.msgs[i];
      const clean = stripInfoBlocks(m?.mes || "") || String(m?.mes || "").trim();
      if (!clean) continue;
      let transText = stripInfoBlocks(m?.extra?.glm_translation || m?.extra?.display_text || "") || "";
      if (!transText && isCurChat) {
        const domClone = document.querySelector(`#chat .mes[mesid="${i}"] .mes_text`)?.cloneNode(true);
        if (domClone) {
          domClone.querySelectorAll('style, script, details, .glm_info_block, pre, .status, [class*="info" i], [class*="status" i], [class*="inner" i], [class*="scene" i], [class*="hud" i]').forEach((el) => el.remove());
          const domTxt = stripInfoBlocks(domClone.innerText || "");
          if (domTxt && domTxt !== clean) transText = domTxt;
        }
      }
      if (!transText && i === ctx.idx && sc.translatedText) {
        transText = sc.translatedText;
      }
      items.push({
        isUser: Boolean(m?.is_user),
        speaker: m?.is_user ? "나" : displayName,
        text: clean,
        transText,
        isTarget: i === ctx.idx,
      });
    }
    return items;
  };

  const renderViewer = (fromSnapshot = false) => {
    const rObj = ranges.find((r) => r.key === activeRange) || ranges[2];
    if (!fromSnapshot && foundCtx) {
      currentItems = buildItemsFromFound(foundCtx, rObj);
    }
    const isSaved = Boolean(sc.contextSnapshot?.items?.length);
    const hasAnyTrans = currentItems.some((it) => Boolean(it.transText) || (it.isTarget && Boolean(sc.translatedText)));
    const sourceBadge = fromSnapshot
      ? "📌 소장된 회상"
      : foundCtx?.sourceLabel
        ? `📂 ${foundCtx.sourceLabel}`
        : "";

    box.innerHTML = `
      <div class="fsb_ctx_head">
        <b>📖 ${escapeHtml(displayName)} — 그날의 장면 회상</b>
        <span class="fsb_hint">${escapeHtml(sourceBadge)}</span>
      </div>
      <div class="fsb_ctx_controls">
        ${
          fromSnapshot
            ? "<div></div>"
            : `<div class="fsb_ctx_range_row">
                ${ranges
                  .map(
                    (r) =>
                      `<button type="button" class="fsb_chip ${r.key === activeRange ? "active" : ""}" data-rkey="${r.key}">${r.label}</button>`,
                  )
                  .join("")}
              </div>`
        }
        <div class="fsb_ctx_range_row">
          ${
            hasAnyTrans
              ? `<button type="button" class="fsb_chip ${showTranslated ? "active" : ""}" id="fsb_ctx_lang_btn">${showTranslated ? "🇰🇷 번역" : "🇺🇸 원문"}</button>`
              : ""
          }
          <button type="button" class="fsb_chip" id="fsb_ctx_paper_btn" title="소설 뷰어 바탕색 전환">${isDarkPaper ? "🌙 다크" : "☀️ 종이"}</button>
          <button type="button" class="fsb_chip ${isCtxFullscreen ? "active" : ""}" id="fsb_ctx_fs_btn" title="크게 보기 / 작게 보기">${isCtxFullscreen ? "🗗 작게" : "⛶ 크게"}</button>
        </div>
      </div>
      <div class="fsb_ctx_list ${isDarkPaper ? "is-dark" : ""}" id="fsb_ctx_list">
        ${
          currentItems.length === 0
            ? `<div class="fsb_hint" style="padding:18px 8px;text-align:center;">원본 채팅방에서 해당 장면을 찾지 못했어요. (채팅방이 삭제되었거나 내용이 수정되었을 수 있어요.)</div>`
            : currentItems
                .map((it) => {
                  const mainTxt =
                    showTranslated && (it.transText || (it.isTarget && sc.translatedText))
                      ? it.transText || sc.translatedText
                      : it.text;
                  return `
                  <div class="fsb_ctx_turn ${it.isUser ? "is-user" : ""} ${it.isTarget ? "is-target" : ""}">
                    <div class="fsb_ctx_speaker">
                      <span>— ${escapeHtml(it.speaker)} —</span>
                      ${it.isTarget ? `<span class="fsb_ctx_target_badge">📌 스크랩한 장면</span>` : ""}
                    </div>
                    <div>${escapeHtml(mainTxt)}</div>
                  </div>`;
                })
                .join("")
        }
      </div>
      <div class="fsb_ctx_foot">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          ${
            currentItems.length > 0 && !fromSnapshot
              ? `<button type="button" class="menu_button fsb_mini_btn" id="fsb_ctx_save_snap">📚 서사책장에 꽂기</button>`
              : ""
          }
          ${
            fromSnapshot
              ? `<button type="button" class="menu_button fsb_mini_btn" id="fsb_ctx_reload_orig">🔄 원본 채팅에서 다시 찾기</button>
                 <button type="button" class="menu_button fsb_mini_btn" id="fsb_ctx_del_snap">🗑️ 책장에서 빼기</button>`
              : ""
          }
          ${
            isCtxFullscreen
              ? `<button type="button" class="menu_button fsb_mini_btn" id="fsb_ctx_close_fs">✕ 닫기</button>`
              : ""
          }
        </div>
        ${isSaved && !fromSnapshot ? `<span class="fsb_hint">이미 서사책장에 꽂혀 있어요</span>` : ""}
      </div>
    `;

    box.querySelectorAll("[data-rkey]").forEach((btn) => {
      btn.onclick = () => {
        playSfx("blip");
        activeRange = btn.getAttribute("data-rkey") || "both3";
        renderViewer(false);
      };
    });

    const paperBtn = box.querySelector("#fsb_ctx_paper_btn");
    if (paperBtn) {
      paperBtn.onclick = () => {
        playSfx("blip");
        isDarkPaper = !isDarkPaper;
        localStorage.setItem("fsb_ctx_dark_v1", isDarkPaper ? "1" : "0");
        renderViewer(fromSnapshot);
      };
    }

    const langBtn = box.querySelector("#fsb_ctx_lang_btn");
    if (langBtn) {
      langBtn.onclick = () => {
        playSfx("blip");
        showTranslated = !showTranslated;
        renderViewer(fromSnapshot);
      };
    }

    const fsBtn = box.querySelector("#fsb_ctx_fs_btn");
    if (fsBtn) {
      fsBtn.onclick = () => {
        playSfx("blip");
        isCtxFullscreen = !isCtxFullscreen;
        box.classList.toggle("is-fullscreen", isCtxFullscreen);
        renderViewer(fromSnapshot);
      };
    }

    const fsCloseBtn = box.querySelector("#fsb_ctx_close_fs");
    if (fsCloseBtn) {
      fsCloseBtn.onclick = () => {
        playSfx("blip");
        isCtxFullscreen = false;
        box.classList.remove("is-fullscreen");
        box.closest(".popup, dialog")?.querySelector(".popup-button-ok")?.click();
      };
    }

    const saveSnapBtn = box.querySelector("#fsb_ctx_save_snap");
    if (saveSnapBtn) {
      saveSnapBtn.onclick = () => {
        const st = loadStore();
        const en = getCharEntry(st, charKey);
        const target = en.scraps.find((x) => x.id === sc.id);
        if (target) {
          target.contextSnapshot = { rangeKey: activeRange, items: currentItems, savedAt: Date.now() };
          if (foundCtx?.chatFile && !target.chatFile) target.chatFile = foundCtx.chatFile;
          saveStore(st);
          sc.contextSnapshot = target.contextSnapshot;
          playSfx("save");
          toastr?.success?.("📚 서사책장에 꽂았어요! (채팅방을 지워도 남아있어요)");
          onUpdated?.();
          renderViewer(true);
        }
      };
    }

    const reloadBtn = box.querySelector("#fsb_ctx_reload_orig");
    if (reloadBtn) {
      reloadBtn.onclick = async () => {
        playSfx("blip");
        renderLoading("🔍 채팅방에서 원본 장면을 찾는 중...");
        foundCtx = await findScrapContextMessages(charKey, sc);
        renderViewer(false);
      };
    }

    const delSnapBtn = box.querySelector("#fsb_ctx_del_snap");
    if (delSnapBtn) {
      delSnapBtn.onclick = () => {
        const st = loadStore();
        const en = getCharEntry(st, charKey);
        const target = en.scraps.find((x) => x.id === sc.id);
        if (target) {
          delete target.contextSnapshot;
          saveStore(st);
          delete sc.contextSnapshot;
          playSfx("blip");
          toastr?.info?.("소장된 앞뒤 장면을 비웠어요.");
          onUpdated?.();
          renderViewer(false);
        }
      };
    }

    setTimeout(() => {
      const listEl = box.querySelector("#fsb_ctx_list");
      if (listEl) {
        listEl.scrollTop = 0;
        attachAutoHideScroll(listEl);
      }
    }, 20);
  };

  if (sc.contextSnapshot?.items?.length) {
    currentItems = sc.contextSnapshot.items;
    renderViewer(true);
  } else {
    renderLoading("🔍 그날의 대화 장면을 찾는 중...");
    setTimeout(async () => {
      foundCtx = await findScrapContextMessages(charKey, sc);
      renderViewer(false);
    }, 20);
  }

  await callGenericPopup(box, POPUP_TYPE.TEXT, "", {
    okButton: "닫기",
    wide: true,
    allowOutsideClick: true,
  });
}

function attachAutoHideScroll(el) {
  if (!el || el._fsbScrollBound) return;
  el._fsbScrollBound = true;
  let timer = null;
  el.addEventListener(
    "scroll",
    () => {
      el.classList.add("is-scrolling");
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => el.classList.remove("is-scrolling"), 750);
    },
    { passive: true },
  );
}

/* ==================== 메인 모달 (스크랩북 + 일기·독백 + 프사·갤러리) ==================== */

async function openScrapbookModal(initialTab = "cards") {
  const s = getSettings();
  const store = loadStore();

  const curKey = getCurrentCharKey();
  if (curKey) getCharEntry(store, curKey);
  for (const ch of characters || []) {
    const k = ch.avatar || "";
    if (k && !store.chars[k]) getCharEntry(store, k);
  }
  saveStore(store);

  const mergedKeys = Object.keys(store.chars).sort((a, b) => {
    if (a === curKey) return -1;
    if (b === curKey) return 1;
    const sa = store.chars[a].scraps?.length || 0;
    const sb = store.chars[b].scraps?.length || 0;
    if (sb !== sa) return sb - sa;
    return (store.chars[a].name || "").localeCompare(store.chars[b].name || "");
  });

  if (mergedKeys.length === 0) {
    toastr?.info?.("먼저 캐릭터를 선택하거나 채팅을 시작해주세요!");
    return;
  }

  let selectedKey = curKey && store.chars[curKey] ? curKey : mergedKeys[0];
  let activeChatFilter = "all";
  let activeTab = ["bookshelf", "diary", "timeline", "turnside", "custom"].includes(initialTab) ? initialTab : "cards"; // cards | bookshelf | diary | timeline | turnside | custom
  let tsFilterCat = "all";
  let tsSearchQuery = "";
  let diarySubTab = "diary"; // diary | pov
  let timelineScrollTop = 0;
  let highlightScrapId = "";
  const expandedCards = new Set();
  let activeTag = "전체";
  let searchQuery = "";
  let bookshelfQuery = "";
  let isFullscreen = false;
  let modalTalkOpen = false;
  let cardsVisibleLimit = 50;
  let openTimelineMonths = new Set();
  const openTimelineDays = new Set();
  let timelineInitKey = "";

  async function openMoveChatPopup(itemKind, itemId) {
    playSfx("blip");
    const st = loadStore();
    const en = getCharEntry(st, selectedKey);
    const list = itemKind === "scrap" ? en.scraps : en.diaries;
    const target = list.find((x) => x.id === itemId);
    if (!target) return;

    const liveCurKey = getCurrentCharKey();
    const curChatId = selectedKey === liveCurKey ? getCurrentChatId() : "";
    const chatIds = new Set();
    if (curChatId) chatIds.add(curChatId);
    [...(en.scraps || []), ...(en.diaries || [])].forEach((x) => {
      const cid = getItemChatId(x);
      if (cid) chatIds.add(cid);
    });

    const curItemCid = getItemChatId(target);
    const box = document.createElement("div");
    box.style.cssText = "display:flex;flex-direction:column;gap:8px;text-align:left;";
    box.innerHTML = `
      <div><b>📂 채팅방 이동 · 지정</b></div>
      <div style="font-size:12px;opacity:0.78;">이 기록을 어느 채팅방에 넣어둘까요?</div>
      <select id="fsb_move_chat_sel" class="text_pole">
        <option value="" ${!curItemCid ? "selected" : ""}>📂 미분류 (전체 채팅에만 표시)</option>
        ${
          curChatId
            ? `<option value="${escapeHtml(curChatId)}" ${curItemCid === curChatId ? "selected" : ""}>📍 현재 채팅방 · ${escapeHtml(getChatDisplayLabel(en, curChatId))}</option>`
            : ""
        }
        ${Array.from(chatIds)
          .filter((cid) => cid !== curChatId)
          .map(
            (cid) =>
              `<option value="${escapeHtml(cid)}" ${curItemCid === cid ? "selected" : ""}>💬 ${escapeHtml(getChatDisplayLabel(en, cid))}</option>`
          )
          .join("")}
      </select>
    `;

    const ok = await callGenericPopup(box, POPUP_TYPE.CONFIRM, "", {
      okButton: "이동",
      cancelButton: "취소",
    });
    if (!ok) return;

    const chosen = box.querySelector("#fsb_move_chat_sel")?.value || "";
    const st2 = loadStore();
    const en2 = getCharEntry(st2, selectedKey);
    const list2 = itemKind === "scrap" ? en2.scraps : en2.diaries;
    const t2 = list2.find((x) => x.id === itemId);
    if (!t2) return;
    t2.chatId = chosen;
    if (itemKind === "scrap") t2.chatFile = chosen;
    saveStore(st2);
    playSfx("save");
    toastr?.success?.("채팅방을 옮겼어요!");
    renderModal();
  }

  const modal = document.createElement("div");
  modal.className = "fsb_modal";
  attachAutoHideScroll(modal);

  function renderModal() {
    const latestStore = loadStore();
    const entry = getCharEntry(latestStore, selectedKey);
    const displayName = getDisplayName(entry);
    const visualUrl = getCharacterVisualUrl(entry);
    const allScraps = entry.scraps || [];
    const allDiaries = entry.diaries || [];
    const liveCurKey = getCurrentCharKey();
    const curChatId = selectedKey === liveCurKey ? getCurrentChatId() : "";
    const resolvedChatId =
      activeChatFilter === "current"
        ? curChatId
        : activeChatFilter === "all"
          ? ""
          : activeChatFilter;

    // 최근 사용 순으로 기록된 채팅방 목록 수집
    const chatLatestTs = new Map();
    [...allScraps, ...allDiaries].forEach((item) => {
      const cid = getItemChatId(item);
      if (!cid) return;
      const ts = Number(item.createdAt) || 0;
      if (!chatLatestTs.has(cid) || ts > chatLatestTs.get(cid)) {
        chatLatestTs.set(cid, ts);
      }
    });
    const recordedChatIds = Array.from(chatLatestTs.keys()).sort(
      (a, b) => (chatLatestTs.get(b) || 0) - (chatLatestTs.get(a) || 0)
    );

    const matchesChatFilter = (item) => {
      if (activeChatFilter === "all") return true;
      if (!resolvedChatId) return false;
      return getItemChatId(item) === resolvedChatId;
    };

    const scraps = allScraps.filter(matchesChatFilter);
    if (!Array.isArray(modal._whisperHistory)) modal._whisperHistory = [];
    const talkHistory = entry.talkHistory || [];

    const allTags = new Set(["전체"]);
    scraps.forEach((sc) => (sc.tags || []).forEach((t) => allTags.add(t)));

    const filtered = scraps.filter((sc) => {
      if (activeTag !== "전체" && !(sc.tags || []).includes(activeTag)) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const hay = `${sc.originalText || ""} ${sc.translatedText || ""} ${sc.memo || ""} ${(sc.tags || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const showTurnSideTab = Boolean(window.TurnSideAPI?.isAvailable || (entry.turnsideItems && entry.turnsideItems.length > 0));
    if (activeTab === "turnside" && !showTurnSideTab) activeTab = "cards";

    modal.classList.toggle("fsb_fullscreen", isFullscreen);
    applyAccentVars(modal, entry.accentColor);

    modal.innerHTML = `
      <div class="fsb_header">
        <div class="fsb_header_left">
          ${visualUrl ? `<img class="fsb_char_avatar" src="${escapeHtml(visualUrl)}" alt="" />` : ""}
          <div class="fsb_header_meta">
            <select class="text_pole fsb_char_select" id="fsb_modal_char_sel">
              ${mergedKeys
                .map((k) => {
                  const e = latestStore.chars[k] || store.chars[k];
                  const cnt = e?.scraps?.length || 0;
                  return `<option value="${escapeHtml(k)}" ${k === selectedKey ? "selected" : ""}>${escapeHtml(getDisplayName(e))} (${cnt})</option>`;
                })
                .join("")}
            </select>
            <div class="fsb_sub_stats">${escapeHtml([formatTurnStatText(entry, selectedKey === getCurrentCharKey()), `저장된 순간 ${allScraps.length}개`].filter(Boolean).join(" · "))}</div>
            <div class="fsb_chat_filter_bar">
              <select class="fsb_chat_filter_sel" id="fsb_chat_filter_sel" title="채팅방별 기록 골라보기">
                <option value="all" ${activeChatFilter === "all" ? "selected" : ""}>📂 전체 채팅</option>
                ${
                  curChatId
                    ? `<option value="current" ${activeChatFilter === "current" ? "selected" : ""}>📍 현재 채팅방 · ${escapeHtml(getChatDisplayLabel(entry, curChatId))}</option>`
                    : ""
                }
                ${recordedChatIds
                  .filter((cid) => cid !== curChatId)
                  .map(
                    (cid) =>
                      `<option value="${escapeHtml(cid)}" ${activeChatFilter === cid ? "selected" : ""}>💬 ${escapeHtml(getChatDisplayLabel(entry, cid))}</option>`
                  )
                  .join("")}
              </select>
              ${
                resolvedChatId
                  ? `<button type="button" class="fsb_chat_alias_btn" id="fsb_chat_alias_btn" title="이 채팅방 별명 수정">✏️</button>`
                  : ""
              }
            </div>
          </div>
        </div>
        <div class="fsb_header_right">
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_toggle_widget" title="채팅방 상단 바 표시 켜기/끄기">
            ${s.showMemoryWidget ? "📌 상단바 ON" : "📌 상단바 OFF"}
          </button>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_toggle_sfx" title="ASMR 효과음 켜기/끄기">
            ${s.sfxEnabled ? "🔊 ASMR ON" : "🔇 효과음 OFF"}
          </button>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_reset_char" title="이 캐릭터 노트 초기화">
            🗑️ 초기화
          </button>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_toggle_fs" title="창 크게 보기 / 원래 크기">
            ${isFullscreen ? "🗗 원래 크기" : "⛶ 크게 보기"}
          </button>
        </div>
      </div>

      <div class="fsb_whisper_bubble" id="fsb_modal_whisper">
        <span id="fsb_modal_whisper_txt">${entry.lastWhisper ? `💬 ${escapeHtml(wrapQuoteClean(entry.lastWhisper))}` : `👆 <b>${escapeHtml(displayName)}</b>의 지금 속마음을 살짝 엿볼 수 있어요!`}</span>
        <button type="button" class="menu_button fsb_mini_btn" id="fsb_modal_whisper_btn">💬 속마음</button>
      </div>

      <div class="fsb_mini_talk_box">
        <div class="fsb_mini_talk_head" id="fsb_modal_talk_toggle" style="cursor:pointer;">
          <span>💬 미니토크 ${talkHistory.length > 0 ? `(${talkHistory.length})` : ""}</span>
          <span style="font-size:0.85em;opacity:0.8;">${modalTalkOpen ? "▲ 접기" : "▼ 펼치기"}</span>
        </div>
        ${
          modalTalkOpen
            ? `${
                talkHistory.length > 0
                  ? `<div class="fsb_talk_log" id="fsb_talk_log">
                      ${talkHistory
                        .slice(-6)
                        .map(
                          (t) => `<div class="fsb_talk_line ${t.role === "user" ? "user" : "char"}">${escapeHtml(t.text)}</div>`
                        )
                        .join("")}
                    </div>`
                  : ""
              }
              <div class="fsb_talk_input_row">
                <input id="fsb_talk_input" class="text_pole" type="text" placeholder="여기서 바로 말 걸기 (본편 반영 X)" style="flex:1;" />
                <button type="button" class="menu_button fsb_mini_btn" id="fsb_talk_send">전송</button>
                ${talkHistory.length >= 2 && talkHistory[talkHistory.length - 1]?.role !== "user" ? `<button type="button" class="menu_button fsb_mini_btn" id="fsb_talk_reroll" title="마지막 대답 리롤">🔄</button>` : ""}
                ${talkHistory.length > 0 ? `<button type="button" class="menu_button fsb_mini_btn" id="fsb_talk_clear" title="미니토크 기록 비우기">🧹</button>` : ""}
              </div>`
            : ""
        }
      </div>

      <div class="fsb_tabs ${showTurnSideTab ? "has-6-tabs" : ""}">
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "cards" ? "active" : ""}" data-tab="cards">
          <span class="fsb_tab_ico">💌</span>
          <span class="fsb_tab_txt">스크랩</span>
        </button>
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "bookshelf" ? "active" : ""}" data-tab="bookshelf">
          <span class="fsb_tab_ico">📚</span>
          <span class="fsb_tab_txt">서사책장</span>
        </button>
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "diary" ? "active" : ""}" data-tab="diary">
          <span class="fsb_tab_ico">🪞</span>
          <span class="fsb_tab_txt">일기·독백</span>
        </button>
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "timeline" ? "active" : ""}" data-tab="timeline">
          <span class="fsb_tab_ico">🎬</span>
          <span class="fsb_tab_txt">연대기</span>
        </button>
        ${
          showTurnSideTab
            ? `<button type="button" class="menu_button fsb_tab_btn ${activeTab === "turnside" ? "active" : ""}" data-tab="turnside">
                <span class="fsb_tab_ico">🫧</span>
                <span class="fsb_tab_txt">턴사이${(entry.turnsideItems?.length || 0) > 0 ? ` (${entry.turnsideItems.length})` : ""}</span>
              </button>`
            : ""
        }
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "custom" ? "active" : ""}" data-tab="custom">
          <span class="fsb_tab_ico">🎨</span>
          <span class="fsb_tab_txt">꾸미기</span>
        </button>
      </div>

      <div id="fsb_tab_body"></div>
    `;

    modal.querySelector("#fsb_modal_char_sel").onchange = (e) => {
      playSfx("blip");
      selectedKey = e.target.value;
      activeChatFilter = "all";
      activeTag = "전체";
      searchQuery = "";
      renderModal();
    };

    const chatFilterSel = modal.querySelector("#fsb_chat_filter_sel");
    if (chatFilterSel) {
      chatFilterSel.onchange = (e) => {
        playSfx("blip");
        activeChatFilter = e.target.value || "all";
        cardsVisibleLimit = 50;
        renderModal();
      };
    }

    const chatAliasBtn = modal.querySelector("#fsb_chat_alias_btn");
    if (chatAliasBtn && resolvedChatId) {
      chatAliasBtn.onclick = async () => {
        playSfx("blip");
        const box = document.createElement("div");
        box.style.cssText = "display:flex;flex-direction:column;gap:8px;text-align:left;";
        box.innerHTML = `
          <div><b>💬 채팅방 별명 설정</b></div>
          <div style="font-size:12px;opacity:0.78;">비워두고 저장하면 원래 이름으로 돌아가요.</div>
          <input type="text" id="fsb_alias_input" class="text_pole" placeholder="예: 본편, 분기점 2, 현대 AU" />
        `;
        const inp = box.querySelector("#fsb_alias_input");
        inp.value = entry.chatAliases?.[resolvedChatId] || "";
        const ok = await callGenericPopup(box, POPUP_TYPE.CONFIRM, "", {
          okButton: "저장",
          cancelButton: "취소",
        });
        if (!ok) return;
        const nextAlias = inp.value.trim();
        const st2 = loadStore();
        const en2 = getCharEntry(st2, selectedKey);
        if (nextAlias) {
          en2.chatAliases[resolvedChatId] = nextAlias;
        } else {
          delete en2.chatAliases[resolvedChatId];
        }
        saveStore(st2);
        playSfx("save");
        renderModal();
      };
    }

    modal.querySelector("#fsb_toggle_widget").onclick = () => {
      s.showMemoryWidget = !s.showMemoryWidget;
      saveSettingsDebounced();
      const cb = document.getElementById("fsb_show_widget");
      if (cb) cb.checked = s.showMemoryWidget;
      playSfx("blip");
      renderMemoryWidget();
      renderModal();
    };

    modal.querySelector("#fsb_toggle_sfx").onclick = () => {
      s.sfxEnabled = !s.sfxEnabled;
      saveSettingsDebounced();
      const sfxChk = document.getElementById("fsb_sfx_enabled");
      if (sfxChk) sfxChk.checked = s.sfxEnabled;
      if (s.sfxEnabled) playSfx("blip");
      renderModal();
    };

    modal.querySelector("#fsb_reset_char").onclick = async () => {
      playSfx("blip");
      const ok = await callGenericPopup(
        `<b>${escapeHtml(displayName)}</b>의 저장된 스크랩·일기·내면 독백·사진·설정을 모두 지우고 처음부터 다시 시작할까요?`,
        POPUP_TYPE.CONFIRM,
        "",
        { okButton: "🗑️ 초기화", cancelButton: "취소" }
      );
      if (!ok) return;
      const st = loadStore();
      delete st.chars[selectedKey];
      getCharEntry(st, selectedKey);
      saveStore(st);
      await clearCharacterPhotos(selectedKey).catch(() => {});
      activePhotoCache.delete(selectedKey);
      widgetHiddenSession = false;
      renderMemoryWidget();
      injectMessageButtons();
      activeTab = "cards";
      playSfx("next");
      toastr?.success?.("초기화 완료! 노트를 새로 비웠어요.");
      renderModal();
    };

    const triggerWhisper = async () => {
      const txtEl = modal.querySelector("#fsb_modal_whisper_txt");
      const btnEl = modal.querySelector("#fsb_modal_whisper_btn");
      const prevHtml = txtEl ? txtEl.innerHTML : "";
      const jobKey = `modal_whisper:${selectedKey}`;
      const job = beginCancellableJob(jobKey, () => {
        if (btnEl) btnEl.textContent = "💬 속마음";
        if (txtEl) txtEl.innerHTML = prevHtml;
      });
      if (!job) return;
      playSfx("blip");
      if (txtEl) txtEl.textContent = "💭 지금 속마음을 읽는 중... (다시 누르면 취소)";
      if (btnEl) btnEl.textContent = "⏳ 취소";
      try {
        const w = await generateWhisperFromChat(selectedKey, modal._whisperHistory);
        if (job.cancelled) return;
        if (w) {
          modal._whisperHistory.push(w);
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          en.lastWhisper = w;
          en.talkHistory = [];
          saveStore(st);
          playSfx("next");
          if (txtEl) txtEl.innerHTML = `💬 ${escapeHtml(wrapQuoteClean(w))}`;
          renderMemoryWidget();
          renderModal();
        } else if (txtEl) {
          txtEl.textContent = "아직 대화가 없어 속마음을 읽을 수 없어요.";
        }
      } catch (err) {
        if (!job.cancelled && txtEl) txtEl.textContent = err?.message || "속마음을 불러오지 못했습니다.";
      } finally {
        finishCancellableJob(jobKey, job);
        if (!job.cancelled && btnEl) btnEl.textContent = "💬 속마음";
      }
    };

    const avatarEl = modal.querySelector(".fsb_char_avatar");
    if (avatarEl) {
      avatarEl.title = "클릭하면 사진을 크게 볼 수 있어요!";
      avatarEl.onclick = (e) => {
        e.stopPropagation();
        openPhotoLightbox(selectedKey, modal);
      };
    }
    const wBtnEl = modal.querySelector("#fsb_modal_whisper_btn");
    if (wBtnEl) wBtnEl.onclick = triggerWhisper;

    const talkToggleBtn = modal.querySelector("#fsb_modal_talk_toggle");
    if (talkToggleBtn) {
      talkToggleBtn.onclick = () => {
        playSfx("blip");
        modalTalkOpen = !modalTalkOpen;
        renderModal();
        if (modalTalkOpen) modal.querySelector("#fsb_talk_input")?.focus();
      };
    }
    const talkInput = modal.querySelector("#fsb_talk_input");
    const talkSend = modal.querySelector("#fsb_talk_send");
    const talkReroll = modal.querySelector("#fsb_talk_reroll");
    if (talkReroll) {
      talkReroll.onclick = () =>
        rerollLastMiniTalk(selectedKey, talkReroll, () => {
          renderMemoryWidget();
          renderModal();
        });
    }
    const talkClear = modal.querySelector("#fsb_talk_clear");
    if (talkClear) {
      talkClear.onclick = () => {
        playSfx("blip");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.talkHistory = [];
        saveStore(st);
        renderMemoryWidget();
        renderModal();
      };
    }
    const sendMiniTalk = async () => {
      const jobKey = `modal_talk:${selectedKey}`;
      if (aiJobMap.has(jobKey)) {
        beginCancellableJob(jobKey, () => {
          const stR = loadStore();
          const enR = getCharEntry(stR, selectedKey);
          if (enR.talkHistory.length && enR.talkHistory[enR.talkHistory.length - 1].role === "user") {
            enR.talkHistory.pop();
            saveStore(stR);
          }
          renderMemoryWidget();
          renderModal();
        });
        return;
      }
      const txt = talkInput?.value?.trim();
      if (!txt || !talkSend) return;
      const job = beginCancellableJob(jobKey);
      if (!job) return;
      playSfx("blip");
      talkInput.value = "";
      talkSend.textContent = "⏳ 취소";
      const st1 = loadStore();
      const en1 = getCharEntry(st1, selectedKey);
      en1.talkHistory.push({ role: "user", text: txt });
      saveStore(st1);
      try {
        const reply = await replyMiniTalk(selectedKey, txt, en1.talkHistory.slice(0, -1));
        if (job.cancelled) return;
        if (reply) {
          const st2 = loadStore();
          const en2 = getCharEntry(st2, selectedKey);
          en2.talkHistory.push({ role: "assistant", text: reply });
          if (en2.talkHistory.length > 20) en2.talkHistory = en2.talkHistory.slice(-20);
          saveStore(st2);
          playSfx("next");
        }
      } catch (err) {
        if (!job.cancelled) toastr?.error?.(err?.message || "대답을 불러오지 못했습니다.");
      } finally {
        finishCancellableJob(jobKey, job);
        if (!job.cancelled) {
          renderMemoryWidget();
          renderModal();
          const logEl = modal.querySelector("#fsb_talk_log");
          if (logEl) logEl.scrollTop = logEl.scrollHeight;
          modal.querySelector("#fsb_talk_input")?.focus();
        }
      }
    };
    if (talkSend) talkSend.onclick = sendMiniTalk;
    if (talkInput) {
      talkInput.onkeydown = (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          sendMiniTalk();
        }
      };
    }

    modal.querySelector("#fsb_toggle_fs").onclick = () => {
      playSfx("blip");
      isFullscreen = !isFullscreen;
      const popupEl = modal.closest("dialog, .popup, popup");
      if (popupEl) popupEl.classList.toggle("fsb_fullscreen_popup", isFullscreen);
      renderModal();
    };

    modal.querySelectorAll(".fsb_tab_btn").forEach((btn) => {
      btn.onclick = () => {
        playSfx("flip");
        if (activeTab === "timeline") timelineScrollTop = modal.scrollTop;
        activeTab = btn.getAttribute("data-tab");
        renderModal();
      };
    });

    const body = modal.querySelector("#fsb_tab_body");

    if (activeTab === "cards") {
      renderCardsTab(body, entry, displayName, visualUrl, scraps, allTags, filtered);
    } else if (activeTab === "bookshelf") {
      renderBookshelfTab(body, entry, displayName, scraps);
    } else if (activeTab === "diary" || activeTab === "timeline") {
      renderDiaryTab(body, entry, displayName, activeTab === "timeline", matchesChatFilter);
    } else if (activeTab === "turnside") {
      renderTurnSideTab(body, entry, displayName);
    } else {
      renderCustomTab(body, entry);
    }
  }


  function getTsCategoryMeta(cat) {
    if (cat === "world") return { label: "📻 바깥세상", cls: "is-world" };
    if (cat === "gaze") return { label: "👀 캐릭터 시선", cls: "is-gaze" };
    if (cat === "persona") return { label: "🫧 페르소나 TMI", cls: "is-persona" };
    if (cat === "char") return { label: "🎭 캐릭터 TMI", cls: "is-char" };
    return { label: "🔍 소소한 발견", cls: "is-scene" };
  }

  function formatTsBodyHtml(str) {
    return escapeHtml(str || "")
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/__(.+?)__/g, "<strong>$1</strong>")
      .replace(/(?<!\*)\*([^\s*][^*]*?[^\s*]|[^\s*])\*(?!\*)/g, "<em>$1</em>")
      .replace(/~~(.+?)~~/g, "<del>$1</del>");
  }

  function renderTurnSideTab(body, entry, displayName) {
    const allItems = (entry.turnsideItems || []).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const hasTurnSideApi = Boolean(window.TurnSideAPI?.isAvailable && typeof window.TurnSideAPI.toggleQueue === "function");
    const isCurrentCharSelected = selectedKey === getCurrentCharKey();

    const cats = [
      { key: "all", label: `전체 (${allItems.length})` },
      { key: "char", label: "🎭 TMI" },
      { key: "gaze", label: "👀 시선" },
      { key: "persona", label: "🫧 페르소나" },
      { key: "scene", label: "🔍 발견" },
      { key: "world", label: "📻 바깥" },
    ];

    const filteredTs = allItems.filter((it) => {
      if (tsFilterCat !== "all" && (it.category || "char") !== tsFilterCat) return false;
      if (tsSearchQuery.trim()) {
        const q = tsSearchQuery.trim().toLowerCase();
        const hay = `${it.title || ""} ${it.content || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    body.innerHTML = `
      <div class="fsb_ts_toolbar">
        <div class="fsb_ts_chips">
          ${cats
            .map(
              (c) =>
                `<button type="button" class="menu_button fsb_ts_chip ${tsFilterCat === c.key ? "active" : ""}" data-ts-cat="${c.key}">${c.label}</button>`
            )
            .join("")}
        </div>
        <input type="text" id="fsb_ts_search" class="text_pole fsb_ts_search" placeholder="보관한 턴사이 조각 검색..." value="${escapeHtml(tsSearchQuery)}" />
      </div>
      <div class="fsb_ts_list">
        ${
          filteredTs.length === 0
            ? `<div class="fsb_empty_box">
                ${
                  allItems.length === 0
                    ? `아직 <b>${escapeHtml(displayName)}</b>의 보관된 턴사이 조각이 없어요.<br/>🫧 턴사이 카드에서 <b>💌 보관</b> 버튼을 누르면 여기에 영구 보관됩니다!`
                    : `조건에 맞는 보관 조각이 없어요.`
                }
              </div>`
            : filteredTs
                .map((it) => {
                  const meta = getTsCategoryMeta(it.category);
                  const queued = hasTurnSideApi && isCurrentCharSelected && Boolean(window.TurnSideAPI.isQueued?.(it.id));
                  return `
                    <div class="fsb_ts_card ${queued ? "is-queued" : ""}" data-ts-id="${escapeHtml(it.id)}">
                      <div class="fsb_ts_card_head">
                        <span class="fsb_ts_cat ${meta.cls}">${meta.label}</span>
                        <span class="fsb_ts_date">${formatDateKo(it.createdAt || Date.now())}</span>
                      </div>
                      <div class="fsb_ts_title">${escapeHtml(it.title || "턴사이 조각")}</div>
                      <div class="fsb_ts_body">${formatTsBodyHtml(it.content)}</div>
                      <div class="fsb_ts_actions">
                        ${
                          hasTurnSideApi && isCurrentCharSelected
                            ? `<button type="button" class="menu_button fsb_mini_btn fsb_ts_queue_btn ${queued ? "is-queued" : ""}">${queued ? "✅ 예약 취소" : "📌 다음 턴 1회 넣기"}</button>`
                            : ""
                        }
                        <button type="button" class="menu_button fsb_mini_btn fsb_ts_copy_btn" title="복사">📋 복사</button>
                        <button type="button" class="menu_button fsb_mini_btn fsb_ts_del_btn" title="삭제">🗑️</button>
                      </div>
                    </div>
                  `;
                })
                .join("")
        }
      </div>
    `;

    body.querySelectorAll(".fsb_ts_chip").forEach((chip) => {
      chip.onclick = () => {
        playSfx("blip");
        tsFilterCat = chip.getAttribute("data-ts-cat") || "all";
        renderTurnSideTab(body, entry, displayName);
      };
    });

    const searchInput = body.querySelector("#fsb_ts_search");
    if (searchInput) {
      searchInput.oninput = (e) => {
        tsSearchQuery = e.target.value || "";
        const pos = searchInput.selectionStart;
        renderTurnSideTab(body, entry, displayName);
        const again = body.querySelector("#fsb_ts_search");
        if (again) {
          again.focus();
          try { again.setSelectionRange(pos, pos); } catch {}
        }
      };
    }

    body.querySelectorAll(".fsb_ts_card").forEach((card) => {
      const id = card.getAttribute("data-ts-id");
      const found = allItems.find((x) => x.id === id);
      if (!found) return;

      card.querySelector(".fsb_ts_queue_btn")?.addEventListener("click", () => {
        if (!window.TurnSideAPI?.toggleQueue) return;
        const nowQueued = window.TurnSideAPI.toggleQueue({
          id: found.id,
          category: found.category || "char",
          title: found.title || "",
          content: found.content || "",
        });
        if (nowQueued) {
          toastr?.success?.("다음 메시지를 보낼 때 1회 자연스럽게 반영됩니다.", "🫧 턴사이 × 💌 정실노트");
        }
        renderTurnSideTab(body, entry, displayName);
      });

      card.querySelector(".fsb_ts_copy_btn")?.addEventListener("click", async () => {
        playSfx("blip");
        try {
          await navigator.clipboard.writeText(found.content || "");
          toastr?.success?.("클립보드에 복사했어요!");
        } catch {
          toastr?.info?.("복사에 실패했어요.");
        }
      });

      card.querySelector(".fsb_ts_del_btn")?.addEventListener("click", () => {
        playSfx("blip");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.turnsideItems = (en.turnsideItems || []).filter((x) => x.id !== id);
        saveStore(st);
        renderModal();
      });
    });
  }

  function renderBookshelfTab(body, entry, displayName, scraps) {
    const allBooks = (scraps || [])
      .filter((sc) => sc.contextSnapshot?.items?.length)
      .slice()
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const rangeLabels = {
      prev3: "직전 3턴",
      both2: "전후 2턴",
      both3: "전후 3턴",
      both5: "전후 5턴",
      next3: "직후 3턴",
    };

    body.innerHTML = `
      <div class="fsb_section_box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div>
            <b>📚 ${escapeHtml(displayName)}의 서사책장 (${allBooks.length})</b>
            <div class="fsb_hint" style="margin-top:2px;">책을 누르면 바로 펼쳐지고, ✏️ 버튼으로 나만의 에피소드 제목을 붙일 수 있어요.</div>
          </div>
          ${
            allBooks.length > 0
              ? `<input id="fsb_book_search" class="text_pole fsb_search_input" type="search" placeholder="제목·내용 검색" value="${escapeHtml(bookshelfQuery)}" />`
              : ""
          }
        </div>
        <div id="fsb_book_list_wrap"></div>
      </div>
    `;

    const listWrap = body.querySelector("#fsb_book_list_wrap");
    const renderBookList = () => {
      const bq = bookshelfQuery.trim().toLowerCase();
      const books = bq
        ? allBooks.filter((sc) => {
            const t = `${sc.contextSnapshot?.title || ""} ${sc.translatedText || ""} ${sc.originalText || ""} ${sc.memo || ""}`.toLowerCase();
            return t.includes(bq);
          })
        : allBooks;

      if (allBooks.length === 0) {
        listWrap.innerHTML = `<div class="fsb_empty_state">아직 서사책장에 꽂힌 장면이 없어요 📚<br/><b>💌 스크랩</b> 카드에서 <b>📖 버튼</b>을 눌러 앞뒤 장면을 펼쳐본 뒤 <b>📚 서사책장에 꽂기</b>를 눌러보세요!</div>`;
        return;
      }
      if (books.length === 0) {
        listWrap.innerHTML = `<div class="fsb_hint" style="padding:14px 4px;text-align:center;">검색 결과가 없어요.</div>`;
        return;
      }

      listWrap.innerHTML = `
        <div class="fsb_bookstack">
          ${books
            .map((sc) => {
              const snap = sc.contextSnapshot;
              const items = snap.items || [];
              const rangeTxt = rangeLabels[snap.rangeKey] || `대화 ${items.length}개`;
              const customTitle = String(snap.title || "").trim();
              const fallbackHead = String(sc.translatedText || sc.originalText || "")
                .replace(/\s+/g, " ")
                .trim()
                .replace(/^["'“”‘’「]+|["'“”‘’」]+$/g, "")
                .trim();
              const shownTitle = customTitle || fallbackHead;
              return `
                <div class="fsb_stack_book" data-book-scid="${escapeHtml(sc.id)}" title="눌러서 소설처럼 읽기">
                  <div class="fsb_stack_main">
                    <div class="fsb_stack_title">${escapeHtml(shownTitle)}</div>
                    <div class="fsb_stack_meta">${formatDateKo(sc.createdAt)} · 📖 ${escapeHtml(rangeTxt)}</div>
                  </div>
                  <div class="fsb_stack_tools">
                    <button type="button" class="menu_button fsb_mini_btn fsb_book_rename" title="회상 제목 수정">✏️</button>
                    <button type="button" class="menu_button fsb_mini_btn fsb_book_jump" title="스크랩 카드로 이동">↗️</button>
                    <button type="button" class="menu_button fsb_mini_btn fsb_book_del" title="책장에서 빼기">🗑️</button>
                  </div>
                </div>`;
            })
            .join("")}
        </div>
      `;

      listWrap.querySelectorAll(".fsb_stack_book").forEach((card) => {
        const scId = card.getAttribute("data-book-scid");
        card.onclick = () => {
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          const targetSc = (en.scraps || []).find((x) => x.id === scId);
          if (targetSc) {
            openContextViewerPopup(selectedKey, targetSc, () => renderModal());
          }
        };
        card.querySelector(".fsb_book_rename").onclick = async (e) => {
          e.stopPropagation();
          playSfx("blip");
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          const targetSc = (en.scraps || []).find((x) => x.id === scId);
          if (!targetSc?.contextSnapshot) return;
          const curTitle = targetSc.contextSnapshot.title || "";
          const wrap = document.createElement("div");
          wrap.style.cssText = "display:flex;flex-direction:column;gap:8px;text-align:left;";
          wrap.innerHTML = `
            <b>✏️ 에피소드 제목 짓기</b>
            <input id="fsb_book_title_input" class="text_pole" type="text" value="${escapeHtml(curTitle)}" placeholder="예: 빗속 계단 씬, 첫 고백 (비워두면 명대사 표시)" />
          `;
          const ok = await callGenericPopup(wrap, POPUP_TYPE.CONFIRM, "", {
            okButton: "💾 저장",
            cancelButton: "취소",
            allowOutsideClick: true,
          });
          if (!ok) return;
          const st2 = loadStore();
          const en2 = getCharEntry(st2, selectedKey);
          const t2 = (en2.scraps || []).find((x) => x.id === scId);
          if (t2?.contextSnapshot) {
            t2.contextSnapshot.title = wrap.querySelector("#fsb_book_title_input").value.trim();
            saveStore(st2);
            playSfx("save");
            renderModal();
          }
        };
        card.querySelector(".fsb_book_jump").onclick = (e) => {
          e.stopPropagation();
          playSfx("flip");
          highlightScrapId = scId;
          activeTab = "cards";
          activeTag = "전체";
          searchQuery = "";
          renderModal();
        };
        card.querySelector(".fsb_book_del").onclick = (e) => {
          e.stopPropagation();
          playSfx("blip");
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          const targetSc = (en.scraps || []).find((x) => x.id === scId);
          if (targetSc) {
            delete targetSc.contextSnapshot;
            saveStore(st);
            toastr?.info?.("서사책장에서 뺐어요.");
            renderModal();
          }
        };
      });
    };

    renderBookList();

    const bSearch = body.querySelector("#fsb_book_search");
    if (bSearch) {
      bSearch.oninput = (e) => {
        bookshelfQuery = e.target.value;
        renderBookList();
      };
    }
  }

  function renderDiaryTab(body, entry, displayName, isTimelineOnly = false, chatFilterFn = null) {
    const filterFn = typeof chatFilterFn === "function" ? chatFilterFn : () => true;
    const diaries = (entry.diaries || []).filter(filterFn);
    const diaryOnly = diaries.filter((d) => d.kind !== "pov" && d.kind !== "letter");
    const letterOnly = diaries.filter((d) => d.kind === "letter");
    const povOnly = diaries.filter((d) => d.kind === "pov");
    const timeline = [
      ...(entry.scraps || []).filter(filterFn).map((s) => ({
        tlId: `tl_sc_${s.id}`,
        ts: s.createdAt,
        label: s.contextSnapshot?.items?.length ? "💌 명장면 📌" : "💌 명장면",
        text: s.translatedText || s.originalText || "",
        scrapId: s.id,
      })),
      ...diaries.map((d) => ({
        tlId: `tl_dr_${d.id}`,
        ts: d.createdAt,
        label: d.kind === "letter" ? "💌 기념 편지" : d.kind === "pov" ? "🪞 내면 독백" : "📖 비밀 일기",
        text: `${d.title}: ${d.content}`,
      })),
    ].sort((a, b) => (b.ts || 0) - (a.ts || 0));

    const renderEntryCard = (d) => {
      const isExp = expandedCards.has(d.id);
      const cleanContent = String(d.content || "").trim();
      const isLong = cleanContent.length > 130 || cleanContent.split("\n").length > 3;
      const icon = d.kind === "letter" ? "💌" : d.kind === "pov" ? "🪞" : "📖";
      const cleanTitle = String(d.summary || d.title || "").replace(/^[🪞📖💌]\s*/u, "").trim();
      return `
        <div class="fsb_photocard fsb_diary_card" data-did="${escapeHtml(d.id)}" style="padding:10px 11px;">
          <div class="fsb_card_top">
            <b>${icon} ${escapeHtml(cleanTitle)}</b>
            <span>${d.turn ? `${d.turn}턴 · ` : ""}${formatDateKo(d.createdAt)}</span>
          </div>
          ${d.tags?.length ? `<div class="fsb_card_tags">${d.tags.map((t) => `<span class="fsb_card_tag">${escapeHtml(t)}</span>`).join("")}</div>` : ""}
          <div class="fsb_diary_content ${isLong && !isExp ? "compact" : ""}">${escapeHtml(cleanContent)}</div>
          ${d.giftLabel ? `<div class="fsb_card_memo" style="font-style:normal;">🎁 <b>함께 도착한 선물:</b> ${escapeHtml(d.giftLabel)}</div>` : ""}
          <div class="fsb_card_actions">
            <div class="fsb_card_actions_left">
              ${isLong ? `<button type="button" class="menu_button fsb_mini_btn fsb_d_toggle">${isExp ? "▲ 접기" : "▼ 펼치기"}</button>` : ""}
              ${d.kind === "pov" && d.originalContent ? `<button type="button" class="menu_button fsb_mini_btn fsb_d_orig">🔤 원문</button>` : ""}
              ${d.kind === "pov" ? `<button type="button" class="menu_button fsb_mini_btn fsb_d_meta">🏷️ 상황·태그</button>` : ""}
              <button type="button" class="menu_button fsb_mini_btn fsb_d_move" title="채팅방 이동/지정">📂 방 이동</button>
            </div>
            <div class="fsb_card_actions_right">
              <button type="button" class="menu_button fsb_mini_btn fsb_d_del">🗑️</button>
            </div>
          </div>
        </div>`;
    };

    let subBodyHtml = "";
    if (!isTimelineOnly && diarySubTab === "diary") {
      subBodyHtml = `
        <div class="fsb_section_box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div>
              <b>📖 ${escapeHtml(displayName)}의 비밀 일기</b>
              ${entry.relationSummary ? `<div class="fsb_hint" style="margin-top:2px;">현재 관계: <b>${escapeHtml(entry.relationSummary)}</b></div>` : ""}
            </div>
            <div class="fsb_btn_row">
              <button type="button" class="menu_button fsb_mini_btn" id="fsb_d_gen_diary">📖 오늘의 일기 열기</button>
            </div>
          </div>
          ${
            diaryOnly.length === 0
              ? `<div class="fsb_hint">RP를 나누다 오늘의 일기를 열어보세요. 캐릭터 혼자 조용히 적어 둔 속마음을 볼 수 있어요!</div>`
              : diaryOnly.map(renderEntryCard).join("")
          }
        </div>
      `;
    } else if (!isTimelineOnly && diarySubTab === "letter") {
      subBodyHtml = `
        <div class="fsb_section_box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div>
              <b>💌 ${escapeHtml(displayName)}에게서 온 편지</b>
              ${entry.relationSummary ? `<div class="fsb_hint" style="margin-top:2px;">현재 관계: <b>${escapeHtml(entry.relationSummary)}</b></div>` : ""}
            </div>
            <div class="fsb_btn_row">
              <button type="button" class="menu_button fsb_mini_btn" id="fsb_d_gen_letter">💌 기념 편지 받기</button>
            </div>
          </div>
          ${
            letterOnly.length === 0
              ? `<div class="fsb_hint">아직 받은 편지가 없어요. 버튼을 눌러 캐릭터의 진심이 담긴 편지를 받아보세요!</div>`
              : letterOnly.map(renderEntryCard).join("")
          }
        </div>
      `;
    } else if (!isTimelineOnly && diarySubTab === "pov") {
      subBodyHtml = `
        <div class="fsb_section_box">
          <div>
            <b>🪞 ${escapeHtml(displayName)}의 내면 독백</b>
            <div class="fsb_hint" style="margin-top:2px;">채팅창 말풍선 옆 <b>🪞 버튼</b>으로 열어본 장면별 깊은 속마음입니다.</div>
          </div>
          ${
            povOnly.length === 0
              ? `<div class="fsb_hint">아직 소장한 내면 독백이 없어요. 채팅창 말풍선 옆 <b>🪞 버튼</b>을 눌러보세요!</div>`
              : povOnly.map(renderEntryCard).join("")
          }
        </div>
      `;
    } else {
      timeline.sort((a, b) => (b.ts || 0) - (a.ts || 0));
      // 월별 -> 일별 2단 그룹핑 (가장 최신 월·일만 기본 펼침)
      const monthMap = new Map();
      for (const tl of timeline) {
        const dt = new Date(tl.ts || Date.now());
        const y = dt.getFullYear();
        const m = dt.getMonth() + 1;
        const d = dt.getDate();
        const mKey = `${y}-${String(m).padStart(2, "0")}`;
        const dKey = `${mKey}-${String(d).padStart(2, "0")}`;
        if (!monthMap.has(mKey)) {
          monthMap.set(mKey, { mKey, label: `${y}년 ${m}월`, total: 0, days: new Map() });
        }
        const mObj = monthMap.get(mKey);
        mObj.total += 1;
        if (!mObj.days.has(dKey)) {
          mObj.days.set(dKey, { dKey, label: `${m}월 ${d}일`, items: [] });
        }
        mObj.days.get(dKey).items.push(tl);
      }

      if (timelineInitKey !== selectedKey && timeline.length > 0) {
        timelineInitKey = selectedKey;
        openTimelineMonths.clear();
        openTimelineDays.clear();
        const firstMonth = monthMap.values().next().value;
        if (firstMonth) {
          openTimelineMonths.add(firstMonth.mKey);
          const firstDay = firstMonth.days.values().next().value;
          if (firstDay) openTimelineDays.add(firstDay.dKey);
        }
      }

      subBodyHtml = `
        <div class="fsb_section_box">
          <b>🎬 우리의 여정 연대기 (${timeline.length})</b>
          ${
            timeline.length === 0
              ? `<div class="fsb_hint">아직 기록된 여정이 없습니다.</div>`
              : Array.from(monthMap.values())
                  .map((mObj) => {
                    const mOpen = openTimelineMonths.has(mObj.mKey);
                    return `
                      <div class="fsb-tl-month">
                        <button type="button" class="fsb-tl-month-head" data-tl-month="${mObj.mKey}">
                          <span>📅 ${escapeHtml(mObj.label)} (${mObj.total})</span>
                          <span>${mOpen ? "▲" : "▼"}</span>
                        </button>
                        ${
                          mOpen
                            ? `<div class="fsb-tl-month-body">
                                ${Array.from(mObj.days.values())
                                  .map((dObj) => {
                                    const dOpen = openTimelineDays.has(dObj.dKey);
                                    return `
                                      <div class="fsb-tl-day">
                                        <button type="button" class="fsb-tl-day-head" data-tl-day="${dObj.dKey}">
                                          <span>📆 ${escapeHtml(dObj.label)} (${dObj.items.length})</span>
                                          <span>${dOpen ? "▲" : "▼"}</span>
                                        </button>
                                        ${
                                          dOpen
                                            ? `<div class="fsb-tl-day-body">
                                                ${dObj.items
                                                  .map((tl) => {
                                                    const isLongTl = tl.text.length > 160;
                                                    const isExpTl = expandedCards.has(tl.tlId);
                                                    const shownTl = isLongTl && !isExpTl ? `${tl.text.slice(0, 160)}…` : tl.text;
                                                    return `
                                                      <div class="fsb-timeline-item">
                                                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                                                          <span style="font-size:0.78em;opacity:0.78;"><b>${escapeHtml(tl.label)}</b></span>
                                                          ${tl.scrapId ? `<button type="button" class="menu_button fsb_mini_btn fsb_tl_jump" data-scid="${escapeHtml(tl.scrapId)}" title="스크랩 카드로 이동">↗️</button>` : ""}
                                                        </div>
                                                        <div class="${isLongTl ? "fsb_tl_text_toggle" : ""}" data-tlid="${escapeHtml(tl.tlId)}" style="white-space:pre-wrap;word-break:break-word;font-size:0.9em;${isLongTl ? "cursor:pointer;" : ""}">${escapeHtml(shownTl)}${isLongTl ? ` <span class="fsb_hint">${isExpTl ? "[접기 ▲]" : "[전체 보기 ▼]"}</span>` : ""}</div>
                                                      </div>`;
                                                  })
                                                  .join("")}
                                              </div>`
                                            : ""
                                        }
                                      </div>`;
                                  })
                                  .join("")}
                              </div>`
                            : ""
                        }
                      </div>`;
                  })
                  .join("")
          }
        </div>
      `;
    }

    body.innerHTML = isTimelineOnly
      ? subBodyHtml
      : `
      <div class="fsb_subtabs" style="margin-bottom:10px;">
        <button type="button" class="menu_button fsb_mini_btn ${diarySubTab === "diary" ? "active" : ""}" data-dsub="diary">📖 일기 (${diaryOnly.length})</button>
        <button type="button" class="menu_button fsb_mini_btn ${diarySubTab === "letter" ? "active" : ""}" data-dsub="letter">💌 편지 (${letterOnly.length})</button>
        <button type="button" class="menu_button fsb_mini_btn ${diarySubTab === "pov" ? "active" : ""}" data-dsub="pov">🪞 독백 (${povOnly.length})</button>
      </div>
      ${subBodyHtml}
    `;

    if (isTimelineOnly && timelineScrollTop > 0) {
      setTimeout(() => {
        modal.scrollTop = timelineScrollTop;
      }, 10);
    }

    body.querySelectorAll("[data-dsub]").forEach((btn) => {
      btn.onclick = () => {
        playSfx("flip");
        diarySubTab = btn.getAttribute("data-dsub");
        renderModal();
      };
    });
    body.querySelectorAll("[data-tl-month]").forEach((btn) => {
      btn.onclick = () => {
        playSfx("flip");
        const k = btn.getAttribute("data-tl-month");
        if (openTimelineMonths.has(k)) openTimelineMonths.delete(k);
        else openTimelineMonths.add(k);
        renderModal();
      };
    });
    body.querySelectorAll("[data-tl-day]").forEach((btn) => {
      btn.onclick = () => {
        playSfx("flip");
        const k = btn.getAttribute("data-tl-day");
        if (openTimelineDays.has(k)) openTimelineDays.delete(k);
        else openTimelineDays.add(k);
        renderModal();
      };
    });
    body.querySelectorAll(".fsb_tl_text_toggle").forEach((el) => {
      el.onclick = () => {
        playSfx("flip");
        const id = el.getAttribute("data-tlid");
        if (expandedCards.has(id)) expandedCards.delete(id);
        else expandedCards.add(id);
        renderModal();
      };
    });
    body.querySelectorAll(".fsb_tl_jump").forEach((btn) => {
      btn.onclick = () => {
        playSfx("flip");
        timelineScrollTop = modal.scrollTop;
        highlightScrapId = btn.getAttribute("data-scid") || "";
        activeTab = "cards";
        activeTag = "전체";
        searchQuery = "";
        renderModal();
      };
    });

    const runGen = async (kind, btn, label) => {
      const jobKey = `diary:${selectedKey}:${kind}`;
      const job = beginCancellableJob(jobKey, () => {
        btn.textContent = label;
      });
      if (!job) return;
      playSfx("blip");
      btn.textContent = "⏳ 취소";
      try {
        const res = await generateDiaryOrLetter(selectedKey, kind);
        if (job.cancelled) return;
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.diaries.unshift({
          id: `dr_${Date.now()}`,
          kind,
          title: res.title || (kind === "letter" ? "기념 편지" : "오늘의 일기"),
          content: res.content || "",
          turn: en.totalTurnsSeen,
          createdAt: Date.now(),
          chatId: getCurrentChatId(),
        });
        if (res.relation) en.relationSummary = res.relation;
        saveStore(st);
        playSfx("save");
        renderModal();
      } catch (err) {
        if (!job.cancelled) {
          toastr?.error?.(err?.message || "생성에 실패했습니다.");
          btn.textContent = label;
        }
      } finally {
        finishCancellableJob(jobKey, job);
      }
    };

    const genDiaryBtn = body.querySelector("#fsb_d_gen_diary");
    const genLetterBtn = body.querySelector("#fsb_d_gen_letter");
    if (genDiaryBtn) genDiaryBtn.onclick = (e) => runGen("diary", e.currentTarget, "📖 오늘의 일기 열기");
    if (genLetterBtn) genLetterBtn.onclick = (e) => runGen("letter", e.currentTarget, "💌 기념 편지 받기");

    body.querySelectorAll("[data-did]").forEach((row) => {
      const did = row.getAttribute("data-did");
      const togBtn = row.querySelector(".fsb_d_toggle");
      if (togBtn) {
        togBtn.onclick = () => {
          playSfx("flip");
          if (expandedCards.has(did)) expandedCards.delete(did);
          else expandedCards.add(did);
          renderModal();
        };
      }
      const origBtn = row.querySelector(".fsb_d_orig");
      if (origBtn) {
        let showingOrig = false;
        origBtn.onclick = () => {
          const cur = diaries.find((x) => x.id === did);
          const contentEl = row.querySelector(".fsb_diary_content");
          if (!cur?.originalContent || !contentEl) return;
          playSfx("blip");
          showingOrig = !showingOrig;
          contentEl.textContent = showingOrig ? String(cur.originalContent).trim() : String(cur.content || "").trim();
          origBtn.textContent = showingOrig ? "🇰🇷 번역" : "🔤 원문";
        };
      }
      const metaBtn = row.querySelector(".fsb_d_meta");
      if (metaBtn) {
        metaBtn.onclick = async () => {
          playSfx("blip");
          const cur = diaries.find((x) => x.id === did);
          if (!cur) return;
          const mBox = document.createElement("div");
          mBox.style.cssText = "display:flex;flex-direction:column;gap:8px;text-align:left;";
          mBox.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <b>🏷️ 상황 요약 &amp; 태그 편집</b>
              <button type="button" class="menu_button fsb_mini_btn" id="fsb_dm_ai">✨ AI 자동 추천</button>
            </div>
            <input id="fsb_dm_sum" class="text_pole" type="text" placeholder="당시 상황 한 줄" value="${escapeHtml(cur.summary || "")}" />
            <input id="fsb_dm_tags" class="text_pole" type="text" placeholder="태그 (예: #새벽 #속마음)" value="${escapeHtml((cur.tags || []).join(" "))}" />
          `;
          mBox.querySelector("#fsb_dm_ai").onclick = async (ev) => {
            const b = ev.currentTarget;
            b.disabled = true;
            b.textContent = "⏳ 추천 중...";
            const res = await summarizePovMeta(displayName, cur.content || "");
            if (res.summary) mBox.querySelector("#fsb_dm_sum").value = res.summary;
            if (res.tags?.length) mBox.querySelector("#fsb_dm_tags").value = res.tags.join(" ");
            b.disabled = false;
            b.textContent = "✨ AI 자동 추천";
          };
          const ok = await callGenericPopup(mBox, POPUP_TYPE.CONFIRM, "", { okButton: "저장", cancelButton: "취소" });
          if (!ok) return;
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          const target = en.diaries.find((x) => x.id === did);
          if (target) {
            target.summary = mBox.querySelector("#fsb_dm_sum").value.trim();
            if (target.summary) target.title = target.summary;
            target.tags = mBox.querySelector("#fsb_dm_tags").value
              .split(/[,\s]+/)
              .map((t) => t.trim())
              .filter(Boolean)
              .map((t) => (t.startsWith("#") ? t : `#${t}`));
            saveStore(st);
            renderModal();
          }
        };
      }
      const dMoveBtn = row.querySelector(".fsb_d_move");
      if (dMoveBtn) {
        dMoveBtn.onclick = () => openMoveChatPopup("diary", did);
      }
      row.querySelector(".fsb_d_del").onclick = () => {
        playSfx("blip");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.diaries = en.diaries.filter((x) => x.id !== did);
        saveStore(st);
        renderModal();
      };
    });
  }

  function renderCardsTab(body, entry, displayName, visualUrl, scraps, allTags, filtered) {
    if (highlightScrapId) {
      const targetIdx = filtered.findIndex((x) => x.id === highlightScrapId);
      if (targetIdx >= cardsVisibleLimit) {
        cardsVisibleLimit = targetIdx + 10;
      }
    }
    body.innerHTML = `
      <div class="fsb_filter_bar" style="margin-bottom:10px;">
        <div class="fsb_tag_chips">
          ${Array.from(allTags)
            .map((t) => {
              const label = t === "전체" ? `전체 (${scraps.length})` : t;
              return `<span class="fsb_chip ${t === activeTag ? "active" : ""}" data-filter-tag="${escapeHtml(t)}">${escapeHtml(label)}</span>`;
            })
            .join("")}
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <input id="fsb_search_box" class="text_pole fsb_search_input" type="search" placeholder="대사·메모 검색" value="${escapeHtml(searchQuery)}" />
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_cards_tag_mgr" title="태그 목록 관리">🏷️ 태그 관리</button>
        </div>
      </div>
      ${
        filtered.length === 0
          ? `<div class="fsb_empty_state">아직 간직한 순간이 없어요 💌<br/>채팅방에서 마음에 드는 말풍선 옆 <b>💌 버튼</b>을 눌러 첫 스크랩을 남겨보세요!</div>`
          : `<div class="fsb_scrap_list">
              ${filtered
                .slice(0, cardsVisibleLimit)
                .map((sc) => {
                  const isExp = expandedCards.has(sc.id);
                  const primaryText = String(sc.translatedText || sc.originalText || "").trim();
                  const secondaryText = sc.translatedText && sc.originalText ? String(sc.originalText).trim() : "";
                  const isLong = primaryText.length > 42 || primaryText.includes("\n") || Boolean(secondaryText);
                  return `
                  <div class="fsb_scrap_row ${isExp ? "expanded" : ""} ${sc.id === highlightScrapId ? "is-highlight" : ""}" data-id="${escapeHtml(sc.id)}">
                    <div class="fsb_scrap_row_head">
                      <div class="fsb_scrap_row_meta">
                        ${(sc.tags || []).map((t) => `<span class="fsb_card_tag">${escapeHtml(t)}</span>`).join("")}
                        <span class="fsb_hint">${formatDateKo(sc.createdAt)}</span>
                      </div>
                      <div class="fsb_scrap_row_btns">
                        ${isLong ? `<button type="button" class="menu_button fsb_mini_btn fsb_act_expand">${isExp ? "▲" : "▼"}</button>` : ""}
                        <button type="button" class="menu_button fsb_mini_btn fsb_act_ctx" title="앞뒤 장면 소설처럼 회상하기">${sc.contextSnapshot?.items?.length ? "📖📌" : "📖"}</button>
                        <button type="button" class="menu_button fsb_mini_btn fsb_act_edit" title="태그·메모·날짜 수정">✏️</button>
                        <button type="button" class="menu_button fsb_mini_btn fsb_act_move" title="채팅방 이동/지정">📂</button>
                        <button type="button" class="menu_button fsb_mini_btn fsb_act_copy" title="복사">📋</button>
                        <button type="button" class="menu_button fsb_mini_btn fsb_act_del" title="삭제">🗑️</button>
                      </div>
                    </div>
                    <div class="fsb_scrap_row_body ${isExp ? "expanded" : "compact"}">${escapeHtml(primaryText)}</div>
                    ${secondaryText && isExp ? `<div class="fsb_scrap_row_orig">${escapeHtml(secondaryText)}</div>` : ""}
                    ${sc.memo ? `<div class="fsb_card_memo" style="margin-top:4px;">${escapeHtml(wrapQuoteClean(sc.memo))}</div>` : ""}
                  </div>`;
                })
                .join("")}
            </div>
            ${
              filtered.length > cardsVisibleLimit
                ? `<div style="display:flex;justify-content:center;margin-top:8px;">
                    <button type="button" class="menu_button fsb_mini_btn" id="fsb_cards_more">📄 더 보기 (남은 ${filtered.length - cardsVisibleLimit}개)</button>
                  </div>`
                : ""
            }`
      }
    `;

    if (highlightScrapId) {
      const targetRow = body.querySelector(`.fsb_scrap_row[data-id="${CSS.escape(highlightScrapId)}"]`);
      highlightScrapId = "";
      if (targetRow) {
        setTimeout(() => {
          targetRow.scrollIntoView({ block: "center", behavior: "smooth" });
        }, 40);
      }
    }

    const moreBtn = body.querySelector("#fsb_cards_more");
    if (moreBtn) {
      moreBtn.onclick = () => {
        playSfx("flip");
        cardsVisibleLimit += 50;
        renderModal();
      };
    }

    body.querySelectorAll("[data-filter-tag]").forEach((chip) => {
      chip.onclick = () => {
        playSfx("blip");
        activeTag = chip.getAttribute("data-filter-tag");
        renderModal();
      };
    });

    const cardsTagMgrBtn = body.querySelector("#fsb_cards_tag_mgr");
    if (cardsTagMgrBtn) {
      cardsTagMgrBtn.onclick = () => {
        playSfx("blip");
        openTagManagerPopup((ev) => {
          if (ev?.type === "rename" && activeTag === ev.oldTag) {
            activeTag = ev.newTag;
          } else if (ev?.type === "delete" && activeTag === ev.tag) {
            activeTag = "전체";
          }
          renderModal();
        });
      };
    }

    const searchEl = body.querySelector("#fsb_search_box");
    searchEl.oninput = (e) => {
      searchQuery = e.target.value;
      const q = searchQuery.trim().toLowerCase();
      body.querySelectorAll(".fsb_scrap_row").forEach((row) => {
        const scId = row.getAttribute("data-id");
        const sc = scraps.find((x) => x.id === scId);
        if (!sc) return;
        if (!q) {
          row.style.display = "";
          return;
        }
        const hay = `${sc.originalText || ""} ${sc.translatedText || ""} ${sc.memo || ""} ${(sc.tags || []).join(" ")}`.toLowerCase();
        row.style.display = hay.includes(q) ? "" : "none";
      });
    };

    body.querySelectorAll(".fsb_scrap_row").forEach((cardEl) => {
      const scId = cardEl.getAttribute("data-id");
      const sc = scraps.find((x) => x.id === scId);
      if (!sc) return;

      const toggleExpand = () => {
        playSfx("flip");
        if (expandedCards.has(scId)) expandedCards.delete(scId);
        else expandedCards.add(scId);
        renderModal();
      };
      const expBtn = cardEl.querySelector(".fsb_act_expand");
      if (expBtn) expBtn.onclick = toggleExpand;
      const bodyEl = cardEl.querySelector(".fsb_scrap_row_body");
      if (bodyEl) {
        bodyEl.style.cursor = "pointer";
        bodyEl.onclick = toggleExpand;
      }

      const ctxBtn = cardEl.querySelector(".fsb_act_ctx");
      if (ctxBtn) {
        ctxBtn.onclick = () => {
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          const targetSc = en.scraps.find((x) => x.id === scId);
          if (targetSc) {
            openContextViewerPopup(selectedKey, targetSc, () => renderModal());
          }
        };
      }
      const moveBtn = cardEl.querySelector(".fsb_act_move");
      if (moveBtn) {
        moveBtn.onclick = () => openMoveChatPopup("scrap", scId);
      }
      cardEl.querySelector(".fsb_act_edit").onclick = async () => {
        playSfx("blip");
        const savedTagsList = getSavedTags();
        const curTags = new Set((sc.tags || []).filter((t) => savedTagsList.includes(t)));
        const customInitial = (sc.tags || []).filter((t) => !savedTagsList.includes(t)).join(" ");
        const editBox = document.createElement("div");
        editBox.className = "fsb_save_popup";
        editBox.innerHTML = `
          <b>✏️ 태그 · 메모 수정</b>
          <div class="fsb_field">
            <div class="fsb_tag_label_row">
              <label style="margin:0;">태그</label>
              <button type="button" class="menu_button fsb_mini_btn" id="fsb_edit_tag_mgr">🏷️ 관리</button>
            </div>
            <div class="fsb_tag_chips" id="fsb_edit_tag_chips"></div>
            <input id="fsb_edit_custom_tag" class="text_pole" type="text" value="${escapeHtml(customInitial)}" placeholder="직접 입력 (예: #고백 #비오는날, 자동 저장됨)" style="margin-top:4px;" />
          </div>
          <div class="fsb_field">
            <label for="fsb_edit_memo">그날의 메모</label>
            <input id="fsb_edit_memo" class="text_pole" type="text" value="${escapeHtml(sc.memo || "")}" placeholder="메모를 남겨보세요" />
          </div>
          <div class="fsb_field">
            <label for="fsb_edit_date">대화 날짜</label>
            <input id="fsb_edit_date" class="text_pole" type="date" value="${escapeHtml(toDateInputValue(sc.createdAt))}" />
          </div>
        `;
        const editChipsEl = editBox.querySelector("#fsb_edit_tag_chips");
        const renderEditTagChips = () => {
          const tags = getSavedTags();
          editChipsEl.innerHTML = tags.length
            ? tags.map((t) => `<span class="fsb_chip ${curTags.has(t) ? "active" : ""}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</span>`).join("")
            : `<span class="fsb_hint">등록된 태그가 없어요. [🏷️ 관리]나 아래 입력창으로 추가해 보세요!</span>`;
          editChipsEl.querySelectorAll(".fsb_chip").forEach((chip) => {
            chip.onclick = () => {
              playSfx("blip");
              const t = chip.getAttribute("data-tag");
              if (curTags.has(t)) {
                curTags.delete(t);
                chip.classList.remove("active");
              } else {
                curTags.add(t);
                chip.classList.add("active");
              }
            };
          });
        };
        renderEditTagChips();

        editBox.querySelector("#fsb_edit_tag_mgr").onclick = () => {
          playSfx("blip");
          openTagManagerPopup((ev) => {
            if (ev?.type === "rename" && curTags.has(ev.oldTag)) {
              curTags.delete(ev.oldTag);
              curTags.add(ev.newTag);
            } else if (ev?.type === "delete") {
              curTags.delete(ev.tag);
            }
            renderEditTagChips();
            renderModal();
          });
        };
        const ok = await callGenericPopup(editBox, POPUP_TYPE.CONFIRM, "", {
          okButton: "💾 저장",
          cancelButton: "취소",
          allowOutsideClick: true,
        });
        if (!ok) return;
        const customRaw = editBox.querySelector("#fsb_edit_custom_tag").value;
        const newCustomTags = [];
        customRaw
          .split(/[\s,]+/)
          .map((t) => normalizeTag(t))
          .filter(Boolean)
          .forEach((t) => {
            curTags.add(t);
            newCustomTags.push(t);
          });
        if (newCustomTags.length) addSavedTags(newCustomTags);
        if (curTags.size === 0) curTags.add("#명대사");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        const targetSc = en.scraps.find((x) => x.id === scId);
        if (targetSc) {
          targetSc.tags = Array.from(curTags);
          targetSc.memo = editBox.querySelector("#fsb_edit_memo").value.trim();
          targetSc.createdAt = fromDateInputValue(editBox.querySelector("#fsb_edit_date")?.value, targetSc.createdAt);
          saveStore(st);
          playSfx("save");
          toastr?.success?.("수정했어요!");
          renderModal();
        }
      };

      cardEl.querySelector(".fsb_act_copy").onclick = async () => {
        playSfx("blip");
        const text = [sc.originalText, sc.translatedText, sc.memo ? `메모: ${sc.memo}` : ""].filter(Boolean).join("\n\n");
        await navigator.clipboard?.writeText(text);
        toastr?.success?.("클립보드에 복사했어요!");
      };

      cardEl.querySelector(".fsb_act_del").onclick = () => {
        playSfx("blip");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.scraps = en.scraps.filter((x) => x.id !== scId);
        saveStore(st);
        injectMessageButtons();
        renderMemoryWidget();
        renderModal();
      };
    });
  }

  let galleryGridOpen = false;

  async function renderCustomTab(body, entry) {
    const defaultAvatarUrl = entry.avatar ? getThumbnailUrl("avatar", entry.avatar) : "";
    const photos = await getGalleryPhotos(selectedKey);
    const activeIdx = entry.selectedPhotoId ? photos.findIndex((p) => p.id === entry.selectedPhotoId) : -1;
    const currentUrl = activeIdx >= 0 ? photos[activeIdx].dataUrl : defaultAvatarUrl;

    body.innerHTML = `
      <div class="fsb_section_box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <b>🖼️ ${escapeHtml(getDisplayName(entry))} 사진 갤러리 (${photos.length}/${MAX_PHOTOS_PER_CHAR})</b>
        </div>

        <div class="fsb_gallery_stage">
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_gal_prev" ${photos.length === 0 ? "disabled" : ""} title="이전 사진">◀</button>
          <div class="fsb_gallery_preview" id="fsb_gal_preview_zoom" title="클릭하면 사진을 크게 볼 수 있어요!">
            ${currentUrl ? `<img src="${escapeHtml(currentUrl)}" alt="" />` : "📷"}
            <span class="fsb_gallery_badge">${activeIdx >= 0 ? `${activeIdx + 1} / ${photos.length}` : "기본 프사"}</span>
          </div>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_gal_next" ${photos.length === 0 ? "disabled" : ""} title="다음 사진">▶</button>
        </div>

        <div class="fsb_btn_row" style="justify-content:center;">
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_p_upload">➕ 사진 추가</button>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_p_default">📷 기본 프사</button>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_gal_toggle">${galleryGridOpen ? "▲ 썸네일 접기" : `🗂️ 썸네일 (${photos.length})`}</button>
        </div>

        ${
          galleryGridOpen
            ? `<div class="fsb_gallery_grid">
                <div class="fsb_gallery_thumb ${activeIdx < 0 ? "active" : ""}" data-pid="">
                  ${defaultAvatarUrl ? `<img src="${escapeHtml(defaultAvatarUrl)}" alt="" />` : "📷"}
                  <span class="fsb_thumb_label">기본</span>
                </div>
                ${photos
                  .map(
                    (ph, i) => `
                  <div class="fsb_gallery_thumb ${ph.id === entry.selectedPhotoId ? "active" : ""}" data-pid="${escapeHtml(ph.id)}">
                    <img src="${escapeHtml(ph.dataUrl)}" alt="" />
                    <button type="button" class="fsb_thumb_del" data-del-pid="${escapeHtml(ph.id)}" title="삭제">✕</button>
                  </div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>

      <div class="fsb_section_box" style="margin-top:10px;">
        <b>🎨 상단 바 왼쪽 표시 방식</b>
        <div class="fsb_bmode_row">
          <button type="button" class="menu_button fsb_mini_btn fsb_bmode_btn ${entry.badgeMode === "both" ? "active" : ""}" data-bm="both">🖼️+😊 둘 다</button>
          <button type="button" class="menu_button fsb_mini_btn fsb_bmode_btn ${entry.badgeMode === "photo" ? "active" : ""}" data-bm="photo">🖼️ 사진만</button>
          <button type="button" class="menu_button fsb_mini_btn fsb_bmode_btn ${entry.badgeMode === "emoji" ? "active" : ""}" data-bm="emoji">😊 이모지만</button>
        </div>

        <div class="fsb_field" style="margin-top:6px;">
          <label>🎨 노트 포인트 컬러</label>
          <div class="fsb_color_row">
            ${ACCENT_PRESETS.map((p) => {
              const isAct = (entry.accentColor || "") === p.color;
              return p.color
                ? `<button type="button" class="fsb_color_dot ${isAct ? "active" : ""}" data-accent="${p.color}" title="${p.name}" style="background:${p.color};"></button>`
                : `<button type="button" class="fsb_color_dot fsb_color_dot_default ${isAct ? "active" : ""}" data-accent="" title="기본 테마색"></button>`;
            }).join("")}
            <input type="color" id="fsb_c_accent_picker" class="fsb_color_picker" value="${escapeHtml(entry.accentColor || "#ff7fb2")}" title="직접 색상 고르기" />
          </div>
        </div>

        <div class="fsb_field" style="margin-top:6px;">
          <label for="fsb_c_nick">호칭 / 별명 (비워두면 원래 이름)</label>
          <input id="fsb_c_nick" class="text_pole" type="text" value="${escapeHtml(entry.nickname || "")}" placeholder="예: 바론" />
        </div>

        <div class="fsb_field" style="margin-top:6px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <label for="fsb_c_ph">입력창 안내 문구 (줄바꿈으로 여러 개 등록 가능)</label>
            <button type="button" class="menu_button fsb_mini_btn" id="fsb_c_ph_ai">✨ AI 5개 추천</button>
          </div>
          <textarea id="fsb_c_ph" class="text_pole" rows="3" placeholder="한 줄에 하나씩 적으면 매 턴 돌아가며 바뀝니다 (비워두면 기본 문구)">${escapeHtml(entry.placeholder || "")}</textarea>
          <label class="checkbox_label" style="margin-top:4px;">
            <input id="fsb_c_ph_rotate" type="checkbox" ${entry.placeholderRotate !== false ? "checked" : ""} />
            <span>새 턴마다 자동으로 문구 바꾸기 (API 호출 없음)</span>
          </label>
        </div>

        <div class="fsb_btn_row" style="margin-top:6px;">
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_c_save">💾 호칭·입력창 문구 저장</button>
        </div>
      </div>
    `;

    const selectPhoto = (pid) => {
      const st = loadStore();
      const en = getCharEntry(st, selectedKey);
      en.selectedPhotoId = pid;
      saveStore(st);
      const found = photos.find((p) => p.id === pid);
      if (found) activePhotoCache.set(selectedKey, { photoId: found.id, dataUrl: found.dataUrl });
      else activePhotoCache.delete(selectedKey);
      renderMemoryWidget();
      renderModal();
    };

    body.querySelector("#fsb_gal_preview_zoom").onclick = (e) => {
      e.stopPropagation();
      openPhotoLightbox(selectedKey, modal);
    };
    body.querySelector("#fsb_p_default").onclick = () => {
      playSfx("blip");
      selectPhoto("");
    };
    body.querySelector("#fsb_gal_prev").onclick = () => {
      if (!photos.length) return;
      playSfx("flip");
      const nextIdx = activeIdx <= 0 ? photos.length - 1 : activeIdx - 1;
      selectPhoto(photos[nextIdx].id);
    };
    body.querySelector("#fsb_gal_next").onclick = () => {
      if (!photos.length) return;
      playSfx("flip");
      const nextIdx = activeIdx < 0 || activeIdx >= photos.length - 1 ? 0 : activeIdx + 1;
      selectPhoto(photos[nextIdx].id);
    };
    body.querySelector("#fsb_gal_toggle").onclick = () => {
      playSfx("blip");
      galleryGridOpen = !galleryGridOpen;
      renderModal();
    };

    body.querySelectorAll(".fsb_gallery_thumb").forEach((el) => {
      el.onclick = (e) => {
        if (e.target.closest(".fsb_thumb_del")) return;
        playSfx("flip");
        selectPhoto(el.getAttribute("data-pid") || "");
      };
    });
    body.querySelectorAll(".fsb_thumb_del").forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        playSfx("blip");
        const pid = btn.getAttribute("data-del-pid");
        await deleteGalleryPhoto(pid, selectedKey);
        if (entry.selectedPhotoId === pid) selectPhoto("");
        else renderModal();
      };
    });

    body.querySelector("#fsb_p_upload").onclick = async () => {
      playSfx("blip");
      const files = await pickImageFilesSafe({ multiple: true });
      if (!files.length) return;
      try {
        let lastSaved = null;
        for (const f of files) {
          const dataUrl = await cropImageFileWithModal(f);
          if (!dataUrl) continue;
          lastSaved = await addGalleryPhoto(selectedKey, dataUrl);
        }
        if (lastSaved) {
          activePhotoCache.set(selectedKey, { photoId: lastSaved.id, dataUrl: lastSaved.dataUrl });
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          en.selectedPhotoId = lastSaved.id;
          saveStore(st);
        }
        playSfx("save");
        renderMemoryWidget();
        renderModal();
      } catch (err) {
        toastr?.error?.(err?.message || "사진 불러오기 실패");
      }
    };

    body.querySelectorAll(".fsb_bmode_btn").forEach((btn) => {
      btn.onclick = () => {
        playSfx("blip");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.badgeMode = btn.getAttribute("data-bm");
        saveStore(st);
        renderMemoryWidget();
        renderModal();
      };
    });

    body.querySelector("#fsb_c_ph_ai").onclick = async (e) => {
      const btn = e.currentTarget;
      const jobKey = `ph_ai:${selectedKey}`;
      const job = beginCancellableJob(jobKey, () => {
        btn.textContent = "✨ AI 5개 추천";
      });
      if (!job) return;
      playSfx("blip");
      btn.textContent = "⏳ 취소";
      try {
        const ch = characters.find((c) => (c.avatar || "") === selectedKey);
        const prompt = [
          `캐릭터 '${getDisplayName(entry)}' 채팅방의 메시지 입력창에 띄워둘 짧은 안내 문구(각 22자 이내, 한국어) 5개를 서로 다른 각도로 작성하세요.`,
          "규칙:",
          "1) 아래 캐릭터 시트에서 직업·배경·성격·소품 키워드(예: 무전, 야간, 홍차, 비, 사무실 등)를 자연스럽게 녹여 담백하게 쓰세요.",
          "2) '~에게 메시지를 보내세요' 같은 밋밋한 기본 문구나 '차가운 시선/숨겨진 진실/은밀한 대화/~하십시오' 같은 오글거리는 말은 절대 금지.",
          "3) 아래 예시처럼 자연스럽고 센스 있게 5줄을 만드세요:",
          "무전 너머로 다음 말을 건네보세요",
          "오늘 밤, 조용히 털어놓을 이야기",
          "식어가는 홍차 옆에서 이어갈 대화",
          `캐릭터 설명: ${(ch?.description || "").slice(0, 500)}`,
          `성격: ${(ch?.personality || "").slice(0, 250)}`,
          "번호나 따옴표 없이 정확히 5줄만 출력:",
        ]
          .filter(Boolean)
          .join("\n");
        const rec = await callProfileAI([{ role: "user", content: prompt }], 220);
        if (job.cancelled) return;
        const lines = rec
          .split(/\r?\n/)
          .map((l) => l.replace(/^\s*(?:\d+[.)]|[-•*])\s*/, "").replace(/^["'「]+|["'」]+$/g, "").trim())
          .filter(Boolean)
          .slice(0, 5);
        if (lines.length) {
          body.querySelector("#fsb_c_ph").value = lines.join("\n");
        }
        playSfx("flip");
      } catch (err) {
        if (!job.cancelled) toastr?.error?.(err?.message || "추천 생성 실패");
      } finally {
        finishCancellableJob(jobKey, job);
        if (!job.cancelled) btn.textContent = "✨ AI 5개 추천";
      }
    };

    const setAccentColor = (hex) => {
      const st = loadStore();
      const en = getCharEntry(st, selectedKey);
      en.accentColor = String(hex || "").trim();
      saveStore(st);
      renderMemoryWidget();
      renderModal();
    };
    body.querySelectorAll(".fsb_color_dot").forEach((dot) => {
      dot.onclick = () => {
        playSfx("blip");
        setAccentColor(dot.getAttribute("data-accent") || "");
      };
    });
    const accentPicker = body.querySelector("#fsb_c_accent_picker");
    if (accentPicker) {
      accentPicker.onchange = () => {
        playSfx("blip");
        setAccentColor(accentPicker.value);
      };
    }

    body.querySelector("#fsb_c_save").onclick = () => {
      const st = loadStore();
      const en = getCharEntry(st, selectedKey);
      en.nickname = body.querySelector("#fsb_c_nick").value.trim();
      en.placeholder = body.querySelector("#fsb_c_ph").value.trim();
      en.placeholderRotate = body.querySelector("#fsb_c_ph_rotate").checked;
      saveStore(st);
      playSfx("save");
      applyInputPlaceholder(false);
      renderMemoryWidget();
      renderModal();
      toastr?.success?.("설정을 저장했어요!");
    };
  }

  renderModal();
  setTimeout(() => {
    const dlg = modal.closest("dialog.popup, .popup_outer");
    if (dlg) {
      dlg.addEventListener("click", (e) => {
        if (e.target === dlg) {
          dlg.querySelector(".popup-button-ok, .popup-button-cancel")?.click();
        }
      });
    }
  }, 50);
  await callGenericPopup(modal, POPUP_TYPE.TEXT, "", {
    okButton: "닫기",
    wide: true,
    allowOutsideClick: true,
    customClass: "fsb_popup_wide",
  });
  playSfx("save");
}

function updateWandMenu() {
  const s = getSettings();
  const existing = document.getElementById("fsb_wand_btn");
  if (!s.showInWandMenu) {
    existing?.remove();
    return;
  }
  if (existing) return;

  const menu = document.getElementById("extensionsMenu");
  if (!menu) return;

  const item = document.createElement("div");
  item.id = "fsb_wand_btn";
  item.className = "list-group-item flex-container flexGap5 interactable";
  item.setAttribute("tabindex", "0");
  item.innerHTML = `<span class="fsb-wand-emoji">💌</span><span>정실노트</span>`;
  item.onclick = () => {
    playSfx("open");
    openScrapbookModal("cards");
  };
  menu.appendChild(item);
}

async function selfUpdateExtension(statusEl) {
  if (statusEl) statusEl.textContent = "⏳ 업데이트 확인 중...";
  const headers = getRequestHeaders();
  const tryReq = async (global) => {
    const res = await fetch("/api/extensions/update", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ extensionName: "st-favorite-scrapbook", global }),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  };

  try {
    let data;
    try {
      data = await tryReq(false);
    } catch {
      data = await tryReq(true);
    }
    const msg = data?.isUpToDate
      ? "✅ 이미 최신 버전입니다!"
      : "✅ 업데이트 완료! 새로고침(F5) 하시면 바로 적용됩니다.";
    if (statusEl) statusEl.textContent = msg;
    toastr?.success?.(msg);
  } catch (err) {
    const msg = `업데이트 실패: ${err?.message || "오류"}`;
    if (statusEl) statusEl.textContent = msg;
    toastr?.error?.(msg);
  }
}

function initSettingsPanel() {
  const s = getSettings();
  const wandChk = document.getElementById("fsb_show_wand");
  const mesChk = document.getElementById("fsb_show_mes_btn");
  const floatChk = document.getElementById("fsb_show_float_btn");
  const widChk = document.getElementById("fsb_show_widget");
  const sfxChk = document.getElementById("fsb_sfx_enabled");
  const typeSel = document.getElementById("fsb_typing_sfx_mode");
  const profSel = document.getElementById("fsb_profile_select");
  const openBtn = document.getElementById("fsb_open_main_btn");
  const updBtn = document.getElementById("fsb_update_btn");
  const updStatus = document.getElementById("fsb_update_status");

  if (wandChk) {
    wandChk.checked = s.showInWandMenu;
    wandChk.onchange = () => {
      s.showInWandMenu = wandChk.checked;
      saveSettingsDebounced();
      updateWandMenu();
    };
  }
  if (mesChk) {
    mesChk.checked = s.showMesButton;
    mesChk.onchange = () => {
      s.showMesButton = mesChk.checked;
      saveSettingsDebounced();
      injectMessageButtons();
    };
  }
  if (floatChk) {
    floatChk.checked = s.showFloatSelectionBtn !== false;
    floatChk.onchange = () => {
      s.showFloatSelectionBtn = floatChk.checked;
      saveSettingsDebounced();
      if (!s.showFloatSelectionBtn) hideFloatScrapBtn();
    };
  }
  if (widChk) {
    widChk.checked = s.showMemoryWidget;
    widChk.onchange = () => {
      s.showMemoryWidget = widChk.checked;
      saveSettingsDebounced();
      renderMemoryWidget();
    };
  }
  if (sfxChk) {
    sfxChk.checked = s.sfxEnabled;
    sfxChk.onchange = () => {
      s.sfxEnabled = sfxChk.checked;
      saveSettingsDebounced();
      if (s.sfxEnabled) playSfx("blip");
    };
  }
  const autoDiaryChk = document.getElementById("fsb_auto_diary_date");
  if (autoDiaryChk) {
    autoDiaryChk.checked = !!s.autoDiaryOnDateChange;
    autoDiaryChk.onchange = () => {
      s.autoDiaryOnDateChange = autoDiaryChk.checked;
      saveSettingsDebounced();
    };
  }
  const autoLetterChk = document.getElementById("fsb_auto_random_letter");
  if (autoLetterChk) {
    autoLetterChk.checked = !!s.autoRandomLetter;
    autoLetterChk.onchange = () => {
      s.autoRandomLetter = autoLetterChk.checked;
      saveSettingsDebounced();
    };
  }
  const turnModeSel = document.getElementById("fsb_turn_display_mode");
  if (turnModeSel) {
    turnModeSel.value = s.turnDisplayMode || "total";
    turnModeSel.onchange = () => {
      s.turnDisplayMode = turnModeSel.value;
      saveSettingsDebounced();
      renderMemoryWidget();
    };
  }
  if (typeSel) {
    typeSel.value = s.typingSfxMode || "note";
    typeSel.onchange = () => {
      s.typingSfxMode = typeSel.value;
      saveSettingsDebounced();
      if (s.typingSfxMode !== "off") playSfx("type");
    };
  }
  if (profSel) {
    const profiles = getConnectionProfiles();
    profSel.innerHTML =
      `<option value="">현재 활성 프로필 사용</option>` +
      profiles.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === s.profileId ? "selected" : ""}>${escapeHtml(p.name || p.id)}</option>`).join("");
    profSel.onchange = () => {
      s.profileId = profSel.value;
      saveSettingsDebounced();
    };
  }
  const povProfSel = document.getElementById("fsb_pov_profile_select");
  if (povProfSel) {
    const profiles = getConnectionProfiles();
    povProfSel.innerHTML =
      `<option value="">현재 활성 메인 프로필 사용</option>` +
      profiles.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === s.povProfileId ? "selected" : ""}>${escapeHtml(p.name || p.id)}</option>`).join("");
    povProfSel.onchange = () => {
      s.povProfileId = povProfSel.value;
      saveSettingsDebounced();
    };
  }
  if (openBtn) openBtn.onclick = () => openScrapbookModal("cards");
  if (updBtn) updBtn.onclick = () => selfUpdateExtension(updStatus);
  const expBtn = document.getElementById("fsb_export_btn");
  if (expBtn) {
    expBtn.onclick = async () => {
      try {
        playSfx("blip");
        const store = loadStore();
        const photos = await getAllGalleryPhotos().catch(() => []);
        const payload = {
          app: "favorite_note",
          version: 2,
          exportedAt: Date.now(),
          store,
          photos,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        const d = new Date();
        const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        a.href = url;
        a.download = `favorite_note_backup_${ymd}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        playSfx("save");
        toastr?.success?.(`백업 파일을 저장했어요! (사진 ${photos.length}장 포함)`);
      } catch (err) {
        toastr?.error?.(err?.message || "백업에 실패했습니다.");
      }
    };
  }
  const impBtn = document.getElementById("fsb_import_btn");
  if (impBtn) {
    impBtn.onclick = async () => {
      playSfx("blip");
      const inp = document.createElement("input");
      inp.type = "file";
      inp.accept = "application/json,.json";
      inp.style.display = "none";
      inp.addEventListener("change", async () => {
        const file = inp.files?.[0];
        inp.remove();
        if (!file) return;
        try {
          const text = await file.text();
          const data = JSON.parse(text);
          if (!data || typeof data !== "object" || !data.store?.chars) {
            toastr?.error?.("올바른 정실노트 백업 파일이 아닙니다.");
            return;
          }
          const charCount = Object.keys(data.store.chars).length;
          const photoCount = Array.isArray(data.photos) ? data.photos.length : 0;
          const ok = await callGenericPopup(
            `백업 파일을 복원할까요?<br/>(캐릭터 <b>${charCount}명</b> · 사진 <b>${photoCount}장</b>, 기존 데이터에 덮어씌워집니다)`,
            POPUP_TYPE.CONFIRM,
            "",
            { okButton: "📥 복원하기", cancelButton: "취소" }
          );
          if (!ok) return;
          saveStore(data.store);
          if (photoCount > 0) {
            await clearAllGalleryPhotos().catch(() => {});
            await restoreGalleryPhotos(data.photos).catch(() => {});
          }
          activePhotoCache.clear();
          playSfx("save");
          refreshChatUI();
          toastr?.success?.("정실노트 데이터를 복원했어요!");
        } catch (err) {
          toastr?.error?.(err?.message || "백업 파일을 읽지 못했습니다.");
        }
      });
      document.body.appendChild(inp);
      inp.click();
    };
  }
  const resetAllBtn = document.getElementById("fsb_reset_all_btn");
  if (resetAllBtn) {
    resetAllBtn.onclick = async () => {
      const ok = await callGenericPopup(
        "모든 캐릭터의 정실노트 데이터(스크랩·일기·내면 독백·설정)를 전부 초기화할까요?",
        POPUP_TYPE.CONFIRM,
        "",
        { okButton: "🗑️ 전체 초기화", cancelButton: "취소" }
      );
      if (!ok) return;
      const s = getSettings();
      s.charData = { chars: {} };
      saveSettingsDebounced();
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(MIGRATED_FLAG_KEY);
      await clearAllGalleryPhotos().catch(() => {});
      activePhotoCache.clear();
      widgetHiddenSession = false;
      refreshChatUI();
      toastr?.success?.("전체 데이터를 초기화했어요!");
    };
  }
}

function refreshChatUI() {
  syncTurnCounter();
  const charKey = getCurrentCharKey();
  if (charKey && Array.isArray(chat) && chat.length > 0) {
    const lastAi = [...chat].reverse().find((m) => !m.is_user && m.mes);
    if (lastAi) {
      const st = loadStore();
      const en = getCharEntry(st, charKey);
      en.currentMood = detectMoodFromText(stripInfoBlocks(lastAi.mes));
      saveStore(st);
    }
  }
  applyInputPlaceholder();
  renderMemoryWidget();
  injectMessageButtons();
  updateWandMenu();
}

jQuery(async () => {
  try {
    const html = await $.get(`/scripts/extensions/third-party/st-favorite-scrapbook/settings.html`);
    $("#extensions_settings2").append(html);
  } catch {
    try {
      const html = await $.get(`/scripts/extensions/st-favorite-scrapbook/settings.html`);
      $("#extensions_settings2").append(html);
    } catch {}
  }

  initSettingsPanel();
  refreshChatUI();
  setTimeout(migrateLocalPhotosToServer, 1200);

  if (eventSource && event_types) {
    eventSource.on(event_types.CHAT_CHANGED, (chatIdArg) => {
      if (typeof chatIdArg === "string" && chatIdArg.trim()) {
        liveChatId = chatIdArg.replace(/\.jsonl$/i, "").trim();
      } else {
        liveChatId = "";
      }
      waitPanelOpen = false;
      inlineTalkOpen = false;
      waitData = null;
      waitReactionText = "";
      waitSavedKeys.clear();
      document.getElementById("fsb_wait_panel")?.remove();
      document.getElementById("fsb_inline_talk_panel")?.remove();
      removeGenBadge();
      setTimeout(refreshChatUI, 120);
    });
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, () => {
      setTimeout(refreshChatUI, 80);
    });
    eventSource.on(event_types.USER_MESSAGE_RENDERED, () => {
      setTimeout(() => {
        syncTurnCounter();
        const last = Array.isArray(chat) && chat.length ? chat[chat.length - 1] : null;
        if (last?.is_user && !isGeneratingNow) {
          showGenBadge();
        } else {
          refreshChatUI();
        }
      }, 80);
    });
    eventSource.on(event_types.MESSAGE_RECEIVED, () => {
      removeGenBadge();
      syncTurnCounter();
      const charKey = getCurrentCharKey();
      if (charKey) {
        const st = loadStore();
        const en = getCharEntry(st, charKey);
        const lastMsg = Array.isArray(chat) && chat.length ? chat[chat.length - 1] : null;
        if (lastMsg && !lastMsg.is_user) {
          en.currentMood = detectMoodFromText(stripInfoBlocks(lastMsg.mes || ""));
          en.lastWhisper = "";
        }
        saveStore(st);
        if (lastMsg && !lastMsg.is_user) {
          checkAutoDiaryAndLetter(charKey, lastMsg);
        }
      }
      setTimeout(() => {
        applyInputPlaceholder(true);
        refreshChatUI();
      }, 100);
    });
    eventSource.on(event_types.MESSAGE_SENT, () => {
      setTimeout(() => {
        if (!isGeneratingNow) showGenBadge();
      }, 60);
    });
    eventSource.on(event_types.GENERATION_STARTED, (_type, _opts, dryRun) => {
      if (dryRun) return;
      if (!isGeneratingNow) showGenBadge();
    });
    eventSource.on(event_types.GENERATION_ENDED, () => {
      // MESSAGE_RECEIVED / GENERATION_STOPPED에서 종료 처리 (백그라운드 확장 오작동 방지)
    });
    if (event_types.GENERATION_STOPPED) {
      eventSource.on(event_types.GENERATION_STOPPED, () => {
        removeGenBadge();
      });
    }
  }

  if (!window.__fsbDrawerCollapseBound) {
    window.__fsbDrawerCollapseBound = true;
    document.addEventListener("click", (e) => {
      if (widgetCollapsed) return;
      const toggle = e.target?.closest?.("#top-settings-holder .drawer-toggle, #top-settings-holder .drawer-icon");
      if (!toggle) return;
      setTimeout(() => {
        const openedDrawer = document.querySelector("#top-settings-holder .drawer-content.openDrawer, #top-settings-holder .openDrawer");
        if (openedDrawer && !widgetCollapsed) {
          widgetCollapsed = true;
          inlineTalkOpen = false;
          waitPanelOpen = false;
          saveBookmarkState();
          renderMemoryWidget();
        }
      }, 60);
    });
  }

  const chatEl = document.getElementById("chat");
  if (chatEl && !chatObserver) {
    let chatMutTimer = null;
    chatObserver = new MutationObserver(() => {
      clearTimeout(chatMutTimer);
      chatMutTimer = setTimeout(injectMessageButtons, 180);
    });
    chatObserver.observe(chatEl, { childList: true });
  }

  if (!window.__fsbTypingSfxBound) {
    window.__fsbTypingSfxBound = true;
    let lastTypeSfxTs = 0;
    document.addEventListener(
      "input",
      (e) => {
        const s = getSettings();
        const mode = s.typingSfxMode || "note";
        if (!s.sfxEnabled || mode === "off") return;
        const t = e.target;
        if (!t || (t.tagName !== "INPUT" && t.tagName !== "TEXTAREA")) return;
        const inNote = Boolean(t.closest(".fsb_modal, .fsb_save_popup, .fsb_pov_popup, #fsb_inline_talk_panel"));
        const inMain = t.id === "send_textarea";
        if (mode === "note" && !inNote) return;
        if (mode === "all" && !inNote && !inMain) return;
        const now = Date.now();
        if (now - lastTypeSfxTs < 45) return;
        lastTypeSfxTs = now;
        playSfx("type");
      },
      { passive: true }
    );
  }
});

/* ==================== 🫧 턴사이 연동 브릿지 (선택적 연동) ==================== */
window.FavoriteNoteAPI = globalThis.FavoriteNoteAPI = {
  isAvailable: true,
  hasTurnSideItem(itemId) {
    const charKey = getCurrentCharKey();
    if (!charKey || !itemId) return false;
    const st = loadStore();
    const en = getCharEntry(st, charKey);
    return (en.turnsideItems || []).some((x) => x.id === itemId);
  },
  saveTurnSideItem(item) {
    const charKey = getCurrentCharKey();
    if (!charKey || !item?.content) return { ok: false, reason: "no_char" };
    const st = loadStore();
    const en = getCharEntry(st, charKey);
    const id = item.id || `ts_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const record = {
      id,
      icon: item.icon || "sparkle",
      category: item.category || "char",
      title: String(item.title || item.label || "턴사이 조각").trim(),
      content: String(item.content || "").trim(),
      createdAt: item.timestamp || Date.now(),
    };
    const idx = en.turnsideItems.findIndex((x) => x.id === id);
    if (idx !== -1) {
      en.turnsideItems[idx] = record;
    } else {
      en.turnsideItems.unshift(record);
    }
    saveStore(st);
    return { ok: true, id, charName: getDisplayName(en) };
  },
  removeTurnSideItem(itemId) {
    const charKey = getCurrentCharKey();
    if (!charKey || !itemId) return false;
    const st = loadStore();
    const en = getCharEntry(st, charKey);
    const before = en.turnsideItems.length;
    en.turnsideItems = en.turnsideItems.filter((x) => x.id !== itemId);
    if (en.turnsideItems.length !== before) {
      saveStore(st);
      return true;
    }
    return false;
  },
  openTurnSideTab() {
    openScrapbookModal("turnside");
  },
};
