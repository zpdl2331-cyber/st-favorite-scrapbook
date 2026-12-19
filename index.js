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
  profileId: "",
  povProfileId: "",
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
  { id: "slick", name: "포마드·올백" },
  { id: "long", name: "장발" },
  { id: "wavy", name: "웨이브" },
  { id: "ponytail", name: "포니테일" },
];

const CHIBI_OUTFITS = [
  { id: "threepiece", name: "쓰리피스 수트" },
  { id: "suit", name: "블랙 수트" },
  { id: "military", name: "전술 군복" },
  { id: "vest", name: "셔츠·조끼" },
  { id: "coat", name: "코트" },
  { id: "hoodie", name: "후드" },
  { id: "cardigan", name: "가디건" },
];

const CHIBI_PROPS = [
  { id: "none", name: "없음" },
  { id: "gem", name: "💎 보석" },
  { id: "rose", name: "🌹 장미" },
  { id: "glasses", name: "👓 안경" },
  { id: "cat", name: "🐱 고양이귀" },
  { id: "wolf", name: "🐺 늑대귀" },
  { id: "dog", name: "🐶 강아지귀" },
  { id: "skull", name: "💀 해골마스크" },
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
    } else if (type === "type") {
      playTone(540 + Math.random() * 80, 0, 0.024, "square", 0.015);
    } else if (type === "flip") {
      playTone(420, 0, 0.04, "triangle", 0.04);
      playTone(630, 0.03, 0.05, "triangle", 0.04);
      playTone(880, 0.06, 0.07, "triangle", 0.045);
    } else if (type === "fanfare") {
      playTone(523.25, 0, 0.09, "triangle", 0.055);
      playTone(659.25, 0.08, 0.09, "triangle", 0.055);
      playTone(783.99, 0.16, 0.09, "triangle", 0.055);
      playTone(1046.5, 0.24, 0.24, "triangle", 0.065);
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
      items: [],
      capsules: [],
      diaries: [],
      bridgeEnabled: false,
      bridgeNote: "",
      relationSummary: "",
      currentMood: "normal",
      lastWhisper: "",
      whisperAuto: false,
      lastMilestoneAwarded: 0,
      pendingNotice: "",
      talkHistory: [],
    };
  }
  const entry = store.chars[charKey];
  if (!Array.isArray(entry.scraps)) entry.scraps = [];
  if (!Array.isArray(entry.items)) entry.items = [];
  if (!Array.isArray(entry.capsules)) entry.capsules = [];
  if (!Array.isArray(entry.diaries)) entry.diaries = [];
  if (!Array.isArray(entry.talkHistory)) entry.talkHistory = [];
  if (!Array.isArray(entry.genMessages)) entry.genMessages = [];
  if (entry.customEnabled === undefined) entry.customEnabled = true;
  if (!entry.chibiConfig) entry.chibiConfig = { ...DEFAULT_CHIBI };
  if (!entry.pixelMode) entry.pixelMode = "default";
  if (!entry.currentMood) entry.currentMood = "normal";
  if (typeof entry.totalTurnsSeen !== "number") entry.totalTurnsSeen = 0;
  if (typeof entry.lastMilestoneAwarded !== "number") entry.lastMilestoneAwarded = 0;
  if (typeof entry.tarotCount !== "number") entry.tarotCount = 0;
  if (typeof entry.quizWins !== "number") entry.quizWins = 0;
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

async function pixelateImageToDataUrl(srcOrFile, pixelSize = 48) {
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

  const minSide = Math.min(img.width, img.height);
  const sx = (img.width - minSide) / 2;
  const sy = Math.max(0, (img.height - minSide) * 0.2);

  const small = document.createElement("canvas");
  small.width = pixelSize;
  small.height = pixelSize;
  const sctx = small.getContext("2d");
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, pixelSize, pixelSize);

  // 디더링 격자 없이 깔끔한 팔레트 정리만
  const imgData = sctx.getImageData(0, 0, pixelSize, pixelSize);
  const d = imgData.data;
  const step = 18;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 20) continue;
    d[i] = Math.min(255, Math.max(0, Math.round(d[i] / step) * step));
    d[i + 1] = Math.min(255, Math.max(0, Math.round(d[i + 1] / step) * step));
    d[i + 2] = Math.min(255, Math.max(0, Math.round(d[i + 2] / step) * step));
  }
  sctx.putImageData(imgData, 0, 0);

  sctx.strokeStyle = "#181224";
  sctx.lineWidth = 2;
  sctx.strokeRect(0, 0, pixelSize, pixelSize);

  const out = document.createElement("canvas");
  out.width = 160;
  out.height = 160;
  const octx = out.getContext("2d");
  octx.imageSmoothingEnabled = false;
  octx.drawImage(small, 0, 0, 160, 160);
  return out.toDataURL("image/png");
}

