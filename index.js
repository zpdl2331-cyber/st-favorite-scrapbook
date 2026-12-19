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
  showMemoryWidget: true,
  sfxEnabled: true,
  profileId: "",
  cardTheme: "retro",
};

const PRESET_TAGS = ["#심쿵", "#명대사", "#명서술", "#감정선", "#긴장감", "#웃참"];

const CHIBI_SKINS = [
  { id: "fair", name: "밝음", base: "#fde4cf", shade: "#e8bea0" },
  { id: "natural", name: "내추럴", base: "#f3c6a5", shade: "#d69c78" },
  { id: "warm", name: "웜톤", base: "#dfa47e", shade: "#b87a56" },
  { id: "tan", name: "태닝", base: "#a97253", shade: "#7f4e36" },
];

const CHIBI_HAIR_COLORS = [
  { id: "black", name: "흑발", base: "#22202a", shade: "#131118", hi: "#464257" },
  { id: "silver", name: "은발", base: "#dfe3ec", shade: "#adb5c7", hi: "#ffffff" },
  { id: "blonde", name: "금발", base: "#f0cc65", shade: "#c99d3b", hi: "#fff0a8" },
  { id: "brown", name: "갈발", base: "#6f462d", shade: "#4a2c1b", hi: "#996545" },
  { id: "red", name: "적발", base: "#a9353c", shade: "#761f26", hi: "#d95b62" },
  { id: "blue", name: "청발", base: "#32568a", shade: "#1e375e", hi: "#5983bd" },
  { id: "pink", name: "핑크", base: "#e688b3", shade: "#b85c87", hi: "#ffb8d8" },
  { id: "purple", name: "보라", base: "#795299", shade: "#51336b", hi: "#a87ec9" },
];

const CHIBI_EYE_COLORS = [
  { id: "dark", name: "흑안", color: "#282430" },
  { id: "blue", name: "벽안", color: "#4a8fe7" },
  { id: "red", name: "적안", color: "#e05062" },
  { id: "green", name: "녹안", color: "#4fb874" },
  { id: "gold", name: "금안", color: "#e5a93c" },
  { id: "violet", name: "자안", color: "#9e6ae0" },
];

const CHIBI_HAIR_STYLES = [
  { id: "short", name: "덮머" },
  { id: "slick", name: "올백·가르마" },
  { id: "long", name: "장발" },
  { id: "wavy", name: "웨이브" },
  { id: "ponytail", name: "포니테일" },
];

const CHIBI_OUTFITS = [
  { id: "suit", name: "블랙 수트" },
  { id: "vest", name: "셔츠·조끼" },
  { id: "coat", name: "코트" },
  { id: "hoodie", name: "후드" },
  { id: "cardigan", name: "가디건" },
];

const CHIBI_PROPS = [
  { id: "none", name: "없음" },
  { id: "whiskey", name: "🥃 위스키" },
  { id: "rose", name: "🌹 장미" },
  { id: "glasses", name: "👓 안경" },
  { id: "cat", name: "🐱 고양이귀" },
  { id: "smoke", name: "🚬 담배" },
];

const DEFAULT_CHIBI = {
  skin: "natural",
  hairColor: "black",
  hairStyle: "short",
  eyeColor: "dark",
  eyeMood: "cool",
  outfit: "suit",
  prop: "none",
};

let origPlaceholder = null;
let widgetHiddenSession = false;
let currentQuoteIndex = 0;
let chatObserver = null;
let audioCtx = null;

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

function playSfx(type = "blip") {
  try {
    const s = getSettings();
    if (!s.sfxEnabled) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === "suspended") audioCtx.resume();

    const now = audioCtx.currentTime;
    const playTone = (freq, startOffset, dur, wave = "triangle", vol = 0.06) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(vol, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur);
    };

    if (type === "blip") {
      playTone(660, 0, 0.055, "square", 0.035);
    } else if (type === "next") {
      playTone(523.25, 0, 0.05, "triangle", 0.05);
      playTone(783.99, 0.045, 0.07, "triangle", 0.05);
    } else if (type === "save") {
      playTone(523.25, 0, 0.08, "triangle", 0.06);
      playTone(659.25, 0.07, 0.08, "triangle", 0.06);
      playTone(783.99, 0.14, 0.08, "triangle", 0.06);
      playTone(1046.5, 0.21, 0.18, "triangle", 0.065);
    } else if (type === "open") {
      playTone(440, 0, 0.06, "sine", 0.05);
      playTone(660, 0.05, 0.09, "sine", 0.05);
    }
  } catch {}
}

function loadStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed.chars || typeof parsed.chars !== "object") parsed.chars = {};
    return parsed;
  } catch {
    return { chars: {} };
  }
}

function saveStore(store) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch (e) {
    console.warn("[픽셀 추억 보관함] 저장 공간 부족:", e);
    toastr?.warning?.("브라우저 저장 공간이 부족해 일부 저장에 실패했습니다.");
  }
}

function getCurrentCharKey() {
  if (this_chid === undefined || this_chid === null || !characters[this_chid]) return null;
  return characters[this_chid].avatar || String(this_chid);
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
      genMessages: [],
      customEnabled: true,
      setupDone: false,
      setupSkipped: false,
      pixelMode: "default", // default | portrait | chibi
      pixelPortraitUrl: "",
      chibiConfig: { ...DEFAULT_CHIBI },
      totalTurnsSeen: 0,
      lastChatFile: "",
      lastChatLen: 0,
      scraps: [],
    };
  }
  const entry = store.chars[charKey];
  if (!Array.isArray(entry.scraps)) entry.scraps = [];
  if (!Array.isArray(entry.genMessages)) entry.genMessages = [];
  if (entry.customEnabled === undefined) entry.customEnabled = true;
  if (!entry.chibiConfig) entry.chibiConfig = { ...DEFAULT_CHIBI };
  if (!entry.pixelMode) entry.pixelMode = "default";
  if (typeof entry.totalTurnsSeen !== "number") entry.totalTurnsSeen = 0;
  return entry;
}