function renderChibiToDataUrl(cfg = {}, mood = "normal") {
  const c = { ...DEFAULT_CHIBI, ...cfg };
  const skin = CHIBI_SKINS.find((x) => x.id === c.skin) || CHIBI_SKINS[1];
  const hair = CHIBI_HAIR_COLORS.find((x) => x.id === c.hairColor) || CHIBI_HAIR_COLORS[0];
  const eye = CHIBI_EYE_COLORS.find((x) => x.id === c.eyeColor) || CHIBI_EYE_COLORS[0];

  const G = 32;
  const grid = Array.from({ length: G }, () => Array(G).fill(null));
  const px = (x, y, col) => {
    if (x >= 0 && x < G && y >= 0 && y < G && col) grid[y][x] = col;
  };
  const rect = (x, y, w, h, col) => {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) px(xx, yy, col);
    }
  };

  const OUT = "#16121e";

  // 1. 뒷머리
  if (c.hairStyle === "long" || c.hairStyle === "wavy") {
    rect(8, 8, 16, 17, hair.shade);
    rect(9, 9, 14, 15, hair.base);
    if (c.hairStyle === "wavy") {
      rect(7, 17, 2, 7, hair.base);
      rect(23, 17, 2, 7, hair.base);
      px(6, 22, hair.shade);
      px(25, 22, hair.shade);
    }
  } else if (c.hairStyle === "ponytail") {
    rect(22, 9, 4, 12, hair.shade);
    rect(23, 10, 3, 10, hair.base);
    rect(21, 10, 2, 2, "#d88ba8");
  }

  // 2. 몸통 & 의상 (y: 19..29)
  if (c.outfit === "threepiece") {
    // 바론 스타일 쓰리피스 수트
    rect(9, 20, 14, 9, "#1d1e28"); // 자켓 외곽
    rect(10, 20, 12, 9, "#272936"); // 자켓
    rect(12, 20, 8, 8, "#3a3d4f"); // 베스트(조끼)
    rect(14, 20, 4, 4, "#f4f2f7"); // 흰 셔츠 V존
    rect(15, 20, 2, 6, "#8c2b3b"); // 버건디 넥타이
    px(11, 23, "#e8d292"); // 포켓 스퀘어/핀
    px(14, 25, "#d8b468"); // 조끼 단추
    px(14, 27, "#d8b468");
    rect(9, 21, 2, 7, "#1b1c26");
    rect(21, 21, 2, 7, "#1b1c26");
  } else if (c.outfit === "suit") {
    rect(9, 20, 14, 9, "#232530");
    rect(13, 20, 6, 6, "#f4f2f7");
    rect(15, 21, 2, 5, "#2d3242");
    rect(9, 21, 2, 7, "#181a22");
    rect(21, 21, 2, 7, "#181a22");
  } else if (c.outfit === "military") {
    // 콜오브듀티 전술 군복
    rect(9, 20, 14, 9, "#3b4236"); // 전술 자켓 베이스
    rect(13, 19, 6, 3, "#222428"); // 블랙 목폴라
    rect(10, 21, 12, 7, "#2c302b"); // 전술 플레이트 캐리어(조끼)
    rect(11, 22, 3, 2, "#464d42"); // 파우치 1
    rect(18, 22, 3, 2, "#464d42"); // 파우치 2
    rect(11, 25, 4, 3, "#3c4238"); // 탄창 파우치
    rect(17, 25, 4, 3, "#3c4238");
    rect(9, 20, 3, 2, "#515948"); // 어깨 견장
    rect(20, 20, 3, 2, "#515948");
  } else if (c.outfit === "coat") {
    rect(9, 20, 14, 9, "#5c463d");
    rect(12, 20, 8, 8, "#22242c");
    rect(14, 20, 4, 4, "#f0eef4");
    rect(10, 21, 2, 7, "#45332c");
    rect(20, 21, 2, 7, "#45332c");
  } else if (c.outfit === "vest") {
    rect(9, 20, 14, 9, "#f3f0f6");
    rect(11, 21, 10, 8, "#3e4866");
    rect(14, 20, 4, 2, "#f3f0f6");
    rect(15, 21, 2, 6, "#252b3d");
  } else if (c.outfit === "hoodie") {
    rect(8, 20, 16, 9, "#4e5d7e");
    rect(10, 21, 12, 8, "#62749c");
    rect(11, 19, 10, 3, "#43506d");
    px(13, 22, "#eef2fa");
    px(18, 22, "#eef2fa");
  } else {
    rect(9, 20, 14, 9, "#b86b7f");
    rect(13, 20, 6, 9, "#fff5f8");
    px(14, 22, "#d992a4");
    px(14, 25, "#d992a4");
  }

  // 손
  rect(8, 25, 2, 3, skin.base);
  rect(22, 25, 2, 3, skin.base);

  // 목
  rect(14, 18, 4, 2, skin.shade);

  // 3. 얼굴형 (x: 10..21, y: 7..17)
  rect(10, 7, 12, 10, skin.base);
  rect(11, 17, 10, 1, skin.shade);
  // 턱 쉐딩 & 귀
  px(9, 12, skin.shade);
  px(9, 13, skin.shade);
  px(22, 12, skin.shade);
  px(22, 13, skin.shade);

  // 4. 눈 & 눈썹
  if (c.eyeMood === "cool") {
    // 정갈하고 날렵한 미남형 일자/살짝 올라간 눈썹
    rect(11, 10, 3, 1, hair.shade);
    rect(18, 10, 3, 1, hair.shade);
    // 시크한 가로형 눈 (흰자 1px + 눈동자 2px + 짙은 눈매 라인)
    rect(11, 12, 3, 1, OUT);
    rect(18, 12, 3, 1, OUT);
    px(11, 13, "#f7f5fa");
    rect(12, 13, 2, 2, eye.color);
    rect(18, 13, 2, 2, eye.color);
    px(20, 13, "#f7f5fa");
    px(12, 13, "#ffffff");
    px(18, 13, "#ffffff");
  } else {
    // 다정하고 부드러운 눈썹
    rect(11, 10, 3, 1, hair.shade);
    rect(18, 10, 3, 1, hair.shade);
    // 동글 초롱초롱한 눈
    rect(11, 12, 3, 3, eye.color);
    rect(18, 12, 3, 3, eye.color);
    px(11, 12, "#ffffff");
    px(18, 12, "#ffffff");
    px(13, 14, "#ffffff");
    px(20, 14, "#ffffff");
    // 은은한 볼터치
    px(10, 15, "#f29aa8");
    px(21, 15, "#f29aa8");
  }

  // 입
  px(15, 16, skin.shade);
  px(16, 16, skin.shade);

  // 5. 머리카락 윗부분 & 스타일
  if (c.hairStyle === "slick") {
    // 포마드·올백: 풍성하고 엣지있는 젊은 볼륨! (할아버지 느낌 제거)
    rect(10, 3, 12, 5, hair.base);
    rect(11, 2, 10, 2, hair.base);
    rect(12, 3, 7, 1, hair.hi); // 윗머리 광택
    rect(13, 4, 5, 1, hair.hi);
    // 사이드 페이드 & 깔끔한 이마 라인
    rect(9, 5, 2, 7, hair.shade);
    rect(21, 5, 2, 7, hair.shade);
    px(11, 7, hair.base);
    px(20, 7, hair.base);
    px(14, 7, hair.base); // 살짝 내린 앞머리 포인트
    px(15, 8, hair.shade);
  } else {
    // 기본 덮머·장발·웨이브·포니테일 앞머리
    rect(9, 4, 14, 4, hair.base);
    rect(10, 3, 12, 2, hair.base);
    rect(11, 5, 10, 1, hair.hi);
    // 구레나룻
    rect(9, 7, 2, 7, hair.base);
    rect(21, 7, 2, 7, hair.base);
    // 앞머리 결
    rect(10, 7, 4, 4, hair.base);
    rect(15, 7, 3, 3, hair.base);
    rect(18, 7, 4, 4, hair.base);
    px(13, 10, hair.shade);
    px(16, 9, hair.shade);
    px(19, 10, hair.shade);
  }

  // 콜옵 고스트 스타일: 모자/고글 + 자연스러운 눈 + 깔끔한 하관 해골 마스크!
  if (c.prop === "skull") {
    // 어두운 네이비/차콜 발라클라바 후드 (완전 시커멓지 않게 입체감)
    rect(9, 4, 14, 14, "#252834");
    rect(10, 3, 12, 2, "#2c303e");
    rect(13, 18, 6, 2, "#1f212b");
    // 이마에 전술 고글 (시커먼 대머리 느낌 제거!)
    rect(9, 5, 14, 3, "#3b404e");
    rect(10, 5, 5, 3, "#4e5d73"); // 왼쪽 고글 렌즈
    rect(17, 5, 5, 3, "#4e5d73"); // 오른쪽 고글 렌즈
    px(11, 5, "#8ab4e8"); // 고글 반사광
    px(18, 5, "#8ab4e8");
    // 헤드셋 이어컵
    rect(8, 9, 1, 5, "#363a47");
    rect(23, 9, 1, 5, "#363a47");
    // 눈 주변: 자연스러운 아이블랙 + 또렷한 눈매 (공포 눈알 느낌 제거!)
    rect(10, 9, 12, 4, "#222530");
    rect(11, 10, 3, 2, skin.shade); // 살짝 드러난 눈가 피부
    rect(18, 10, 3, 2, skin.shade);
    rect(11, 10, 3, 1, "#161820"); // 짙은 눈썹/음영
    rect(18, 10, 3, 1, "#161820");
    px(12, 11, eye.color);
    px(13, 11, "#ffffff");
    px(19, 11, eye.color);
    px(18, 11, "#ffffff");
    // 깔끔한 하관 해골 페이스 (삐에로 이빨 점 대신 세련된 둥근 턱선 + 코)
    rect(11, 13, 10, 4, "#e8e9f0");
    rect(12, 17, 8, 1, "#cfd2de");
    px(11, 13, "#252834"); // 광대 곡선
    px(20, 13, "#252834");
    px(15, 13, "#252834"); // 작은 콧망울
    px(16, 13, "#252834");
    // 은은한 회색 입선 3개 (무섭지 않게!)
    px(13, 15, "#b0b4c4");
    px(15, 15, "#b0b4c4");
    px(17, 15, "#b0b4c4");
    px(19, 15, "#b0b4c4");
  }

  // 6. 소품·귀
  if (c.prop === "glasses") {
    // 세련된 다크 프레임 안경 (피부색과 안 뭉개지게!)
    for (const gx of [10, 17]) {
      rect(gx, 11, 5, 1, "#262833");
      rect(gx, 15, 5, 1, "#262833");
      rect(gx, 11, 1, 5, "#262833");
      rect(gx + 4, 11, 1, 5, "#262833");
      px(gx + 1, 12, "rgba(195,228,255,0.42)");
    }
    rect(15, 12, 2, 1, "#262833");
  } else if (c.prop === "cat") {
    rect(9, 1, 3, 3, hair.base);
    rect(20, 1, 3, 3, hair.base);
    px(10, 2, "#f29ca8");
    px(21, 2, "#f29ca8");
  } else if (c.prop === "wolf") {
    // 늑대귀 (뾰족하고 큼직한 귀)
    rect(8, 0, 4, 4, hair.shade);
    rect(9, 1, 3, 3, hair.base);
    px(10, 2, "#d8c4d0");
    rect(20, 0, 4, 4, hair.shade);
    rect(20, 1, 3, 3, hair.base);
    px(21, 2, "#d8c4d0");
  } else if (c.prop === "dog") {
    // 강아지귀 (축 처진 댕댕이귀)
    rect(7, 6, 3, 6, hair.shade);
    rect(7, 7, 2, 5, hair.base);
    rect(22, 6, 3, 6, hair.shade);
    rect(23, 7, 2, 5, hair.base);
  } else if (c.prop === "gem") {
    // 바론용 영롱한 보석 (다이아/사파이어 + 반짝임 + 골드 핀)
    px(13, 22, "#ffd966"); // 가슴 보석 브로치
    px(13, 23, "#5ce1e6");
    rect(23, 21, 4, 4, "#3b82f6");
    px(24, 21, "#93c5fd");
    px(25, 22, "#e0f2fe");
    px(24, 23, "#2563eb");
    px(22, 19, "#fff7b2"); // 반짝이 스파클
    px(27, 20, "#fff7b2");
  } else if (c.prop === "rose") {
    rect(23, 21, 3, 2, "#d9364e");
    px(24, 21, "#ff6b82");
    rect(24, 23, 1, 4, "#499455");
  } else if (c.prop === "smoke") {
    rect(17, 16, 4, 1, "#f4f2f7");
    px(21, 16, "#ff7b3b");
    px(22, 14, "#d8dce8");
    px(21, 12, "#b8bfd4");
  }

  // 실시간 감정 오버레이 (RP 반응!)
  if (mood === "blush") {
    px(10, 15, "#ff7b96");
    px(11, 15, "#ff9cb0");
    px(20, 15, "#ff9cb0");
    px(21, 15, "#ff7b96");
    px(25, 6, "#ff6b96");
    px(27, 6, "#ff6b96");
    rect(25, 7, 3, 1, "#ff6b96");
    px(26, 8, "#ff6b96");
  } else if (mood === "angry") {
    px(25, 5, "#ff5566");
    px(27, 5, "#ff5566");
    px(26, 6, "#ff5566");
    px(25, 7, "#ff5566");
    px(27, 7, "#ff5566");
  } else if (mood === "sad") {
    px(11, 15, "#78b8ff");
    px(20, 15, "#78b8ff");
    px(26, 5, "#78b8ff");
    rect(25, 6, 3, 2, "#78b8ff");
  } else if (mood === "happy") {
    px(26, 5, "#ffe478");
    px(25, 6, "#ffe478");
    px(27, 6, "#ffe478");
    px(26, 7, "#ffe478");
  }

  // 외곽선 자동 생성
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

  const scale = 5;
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

function getMoodEmoji(mood) {
  if (mood === "blush") return "😳";
  if (mood === "angry") return "💢";
  if (mood === "sad") return "💧";
  if (mood === "happy") return "✨";
  return "💌";
}

async function fileToCleanDataUrl(file) {
  const url = URL.createObjectURL(file);
  const img = await loadImgFromSrc(url);
  URL.revokeObjectURL(url);
  if (!img) throw new Error("이미지를 불러오지 못했습니다.");
  const maxSide = 320;
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0, w, h);
  return c.toDataURL("image/jpeg", 0.9);
}

function getCharacterVisualUrl(entry) {
  if (!entry) return "";
  if (entry.pixelMode === "custom" && entry.customAvatarUrl) {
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

async function callProfileAI(messages, maxTokens = 2048, overrideProfileId = "") {
  const ctx = getContext();
  const service = ctx?.ConnectionManagerRequestService;
  if (!service?.sendRequest) {
    throw new Error("Connection Manager를 찾을 수 없습니다. API 연결을 확인해주세요.");
  }
  const profileId = getActiveProfileId(overrideProfileId);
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
    `- outfit: threepiece | suit | military | vest | coat | hoodie | cardigan`,
    `- prop: none | gem | rose | glasses | cat | wolf | dog | skull | smoke`,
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

/* ==================== RP 양방향 연동 엔진 ==================== */

function getRecentChatSnippet(limit = 6) {
  if (!Array.isArray(chat) || chat.length === 0) return "";
  return chat
    .slice(-limit)
    .map((m) => {
      const who = m.is_user ? "유저" : m.name || "캐릭터";
      const clean = stripInfoBlocks(m.mes || "").slice(0, 420);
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

async function generateItemFromChat(charKey) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  const snippet = getRecentChatSnippet(6);
  if (!snippet) throw new Error("최근 대화가 없어 기념품을 만들 수 없어요.");

  const prompt = [
    "아래 최근 RP 대화를 읽고, 유저가 소중히 간직할 만한 '추억의 물건(또는 상징적 기념품)' 1개를 JSON으로만 만드세요.",
    `캐릭터: ${ch?.name || "캐릭터"}`,
    `최근 대화:\n${snippet}`,
    "",
    '반드시 JSON만 출력: {"emoji":"이모지1개","name":"짧은 물건 이름","desc":"이 물건에 얽힌 1줄 기억 설명"}',
  ].join("\n");

  const raw = await callProfileAI([{ role: "user", content: prompt }], 400);
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("기념품 생성 결과를 해석하지 못했습니다.");
  return JSON.parse(m[0]);
}

async function generateWhisperFromChat(charKey, prevWhispers = []) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const snippet = getRecentChatSnippet(6);
  if (!snippet) return "";

  const itemsText = (entry.items || []).map((i) => `${i.name}(${i.desc || ""})`).join(", ");
  const scrapsText = (entry.scraps || []).slice(0, 2).map((s) => (s.translatedText || s.originalText || "").slice(0, 80)).join(" / ");
  const avoidText = prevWhispers.length ? `\n이미 나온 속마음(절대 겹치지 않게 다른 각도로 쓰세요): ${prevWhispers.slice(-4).join(" | ")}` : "";

  const prompt = [
    `당신은 '${ch?.name || entry.name}'입니다. 아래 캐릭터 성격, 쌓인 서사, 그리고 지금 방금 오간 대화 상황에 완벽히 어우러지는 '현재 속마음' 1~2문장(50자 이내)을 캐릭터 말투 그대로 한국어로 적으세요.`,
    `예: 싸우고 있다면 그만 싸우고 싶은데 말이 안 떨어진다거나, 일상 중 엉뚱하게 배고프다거나, 상대가 신경 쓰인다거나 등 캐붕 없이 자연스럽게.`,
    `캐릭터 설명: ${(ch?.description || "").slice(0, 600)}`,
    `성격: ${(ch?.personality || "").slice(0, 300)}`,
    itemsText ? `함께한 물건: ${itemsText}` : "",
    scrapsText ? `쌓인 기억: ${scrapsText}` : "",
    `방금 대화:\n${snippet}`,
    avoidText,
    "설명이나 따옴표 없이 속마음 1~2문장만 출력:",
  ]
    .filter(Boolean)
    .join("\n");

  const raw = await callProfileAI([{ role: "user", content: prompt }], 140);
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

async function pickBestHighlightIndices(items) {
  if (!Array.isArray(items) || items.length < 2) return [];
  const numbered = items
    .slice(0, 14)
    .map((it, i) => `[${i}] ${it.display.slice(0, 140)}`)
    .join("\n");
  const prompt = [
    "아래 번호가 붙은 대사/서술 목록에서 감정선이나 여운이 가장 좋은 1~2개의 번호만 골라 쉼표로 구분해 숫자만 출력하세요. (예: 1, 4)",
    "다른 설명은 절대 쓰지 마세요.",
    numbered,
  ].join("\n");
  const raw = await callProfileAI([{ role: "user", content: prompt }], 40);
  const nums = (raw.match(/\d+/g) || []).map((n) => Number(n)).filter((n) => n >= 0 && n < items.length);
  return Array.from(new Set(nums)).slice(0, 2);
}

async function pickStandoutNarrationIndices(narrations) {
  if (!Array.isArray(narrations) || narrations.length === 0) return [];
  const numbered = narrations
    .slice(0, 10)
    .map((it, i) => `[${i}] ${it.display.slice(0, 180)}`)
    .join("\n");
  const prompt = [
    "아래는 롤플레잉 한 턴의 서술 문단들입니다.",
    "단순한 행동·상황 묘사(예: 일어났다, 쳐다봤다, 움직였다)만 있으면 억지로 고르지 말고 반드시 NONE만 출력하세요.",
    "정말 소장할 가치가 있는 뛰어난 비유, 문장력, 깊은 감정선(명서술)이 있을 때만 최대 1~2개 번호를 쉼표로 출력하세요. (예: 2 또는 NONE)",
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
  const snippet = getRecentChatSnippet(6);

  const sys = [
    `당신은 '${ch?.name || entry.name}'입니다. 본편 RP가 진행되는 바로 지금 순간, 유저가 짧게 건넨 한마디에 1~2문장(60자 이내)으로 짧고 자연스럽게 대답하세요.`,
    "중요 안전 규칙:",
    "1) 본편 대화의 직전 감정선과 태도(싸우는 중이면 여전히 차갑거나 날 선 태도, 다정하면 다정한 태도)를 100% 그대로 유지하세요.",
    "2) 본편 스토리에 없는 화해, 사과, 고백, 미래 약속을 임의로 지어내거나 태도를 급변시키지 마세요.",
    "3) 이 대화는 본편에 기록되지 않는 대기실 귓속말이므로 짧고 담백하게 반응하세요.",
    `캐릭터 설명: ${(ch?.description || "").slice(0, 500)}`,
    `성격: ${(ch?.personality || "").slice(0, 250)}`,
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
  return raw.replace(/^["'「]+|["'」]+$/g, "").trim();
}

async function generatePovMirror(charKey, mesid) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const s = getSettings();
  const povProf = s.povProfileId || extension_settings?.connectionManager?.selectedProfile || "";

  const endIdx = Math.min(Array.isArray(chat) ? chat.length : 0, Number(mesid) + 1);
  const startIdx = Math.max(0, endIdx - 8);
  const sceneText = (Array.isArray(chat) ? chat.slice(startIdx, endIdx) : [])
    .map((m) => {
      const who = m.is_user ? "유저" : m.name || entry.name;
      return `${who}: ${stripInfoBlocks(m.mes || "").slice(0, 700)}`;
    })
    .join("\n\n");

  const prompt = [
    `당신은 '${ch?.name || entry.name}' 본인입니다. RP를 잠깐 멈추고, 아래 장면에서의 속마음과 감각을 캐릭터 특유의 어조와 성격 그대로 '1인칭 시점'으로 길고 깊이 있게 한국어 소설(외전)처럼 서술하세요.`,
    `캐릭터 설명: ${(ch?.description || "").slice(0, 900)}`,
    `성격: ${(ch?.personality || "").slice(0, 400)}`,
    "",
    `해당 장면:\n${sceneText}`,
    "",
    "OOC 설명이나 메타 코멘트 없이, 오직 캐릭터의 1인칭 내면 독백과 감정 묘사만 풍부하게 작성하세요:",
  ].join("\n");

  return await callProfileAI([{ role: "user", content: prompt }], 4096, povProf);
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

async function generateDiaryOrLetter(charKey, kind = "diary") {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const snippet = getRecentChatSnippet(8);
  const scrapsPreview = (entry.scraps || [])
    .slice(0, 3)
    .map((s) => (s.translatedText || s.originalText || "").slice(0, 120))
    .join(" / ");
  const itemsPreview = (entry.items || []).map((i) => `${i.emoji}${i.name}`).join(", ");
  const intimacy = `누적 대화 ${entry.totalTurnsSeen}턴, 간직한 순간 ${entry.scraps.length}개`;

  const roleDesc =
    kind === "letter"
      ? `오랜 시간(${entry.totalTurnsSeen}턴)을 함께한 기념으로 유저에게 작은 선물과 함께 건네는 진심 어린 짧은 편지`
      : "오늘 대화가 끝난 뒤 캐릭터 혼자 조용히 적어 둔 짧은 비밀 일기";

  const jsonSchema =
    kind === "letter"
      ? '{"title":"짧은 제목","content":"3~5문장의 편지 본문","relation":"현재 두 사람의 관계 한 줄","gift":{"emoji":"이모지1개","name":"선물 이름(예: 키쿠후쿠 모찌, 사파이어 핀)","desc":"선물에 대한 1줄 설명"}}'
      : '{"title":"짧은 제목","content":"3~5문장의 비밀 일기 본문","relation":"현재 두 사람의 관계 한 줄"}';

  const prompt = [
    `당신은 '${ch?.name || entry.name}'입니다. 캐릭터의 성격과 말투를 100% 유지해 한국어로 ${roleDesc}를 작성하세요.`,
    `캐릭터 설명: ${(ch?.description || "").slice(0, 700)}`,
    `현재 친밀도/기록: ${intimacy}`,
    scrapsPreview ? `소중한 기억들: ${scrapsPreview}` : "",
    itemsPreview ? `함께한 물건: ${itemsPreview}` : "",
    snippet ? `최근 대화:\n${snippet}` : "",
    "",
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

async function generateBridgeNote(charKey) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const snippet = getRecentChatSnippet(8);
  const itemsPreview = (entry.items || []).map((i) => `${i.name}(${i.desc})`).join(", ");

  const prompt = [
    "새 채팅방을 열어도 캐릭터가 자연스럽게 이전 관계의 잔상이나 습관·기억을 이어갈 수 있도록, 영어 1~2문장의 간결한 기억 요약을 작성하세요.",
    `캐릭터: ${ch?.name || entry.name}`,
    itemsPreview ? `기념품: ${itemsPreview}` : "",
    snippet ? `최근 대화:\n${snippet}` : "",
    "기억 요약 1~2문장만 출력:",
  ]
    .filter(Boolean)
    .join("\n");

  return await callProfileAI([{ role: "user", content: prompt }], 220);
}

function handlePromptInjection(eventData) {
  try {
    if (!eventData || eventData.dryRun || !Array.isArray(eventData.chat)) return;
    const charKey = getCurrentCharKey();
    if (!charKey) return;
    const store = loadStore();
    const entry = store.chars[charKey];
    if (!entry) return;

    const parts = [];
    const equipped = (entry.items || []).filter((i) => i.equipped);
    if (equipped.length > 0) {
      parts.push(
        "Keepsakes the user currently carries from past moments together: " +
          equipped.map((i) => `${i.name}${i.desc ? ` (${i.desc})` : ""}`).join("; ")
      );
    }
    if (entry.bridgeEnabled && entry.bridgeNote?.trim()) {
      parts.push(`Lingering shared memory across timelines: ${entry.bridgeNote.trim()}`);
    }
    if (parts.length === 0) return;

    const note = `[Memory Note — weave in naturally only if fitting, never force: ${parts.join(" | ")}]`;
    const insertIdx = Math.max(0, eventData.chat.length - 1);
    eventData.chat.splice(insertIdx, 0, { role: "system", content: note });
  } catch (e) {
    console.warn("[픽셀 추억 보관함] 프롬프트 연동 오류:", e);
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
  const moodEmoji = getMoodEmoji(entry.currentMood);

  const widget = existing || document.createElement("div");
  widget.id = "fsb_memory_widget";
  widget.className = entry.setupDone ? `fsb-mood-${entry.currentMood || "normal"}` : "";

  // 아직 세팅 안 했고 건너뛰지도 않았으면 루트 시작 배너 표시!
  if (!entry.setupDone && !entry.setupSkipped) {
    widget.title = "새 캐릭터 루트 설정 시작";
    widget.innerHTML = `
      <div class="fsb-w-left">
        <div class="fsb-w-mood-badge">💌</div>
        <div class="fsb-w-info">
          <div class="fsb-w-stats">[NEW ROUTE] ${escapeHtml(displayName)}님과의 추억 보관함을 여시겠어요?</div>
          <div class="fsb-w-quote">호칭 &amp; 방 분위기 세팅 (10초 컷)</div>
        </div>
      </div>
      <div class="fsb-w-actions">
        <button type="button" class="fsb-w-icon-btn fsb-w-start-btn" title="루트 설정 시작">▶ 시작하기</button>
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
  if (isGeneratingNow && waitReactionText) {
    quoteHtml = `💭 “${escapeHtml(waitReactionText)}”`;
  } else if (isGeneratingNow && entry.customEnabled && Array.isArray(entry.genMessages) && entry.genMessages.length > 0) {
    const list = entry.genMessages.map((x) => x.trim()).filter(Boolean);
    if (list.length > 0) {
      const genLine = list[Math.floor(Math.random() * list.length)];
      quoteHtml = `⏳ ${escapeHtml(genLine)}`;
    }
  } else if (isGeneratingNow) {
    quoteHtml = `⏳ 방금 보낸 말에 대한 ${escapeHtml(displayName)}의 반응을 기다리는 중…`;
  } else if (entry.lastWhisper) {
    quoteHtml = `💬 “${escapeHtml(entry.lastWhisper)}”`;
  } else if (scraps.length > 0) {
    const idx = ((currentQuoteIndex % scraps.length) + scraps.length) % scraps.length;
    const picked = scraps[idx];
    const preview = (picked.translatedText || picked.originalText || "").replace(/\s+/g, " ").trim();
    const short = preview.length > 62 ? preview.slice(0, 62) + "…" : preview;
    quoteHtml = `“${escapeHtml(short)}”`;
  }

let inlineTalkOpen = false;
let waitPanelOpen = false;
let waitTab = "dialogue";
let waitData = null;
let waitReactionText = "";
const waitSavedKeys = new Set();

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
    // 대사가 섞인 문단은 대사 탭에 맡기고, 순수 서술 위주 문단만 추림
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

  return {
    mesid: lastIdx,
    dialogues,
    narrationCandidates,
    narrations: [],
    narrationStatus: narrationCandidates.length ? "loading" : "empty",
  };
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

  const panel = old || document.createElement("div");
  panel.id = "fsb_wait_panel";
  panel.innerHTML = `
    <div class="fsb_wait_head">
      <div class="fsb_wait_tabs">
        <button type="button" class="menu_button fsb_mini_btn ${waitTab === "dialogue" ? "active" : ""}" data-wtab="dialogue">💬 대사 (${waitData.dialogues.length})</button>
        <button type="button" class="menu_button fsb_mini_btn ${waitTab === "narration" ? "active" : ""}" data-wtab="narration">✒️ 명서술 (${narBadgeCount})</button>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <span class="fsb_hint">방금 턴 명장면 1탭 저장</span>
        <button type="button" class="fsb-w-icon-btn" id="fsb_wait_close" title="접기">✕</button>
      </div>
    </div>
    <div class="fsb_wait_cards">
      ${
        items.length === 0
          ? `<div class="fsb_hint" style="padding:8px;">${emptyMsg}</div>`
          : items
              .map((it) => {
                const isSaved = waitSavedKeys.has(it.key);
                return `
                  <div class="fsb_wait_card ${it.aiPick ? "ai-pick" : ""}" data-key="${escapeHtml(it.key)}">
                    <div class="fsb_wait_card_text">
                      ${it.aiPick ? `<span class="fsb_wait_badge">⭐ 추천</span> ` : ""}${escapeHtml(it.display)}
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

  panel.querySelectorAll(".fsb_wait_save_btn").forEach((btn) => {
    btn.onclick = () => {
      const k = btn.getAttribute("data-key");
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
      });
      saveStore(st);
      waitSavedKeys.add(k);
      playSfx("save");
      toastr?.success?.(`${displayName}의 ${waitTab === "dialogue" ? "명대사" : "명서술"}를 보관함에 담았어요!`);
      renderMemoryWidget();
      injectMessageButtons();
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
    ${
      history.length > 0
        ? `<div class="fsb_talk_log" id="fsb_w_talk_log">
            ${history
              .slice(-8)
              .map(
                (t) => `<div class="fsb_talk_line ${t.role === "user" ? "user" : "char"}">${t.role === "user" ? "나" : escapeHtml(displayName)}: ${escapeHtml(t.text)}</div>`
              )
              .join("")}
          </div>`
        : ""
    }
    <div class="fsb_talk_input_row">
      <input id="fsb_w_talk_input" class="text_pole" type="text" placeholder="여기서 바로 ${escapeHtml(displayName)}에게 말 걸기 (본편 반영 X)" style="flex:1;" />
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_w_talk_send">전송</button>
      ${history.length > 0 ? `<button type="button" class="menu_button fsb_mini_btn" id="fsb_w_talk_clear" title="미니토크 기록 비우기">🧹</button>` : ""}
    </div>
  `;
  if (!old) {
    widget.parentElement.insertBefore(panel, widget.nextSibling);
  }
  const logEl = panel.querySelector("#fsb_w_talk_log");
  if (logEl) logEl.scrollTop = logEl.scrollHeight;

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
    const txt = inp?.value?.trim();
    if (!txt || !sendBtn) return;
    playSfx("blip");
    inp.value = "";
    sendBtn.disabled = true;
    sendBtn.textContent = "⏳";
    const st1 = loadStore();
    const en1 = getCharEntry(st1, charKey);
    en1.talkHistory.push({ role: "user", text: txt });
    saveStore(st1);
    try {
      const reply = await replyMiniTalk(charKey, txt, en1.talkHistory.slice(0, -1));
      if (reply) {
        const st2 = loadStore();
        const en2 = getCharEntry(st2, charKey);
        en2.talkHistory.push({ role: "assistant", text: reply });
        if (en2.talkHistory.length > 20) en2.talkHistory = en2.talkHistory.slice(-20);
        saveStore(st2);
        playSfx("next");
      }
    } catch (err) {
      toastr?.error?.(err?.message || "대답을 불러오지 못했습니다.");
    } finally {
      renderInlineTalkPanel(widget, charKey, displayName);
      document.getElementById("fsb_w_talk_input")?.focus();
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
  const equippedCount = (entry.items || []).filter((i) => i.equipped).length;
  const noticeBadge = entry.pendingNotice ? `<span class="fsb-w-alert">${escapeHtml(entry.pendingNotice)}</span>` : "";

  widget.title = "클릭하면 추억 보관함이 열립니다";
  widget.innerHTML = `
    <div class="fsb-w-left">
      <div class="fsb-w-mood-badge" title="현재 RP 분위기">${moodEmoji}</div>
      <div class="fsb-w-info">
        <div class="fsb-w-stats">${escapeHtml(displayName)} · LV.${entry.totalTurnsSeen} · 💌 ${scraps.length}${equippedCount ? ` · 🎁 ${equippedCount}` : ""}${noticeBadge}</div>
        <div class="fsb-w-quote">${quoteHtml}</div>
      </div>
    </div>
    <div class="fsb-w-actions">
      <button type="button" class="fsb-w-icon-btn fsb-w-pick-toggle" title="방금 턴 명대사·명서술 골라 담기">✨</button>
      <button type="button" class="fsb-w-icon-btn fsb-w-talk-toggle" title="위젯 아래에 바로 미니토크 펼치기">✍️</button>
      <button type="button" class="fsb-w-icon-btn fsb-w-whisper" title="지금 캐릭터 속마음 1줄 듣기">💬</button>
      <button type="button" class="fsb-w-icon-btn fsb-w-hide" title="이번 세션에서 숨기기">✕</button>
    </div>
  `;

  if (!existing) chatEl.parentElement.insertBefore(widget, chatEl);
  renderInlineTalkPanel(widget, charKey, displayName);
  renderWaitHighlightPanel(widget, charKey, displayName);

  widget.onclick = async (e) => {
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
      playSfx("blip");
      wBtn.textContent = "⏳";
      try {
        const w = await generateWhisperFromChat(charKey);
        if (w) {
          const st = loadStore();
          const en = getCharEntry(st, charKey);
          en.lastWhisper = w;
          saveStore(st);
          isGeneratingNow = false;
          playSfx("next");
        }
      } catch (err) {
        toastr?.error?.(err?.message || "속마음을 불러오지 못했습니다.");
      } finally {
        renderMemoryWidget();
      }
      return;
    }
    if (e.target.closest(".fsb-w-hide")) {
      e.stopPropagation();
      playSfx("blip");
      widgetHiddenSession = true;
      inlineTalkOpen = false;
      waitPanelOpen = false;
      document.getElementById("fsb_inline_talk_panel")?.remove();
      document.getElementById("fsb_wait_panel")?.remove();
      widget.remove();
      return;
    }
    playSfx("open");
    if (entry.pendingNotice) {
      const targetTab = entry.pendingNotice.includes("타임캡슐") ? "memories" : "diary";
      const st = loadStore();
      const en = getCharEntry(st, charKey);
      en.pendingNotice = "";
      saveStore(st);
      openScrapbookModal(targetTab);
    } else {
      openScrapbookModal("cards");
    }
  };
}

let isGeneratingNow = false;
let genSafetyTimer = null;

function showGenBadge() {
  isGeneratingNow = true;
  waitReactionText = "";
  const charKey = getCurrentCharKey();
  waitData = extractLastTurnHighlights();
  if (waitData && (waitData.dialogues.length || waitData.narrationCandidates?.length)) {
    waitPanelOpen = true;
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
      const snapshotMesid = waitData.mesid;
      const targetList = waitData.dialogues;
      if (targetList.length >= 2) {
        pickBestHighlightIndices(targetList)
          .then((idxs) => {
            if (!waitData || waitData.mesid !== snapshotMesid || !idxs.length) return;
            idxs.forEach((i) => {
              if (targetList[i]) targetList[i].aiPick = true;
            });
            renderMemoryWidget();
          })
          .catch(() => {});
      }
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

function isMessageScraped(entry, mesText) {
  if (!entry || !mesText) return false;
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
    const mesid = lastChatSelection.mesid;
    hideFloatScrapBtn();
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
    let top = rect.bottom + 10;
    if (top + 42 > window.innerHeight) {
      top = Math.max(10, rect.top - 42);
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
    clearTimeout(floatScrapBtnTimer);
    floatScrapBtnTimer = setTimeout(captureChatSelection, 90);
  });
  document.addEventListener("pointerup", () => {
    setTimeout(captureChatSelection, 30);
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
      btn.addEventListener("pointerdown", () => captureChatSelection());
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        playSfx("open");
        openSaveScrapPopup(mesid, mesEl);
      });
      btnHost.appendChild(btn);
    }

    let povBtn = btnHost.querySelector(".fsb_pov_btn");
    if (!povBtn && !chat[mesid].is_user) {
      povBtn = document.createElement("div");
      povBtn.className = "mes_button fsb_scrap_btn fsb_pov_btn";
      povBtn.textContent = "🪞";
      povBtn.title = "이 장면 캐릭터 1인칭 속마음 외전 생성";
      povBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        playSfx("open");
        openPovMirrorPopup(mesid, povBtn);
      });
      btnHost.appendChild(povBtn);
    }

    const scraped = isMessageScraped(entry, chat[mesid].mes || "");
    btn.classList.toggle("fsb_scraped", scraped);
  });
}

async function showPovResultPopup(charKey, displayName, mesid, initialText, initialMeta = null) {
  let generatedText = initialText || "";
  let meta = initialMeta || { summary: "", tags: [] };
  const box = document.createElement("div");
  box.className = "fsb_pov_popup";
  box.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <b>🪞 ${escapeHtml(displayName)}의 1인칭 속마음 외전</b>
      <div class="fsb_btn_row">
        <button type="button" class="menu_button fsb_mini_btn" id="fsb_pov_ai_meta">✨ 상황·태그 자동추천</button>
        <button type="button" class="menu_button fsb_mini_btn" id="fsb_pov_regen">🔄 다시 쓰기</button>
      </div>
    </div>
    <div class="fsb_pov_meta_inputs">
      <input id="fsb_pov_summary" class="text_pole" type="text" placeholder="그때 상황 한 줄 (예: 새벽 침실, 잠든 옆을 지키던 순간)" value="${escapeHtml(meta.summary || "")}" />
      <input id="fsb_pov_tags" class="text_pole" type="text" placeholder="태그 (예: #새벽 #속마음, 쉼표 구분)" value="${escapeHtml((meta.tags || []).join(" "))}" />
    </div>
    <div class="fsb_pov_popup_body" id="fsb_pov_body">${escapeHtml(generatedText)}</div>
  `;

  const sumInput = box.querySelector("#fsb_pov_summary");
  const tagInput = box.querySelector("#fsb_pov_tags");

  box.querySelector("#fsb_pov_ai_meta").onclick = async (e) => {
    playSfx("blip");
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "⏳ 추천 중...";
    const res = await summarizePovMeta(displayName, generatedText);
    if (res.summary && sumInput) sumInput.value = res.summary;
    if (res.tags?.length && tagInput) tagInput.value = res.tags.join(" ");
    btn.disabled = false;
    btn.textContent = "✨ 상황·태그 자동추천";
  };

  box.querySelector("#fsb_pov_regen").onclick = async (e) => {
    playSfx("blip");
    const regenBtn = e.currentTarget;
    const bodyEl = box.querySelector("#fsb_pov_body");
    regenBtn.disabled = true;
    if (bodyEl) bodyEl.textContent = `⏳ ${displayName}의 1인칭 속마음을 다시 쓰는 중입니다...`;
    try {
      generatedText = await generatePovMirror(charKey, mesid);
      if (bodyEl) bodyEl.textContent = generatedText || "내용을 생성하지 못했습니다.";
      playSfx("next");
    } catch (err) {
      if (bodyEl) bodyEl.textContent = `생성 실패: ${err?.message || "오류"}`;
    } finally {
      regenBtn.disabled = false;
    }
  };

  const saveIt = await callGenericPopup(box, POPUP_TYPE.CONFIRM, "", {
    okButton: "📖 1인칭 외전에 소장하기",
    cancelButton: "닫기",
    wide: true,
  });

  if (saveIt && generatedText) {
    const summaryVal = sumInput?.value?.trim() || "";
    const tagsVal = (tagInput?.value || "")
      .split(/[,\s]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => (t.startsWith("#") ? t : `#${t}`));
    const st = loadStore();
    const en = getCharEntry(st, charKey);
    en.diaries.unshift({
      id: `pov_${Date.now()}`,
      kind: "pov",
      title: summaryVal || `${displayName}의 1인칭 시점 외전`,
      summary: summaryVal,
      tags: tagsVal,
      content: generatedText,
      turn: en.totalTurnsSeen,
      createdAt: Date.now(),
    });
    saveStore(st);
    playSfx("save");
    toastr?.success?.("[일기·연대기 → 1인칭 외전]에 소장했어요!");
  }
}

async function openPovMirrorPopup(mesid, btnEl) {
  const charKey = getCurrentCharKey();
  if (!charKey || !chat[mesid]) {
    toastr?.info?.("캐릭터 채팅방에서만 사용할 수 있어요.");
    return;
  }
  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const displayName = getDisplayName(entry);

  if (btnEl) btnEl.textContent = "⏳";
  toastr?.info?.(`🪞 ${displayName}의 1인칭 외전을 뒤에서 작성 중이에요! 채팅 계속하셔도 됩니다.`);

  try {
    const text = await generatePovMirror(charKey, mesid);
    if (!text) {
      if (btnEl) btnEl.textContent = "🪞";
      toastr?.warning?.("외전 내용을 생성하지 못했습니다.");
      return;
    }
    const meta = await summarizePovMeta(displayName, text);
    if (btnEl) btnEl.textContent = "🪞";
    playSfx("save");
    if (typeof toastr !== "undefined") {
      toastr.success(
        `🪞 ${displayName}의 1인칭 외전 도착! (클릭해서 읽기)`,
        "",
        {
          timeOut: 15000,
          extendedTimeOut: 5000,
          onclick: () => showPovResultPopup(charKey, displayName, mesid, text, meta),
        }
      );
    } else {
      showPovResultPopup(charKey, displayName, mesid, text, meta);
    }
  } catch (err) {
    if (btnEl) btnEl.textContent = "🪞";
    toastr?.error?.(err?.message || "1인칭 외전 생성에 실패했습니다.");
  }
}

function stripInfoBlocks(text) {
  let out = String(text || "");
  out = out.replace(/<!--[\s\S]*?-->/g, "");
  out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  out = out.replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, "");
  out = out.replace(/<([a-z0-9_-]*(?:info|status|stat|hud|thought|inner|scene|ooc|think)[a-z0-9_-]*)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  out = out.replace(/<\/?(?:small|inner_info|scene_info|status|infoblock|info|hud|stats|ooc|think|thought)\b[^>]*>/gi, "");
  out = out.replace(/```(?:status|info|hud|css|html|yaml|json|markdown)?[\s\S]*?```/gi, "");
  out = out.replace(/(?:^|\n)[┌╔╭][─═\s\S]*?[┘╝╯](?=\n|$)/g, "");
  out = out.replace(/(?:^|\n)\s*[❖◈◆■▶]\s*(?:I\s*N\s*N\s*E\s*R|S\s*C\s*E\s*N\s*E|S\s*T\s*A\s*T\s*U\s*S|I\s*N\s*F\s*O|내면|속마음|상태|정보)[\s\S]*$/i, "");
  out = out.replace(/(?:^|\n)\[(?:Status|Info|Stats|System|Inner|Scene|상태창|정보)[^\]]*\][\s\S]*$/i, "");
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

async function openSaveScrapPopup(mesid, mesEl, explicitSelectedText = "") {
  const charKey = getCurrentCharKey();
  if (!charKey || !chat[mesid]) {
    toastr?.info?.("캐릭터 채팅방에서만 저장할 수 있어요.");
    return;
  }

  const msg = chat[mesid];
  const fullOriginal = String(msg.mes || "").trim();
  const cleanOriginal = stripInfoBlocks(fullOriginal) || fullOriginal;
  const liveSel = (window.getSelection?.()?.toString() || "").trim();
  const cachedSel =
    lastChatSelection.mesid === mesid && Date.now() - lastChatSelection.ts < 15000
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
    const normSel = selectedText.replace(/\s+/g, " ").trim();
    const normFull = fullOriginal.replace(/\s+/g, " ").trim();
    const isFromOriginal = normFull.includes(normSel);
    if (isFromOriginal || !cleanTranslated) {
      initialOriginal = selectedText;
      const matchIdx = origParas.findIndex((p) => p.replace(/\s+/g, " ").includes(normSel));
      initialTranslated = matchIdx >= 0 && transParas[matchIdx] ? transParas[matchIdx] : "";
    } else {
      // 화면에 번역된 한글 문장을 드래그한 경우
      initialTranslated = selectedText;
      const matchIdx = transParas.findIndex((p) => p.replace(/\s+/g, " ").includes(normSel));
      initialOriginal = matchIdx >= 0 && origParas[matchIdx] ? origParas[matchIdx] : "";
    }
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
  toastr?.success?.(`${displayName} 스크랩북에 저장했어요!`);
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

async function renderPhotocardCanvas(entry, scrap, themeName = "retro") {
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

  const badgeMeta = ACHIEVEMENTS.find((a) => a.id === entry.activeBadge);
  if (badgeMeta) {
    ctx.fillStyle = th.accent;
    ctx.font = "700 19px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`${badgeMeta.icon} ${badgeMeta.title}`, innerX, cy + ch - 26);
  }

  ctx.fillStyle = th.sub;
  ctx.font = "600 19px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(th.isRetro ? "▶ SAVE · 픽셀 추억 보관함" : "💌 픽셀 추억 보관함", innerX + contentW, cy + ch - 26);

  return canvas;
}

async function downloadPhotocardPng(entry, scrap, themeName = "retro") {
  const canvas = await renderPhotocardCanvas(entry, scrap, themeName);
  const displayName = getDisplayName(entry);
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

async function previewPhotocardPng(entry, scrap, themeName = "retro") {
  const canvas = await renderPhotocardCanvas(entry, scrap, themeName);
  const dataUrl = canvas.toDataURL("image/png");
  const box = document.createElement("div");
  box.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:10px;";
  box.innerHTML = `
    <img src="${dataUrl}" style="max-width:100%;max-height:70vh;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,0.4);" />
    <div style="font-size:0.85em;opacity:0.8;">실제로 저장될 포토카드 이미지 미리보기입니다.</div>
  `;
  const saveNow = await callGenericPopup(box, POPUP_TYPE.CONFIRM, "", {
    okButton: "🖼️ 이대로 저장하기",
    cancelButton: "닫기",
    wide: true,
  });
  if (saveNow) {
    await downloadPhotocardPng(entry, scrap, themeName);
  }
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
  let diarySubTab = "diary"; // diary | pov | timeline
  const expandedCards = new Set();
  let introStep = 0; // 0: 타이틀 | 1: 이름 | 2: 도트 캐릭터 | 3: 방 분위기 | 4: 완료
  let activeTag = "전체";
  let searchQuery = "";
  let isFullscreen = false;
  let twTimer = null;

  function runTypewriter(el, text) {
    if (twTimer) clearInterval(twTimer);
    if (!el) return;
    const chars = Array.from(text);
    let idx = 0;
    el.textContent = "";
    twTimer = setInterval(() => {
      if (!document.body.contains(el) || idx >= chars.length) {
        clearInterval(twTimer);
        twTimer = null;
        return;
      }
      el.textContent += chars[idx];
      if (idx % 3 === 0) playSfx("type");
      idx += 1;
    }, 22);
    el.parentElement.onclick = () => {
      if (twTimer) {
        clearInterval(twTimer);
        twTimer = null;
        el.textContent = text;
      }
    };
  }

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
    const scraps = entry.scraps || [];
    if (!Array.isArray(modal._whisperHistory)) modal._whisperHistory = [];
    if (!Array.isArray(modal._talkHistory)) modal._talkHistory = [];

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
            <div class="fsb_sub_stats">LV.${entry.totalTurnsSeen} · 저장된 순간 ${scraps.length}개</div>
          </div>
        </div>
        <div class="fsb_header_right">
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_toggle_sfx" title="게임 효과음 켜기/끄기">
            ${s.sfxEnabled ? "🔊 효과음 ON" : "🔇 효과음 OFF"}
          </button>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_reset_char" title="이 캐릭터 기록/설정 초기화">
            🗑️ 초기화
          </button>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_toggle_fs">
            ${isFullscreen ? "✕ 축소" : "⛶ 크게 보기"}
          </button>
        </div>
      </div>

      <div class="fsb_whisper_bubble" id="fsb_modal_whisper">
        <span id="fsb_modal_whisper_txt">${entry.lastWhisper ? `💬 “${escapeHtml(entry.lastWhisper)}”` : `👆 왼쪽 <b>${escapeHtml(displayName)}</b> 캐릭터를 콕 누르면 지금 상황의 속마음을 들을 수 있어요!`}</span>
        <button type="button" class="menu_button fsb_mini_btn" id="fsb_modal_whisper_btn">💬 속마음</button>
      </div>

      <div class="fsb_mini_talk_box">
        ${
          modal._talkHistory.length > 0
            ? `<div class="fsb_talk_log" id="fsb_talk_log">
                ${modal._talkHistory
                  .slice(-6)
                  .map(
                    (t) => `<div class="fsb_talk_line ${t.role === "user" ? "user" : "char"}">${t.role === "user" ? "나" : escapeHtml(displayName)}: ${escapeHtml(t.text)}</div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
        <div class="fsb_talk_input_row">
          <input id="fsb_talk_input" class="text_pole" type="text" placeholder="기다리는 동안 ${escapeHtml(displayName)}에게 짧게 말 걸기 (본편 RP엔 반영 안 됨)" style="flex:1;" />
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_talk_send">전송</button>
        </div>
      </div>

      <div class="fsb_tabs">
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "cards" ? "active" : ""}" data-tab="cards">📸 스크랩북 (${scraps.length})</button>
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "memories" ? "active" : ""}" data-tab="memories">🎁 추억·기억 (${(entry.items || []).length})</button>
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "diary" ? "active" : ""}" data-tab="diary">📖 일기·연대기 (${(entry.diaries || []).length})</button>
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "custom" ? "active" : ""}" data-tab="custom">🖼️ 프사·분위기</button>
        ${!entry.setupDone ? `<button type="button" class="menu_button fsb_tab_btn ${activeTab === "intro" ? "active" : ""}" data-tab="intro">🎮 루트 시작</button>` : ""}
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

    modal.querySelector("#fsb_reset_char").onclick = async () => {
      playSfx("blip");
      const ok = await callGenericPopup(
        `<b>${escapeHtml(displayName)}</b>의 저장된 포토카드·기념품·일기·도트·분위기 설정을 모두 지우고 처음부터 다시 시작할까요?`,
        POPUP_TYPE.CONFIRM,
        "",
        { okButton: "🗑️ 초기화", cancelButton: "취소" }
      );
      if (!ok) return;
      const st = loadStore();
      delete st.chars[selectedKey];
      getCharEntry(st, selectedKey);
      saveStore(st);
      widgetHiddenSession = false;
      applyInputPlaceholder();
      renderMemoryWidget();
      injectMessageButtons();
      activeTab = "intro";
      introStep = 0;
      playSfx("next");
      toastr?.success?.("초기화 완료! 처음부터 루트를 시작할 수 있어요.");
      renderModal();
    };

    const triggerWhisper = async () => {
      playSfx("blip");
      const txtEl = modal.querySelector("#fsb_modal_whisper_txt");
      const btnEl = modal.querySelector("#fsb_modal_whisper_btn");
      if (txtEl) txtEl.textContent = "💭 지금 속마음을 읽는 중...";
      if (btnEl) btnEl.disabled = true;
      try {
        const w = await generateWhisperFromChat(selectedKey, modal._whisperHistory);
        if (w) {
          modal._whisperHistory.push(w);
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          en.lastWhisper = w;
          saveStore(st);
          playSfx("next");
          if (txtEl) txtEl.innerHTML = `💬 “${escapeHtml(w)}”`;
          renderMemoryWidget();
        } else if (txtEl) {
          txtEl.textContent = "아직 대화가 없어 속마음을 읽을 수 없어요.";
        }
      } catch (err) {
        if (txtEl) txtEl.textContent = err?.message || "속마음을 불러오지 못했습니다.";
      } finally {
        if (btnEl) btnEl.disabled = false;
      }
    };

    const avatarEl = modal.querySelector(".fsb_char_avatar");
    if (avatarEl) {
      avatarEl.title = "클릭하면 지금 상황의 속마음을 들을 수 있어요!";
      avatarEl.onclick = triggerWhisper;
    }
    const wBtnEl = modal.querySelector("#fsb_modal_whisper_btn");
    if (wBtnEl) wBtnEl.onclick = triggerWhisper;

    const talkInput = modal.querySelector("#fsb_talk_input");
    const talkSend = modal.querySelector("#fsb_talk_send");
    const sendMiniTalk = async () => {
      const txt = talkInput?.value?.trim();
      if (!txt || !talkSend) return;
      playSfx("blip");
      talkInput.value = "";
      talkSend.disabled = true;
      talkSend.textContent = "⏳";
      modal._talkHistory.push({ role: "user", text: txt });
      try {
        const reply = await replyMiniTalk(selectedKey, txt, modal._talkHistory.slice(0, -1));
        if (reply) {
          modal._talkHistory.push({ role: "assistant", text: reply });
          playSfx("next");
        }
      } catch (err) {
        toastr?.error?.(err?.message || "대답을 불러오지 못했습니다.");
      } finally {
        renderModal();
        const logEl = modal.querySelector("#fsb_talk_log");
        if (logEl) logEl.scrollTop = logEl.scrollHeight;
        modal.querySelector("#fsb_talk_input")?.focus();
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
      renderModal();
    };

    modal.querySelectorAll(".fsb_tab_btn").forEach((btn) => {
      btn.onclick = () => {
        playSfx("blip");
        activeTab = btn.getAttribute("data-tab");
        if (activeTab === "intro") introStep = 0;
        renderModal();
      };
    });

    const body = modal.querySelector("#fsb_tab_body");

    if (activeTab === "intro") {
      renderIntroStage(body, entry, visualUrl);
    } else if (activeTab === "cards") {
      renderCardsTab(body, entry, displayName, visualUrl, scraps, allTags, filtered);
    } else if (activeTab === "memories") {
      renderMemoriesTab(body, entry, displayName);
    } else if (activeTab === "diary") {
      renderDiaryTab(body, entry, displayName);
    } else {
      renderCustomTab(body, entry);
    }
  }

  function renderMemoriesTab(body, entry, displayName) {
    const items = entry.items || [];
    const capsules = entry.capsules || [];

    body.innerHTML = `
      <div class="fsb_section_box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <b>🎁 추억의 물건 (소지 시 본편 RP에 자연스럽게 반영)</b>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_m_ai_item">✨ 최근 대화에서 기념품 뽑기</button>
        </div>
        <div class="fsb_btn_row">
          <input id="fsb_m_item_emoji" class="text_pole" type="text" value="💍" style="width:52px;text-align:center;" />
          <input id="fsb_m_item_name" class="text_pole" type="text" placeholder="물건 이름 (예: 사파이어 커프스, 낡은 군용 자켓)" style="flex:1;min-width:160px;" />
          <input id="fsb_m_item_desc" class="text_pole" type="text" placeholder="짧은 기억 설명" style="flex:1;min-width:160px;" />
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_m_add_item">➕ 추가</button>
        </div>
        ${
          items.length === 0
            ? `<div class="fsb_hint">아직 간직한 물건이 없어요. 위 버튼으로 최근 대화에서 추억의 물건을 뽑아보세요!</div>`
            : items
                .map(
                  (it) => `
                <div class="fsb-item-card ${it.equipped ? "equipped" : ""}" data-iid="${escapeHtml(it.id)}">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:700;">${escapeHtml(it.emoji || "🎁")} ${escapeHtml(it.name)}</div>
                    ${it.desc ? `<div class="fsb_hint">${escapeHtml(it.desc)}</div>` : ""}
                  </div>
                  <div class="fsb_btn_row">
                    <button type="button" class="menu_button fsb_mini_btn fsb_it_equip">${it.equipped ? "✨ 소지 중 (RP 반영)" : "보관만 하기"}</button>
                    <button type="button" class="menu_button fsb_mini_btn fsb_it_del">🗑️</button>
                  </div>
                </div>`
                )
                .join("")
        }
      </div>

      <div class="fsb_section_box" style="margin-top:10px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <label class="checkbox_label">
            <input id="fsb_br_enabled" type="checkbox" ${entry.bridgeEnabled ? "checked" : ""} />
            <span><b>🌉 기억의 다리</b> (새 채팅방을 파도 아래 기억을 은은하게 이어가기)</span>
          </label>
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_br_ai">✨ 최근 대화로 기억 요약</button>
        </div>
        <textarea id="fsb_br_note" class="text_pole" rows="2" placeholder="새 채팅방에서도 캐릭터가 잔상처럼 기억할 핵심 관계/습관 (영문 또는 한국어 1~2줄)">${escapeHtml(entry.bridgeNote || "")}</textarea>
        <div class="fsb_btn_row">
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_br_save">💾 기억의 다리 저장</button>
        </div>
      </div>
    `;

    body.querySelector("#fsb_m_ai_item").onclick = async (e) => {
      playSfx("blip");
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "⏳ 뽑는 중...";
      try {
        const rec = await generateItemFromChat(selectedKey);
        if (rec.emoji) body.querySelector("#fsb_m_item_emoji").value = rec.emoji;
        if (rec.name) body.querySelector("#fsb_m_item_name").value = rec.name;
        if (rec.desc) body.querySelector("#fsb_m_item_desc").value = rec.desc;
        playSfx("next");
      } catch (err) {
        toastr?.error?.(err?.message || "기념품 추출 실패");
      } finally {
        btn.disabled = false;
        btn.textContent = "✨ 최근 대화에서 기념품 뽑기";
      }
    };

    body.querySelector("#fsb_m_add_item").onclick = () => {
      const name = body.querySelector("#fsb_m_item_name").value.trim();
      if (!name) return toastr?.warning?.("물건 이름을 적어주세요.");
      const st = loadStore();
      const en = getCharEntry(st, selectedKey);
      en.items.unshift({
        id: `it_${Date.now()}`,
        emoji: body.querySelector("#fsb_m_item_emoji").value.trim() || "🎁",
        name,
        desc: body.querySelector("#fsb_m_item_desc").value.trim(),
        equipped: true,
        createdAt: Date.now(),
      });
      saveStore(st);
      playSfx("save");
      renderMemoryWidget();
      renderModal();
    };

    body.querySelectorAll("[data-iid]").forEach((row) => {
      const iid = row.getAttribute("data-iid");
      row.querySelector(".fsb_it_equip").onclick = () => {
        playSfx("blip");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        const target = en.items.find((x) => x.id === iid);
        if (target) target.equipped = !target.equipped;
        saveStore(st);
        renderMemoryWidget();
        renderModal();
      };
      row.querySelector(".fsb_it_del").onclick = () => {
        playSfx("blip");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.items = en.items.filter((x) => x.id !== iid);
        saveStore(st);
        renderMemoryWidget();
        renderModal();
      };
    });

    body.querySelector("#fsb_br_ai").onclick = async (e) => {
      playSfx("blip");
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "⏳ 요약 중...";
      try {
        const note = await generateBridgeNote(selectedKey);
        if (note) body.querySelector("#fsb_br_note").value = note;
        playSfx("next");
      } catch (err) {
        toastr?.error?.(err?.message || "기억 요약 실패");
      } finally {
        btn.disabled = false;
        btn.textContent = "✨ 최근 대화로 기억 요약";
      }
    };

    body.querySelector("#fsb_br_save").onclick = () => {
      const st = loadStore();
      const en = getCharEntry(st, selectedKey);
      en.bridgeEnabled = body.querySelector("#fsb_br_enabled").checked;
      en.bridgeNote = body.querySelector("#fsb_br_note").value.trim();
      saveStore(st);
      playSfx("save");
      toastr?.success?.("기억의 다리를 저장했어요!");
    };
  }

  function renderDiaryTab(body, entry, displayName) {
    const diaries = entry.diaries || [];
    const diaryOnly = diaries.filter((d) => d.kind !== "pov");
    const povOnly = diaries.filter((d) => d.kind === "pov");
    const timeline = [
      ...(entry.scraps || []).map((s) => ({ ts: s.createdAt, label: "💌 명장면", text: s.translatedText || s.originalText || "" })),
      ...(entry.items || []).map((i) => ({ ts: i.createdAt, label: `${i.emoji || "🎁"} 기념품`, text: `${i.name}${i.desc ? ` — ${i.desc}` : ""}` })),
      ...diaries.map((d) => ({
        ts: d.createdAt,
        label: d.kind === "letter" ? "💌 기념 편지" : d.kind === "pov" ? "🪞 1인칭 외전" : "📖 비밀 일기",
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
            <span>LV.${d.turn || 0} · ${formatDateKo(d.createdAt)}</span>
          </div>
          ${d.tags?.length ? `<div class="fsb_card_tags">${d.tags.map((t) => `<span class="fsb_card_tag">${escapeHtml(t)}</span>`).join("")}</div>` : ""}
          <div class="fsb_diary_content ${isLong && !isExp ? "compact" : ""}">${escapeHtml(cleanContent)}</div>
          ${d.giftLabel ? `<div class="fsb_card_memo" style="font-style:normal;">🎁 <b>함께 도착한 선물:</b> ${escapeHtml(d.giftLabel)}</div>` : ""}
          <div class="fsb_card_actions">
            <div class="fsb_card_actions_left">
              ${isLong ? `<button type="button" class="menu_button fsb_mini_btn fsb_d_toggle">${isExp ? "▲ 접기" : "▼ 펼치기"}</button>` : ""}
              ${d.kind === "pov" ? `<button type="button" class="menu_button fsb_mini_btn fsb_d_meta">🏷️ 상황·태그</button>` : ""}
            </div>
            <div class="fsb_card_actions_right">
              <button type="button" class="menu_button fsb_mini_btn fsb_d_del">🗑️</button>
            </div>
          </div>
        </div>`;
    };

    let subBodyHtml = "";
    if (diarySubTab === "diary") {
      subBodyHtml = `
        <div class="fsb_section_box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div>
              <b>📖 ${escapeHtml(displayName)}의 비밀 일기 &amp; 편지</b>
              ${entry.relationSummary ? `<div class="fsb_hint" style="margin-top:2px;">현재 관계: <b>${escapeHtml(entry.relationSummary)}</b></div>` : ""}
            </div>
            <div class="fsb_btn_row">
              <button type="button" class="menu_button fsb_mini_btn" id="fsb_d_gen_diary">📖 오늘의 일기 열기</button>
              <button type="button" class="menu_button fsb_mini_btn" id="fsb_d_gen_letter">💌 기념 편지 받기</button>
            </div>
          </div>
          ${
            diaryOnly.length === 0
              ? `<div class="fsb_hint">RP를 나누다 오늘의 일기나 기념 편지를 열어보세요. 쌓인 추억에 따라 말투가 깊어집니다!</div>`
              : diaryOnly.map(renderEntryCard).join("")
          }
        </div>
      `;
    } else if (diarySubTab === "pov") {
      subBodyHtml = `
        <div class="fsb_section_box">
          <div>
            <b>🪞 ${escapeHtml(displayName)}의 1인칭 시점 외전</b>
            <div class="fsb_hint" style="margin-top:2px;">채팅창 말풍선 옆 <b>🪞 버튼</b>으로 생성해 소장한 장면별 속마음 외전입니다.</div>
          </div>
          ${
            povOnly.length === 0
              ? `<div class="fsb_hint">아직 소장한 1인칭 외전이 없어요. 채팅창 말풍선 옆 <b>🪞 버튼</b>을 눌러보세요!</div>`
              : povOnly.map(renderEntryCard).join("")
          }
        </div>
      `;
    } else {
      subBodyHtml = `
        <div class="fsb_section_box">
          <b>🎬 우리의 여정 연대기 (${timeline.length})</b>
          ${
            timeline.length === 0
              ? `<div class="fsb_hint">아직 기록된 여정이 없습니다.</div>`
              : timeline
                  .slice(0, 30)
                  .map(
                    (tl) => `
                  <div class="fsb-timeline-item">
                    <div style="font-size:0.8em;opacity:0.8;">${formatDateKo(tl.ts)} · <b>${escapeHtml(tl.label)}</b></div>
                    <div style="white-space:pre-wrap;word-break:break-word;">${escapeHtml(tl.text.length > 140 ? tl.text.slice(0, 140) + "…" : tl.text)}</div>
                  </div>`
                  )
                  .join("")
          }
        </div>
      `;
    }

    body.innerHTML = `
      <div class="fsb_subtabs" style="margin-bottom:10px;">
        <button type="button" class="menu_button fsb_mini_btn ${diarySubTab === "diary" ? "active" : ""}" data-dsub="diary">📖 일기·편지 (${diaryOnly.length})</button>
        <button type="button" class="menu_button fsb_mini_btn ${diarySubTab === "pov" ? "active" : ""}" data-dsub="pov">🪞 1인칭 외전 (${povOnly.length})</button>
        <button type="button" class="menu_button fsb_mini_btn ${diarySubTab === "timeline" ? "active" : ""}" data-dsub="timeline">🎬 여정 연대기 (${timeline.length})</button>
      </div>
      ${subBodyHtml}
    `;

    body.querySelectorAll("[data-dsub]").forEach((btn) => {
      btn.onclick = () => {
        playSfx("blip");
        diarySubTab = btn.getAttribute("data-dsub");
        renderModal();
      };
    });

    const runGen = async (kind, btn, label) => {
      playSfx("blip");
      btn.disabled = true;
      btn.textContent = "⏳ 작성 중...";
      try {
        const res = await generateDiaryOrLetter(selectedKey, kind);
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        const giftLabel = kind === "letter" && res.gift?.name ? `${res.gift.emoji || "🎁"} ${res.gift.name}` : "";
        en.diaries.unshift({
          id: `dr_${Date.now()}`,
          kind,
          title: res.title || (kind === "letter" ? "기념 편지" : "오늘의 일기"),
          content: res.content || "",
          giftLabel,
          turn: en.totalTurnsSeen,
          createdAt: Date.now(),
        });
        if (giftLabel) {
          en.items.unshift({
            id: `it_${Date.now()}`,
            emoji: res.gift.emoji || "🎁",
            name: res.gift.name,
            desc: res.gift.desc || `${displayName}의 편지와 함께 도착한 선물`,
            equipped: true,
            createdAt: Date.now(),
          });
          toastr?.success?.(`🎁 ${giftLabel} 선물이 [추억·기억]에 추가됐어요!`);
        }
        if (res.relation) en.relationSummary = res.relation;
        saveStore(st);
        playSfx("save");
        renderModal();
      } catch (err) {
        toastr?.error?.(err?.message || "생성에 실패했습니다.");
        btn.disabled = false;
        btn.textContent = label;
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
          playSfx("blip");
          if (expandedCards.has(did)) expandedCards.delete(did);
          else expandedCards.add(did);
          renderModal();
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

  function renderIntroStage(body, entry, visualUrl) {
    const displayName = getDisplayName(entry);
    const hearts = "♥".repeat(Math.min(4, introStep)) + "♡".repeat(Math.max(0, 4 - introStep));
    body.innerHTML = `<div class="fsb_vn_stage" id="fsb_vn_stage"></div>`;
    const stage = body.querySelector("#fsb_vn_stage");

    if (introStep === 0) {
      stage.innerHTML = `
        <div class="fsb_vn_top">
          <span class="fsb_vn_badge">TITLE · ${escapeHtml(entry.name)} ROUTE</span>
          <span class="fsb_vn_hearts">${hearts}</span>
        </div>
        <div class="fsb_vn_title_screen">
          <div class="fsb_vn_sprite_frame fsb_bounce">
            ${visualUrl ? `<img src="${escapeHtml(visualUrl)}" alt="" style="object-fit:cover;" />` : "🕹️"}
          </div>
          <div class="fsb_vn_title_logo">MEMORY SIMULATOR</div>
          <div style="font-size:0.9em;opacity:0.86;">${escapeHtml(entry.name)}와의 소중한 순간을 기록하는 루트를 시작합니다.</div>
          <button type="button" class="menu_button fsb_vn_choice_btn fsb_vn_press_start" id="fsb_s0_start" style="max-width:280px;justify-content:center !important;">▶ NEW GAME START</button>
        </div>
      `;
      stage.querySelector("#fsb_s0_start").onclick = () => {
        playSfx("save");
        introStep = 1;
        renderModal();
      };
      return;
    }

    if (introStep === 1) {
      stage.innerHTML = `
        <div class="fsb_vn_top">
          <span class="fsb_vn_badge">STEP 1 / 5 · 호칭 정하기</span>
          <span class="fsb_vn_hearts">${hearts}</span>
        </div>
        <div class="fsb_vn_portrait_box">
          <div class="fsb_vn_sprite_frame fsb_bounce">
            ${visualUrl ? `<img src="${escapeHtml(visualUrl)}" alt="" style="object-fit:cover;" />` : "🕹️"}
          </div>
        </div>
        <div class="fsb_vn_dialogue">
          <div class="fsb_vn_speaker">${escapeHtml(entry.name)}</div>
          <div id="fsb_tw_text"></div>
        </div>
        <div class="fsb_field">
          <input id="fsb_in_nick" class="text_pole" type="text" value="${escapeHtml(entry.nickname || "")}" placeholder="원래 이름(${escapeHtml(entry.name)})을 쓰려면 비워두셔도 돼요" />
        </div>
        <div class="fsb_vn_choices">
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s1_next">▶ 이 이름으로 결정하기</button>
        </div>
      `;
      runTypewriter(
        stage.querySelector("#fsb_tw_text"),
        `"...새로운 이야기가 시작됐군. 앞으로 나를 어떤 이름(호칭)으로 부를 건지 정해줘."`
      );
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
          <span class="fsb_vn_badge">STEP 2 / 3 · 프로필 사진</span>
          <span class="fsb_vn_hearts">${hearts}</span>
        </div>
        <div class="fsb_vn_portrait_box">
          <div class="fsb_vn_sprite_frame fsb_bounce">
            ${visualUrl ? `<img src="${escapeHtml(visualUrl)}" alt="" style="object-fit:cover;" />` : "📷"}
          </div>
          <div style="font-size:0.86em;opacity:0.9;">
            현재 사진: <b>${entry.pixelMode === "custom" ? "🖼️ 내가 올린 사진" : "📷 기본 프사"}</b>
          </div>
        </div>
        <div class="fsb_vn_dialogue">
          <div class="fsb_vn_speaker">${escapeHtml(displayName)}</div>
          <div id="fsb_tw_text"></div>
        </div>
        <div class="fsb_vn_choices">
          <label class="menu_button fsb_vn_choice_btn" style="cursor:pointer;">
            ▶ 📁 내 앨범에서 다른 사진 골라 넣기
            <input id="fsb_s2_upload" type="file" accept="image/*" style="display:none;" />
          </label>
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s2_default">▶ 📷 기본 프로필 사진 그대로 쓰기</button>
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s2_next" style="border-color:#ffd580 !important;">▶ ✨ 이 사진으로 결정하고 다음 단계로 →</button>
        </div>
      `;
      runTypewriter(
        stage.querySelector("#fsb_tw_text"),
        `"이 보관함에 남길 내 사진을 골라봐. 다른 최애 사진이 있으면 올려도 좋고, 기본 사진 그대로 써도 돼."`
      );

      stage.querySelector("#fsb_s2_upload").onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        playSfx("blip");
        try {
          const dataUrl = await fileToCleanDataUrl(file);
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          en.pixelMode = "custom";
          en.customAvatarUrl = dataUrl;
          saveStore(st);
          playSfx("save");
          renderModal();
        } catch (err) {
          toastr?.error?.(err?.message || "사진 불러오기 실패");
        }
      };

      stage.querySelector("#fsb_s2_default").onclick = () => {
        playSfx("blip");
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.pixelMode = "default";
        saveStore(st);
        renderModal();
      };

      stage.querySelector("#fsb_s2_next").onclick = () => {
        playSfx("next");
        introStep = 3;
        renderModal();
      };
    } else if (introStep === 3) {
      const sampleQuote = "“네가 나를 부른 순간부터, 이 시간은 전부 너와 나의 것이야.”";
      stage.innerHTML = `
        <div class="fsb_vn_top">
          <span class="fsb_vn_badge">STEP 3 / 3 · 첫 기억 &amp; 분위기 맞추기</span>
          <span class="fsb_vn_hearts">${hearts}</span>
        </div>
        <div class="fsb_vn_portrait_box">
          <div class="fsb_vn_sprite_frame fsb_bounce">
            ${visualUrl ? `<img src="${escapeHtml(visualUrl)}" alt="" style="object-fit:cover;" />` : "💌"}
          </div>
        </div>
        <div class="fsb_vn_dialogue">
          <div class="fsb_vn_speaker">${escapeHtml(displayName)}</div>
          <div id="fsb_tw_text"></div>
        </div>
        <div class="fsb_vn_choices">
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s3_finish_save">▶ 💌 방금 이 말 첫 스크랩으로 남기고 루트 시작하기!</button>
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s3_finish_only">▶ 👌 저장은 나중에, 바로 루트 시작하기</button>
        </div>
      `;
      runTypewriter(stage.querySelector("#fsb_tw_text"), sampleQuote);

      const completeRoute = async (saveSample, btn) => {
        playSfx("blip");
        btn.disabled = true;
        btn.textContent = "⏳ 분위기 세팅 및 루트 준비 중...";
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.customEnabled = true;
        en.setupDone = true;
        en.setupSkipped = false;
        if (saveSample) {
          en.scraps.unshift({
            id: `sc_${Date.now()}`,
            createdAt: Date.now(),
            isUser: false,
            originalText: "",
            translatedText: sampleQuote.replace(/^“|”$/g, ""),
            memo: "처음 루트를 열던 날의 한 마디",
            tags: ["#명대사"],
          });
        }
        try {
          const rec = await aiRecommendAll(selectedKey);
          if (rec.placeholder) en.placeholder = rec.placeholder;
          if (Array.isArray(rec.genMessages)) en.genMessages = rec.genMessages;
        } catch {}
        saveStore(st);
        playSfx("fanfare");
        applyInputPlaceholder();
        renderMemoryWidget();
        introStep = 4;
        renderModal();
      };

      stage.querySelector("#fsb_s3_finish_save").onclick = (e) => completeRoute(true, e.currentTarget);
      stage.querySelector("#fsb_s3_finish_only").onclick = (e) => completeRoute(false, e.currentTarget);
    } else {
      stage.innerHTML = `
        <div class="fsb_vn_top">
          <span class="fsb_vn_badge">COMPLETE · 루트 오픈!</span>
          <span class="fsb_vn_hearts">♥♥♥♥</span>
        </div>
        <div class="fsb_vn_portrait_box">
          <div class="fsb_vn_sprite_frame fsb_bounce">
            ${visualUrl ? `<img src="${escapeHtml(visualUrl)}" alt="" style="object-fit:cover;" />` : "💌"}
          </div>
        </div>
        <div class="fsb_vn_dialogue">
          <div class="fsb_vn_speaker">${escapeHtml(displayName)}</div>
          <div id="fsb_tw_text"></div>
        </div>
        <div class="fsb_vn_choices">
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s4_cards">▶ 📸 스크랩북 열기</button>
          <button type="button" class="menu_button fsb_vn_choice_btn" id="fsb_s4_custom">▶ 👾 도트 인형 직접 꾸미러 가기</button>
        </div>
      `;
      runTypewriter(
        stage.querySelector("#fsb_tw_text"),
        `"준비는 다 끝났어. 이제부터 네가 남기는 모든 순간을 내가 기억할게."`
      );
      stage.querySelector("#fsb_s4_cards").onclick = () => {
        playSfx("blip");
        activeTab = "cards";
        renderModal();
      };
      stage.querySelector("#fsb_s4_custom").onclick = () => {
        playSfx("blip");
        activeTab = "custom";
        renderModal();
      };
    }
  }

  function renderCardsTab(body, entry, displayName, visualUrl, scraps, allTags, filtered) {
    body.innerHTML = `
      <div class="fsb_filter_bar" style="margin-bottom:10px;">
        <div class="fsb_tag_chips">
          ${Array.from(allTags)
            .map((t) => `<span class="fsb_chip ${t === activeTag ? "active" : ""}" data-filter-tag="${escapeHtml(t)}">${escapeHtml(t)}</span>`)
            .join("")}
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <input id="fsb_search_box" class="text_pole fsb_search_input" type="search" placeholder="대사·메모 검색" value="${escapeHtml(searchQuery)}" />
        </div>
      </div>
      ${
        filtered.length === 0
          ? `<div class="fsb_empty_state">아직 간직한 순간이 없어요 💌<br/>채팅방에서 마음에 드는 말풍선 옆 <b>💌 버튼</b>을 눌러 첫 스크랩을 남겨보세요!</div>`
          : `<div class="fsb_scrap_list">
              ${filtered
                .map((sc) => {
                  const isExp = expandedCards.has(sc.id);
                  const primaryText = String(sc.translatedText || sc.originalText || "").trim();
                  const secondaryText = sc.translatedText && sc.originalText ? String(sc.originalText).trim() : "";
                  const isLong = primaryText.length > 90 || primaryText.includes("\n") || Boolean(secondaryText);
                  return `
                  <div class="fsb_scrap_row ${isExp ? "expanded" : ""}" data-id="${escapeHtml(sc.id)}">
                    <div class="fsb_scrap_row_head">
                      <div class="fsb_scrap_row_meta">
                        ${(sc.tags || []).map((t) => `<span class="fsb_card_tag">${escapeHtml(t)}</span>`).join("")}
                        <span class="fsb_hint">${formatDateKo(sc.createdAt)}</span>
                      </div>
                      <div class="fsb_scrap_row_btns">
                        ${isLong ? `<button type="button" class="menu_button fsb_mini_btn fsb_act_expand">${isExp ? "▲" : "▼"}</button>` : ""}
                        <button type="button" class="menu_button fsb_mini_btn fsb_act_copy" title="복사">📋</button>
                        <button type="button" class="menu_button fsb_mini_btn fsb_act_del" title="삭제">🗑️</button>
                      </div>
                    </div>
                    <div class="fsb_scrap_row_body ${isExp ? "expanded" : "compact"}">${escapeHtml(primaryText)}</div>
                    ${secondaryText && isExp ? `<div class="fsb_scrap_row_orig">${escapeHtml(secondaryText)}</div>` : ""}
                    ${sc.memo ? `<div class="fsb_card_memo" style="margin-top:4px;">“${escapeHtml(sc.memo)}”</div>` : ""}
                  </div>`;
                })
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

    body.querySelectorAll(".fsb_scrap_row").forEach((cardEl) => {
      const scId = cardEl.getAttribute("data-id");
      const sc = scraps.find((x) => x.id === scId);
      if (!sc) return;

      const expBtn = cardEl.querySelector(".fsb_act_expand");
      if (expBtn) {
        expBtn.onclick = () => {
          playSfx("blip");
          if (expandedCards.has(scId)) expandedCards.delete(scId);
          else expandedCards.add(scId);
          renderModal();
        };
      }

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
    const pUrl = getCharacterVisualUrl(entry);
    body.innerHTML = `
      <div class="fsb_section_box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <b>🖼️ 보관함 프로필 사진</b>
          <div class="fsb_btn_row">
            <button type="button" class="menu_button fsb_mini_btn" id="fsb_replay_intro">🎮 루트 다시 설정</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
          ${pUrl ? `<img src="${escapeHtml(pUrl)}" alt="" style="width:68px;height:68px;border-radius:10px;object-fit:cover;border:2px solid rgba(255,150,195,0.55);" />` : ""}
          <div class="fsb_btn_row">
            <button type="button" class="menu_button fsb_mini_btn" id="fsb_p_default">📷 기본 프사 쓰기</button>
            <label class="menu_button fsb_mini_btn" style="cursor:pointer;">
              📁 내 사진 첨부하기
              <input id="fsb_p_upload" type="file" accept="image/*" style="display:none;" />
            </label>
          </div>
        </div>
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

    body.querySelector("#fsb_replay_intro").onclick = () => {
      playSfx("open");
      activeTab = "intro";
      introStep = 0;
      renderModal();
    };
    body.querySelector("#fsb_p_default").onclick = () => {
      playSfx("blip");
      const st = loadStore();
      const en = getCharEntry(st, selectedKey);
      en.pixelMode = "default";
      saveStore(st);
      renderModal();
    };
    body.querySelector("#fsb_p_upload").onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await fileToCleanDataUrl(file);
        const st = loadStore();
        const en = getCharEntry(st, selectedKey);
        en.pixelMode = "custom";
        en.customAvatarUrl = dataUrl;
        saveStore(st);
        playSfx("save");
        renderModal();
      } catch (err) {
        toastr?.error?.(err?.message || "사진 불러오기 실패");
      }
    };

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
  const floatChk = document.getElementById("fsb_show_float_btn");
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
  const resetAllBtn = document.getElementById("fsb_reset_all_btn");
  if (resetAllBtn) {
    resetAllBtn.onclick = async () => {
      const ok = await callGenericPopup(
        "모든 캐릭터의 픽셀 추억 보관함 데이터(포토카드·기념품·일기·설정)를 전부 초기화할까요?",
        POPUP_TYPE.CONFIRM,
        "",
        { okButton: "🗑️ 전체 초기화", cancelButton: "취소" }
      );
      if (!ok) return;
      localStorage.removeItem(STORAGE_KEY);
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

  if (eventSource && event_types) {
    eventSource.on(event_types.CHAT_CHANGED, () => {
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
        }
        // 타임캡슐 개봉 체크
        let unlocked = false;
        (en.capsules || []).forEach((c) => {
          if (!c.opened && en.totalTurnsSeen >= c.openAtTurn) {
            c.opened = true;
            unlocked = true;
          }
        });
        if (unlocked) {
          en.pendingNotice = "⏳ 타임캡슐 도착!";
          playSfx("save");
        } else if (en.totalTurnsSeen >= 50 && Math.floor(en.totalTurnsSeen / 50) > Math.floor(en.lastMilestoneAwarded / 50)) {
          en.lastMilestoneAwarded = en.totalTurnsSeen;
          en.pendingNotice = `💌 ${en.totalTurnsSeen}턴 기념일!`;
          playSfx("save");
        }
        saveStore(st);
      }
      setTimeout(refreshChatUI, 100);
    });
    if (event_types.CHAT_COMPLETION_PROMPT_READY) {
      eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, handlePromptInjection);
    }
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

  const chatEl = document.getElementById("chat");
  if (chatEl && !chatObserver) {
    chatObserver = new MutationObserver(() => {
      injectMessageButtons();
    });
    chatObserver.observe(chatEl, { childList: true });
  }
});