function getDisplayName(entry) {
  return (entry?.nickname || "").trim() || entry?.name || "캐릭터";
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDateKo(ts) {
  const d = new Date(ts || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}.${m}.${day}`;
}

/* ==================== 도트 변환 & SD 픽셀 렌더러 ==================== */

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

async function pixelateImageToDataUrl(srcOrFile, pixelSize = 40) {
  let src = "";
  let revoke = false;
  if (srcOrFile instanceof File || srcOrFile instanceof Blob) {
    src = URL.createObjectURL(srcOrFile);
    revoke = true;
  } else {
    src = srcOrFile;
  }

  const img = await loadImgFromSrc(src);
  if (revoke) URL.revokeObjectURL(src);
  if (!img) throw new Error("이미지를 불러오지 못했습니다.");

  // 중앙 정사각형 크롭
  const minSide = Math.min(img.width, img.height);
  const sx = (img.width - minSide) / 2;
  const sy = (img.height - minSide) / 2;

  const small = document.createElement("canvas");
  small.width = pixelSize;
  small.height = pixelSize;
  const sctx = small.getContext("2d");
  sctx.imageSmoothingEnabled = true;
  sctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, pixelSize, pixelSize);

  // 레트로 게임 팔레트 느낌의 색상 양자화 + 약한 대비 보정
  const imgData = sctx.getImageData(0, 0, pixelSize, pixelSize);
  const d = imgData.data;
  const step = 28;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 20) continue;
    d[i] = Math.min(255, Math.max(0, Math.round(((d[i] - 128) * 1.12 + 128) / step) * step));
    d[i + 1] = Math.min(255, Math.max(0, Math.round(((d[i + 1] - 128) * 1.12 + 128) / step) * step));
    d[i + 2] = Math.min(255, Math.max(0, Math.round(((d[i + 2] - 128) * 1.12 + 128) / step) * step));
  }
  sctx.putImageData(imgData, 0, 0);

  const out = document.createElement("canvas");
  out.width = 160;
  out.height = 160;
  const octx = out.getContext("2d");
  octx.imageSmoothingEnabled = false;
  octx.drawImage(small, 0, 0, 160, 160);
  return out.toDataURL("image/png");
}

function renderChibiToDataUrl(cfg = {}) {
  const c = { ...DEFAULT_CHIBI, ...cfg };
  const skin = CHIBI_SKINS.find((x) => x.id === c.skin) || CHIBI_SKINS[1];
  const hair = CHIBI_HAIR_COLORS.find((x) => x.id === c.hairColor) || CHIBI_HAIR_COLORS[0];
  const eye = CHIBI_EYE_COLORS.find((x) => x.id === c.eyeColor) || CHIBI_EYE_COLORS[0];

  const G = 24;
  const grid = Array.from({ length: G }, () => Array(G).fill(null));
  const px = (x, y, col) => {
    if (x >= 0 && x < G && y >= 0 && y < G && col) grid[y][x] = col;
  };
  const rect = (x, y, w, h, col) => {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) px(xx, yy, col);
    }
  };

  const OUT = "#181420";

  // 뒷머리 (장발/웨이브/포니테일)
  if (c.hairStyle === "long" || c.hairStyle === "wavy") {
    rect(5, 6, 14, 13, hair.shade);
    rect(6, 7, 12, 11, hair.base);
    if (c.hairStyle === "wavy") {
      px(5, 16, hair.base);
      px(18, 16, hair.base);
      px(4, 18, hair.shade);
      px(19, 18, hair.shade);
    }
  } else if (c.hairStyle === "ponytail") {
    rect(16, 7, 3, 9, hair.shade);
    rect(17, 8, 2, 7, hair.base);
  }

  // 몸통 & 의상 (y: 16..22)
  if (c.outfit === "suit" || c.outfit === "coat") {
    const main = c.outfit === "coat" ? "#4f3e38" : "#262834";
    const dark = c.outfit === "coat" ? "#352824" : "#171822";
    rect(7, 16, 10, 6, main);
    rect(8, 16, 8, 1, dark);
    // 흰 셔츠 V넥 & 넥타이
    rect(10, 16, 4, 4, "#f4f2f7");
    rect(11, 17, 2, 4, c.outfit === "coat" ? "#8c333a" : "#9c3b4c");
    rect(7, 17, 2, 5, dark);
    rect(15, 17, 2, 5, dark);
  } else if (c.outfit === "vest") {
    rect(7, 16, 10, 6, "#f2eff6");
    rect(8, 17, 8, 5, "#424b66");
    rect(10, 16, 4, 2, "#f2eff6");
    rect(11, 18, 2, 4, "#2c3245");
  } else if (c.outfit === "hoodie") {
    rect(6, 16, 12, 6, "#58688a");
    rect(8, 17, 8, 5, "#6b7da3");
    rect(9, 16, 6, 2, "#424f6b");
    px(10, 18, "#e6eaf2");
    px(13, 18, "#e6eaf2");
  } else {
    // cardigan
    rect(7, 16, 10, 6, "#b56a7c");
    rect(10, 16, 4, 6, "#fff5f7");
    px(11, 18, "#d494a4");
    px(11, 20, "#d494a4");
  }

  // 손
  rect(6, 19, 2, 2, skin.base);
  rect(16, 19, 2, 2, skin.base);

  // 목
  rect(10, 14, 4, 2, skin.shade);

  // 얼굴형 (y: 6..14, x: 7..16)
  rect(7, 6, 10, 8, skin.base);
  rect(8, 14, 8, 1, skin.shade);
  px(6, 9, skin.shade);
  px(6, 10, skin.shade);
  px(17, 9, skin.shade);
  px(17, 10, skin.shade);

  // 볼터치 (살짝)
  px(8, 12, "#f29ca8");
  px(15, 12, "#f29ca8");

  // 눈
  if (c.eyeMood === "sweet") {
    rect(8, 10, 2, 2, eye.color);
    rect(14, 10, 2, 2, eye.color);
    px(8, 10, "#ffffff");
    px(14, 10, "#ffffff");
  } else {
    // cool
    rect(8, 10, 2, 2, eye.color);
    rect(14, 10, 2, 2, eye.color);
    px(8, 9, OUT);
    px(9, 9, OUT);
    px(14, 9, OUT);
    px(15, 9, OUT);
    px(9, 10, "#ffffff");
    px(15, 10, "#ffffff");
  }

  // 입
  px(11, 13, skin.shade);
  px(12, 13, skin.shade);

  // 머리카락 윗부분 & 앞머리
  rect(7, 3, 10, 4, hair.base);
  rect(6, 4, 12, 3, hair.base);
  rect(8, 4, 8, 1, hair.hi);

  if (c.hairStyle === "slick") {
    rect(6, 5, 2, 5, hair.shade);
    rect(16, 5, 2, 5, hair.shade);
    rect(10, 5, 4, 2, hair.hi);
    px(9, 6, hair.base);
  } else {
    // 앞머리
    rect(6, 5, 2, 6, hair.base);
    rect(16, 5, 2, 6, hair.base);
    rect(8, 6, 3, 3, hair.base);
    rect(12, 6, 4, 2, hair.base);
    px(10, 8, hair.shade);
    px(14, 8, hair.base);
  }

  // 소품
  if (c.prop === "glasses") {
    rect(7, 9, 4, 3, null);
    for (const gx of [7, 13]) {
      px(gx, 9, "#d8c49a");
      px(gx + 1, 9, "#d8c49a");
      px(gx + 2, 9, "#d8c49a");
      px(gx, 12, "#d8c49a");
      px(gx + 1, 12, "#d8c49a");
      px(gx + 2, 12, "#d8c49a");
    }
    px(11, 10, "#d8c49a");
    px(12, 10, "#d8c49a");
  } else if (c.prop === "cat") {
    rect(6, 1, 3, 3, hair.base);
    rect(15, 1, 3, 3, hair.base);
    px(7, 2, "#f29ca8");
    px(16, 2, "#f29ca8");
  } else if (c.prop === "whiskey") {
    rect(17, 17, 3, 3, "#d8ecff");
    rect(17, 18, 3, 2, "#c87b32");
  } else if (c.prop === "rose") {
    px(17, 16, "#d9364e");
    px(18, 16, "#ff5972");
    px(17, 17, "#b5243a");
    rect(17, 18, 1, 3, "#499455");
  } else if (c.prop === "smoke") {
    px(13, 13, "#f4f2f7");
    px(14, 13, "#f4f2f7");
    px(15, 13, "#ff7b3b");
    px(16, 11, "rgba(220,225,240,0.65)");
    px(15, 9, "rgba(220,225,240,0.4)");
  }

  // 외곽선 자동 생성 (투명 픽셀과 인접한 색 픽셀 주변)
  const finalGrid = grid.map((row) => [...row]);
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (let y = 0; y < G; y++) {
    for (let x = 0; x < G; x++) {
      if (grid[y][x] !== null) continue;
      const touchesBody = dirs.some(([dx, dy]) => {
        const nx = x + dx;
        const ny = y + dy;
        return nx >= 0 && nx < G && ny >= 0 && ny < G && grid[ny][nx] !== null;
      });
      if (touchesBody) finalGrid[y][x] = OUT;
    }
  }

  const scale = 7;
  const canvas = document.createElement("canvas");
  canvas.width = G * scale;
  canvas.height = G * scale;
  const ctx = canvas.getContext("2d");
  for (let y = 0; y < G; y++) {
    for (let x = 0; x < G; x++) {
      const col = finalGrid[y][x];
      if (!col) continue;
      ctx.fillStyle = col;
      ctx.fillRect(x * scale, y * scale, scale, scale);
    }
  }
  return canvas.toDataURL("image/png");
}

function getCharacterVisualUrl(entry) {
  if (!entry) return "";
  if (entry.pixelMode === "portrait" && entry.pixelPortraitUrl) {
    return entry.pixelPortraitUrl;
  }
  if (entry.pixelMode === "chibi") {
    return renderChibiToDataUrl(entry.chibiConfig || DEFAULT_CHIBI);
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

function getActiveProfileId() {
  const s = getSettings();
  if (s.profileId) return s.profileId;
  return extension_settings?.connectionManager?.selectedProfile || "";
}

async function callProfileAI(messages, maxTokens = 2048) {
  const ctx = getContext();
  const service = ctx?.ConnectionManagerRequestService;
  if (!service?.sendRequest) {
    throw new Error("Connection Manager를 찾을 수 없습니다. API 연결을 확인해주세요.");
  }
  const profileId = getActiveProfileId();
  if (!profileId) {
    throw new Error("연결된 API 프로필이 없습니다. 연결 설정을 확인해주세요.");
  }
  const res = await service.sendRequest(
    profileId,
    messages,
    maxTokens,
    { stream: false, extractData: true, includePreset: false, includeInstruct: false },
    {}
  );
  const text = typeof res === "string" ? res : res?.content || res?.text || "";
  return String(text || "").trim();
}

async function translateText(text) {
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
    4096
  );
}

async function aiRecommendAll(charKey) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  if (!ch) throw new Error("캐릭터 정보를 찾을 수 없습니다.");

  const prompt = [
    "아래 캐릭터 시트를 읽고, 1) SD 도트 캐릭터 외형 파츠와 2) 대화방 분위기 문구를 JSON으로만 추천하세요.",
    `캐릭터 이름: ${ch.name}`,
    `설명: ${(ch.description || "").slice(0, 1200)}`,
    `성격: ${(ch.personality || "").slice(0, 500)}`,
    `첫 인사: ${(ch.first_mes || "").slice(0, 500)}`,
    "",
    "선택 가능한 도트 파츠 값:",
    `- skin: fair | natural | warm | tan`,
    `- hairColor: black | silver | blonde | brown | red | blue | pink | purple`,
    `- hairStyle: short | slick | long | wavy | ponytail`,
    `- eyeColor: dark | blue | red | green | gold | violet`,
    `- eyeMood: cool | sweet`,
    `- outfit: suit | vest | coat | hoodie | cardigan`,
    `- prop: none | whiskey | rose | glasses | cat | smoke`,
    "",
    "반드시 아래 JSON 형식만 출력하세요(코드블록 금지):",
    "{",
    '  "chibi": { "skin": "natural", "hairColor": "black", "hairStyle": "short", "eyeColor": "dark", "eyeMood": "cool", "outfit": "suit", "prop": "none" },',
    '  "nickname": "자연스러운 호칭/이름",',
    '  "placeholder": "입력창 안내 문구 1줄 (예: 바론과 이어갈 이야기...)",',
    '  "genMessages": ["답장 기다리는 중 뜰 짧은 행동 멘트 1", "멘트 2", "멘트 3"]',
    "}",
  ].join("\n");

  const raw = await callProfileAI([{ role: "user", content: prompt }], 1024);
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("AI 추천 결과를 해석하지 못했습니다.");
  return JSON.parse(jsonMatch[0]);
}

function extractDialoguesOnly(text) {
  const matches = String(text || "").match(/["“”'‘’]([^"“”'‘’\n]{2,})["“”'‘’]/g);
  if (!matches || matches.length === 0) return "";
  return matches.join("\n");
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
    if (entry.totalTurnsSeen === 0 && curLen > 0) entry.totalTurnsSeen = curLen;
  } else if (curLen > entry.lastChatLen) {
    entry.totalTurnsSeen += curLen - entry.lastChatLen;
    entry.lastChatLen = curLen;
  } else if (curLen < entry.lastChatLen) {
    entry.lastChatLen = curLen;
  }
  saveStore(store);
}

function applyInputPlaceholder() {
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
  if (entry?.customEnabled && entry.placeholder?.trim()) {
    textarea.setAttribute("placeholder", entry.placeholder.trim());
  } else {
    textarea.setAttribute("placeholder", origPlaceholder);
  }
}

function renderMemoryWidget() {
  const existing = document.getElementById("fsb_memory_widget");
  const s = getSettings();
  const charKey = getCurrentCharKey();

  if (!s.showMemoryWidget || widgetHiddenSession || !charKey) {
    existing?.remove();
    return;
  }

  const chatEl = document.getElementById("chat");
  if (!chatEl || !chatEl.parentElement) return;

  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const displayName = getDisplayName(entry);
  const scraps = entry.scraps || [];
  const visualUrl = getCharacterVisualUrl(entry);
  const isPixel = entry.pixelMode !== "default";

  const widget = existing || document.createElement("div");
  widget.id = "fsb_memory_widget";

  // 아직 세팅 안 했고 건너뛰지도 않았으면 미연시 루트 시작 배너 표시!
  if (!entry.setupDone && !entry.setupSkipped) {
    widget.title = "새 캐릭터 루트 설정 시작";
    widget.innerHTML = `
      <div class="fsb-w-left">
        ${visualUrl ? `<img class="fsb-w-avatar ${isPixel ? "fsb-pixel-img" : ""}" src="${escapeHtml(visualUrl)}" alt="" />` : ""}
        <div class="fsb-w-info">
          <div class="fsb-w-stats">🕹️ [NEW ROUTE] ${escapeHtml(displayName)}님과의 추억 보관함을 여시겠어요?</div>
          <div class="fsb-w-quote">도트 캐릭터 만들기 &amp; 방 분위기 세팅 (10초 컷)</div>
        </div>
      </div>
      <div class="fsb-w-actions">
        <button type="button" class="fsb-w-icon-btn fsb-w-start-btn" title="게임 인트로 시작">▶ 시작하기</button>
        <button type="button" class="fsb-w-icon-btn fsb-w-skip" title="이 캐릭터는 건너뛰기">건너뛰기</button>
      </div>
    `;
    if (!existing) chatEl.parentElement.insertBefore(widget, chatEl);

    widget.onclick = (e) => {
      if (e.target.closest(".fsb-w-skip")) {
        e.stopPropagation();
        playSfx("blip");
        const st = loadStore();
        const en = getCharEntry(st, charKey);
        en.setupSkipped = true;
        saveStore(st);
        renderMemoryWidget();
        return;
      }
      playSfx("open");
      openScrapbookModal("intro");
    };
    return;
  }

  let quoteHtml = "마음에 남는 대사 옆 💌 버튼으로 순간을 간직해보세요";
  if (scraps.length > 0) {
    const idx = ((currentQuoteIndex % scraps.length) + scraps.length) % scraps.length;
    const picked = scraps[idx];
    const preview = (picked.translatedText || picked.originalText || "").replace(/\s+/g, " ").trim();
    const short = preview.length > 62 ? preview.slice(0, 62) + "…" : preview;
    quoteHtml = `“${escapeHtml(short)}”`;
  }

  widget.title = "클릭하면 픽셀 추억 보관함이 열립니다";
  widget.innerHTML = `
    <div class="fsb-w-left">
      ${visualUrl ? `<img class="fsb-w-avatar ${isPixel ? "fsb-pixel-img" : ""}" src="${escapeHtml(visualUrl)}" alt="" />` : ""}
      <div class="fsb-w-info">
        <div class="fsb-w-stats">🕹️ ${escapeHtml(displayName)} · LV.${entry.totalTurnsSeen} · 💌 ${scraps.length}개</div>
        <div class="fsb-w-quote">${quoteHtml}</div>
      </div>
    </div>
    <div class="fsb-w-actions">
      ${scraps.length > 1 ? `<button type="button" class="fsb-w-icon-btn fsb-w-next" title="다른 문장 보기">🔄</button>` : ""}
      <button type="button" class="fsb-w-icon-btn fsb-w-hide" title="이번 세션에서 숨기기">✕</button>
    </div>
  `;

  if (!existing) chatEl.parentElement.insertBefore(widget, chatEl);

  widget.onclick = (e) => {
    if (e.target.closest(".fsb-w-next")) {
      e.stopPropagation();
      playSfx("blip");
      currentQuoteIndex += 1;
      renderMemoryWidget();
      return;
    }
    if (e.target.closest(".fsb-w-hide")) {
      e.stopPropagation();
      playSfx("blip");
      widgetHiddenSession = true;
      widget.remove();
      return;
    }
    playSfx("open");
    openScrapbookModal("cards");
  };
}

function showGenBadge() {
  removeGenBadge();
  const charKey = getCurrentCharKey();
  if (!charKey) return;
  const store = loadStore();
  const entry = store.chars[charKey];
  if (!entry?.customEnabled || !Array.isArray(entry.genMessages) || entry.genMessages.length === 0) return;

  const list = entry.genMessages.map((x) => x.trim()).filter(Boolean);
  if (list.length === 0) return;
  const msg = list[Math.floor(Math.random() * list.length)];

  const sendForm = document.getElementById("send_form");
  if (!sendForm || !sendForm.parentElement) return;

  const badge = document.createElement("div");
  badge.id = "fsb_gen_badge";
  badge.textContent = `💬 ${msg}`;
  sendForm.parentElement.insertBefore(badge, sendForm);
}

function removeGenBadge() {
  document.getElementById("fsb_gen_badge")?.remove();
}

function isMessageScraped(entry, mesText) {
  if (!entry || !mesText) return false;
  const norm = mesText.replace(/\s+/g, " ").trim();
  return entry.scraps.some((sc) => {
    const orig = (sc.originalText || "").replace(/\s+/g, " ").trim();
    return orig && (norm === orig || norm.includes(orig) || orig.includes(norm));
  });
}

function injectMessageButtons() {
  const s = getSettings();
  const chatEl = document.getElementById("chat");
  if (!chatEl) return;

  if (!s.showMesButton) {
    chatEl.querySelectorAll(".fsb_scrap_btn").forEach((el) => el.remove());
    return;
  }

  const charKey = getCurrentCharKey();
  const store = loadStore();
  const entry = charKey ? store.chars[charKey] : null;

  chatEl.querySelectorAll(".mes").forEach((mesEl) => {
    const mesid = Number(mesEl.getAttribute("mesid"));
    if (Number.isNaN(mesid) || !chat[mesid]) return;

    const btnHost = mesEl.querySelector(".extraMesButtons");
    if (!btnHost) return;

    let btn = btnHost.querySelector(".fsb_scrap_btn");
    if (!btn) {
      btn = document.createElement("div");
      btn.className = "mes_button fsb_scrap_btn";
      btn.textContent = "💌";
      btn.title = "추억 보관함에 저장";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        playSfx("open");
        openSaveScrapPopup(mesid, mesEl);
      });
      btnHost.appendChild(btn);
    }

    const scraped = isMessageScraped(entry, chat[mesid].mes || "");
    btn.classList.toggle("fsb_scraped", scraped);
  });
}

async function openSaveScrapPopup(mesid, mesEl) {
  const charKey = getCurrentCharKey();
  if (!charKey || !chat[mesid]) {
    toastr?.info?.("캐릭터 채팅방에서만 저장할 수 있어요.");
    return;
  }

  const msg = chat[mesid];
  const fullOriginal = String(msg.mes || "").trim();
  const selectedText = (window.getSelection?.()?.toString() || "").trim();
  const initialOriginal = selectedText && selectedText.length >= 2 ? selectedText : fullOriginal;

  let initialTranslated = "";
  const domText = (mesEl?.querySelector(".mes_text")?.innerText || "").trim();
  if (domText && domText !== fullOriginal && !selectedText) {
    initialTranslated = domText;
  }

  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const displayName = getDisplayName(entry);
  const selectedTags = new Set(["#명대사"]);

  const wrap = document.createElement("div");
  wrap.className = "fsb_save_popup";
  wrap.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <b>💌 ${escapeHtml(displayName)} — 순간 저장</b>
      <span class="fsb_hint">${selectedText ? "드래그한 문장이 자동 선택됨" : "원하는 부분만 남기고 지워도 돼요"}</span>
    </div>

    <div class="fsb_btn_row">
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_pick_full">📄 전체 원문</button>
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_pick_dlg">💬 대사만 추출</button>
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_trans_now">🌐 번역해서 담기</button>
    </div>

    <div class="fsb_field">
      <label for="fsb_save_orig">원문 / 간직할 문장</label>
      <textarea id="fsb_save_orig" class="text_pole" rows="5"></textarea>
    </div>

    <div class="fsb_field">
      <label for="fsb_save_trans">한글 번역 (선택)</label>
      <textarea id="fsb_save_trans" class="text_pole" rows="4" placeholder="번역본을 같이 남기려면 직접 적거나 위 [🌐 번역해서 담기]를 누르세요"></textarea>
    </div>

    <div class="fsb_field">
      <label>태그</label>
      <div class="fsb_tag_chips" id="fsb_save_tag_chips">
        ${PRESET_TAGS.map((t) => `<span class="fsb_chip ${t === "#명대사" ? "active" : ""}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</span>`).join("")}
      </div>
      <input id="fsb_save_custom_tag" class="text_pole" type="text" placeholder="직접 입력 (예: #고백 #비오는날, 쉼표 구분)" style="margin-top:4px;" />
    </div>

    <div class="fsb_field">
      <label for="fsb_save_memo">그날의 메모 (선택)</label>
      <input id="fsb_save_memo" class="text_pole" type="text" placeholder="예: 이 대사 보자마자 저장 눌렀다" />
    </div>
  `;

  const origTa = wrap.querySelector("#fsb_save_orig");
  const transTa = wrap.querySelector("#fsb_save_trans");
  origTa.value = initialOriginal;
  transTa.value = initialTranslated;

  wrap.querySelector("#fsb_pick_full").onclick = () => {
    playSfx("blip");
    origTa.value = fullOriginal;
  };
  wrap.querySelector("#fsb_pick_dlg").onclick = () => {
    playSfx("blip");
    const dlg = extractDialoguesOnly(origTa.value || fullOriginal);
    if (!dlg) {
      toastr?.info?.("따옴표로 묶인 대사를 찾지 못했어요.");
      return;
    }
    origTa.value = dlg;
  };
  wrap.querySelector("#fsb_trans_now").onclick = async (e) => {
    playSfx("blip");
    const btn = e.currentTarget;
    const src = origTa.value.trim();
    if (!src) return;
    btn.disabled = true;
    btn.textContent = "⏳ 번역 중...";
    try {
      const tr = await translateText(src);
      if (tr) transTa.value = tr;
      playSfx("next");
    } catch (err) {
      toastr?.error?.(err?.message || "번역에 실패했습니다.");
    } finally {
      btn.disabled = false;
      btn.textContent = "🌐 번역해서 담기";
    }
  };

  wrap.querySelectorAll("#fsb_save_tag_chips .fsb_chip").forEach((chip) => {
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
  if (customTagRaw) {
    customTagRaw.split(/[,\s]+/).forEach((t) => {
      const clean = t.trim();
      if (!clean) return;
      selectedTags.add(clean.startsWith("#") ? clean : `#${clean}`);
    });
  }

  const latestStore = loadStore();
  const latestEntry = getCharEntry(latestStore, charKey);
  latestEntry.scraps.unshift({
    id: `sc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: Date.now(),
    isUser: Boolean(msg.is_user),
    originalText: finalOrig,
    translatedText: finalTrans,
    memo: wrap.querySelector("#fsb_save_memo").value.trim(),
    tags: Array.from(selectedTags),
  });
  saveStore(latestStore);

  playSfx("save");
  injectMessageButtons();
  renderMemoryWidget();
  toastr?.success?.(`${displayName} 추억 보관함에 저장했어요!`);
}

/* ==================== PNG 포토카드 내보내기 ==================== */

function wrapCanvasText(ctx, text, maxWidth) {
  const lines = [];
  const paragraphs = String(text || "").split(/\r?\n/);
  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const ch of para) {
      const test = current + ch;
      if (ctx.measureText(test).width > maxWidth && current.length > 0) {
        lines.push(current);
        current = ch;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

async function downloadPhotocardPng(entry, scrap, themeName = "retro") {
  const themes = {
    retro: {
      bg: "#161122",
      card: "#221a35",
      border: "#ff9bc5",
      title: "#ffe6f2",
      sub: "#ceb6cb",
      text: "#f9f4fb",
      trans: "#ffd7e9",
      memoBg: "rgba(255, 155, 197, 0.16)",
      memoText: "#ffeaf3",
      accent: "#ff7fb2",
      isRetro: true,
    },
    velvet: {
      bg: "#16131a",
      card: "#221d28",
      border: "#b8849a",
      title: "#f7e7ee",
      sub: "#bca8b2",
      text: "#f3eef2",
      trans: "#f8d8e6",
      memoBg: "rgba(255, 160, 195, 0.14)",
      memoText: "#ffd6e7",
      accent: "#e589b0",
      isRetro: false,
    },
    cream: {
      bg: "#efe8df",
      card: "#fffcf8",
      border: "#d8c6b8",
      title: "#2e2421",
      sub: "#83726c",
      text: "#352b27",
      trans: "#5d3a46",
      memoBg: "#f8edf1",
      memoText: "#7a4458",
      accent: "#c86d8e",
      isRetro: false,
    },
  };
  const th = themes[themeName] || themes.retro;
  const W = 960;
  const padOuter = 44;
  const padInner = 46;
  const contentW = W - (padOuter + padInner) * 2;

  const tempCanvas = document.createElement("canvas");
  const mctx = tempCanvas.getContext("2d");

  mctx.font = "400 26px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  const origLines = scrap.originalText ? wrapCanvasText(mctx, scrap.originalText, contentW - 26) : [];
  mctx.font = "500 26px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  const transLines = scrap.translatedText ? wrapCanvasText(mctx, scrap.translatedText, contentW - 26) : [];
  mctx.font = "italic 23px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  const memoLines = scrap.memo ? wrapCanvasText(mctx, `“${scrap.memo}”`, contentW - 36) : [];

  const lineH = 39;
  let bodyH = 0;
  if (origLines.length) bodyH += origLines.length * lineH + 16;
  if (origLines.length && transLines.length) bodyH += 24;
  if (transLines.length) bodyH += transLines.length * lineH + 16;
  if (memoLines.length) bodyH += memoLines.length * 34 + 36;

  const headerH = 122;
  const footerH = 74;
  const H = Math.max(540, padOuter * 2 + padInner * 2 + headerH + bodyH + footerH);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = th.bg;
  ctx.fillRect(0, 0, W, H);

  const cx = padOuter;
  const cy = padOuter;
  const cw = W - padOuter * 2;
  const ch = H - padOuter * 2;

  if (th.isRetro) {
    // 레트로 게임 창 그림자 & 이중 픽셀 테두리
    ctx.fillStyle = "#0a0712";
    ctx.fillRect(cx + 8, cy + 8, cw, ch);
    ctx.fillStyle = th.card;
    ctx.fillRect(cx, cy, cw, ch);
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 4;
    ctx.strokeRect(cx, cy, cw, ch);
    ctx.strokeStyle = "rgba(255,255,255,0.2)";
    ctx.lineWidth = 2;
    ctx.strokeRect(cx + 10, cy + 10, cw - 20, ch - 20);
  } else {
    ctx.fillStyle = th.card;
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(cx, cy, cw, ch, 26);
    ctx.fill();
    ctx.stroke();
  }

  const innerX = cx + padInner;
  let y = cy + padInner;

  const visualUrl = getCharacterVisualUrl(entry);
  const avatarImg = await loadImgFromSrc(visualUrl);
  const avSize = 78;

  if (avatarImg) {
    ctx.save();
    ctx.imageSmoothingEnabled = entry.pixelMode === "default";
    if (th.isRetro) {
      ctx.fillStyle = "rgba(255,255,255,0.06)";
      ctx.fillRect(innerX, y, avSize, avSize);
      ctx.drawImage(avatarImg, innerX, y, avSize, avSize);
      ctx.strokeStyle = th.accent;
      ctx.lineWidth = 3;
      ctx.strokeRect(innerX, y, avSize, avSize);
    } else {
      ctx.beginPath();
      ctx.arc(innerX + avSize / 2, y + avSize / 2, avSize / 2, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(avatarImg, innerX, y, avSize, avSize);
      ctx.restore();
      ctx.strokeStyle = th.accent;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(innerX + avSize / 2, y + avSize / 2, avSize / 2, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  const displayName = getDisplayName(entry);
  ctx.fillStyle = th.title;
  ctx.font = "700 30px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  ctx.fillText(displayName, innerX + avSize + 22, y + 34);

  ctx.fillStyle = th.sub;
  ctx.font = "400 21px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  const subLine = `${formatDateKo(scrap.createdAt)}  ·  ${(scrap.tags || []).join(" ")}`;
  ctx.fillText(subLine, innerX + avSize + 22, y + 67);

  y += headerH;

  ctx.strokeStyle = th.border;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(innerX, y - 22);
  ctx.lineTo(innerX + contentW, y - 22);
  ctx.stroke();
  ctx.globalAlpha = 1;

  const quoteStartY = y;
  const quoteHeight =
    (origLines.length ? origLines.length * lineH + 10 : 0) +
    (origLines.length && transLines.length ? 24 : 0) +
    (transLines.length ? transLines.length * lineH + 10 : 0);

  if (quoteHeight > 0) {
    ctx.fillStyle = th.accent;
    ctx.fillRect(innerX, quoteStartY - 12, 5, quoteHeight);
  }

  if (origLines.length) {
    ctx.fillStyle = th.text;
    ctx.font = "400 26px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
    for (const line of origLines) {
      ctx.fillText(line, innerX + 22, y + 14);
      y += lineH;
    }
    y += 16;
  }

  if (origLines.length && transLines.length) {
    ctx.strokeStyle = th.border;
    ctx.globalAlpha = 0.35;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(innerX + 22, y - 6);
    ctx.lineTo(innerX + contentW, y - 6);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    y += 20;
  }

  if (transLines.length) {
    ctx.fillStyle = th.trans;
    ctx.font = "500 26px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
    for (const line of transLines) {
      ctx.fillText(line, innerX + 22, y + 14);
      y += lineH;
    }
    y += 16;
  }

  if (memoLines.length) {
    const mBoxH = memoLines.length * 34 + 26;
    ctx.fillStyle = th.memoBg;
    ctx.beginPath();
    ctx.roundRect(innerX, y, contentW, mBoxH, th.isRetro ? 8 : 14);
    ctx.fill();

    ctx.fillStyle = th.memoText;
    ctx.font = "italic 23px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
    let my = y + 36;
    for (const line of memoLines) {
      ctx.fillText(line, innerX + 18, my);
      my += 34;
    }
  }

  ctx.fillStyle = th.sub;
  ctx.font = "600 19px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(th.isRetro ? "▶ SAVE · 픽셀 추억 보관함" : "💌 픽셀 추억 보관함", innerX + contentW, cy + ch - 26);

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeName = displayName.replace(/[\\/:*?"<>|]/g, "_");
    a.href = url;
    a.download = `${safeName}_memory_${formatDateKo(scrap.createdAt)}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    playSfx("save");
    toastr?.success?.("포토카드 이미지를 저장했어요!");
  }, "image/png");
}

/* ==================== 메인 모달 (인트로 게임 + 포토카드첩 + 도트·분위기 커스텀) ==================== */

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
  let activeTab = initialTab; // cards | custom | intro
  let introStep = 1; // 1: 이름 | 2: 도트 캐릭터 | 3: 방 분위기 | 4: 완료
  let activeTag = "전체";
  let searchQuery = "";
  let isFullscreen = false;

  const modal = document.createElement("div");
  modal.className = "fsb_modal";

  function renderChibiEditor(container, entry, onChange) {
    const cfg = entry.chibiConfig || { ...DEFAULT_CHIBI };
    const previewUrl = renderChibiToDataUrl(cfg);

    container.innerHTML = `
      <div class="fsb_vn_portrait_box">
        <div class="fsb_vn_sprite_frame">
          <img id="fsb_chibi_preview" class="fsb-pixel-img" src="${previewUrl}" alt="SD 픽셀 캐릭터" />
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;flex:1;min-width:220px;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="menu_button fsb_mini_btn" id="fsb_chibi_ai_btn">✨ 시트 보고 AI 자동 조립</button>
            <button type="button" class="menu_button fsb_mini_btn" id="fsb_chibi_rand_btn">🎲 랜덤 뽑기</button>
          </div>
          <div class="fsb_field">
            <label>피부톤</label>
            <div class="fsb_part_grid">
              ${CHIBI_SKINS.map(
                (sk) => `<span class="fsb_color_dot ${cfg.skin === sk.id ? "active" : ""}" data-part="skin" data-val="${sk.id}" title="${sk.name}" style="background:${sk.base};"></span>`
              ).join("")}
            </div>
          </div>
          <div class="fsb_field">
            <label>머리색</label>
            <div class="fsb_part_grid">
              ${CHIBI_HAIR_COLORS.map(
                (hc) => `<span class="fsb_color_dot ${cfg.hairColor === hc.id ? "active" : ""}" data-part="hairColor" data-val="${hc.id}" title="${hc.name}" style="background:${hc.base};"></span>`
              ).join("")}
            </div>
          </div>
          <div class="fsb_field">
            <label>눈 색 &amp; 눈매</label>
            <div class="fsb_part_grid">
              ${CHIBI_EYE_COLORS.map(
                (ec) => `<span class="fsb_color_dot ${cfg.eyeColor === ec.id ? "active" : ""}" data-part="eyeColor" data-val="${ec.id}" title="${ec.name}" style="background:${ec.color};"></span>`
              ).join("")}
              <span class="fsb_chip ${cfg.eyeMood === "cool" ? "active" : ""}" data-part="eyeMood" data-val="cool">시크</span>
              <span class="fsb_chip ${cfg.eyeMood === "sweet" ? "active" : ""}" data-part="eyeMood" data-val="sweet">다정</span>
            </div>
          </div>
          <div class="fsb_field">
            <label>헤어 스타일</label>
            <div class="fsb_part_grid">
              ${CHIBI_HAIR_STYLES.map(
                (hs) => `<span class="fsb_chip ${cfg.hairStyle === hs.id ? "active" : ""}" data-part="hairStyle" data-val="${hs.id}">${hs.name}</span>`
              ).join("")}
            </div>
          </div>
          <div class="fsb_field">
            <label>의상</label>
            <div class="fsb_part_grid">
              ${CHIBI_OUTFITS.map(
                (of) => `<span class="fsb_chip ${cfg.outfit === of.id ? "active" : ""}" data-part="outfit" data-val="${of.id}">${of.name}</span>`
              ).join("")}
            </div>
          </div>
          <div class="fsb_field">
            <label>소품·포인트</label>
            <div class="fsb_part_grid">
              ${CHIBI_PROPS.map(
                (pr) => `<span class="fsb_chip ${cfg.prop === pr.id ? "active" : ""}" data-part="prop" data-val="${pr.id}">${pr.name}</span>`
              ).join("")}
            </div>
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll("[data-part]").forEach((el) => {
      el.onclick = () => {
        playSfx("blip");
        const part = el.getAttribute("data-part");
        const val = el.getAttribute("data-val");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.pixelMode = "chibi";
        en.chibiConfig = { ...(en.chibiConfig || DEFAULT_CHIBI), [part]: val };
        saveStore(st);
        onChange();
      };
    });

    container.querySelector("#fsb_chibi_rand_btn").onclick = () => {
      playSfx("next");
      const pick = (arr) => arr[Math.floor(Math.random() * arr.length)].id;
      const st = loadStore();
      const en = getCharEntry(st, selectedKey);
      en.pixelMode = "chibi";
      en.chibiConfig = {
        skin: pick(CHIBI_SKINS),
        hairColor: pick(CHIBI_HAIR_COLORS),
        hairStyle: pick(CHIBI_HAIR_STYLES),
        eyeColor: pick(CHIBI_EYE_COLORS),
        eyeMood: Math.random() > 0.5 ? "cool" : "sweet",
        outfit: pick(CHIBI_OUTFITS),
        prop: pick(CHIBI_PROPS),
      };
      saveStore(st);
      onChange();
    };

    container.querySelector("#fsb_chibi_ai_btn").onclick = async (e) => {
      playSfx("blip");
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "⏳ 분석 중...";
      try {
        const rec = await aiRecommendAll(selectedKey);
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.pixelMode = "chibi";
        if (rec.chibi && typeof rec.chibi === "object") {
          en.chibiConfig = { ...DEFAULT_CHIBI, ...rec.chibi };
        }
        saveStore(st);
        playSfx("save");
        toastr?.success?.("캐릭터 시트에 맞춰 도트 인형을 조립했어요!");
        onChange();
      } catch (err) {
        toastr?.error?.(err?.message || "자동 조립에 실패했습니다.");
      } finally {
        btn.disabled = false;
        btn.textContent = "✨ 시트 보고 AI 자동 조립";
      }
    };
  }

  function renderModal() {
    const latestStore = loadStore();
    const entry = getCharEntry(latestStore, selectedKey);
    const displayName = getDisplayName(entry);
    const visualUrl = getCharacterVisualUrl(entry);
    const isPixel = entry.pixelMode !== "default";
    const scraps = entry.scraps || [];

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

    modal.classList.toggle("fsb_fullscreen", isFullscreen);

    modal.innerHTML = `
      <div class="fsb_header">
        <div class="fsb_header_left">
          ${visualUrl ? `<img class="fsb_char_avatar ${isPixel ? "fsb-pixel-img" : ""}" src="${escapeHtml(visualUrl)}" alt="" />` : ""}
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
            <div class="fsb_sub_stats">LV.${entry.totalTurnsSeen} · 저장된 순간 ${scraps.length}개</div>
          </div>
        </div>
        <div class="fsb_header_right">
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_toggle_sfx" title="게임 효과음 켜기/끄기">
            ${s.sfxEnabled ? "🔊 효과음 ON" : "🔇 효과음 OFF"}
          </button>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_toggle_fs">
            ${isFullscreen ? "✕ 축소" : "⛶ 크게 보기"}
          </button>
        </div>
      </div>

      <div class="fsb_tabs">
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "cards" ? "active" : ""}" data-tab="cards">📸 포토카드첩 (${scraps.length})</button>
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "custom" ? "active" : ""}" data-tab="custom">👾 도트 &amp; 분위기 설정</button>
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "intro" ? "active" : ""}" data-tab="intro">🎮 루트 시작하기</button>
      </div>

      <div id="fsb_tab_body"></div>
    `;

    modal.querySelector("#fsb_modal_char_sel").onchange = (e) => {
      playSfx("blip");
      selectedKey = e.target.value;
      activeTag = "전체";
      searchQuery = "";
      introStep = 1;
      renderModal();
    };

    modal.querySelector("#fsb_toggle_sfx").onclick = () => {
      s.sfxEnabled = !s.sfxEnabled;
      saveSettingsDebounced();
      if (s.sfxEnabled) playSfx("blip");
      renderModal();
    };

    modal.querySelector("#fsb_toggle_fs").onclick = () => {
      playSfx("blip");
      isFullscreen = !isFullscreen;
      renderModal();
    };

    modal.querySelectorAll(".fsb_tab_btn").forEach((btn) => {
      btn.onclick = () => {
        playSfx("blip");
        activeTab = btn.getAttribute("data-tab");
        if (activeTab === "intro") introStep = 1;
        renderModal();
      };
    });

    const body = modal.querySelector("#fsb_tab_body");

    if (activeTab === "intro") {
      renderIntroStage(body, entry, visualUrl, isPixel);
    } else if (activeTab === "cards") {
      renderCardsTab(body, entry, displayName, visualUrl, isPixel, scraps, allTags, filtered);
    } else {
      renderCustomTab(body, entry);
    }
  }

  function renderIntroStage(body, entry, visualUrl, isPixel) {
    const displayName = getDisplayName(entry);
    body.innerHTML = `<div class="fsb_vn_stage" id="fsb_vn_stage"></div>`;
    const stage = body.querySelector("#fsb_vn_stage");

    if (introStep === 1) {
      stage.innerHTML = `
        <div class="fsb_vn_top">
          <span class="fsb_vn_badge">STEP 1 / 3 · 새로운 루트</span>
          <span>${escapeHtml(entry.name)}</span>
        </div>
        <div class="fsb_vn_portrait_box">
          <div class="fsb_vn_sprite_frame">
            ${visualUrl ? `<img class="${isPixel ? "fsb-pixel-img" : ""}" src="${escapeHtml(visualUrl)}" alt="" />` : "🕹️"}
          </div>
        </div>
        <div class="fsb_vn_dialogue">
          <div class="fsb_vn_speaker">시스템</div>
          <div><b>${escapeHtml(entry.name)}</b>님과의 새로운 추억 보관함이 열렸어요!<br/>앞으로 이 사람을 어떤 이름(호칭)으로 부르고 기억할까요?</div>
        </div>
        <div class="fsb_field">
          <input id="fsb_in_nick" class="text_pole" type="text" value="${escapeHtml(entry.nickname || "")}" placeholder="원래 이름(${escapeHtml(entry.name)})을 쓰려면 비워두셔도 돼요" />
        </div>
        <div class="fsb_vn_choices">
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s1_next">▶ 이 이름으로 계속하기</button>
        </div>
      `;
      stage.querySelector("#fsb_s1_next").onclick = () => {
        playSfx("next");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.nickname = stage.querySelector("#fsb_in_nick").value.trim();
        saveStore(st);
        introStep = 2;
        renderModal();
      };
    } else if (introStep === 2) {
      stage.innerHTML = `
        <div class="fsb_vn_top">
          <span class="fsb_vn_badge">STEP 2 / 3 · 도트 캐릭터 만들기</span>
          <span>${escapeHtml(displayName)}</span>
        </div>
        <div class="fsb_vn_portrait_box">
          <div class="fsb_vn_sprite_frame">
            ${visualUrl ? `<img class="${isPixel ? "fsb-pixel-img" : ""}" src="${escapeHtml(visualUrl)}" alt="" />` : "👾"}
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            <div>현재 모드: <b>${entry.pixelMode === "portrait" ? "🖼️ 도트 초상화" : entry.pixelMode === "chibi" ? "👾 SD 픽셀 인형" : "📷 기본 프사"}</b></div>
            <label class="menu_button fsb_mini_btn" style="cursor:pointer;">
              📁 내 사진 첨부해서 도트 변환
              <input id="fsb_in_upload" type="file" accept="image/*" style="display:none;" />
            </label>
          </div>
        </div>
        <div id="fsb_intro_chibi_slot"></div>
        <div class="fsb_vn_dialogue">
          <div class="fsb_vn_speaker">시스템</div>
          <div><b>${escapeHtml(displayName)}</b>의 도트 캐릭터를 어떤 방식으로 만들까요?</div>
        </div>
        <div class="fsb_vn_choices">
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s2_portrait">▶ 🖼️ 지금 프로필 사진을 레트로 도트 초상화로 변환하기</button>
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s2_chibi">▶ 👾 AI로 캐릭터 시트에 맞는 SD 픽셀 인형 만들기</button>
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s2_default">▶ 📷 기본 프로필 사진 그대로 쓰기</button>
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s2_go">▶ 다음 단계로 넘어가기 →</button>
        </div>
      `;

      if (entry.pixelMode === "chibi") {
        renderChibiEditor(stage.querySelector("#fsb_intro_chibi_slot"), entry, () => renderModal());
      }

      stage.querySelector("#fsb_in_upload").onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        playSfx("blip");
        try {
          const dataUrl = await pixelateImageToDataUrl(file);
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          en.pixelMode = "portrait";
          en.pixelPortraitUrl = dataUrl;
          saveStore(st);
          playSfx("save");
          renderModal();
        } catch (err) {
          toastr?.error?.(err?.message || "사진 변환에 실패했습니다.");
        }
      };

      stage.querySelector("#fsb_s2_portrait").onclick = async (e) => {
        playSfx("blip");
        const btn = e.currentTarget;
        const avatarSrc = entry.avatar ? getThumbnailUrl("avatar", entry.avatar) : "";
        if (!avatarSrc) {
          toastr?.info?.("기본 프로필 사진이 없어 위 [📁 내 사진 첨부]를 이용해주세요!");
          return;
        }
        btn.disabled = true;
        btn.textContent = "⏳ 도트로 변환 중...";
        try {
          const dataUrl = await pixelateImageToDataUrl(avatarSrc);
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          en.pixelMode = "portrait";
          en.pixelPortraitUrl = dataUrl;
          saveStore(st);
          playSfx("save");
          renderModal();
        } catch (err) {
          toastr?.error?.(err?.message || "변환에 실패했습니다.");
          btn.disabled = false;
        }
      };

      stage.querySelector("#fsb_s2_chibi").onclick = async (e) => {
        playSfx("blip");
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = "⏳ 캐릭터 시트를 읽고 도트 인형 조립 중...";
        try {
          const rec = await aiRecommendAll(selectedKey);
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          en.pixelMode = "chibi";
          if (rec.chibi && typeof rec.chibi === "object") {
            en.chibiConfig = { ...DEFAULT_CHIBI, ...rec.chibi };
          }
          saveStore(st);
          playSfx("save");
          renderModal();
        } catch {
          // API 미연결 시에도 바로 에디터 열어줌
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          en.pixelMode = "chibi";
          saveStore(st);
          renderModal();
        }
      };

      stage.querySelector("#fsb_s2_default").onclick = () => {
        playSfx("next");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.pixelMode = "default";
        saveStore(st);
        introStep = 3;
        renderModal();
      };

      stage.querySelector("#fsb_s2_go").onclick = () => {
        playSfx("next");
        introStep = 3;
        renderModal();
      };
    } else if (introStep === 3) {
      stage.innerHTML = `
        <div class="fsb_vn_top">
          <span class="fsb_vn_badge">STEP 3 / 3 · 대화방 분위기 연출</span>
          <span>${escapeHtml(displayName)}</span>
        </div>
        <div class="fsb_vn_dialogue">
          <div class="fsb_vn_speaker">시스템</div>
          <div>마지막으로 대화방의 작은 디테일도 맞춰둘까요?<br/>(입력창 안내 문구 &amp; 답장을 기다릴 때 뜨는 짧은 행동 문장)</div>
        </div>
        <div class="fsb_field">
          <label>입력창 안내 문구</label>
          <input id="fsb_s3_ph" class="text_pole" type="text" value="${escapeHtml(entry.placeholder || "")}" placeholder="예: ${escapeHtml(displayName)}과 이어갈 이야기..." />
        </div>
        <div class="fsb_field">
          <label>답장 기다리는 중 상태 배지 (줄바꿈으로 여러 개)</label>
          <textarea id="fsb_s3_gen" class="text_pole" rows="3" placeholder="예: ${escapeHtml(displayName)}이(가) 생각에 잠긴 듯 시선을 내렸다...">${escapeHtml((entry.genMessages || []).join("\n"))}</textarea>
        </div>
        <div class="fsb_vn_choices">
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s3_ai">▶ ✨ AI가 캐릭터에 맞게 자동 추천해주기</button>
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s3_finish">▶ 💌 이 설정으로 루트 시작하기!</button>
        </div>
      `;

      stage.querySelector("#fsb_s3_ai").onclick = async (e) => {
        playSfx("blip");
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = "⏳ 분위기 문구 생성 중...";
        try {
          const rec = await aiRecommendAll(selectedKey);
          if (rec.placeholder) stage.querySelector("#fsb_s3_ph").value = rec.placeholder;
          if (Array.isArray(rec.genMessages)) {
            stage.querySelector("#fsb_s3_gen").value = rec.genMessages.join("\n");
          }
          playSfx("next");
        } catch (err) {
          toastr?.error?.(err?.message || "추천 생성에 실패했습니다.");
        } finally {
          btn.disabled = false;
          btn.textContent = "▶ ✨ AI가 캐릭터에 맞게 자동 추천해주기";
        }
      };

      stage.querySelector("#fsb_s3_finish").onclick = () => {
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.customEnabled = true;
        en.setupDone = true;
        en.setupSkipped = false;
        en.placeholder = stage.querySelector("#fsb_s3_ph").value.trim();
        en.genMessages = stage
          .querySelector("#fsb_s3_gen")
          .value.split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        saveStore(st);
        playSfx("save");
        applyInputPlaceholder();
        renderMemoryWidget();
        introStep = 4;
        renderModal();
      };
    } else {
      stage.innerHTML = `
        <div class="fsb_vn_top">
          <span class="fsb_vn_badge">COMPLETE · 루트 오픈!</span>
          <span>${escapeHtml(displayName)}</span>
        </div>
        <div class="fsb_vn_portrait_box">
          <div class="fsb_vn_sprite_frame">
            ${visualUrl ? `<img class="${isPixel ? "fsb-pixel-img" : ""}" src="${escapeHtml(visualUrl)}" alt="" />` : "💌"}
          </div>
        </div>
        <div class="fsb_vn_dialogue">
          <div class="fsb_vn_speaker">${escapeHtml(displayName)}</div>
          <div>준비가 끝났어요! 이제 채팅방에서 마음에 남는 대사 옆 <b>💌 버튼</b>을 누르면, 나만의 레트로 포토카드로 차곡차곡 모입니다.</div>
        </div>
        <div class="fsb_vn_choices">
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s4_cards">▶ 📸 포토카드첩 보러 가기</button>
        </div>
      `;
      stage.querySelector("#fsb_s4_cards").onclick = () => {
        playSfx("blip");
        activeTab = "cards";
        renderModal();
      };
    }
  }

  function renderCardsTab(body, entry, displayName, visualUrl, isPixel, scraps, allTags, filtered) {
    body.innerHTML = `
      <div class="fsb_filter_bar" style="margin-bottom:10px;">
        <div class="fsb_tag_chips">
          ${Array.from(allTags)
            .map((t) => `<span class="fsb_chip ${t === activeTag ? "active" : ""}" data-filter-tag="${escapeHtml(t)}">${escapeHtml(t)}</span>`)
            .join("")}
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <select id="fsb_png_theme" class="text_pole" style="width:auto;" title="PNG 저장 카드 테마">
            <option value="retro" ${s.cardTheme === "retro" ? "selected" : ""}>🕹️ 레트로 게임창</option>
            <option value="velvet" ${s.cardTheme === "velvet" ? "selected" : ""}>🕯️ 다크 벨벳</option>
            <option value="cream" ${s.cardTheme === "cream" ? "selected" : ""}>🤍 크림 폴라로이드</option>
          </select>
          <input id="fsb_search_box" class="text_pole fsb_search_input" type="search" placeholder="대사·메모 검색" value="${escapeHtml(searchQuery)}" />
        </div>
      </div>
      ${
        filtered.length === 0
          ? `<div class="fsb_empty_state">아직 간직한 순간이 없어요 💌<br/>채팅방에서 마음에 드는 말풍선 옆 <b>💌 버튼</b>을 눌러 첫 포토카드를 만들어보세요!</div>`
          : `<div class="fsb_card_grid">
              ${filtered
                .map(
                  (sc) => `
                  <div class="fsb_photocard" data-id="${escapeHtml(sc.id)}">
                    <div class="fsb_card_top">
                      <div class="fsb_card_author">
                        ${visualUrl ? `<img class="${isPixel ? "fsb-pixel-img" : ""}" src="${escapeHtml(visualUrl)}" alt="" />` : ""}
                        <span>${escapeHtml(displayName)}</span>
                      </div>
                      <span>${formatDateKo(sc.createdAt)}</span>
                    </div>
                    <div class="fsb_card_body">
                      ${sc.originalText ? `<div>${escapeHtml(sc.originalText)}</div>` : ""}
                      ${sc.translatedText ? `<div class="fsb_card_trans">${escapeHtml(sc.translatedText)}</div>` : ""}
                    </div>
                    ${sc.memo ? `<div class="fsb_card_memo">“${escapeHtml(sc.memo)}”</div>` : ""}
                    ${
                      sc.tags?.length
                        ? `<div class="fsb_card_tags">${sc.tags.map((t) => `<span class="fsb_card_tag">${escapeHtml(t)}</span>`).join("")}</div>`
                        : ""
                    }
                    <div class="fsb_card_actions">
                      <div class="fsb_card_actions_left">
                        <button type="button" class="menu_button fsb_mini_btn fsb_act_png">🖼️ 이미지 저장</button>
                        <button type="button" class="menu_button fsb_mini_btn fsb_act_copy">📋 복사</button>
                      </div>
                      <div class="fsb_card_actions_right">
                        <button type="button" class="menu_button fsb_mini_btn fsb_act_del">🗑️</button>
                      </div>
                    </div>
                  </div>`
                )
                .join("")}
            </div>`
      }
    `;

    body.querySelectorAll("[data-filter-tag]").forEach((chip) => {
      chip.onclick = () => {
        playSfx("blip");
        activeTag = chip.getAttribute("data-filter-tag");
        renderModal();
      };
    });

    const searchEl = body.querySelector("#fsb_search_box");
    searchEl.oninput = (e) => {
      searchQuery = e.target.value;
      renderModal();
      const nextBox = modal.querySelector("#fsb_search_box");
      if (nextBox) {
        nextBox.focus();
        nextBox.setSelectionRange(searchQuery.length, searchQuery.length);
      }
    };

    body.querySelector("#fsb_png_theme").onchange = (e) => {
      playSfx("blip");
      s.cardTheme = e.target.value;
      saveSettingsDebounced();
    };

    body.querySelectorAll(".fsb_photocard").forEach((cardEl) => {
      const scId = cardEl.getAttribute("data-id");
      const sc = scraps.find((x) => x.id === scId);
      if (!sc) return;

      cardEl.querySelector(".fsb_act_png").onclick = () => {
        downloadPhotocardPng(entry, sc, s.cardTheme);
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

  function renderCustomTab(body, entry) {
    body.innerHTML = `
      <div class="fsb_section_box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <b>👾 캐릭터 표현 방식</b>
          <div class="fsb_btn_row">
            <span class="fsb_chip ${entry.pixelMode === "default" ? "active" : ""}" data-pmode="default">📷 기본 프사</span>
            <span class="fsb_chip ${entry.pixelMode === "portrait" ? "active" : ""}" data-pmode="portrait">🖼️ 도트 초상화</span>
            <span class="fsb_chip ${entry.pixelMode === "chibi" ? "active" : ""}" data-pmode="chibi">👾 SD 픽셀 인형</span>
          </div>
        </div>
        <div id="fsb_custom_pixel_area"></div>
      </div>

      <div class="fsb_section_box" style="margin-top:10px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <label class="checkbox_label">
            <input id="fsb_c_enabled" type="checkbox" ${entry.customEnabled ? "checked" : ""} />
            <span><b>${escapeHtml(entry.name)}</b> 방에서 분위기 문구 사용</span>
          </label>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_c_ai_btn">✨ 시트 보고 자동 추천</button>
        </div>

        <div class="fsb_field">
          <label for="fsb_c_nick">호칭 / 별명 (비워두면 원래 이름)</label>
          <input id="fsb_c_nick" class="text_pole" type="text" value="${escapeHtml(entry.nickname || "")}" placeholder="예: 바론" />
        </div>

        <div class="fsb_field">
          <label for="fsb_c_ph">입력창 안내 문구</label>
          <input id="fsb_c_ph" class="text_pole" type="text" value="${escapeHtml(entry.placeholder || "")}" placeholder="예: 바론과 이어갈 이야기..." />
        </div>

        <div class="fsb_field">
          <label for="fsb_c_gen">답장 기다리는 중 상태 배지 문구 (줄바꿈으로 여러 개 등록 시 랜덤)</label>
          <textarea id="fsb_c_gen" class="text_pole" rows="3" placeholder="예: 바론이 위스키 잔을 내려놓고 생각에 잠겼다...">${escapeHtml((entry.genMessages || []).join("\n"))}</textarea>
        </div>

        <div class="fsb_btn_row">
          <button type="button" class="menu_button" id="fsb_c_save">💾 커스텀 저장</button>
        </div>
      </div>
    `;

    const pixelArea = body.querySelector("#fsb_custom_pixel_area");
    if (entry.pixelMode === "chibi") {
      renderChibiEditor(pixelArea, entry, () => renderModal());
    } else if (entry.pixelMode === "portrait") {
      const pUrl = getCharacterVisualUrl(entry);
      pixelArea.innerHTML = `
        <div class="fsb_vn_portrait_box">
          <div class="fsb_vn_sprite_frame">
            ${pUrl ? `<img class="fsb-pixel-img" src="${escapeHtml(pUrl)}" alt="" />` : "🖼️"}
          </div>
          <div class="fsb_btn_row">
            <button type="button" class="menu_button fsb_mini_btn" id="fsb_p_from_avatar">🖼️ 현재 프사로 도트 변환</button>
            <label class="menu_button fsb_mini_btn" style="cursor:pointer;">
              📁 내 사진 첨부해서 변환
              <input id="fsb_p_upload" type="file" accept="image/*" style="display:none;" />
            </label>
          </div>
        </div>
      `;
      pixelArea.querySelector("#fsb_p_from_avatar").onclick = async () => {
        playSfx("blip");
        const src = entry.avatar ? getThumbnailUrl("avatar", entry.avatar) : "";
        if (!src) return;
        const dataUrl = await pixelateImageToDataUrl(src);
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.pixelPortraitUrl = dataUrl;
        saveStore(st);
        playSfx("save");
        renderMemoryWidget();
        renderModal();
      };
      pixelArea.querySelector("#fsb_p_upload").onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const dataUrl = await pixelateImageToDataUrl(file);
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.pixelPortraitUrl = dataUrl;
        saveStore(st);
        playSfx("save");
        renderMemoryWidget();
        renderModal();
      };
    }

    body.querySelectorAll("[data-pmode]").forEach((chip) => {
      chip.onclick = async () => {
        playSfx("blip");
        const mode = chip.getAttribute("data-pmode");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.pixelMode = mode;
        if (mode === "portrait" && !en.pixelPortraitUrl && en.avatar) {
          try {
            en.pixelPortraitUrl = await pixelateImageToDataUrl(getThumbnailUrl("avatar", en.avatar));
          } catch {}
        }
        saveStore(st);
        renderMemoryWidget();
        renderModal();
      };
    });

    body.querySelector("#fsb_c_ai_btn").onclick = async (e) => {
      playSfx("blip");
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "⏳ 추천 생성 중...";
      try {
        const rec = await aiRecommendAll(selectedKey);
        if (rec.nickname) body.querySelector("#fsb_c_nick").value = rec.nickname;
        if (rec.placeholder) body.querySelector("#fsb_c_ph").value = rec.placeholder;
        if (Array.isArray(rec.genMessages)) {
          body.querySelector("#fsb_c_gen").value = rec.genMessages.join("\n");
        }
        playSfx("next");
        toastr?.success?.("추천 문구를 채웠어요! [💾 커스텀 저장]을 눌러주세요.");
      } catch (err) {
        toastr?.error?.(err?.message || "추천 생성에 실패했습니다.");
      } finally {
        btn.disabled = false;
        btn.textContent = "✨ 시트 보고 자동 추천";
      }
    };

    body.querySelector("#fsb_c_save").onclick = () => {
      const st = loadStore();
      const en = getCharEntry(st, selectedKey);
      en.customEnabled = body.querySelector("#fsb_c_enabled").checked;
      en.setupDone = true;
      en.nickname = body.querySelector("#fsb_c_nick").value.trim();
      en.placeholder = body.querySelector("#fsb_c_ph").value.trim();
      en.genMessages = body
        .querySelector("#fsb_c_gen")
        .value.split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      saveStore(st);
      playSfx("save");
      applyInputPlaceholder();
      renderMemoryWidget();
      renderModal();
      toastr?.success?.("설정을 저장했어요!");
    };
  }

  renderModal();
  await callGenericPopup(modal, POPUP_TYPE.TEXT, "", {
    okButton: "닫기",
    wide: true,
    customClass: "fsb_popup_wide",
  });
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
  item.innerHTML = `<span class="fsb-wand-emoji">🕹️</span><span>픽셀 추억 보관함</span>`;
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
  const widChk = document.getElementById("fsb_show_widget");
  const sfxChk = document.getElementById("fsb_sfx_enabled");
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
  if (openBtn) openBtn.onclick = () => openScrapbookModal("cards");
  if (updBtn) updBtn.onclick = () => selfUpdateExtension(updStatus);
}

function refreshChatUI() {
  syncTurnCounter();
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

  if (eventSource && event_types) {
    eventSource.on(event_types.CHAT_CHANGED, () => {
      removeGenBadge();
      setTimeout(refreshChatUI, 120);
    });
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, () => {
      setTimeout(refreshChatUI, 80);
    });
    eventSource.on(event_types.USER_MESSAGE_RENDERED, () => {
      setTimeout(refreshChatUI, 80);
    });
    eventSource.on(event_types.MESSAGE_RECEIVED, () => {
      removeGenBadge();
      setTimeout(refreshChatUI, 100);
    });
    eventSource.on(event_types.MESSAGE_SENT, () => {
      setTimeout(refreshChatUI, 80);
    });
    eventSource.on(event_types.GENERATION_STARTED, () => {
      showGenBadge();
    });
    eventSource.on(event_types.GENERATION_ENDED, () => {
      removeGenBadge();
    });
    if (event_types.GENERATION_STOPPED) {
      eventSource.on(event_types.GENERATION_STOPPED, () => {
        removeGenBadge();
      });
    }
  }

  const chatEl = document.getElementById("chat");
  if (chatEl && !chatObserver) {
    chatObserver = new MutationObserver(() => {
      injectMessageButtons();
    });
    chatObserver.observe(chatEl, { childList: true });
  }
});
