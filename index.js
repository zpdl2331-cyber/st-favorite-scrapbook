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
  profileId: "",
  cardTheme: "velvet",
};

const PRESET_TAGS = ["#설렘", "#고백", "#혐관맛집", "#눈물버튼", "#명서술", "#웃참"];

let origPlaceholder = null;
let widgetHiddenSession = false;
let currentQuoteIndex = 0;
let chatObserver = null;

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
    console.warn("[최애 스크랩북] 저장 공간 부족:", e);
    if (typeof toastr !== "undefined") {
      toastr.warning("브라우저 저장 공간이 부족해 일부 저장에 실패했습니다.");
    }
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
  if (typeof entry.totalTurnsSeen !== "number") entry.totalTurnsSeen = 0;
  return entry;
}

function getDisplayName(entry) {
  return (entry?.nickname || "").trim() || entry?.name || "최애";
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
  const cm = extension_settings?.connectionManager;
  return cm?.selectedProfile || "";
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
    {
      stream: false,
      extractData: true,
      includePreset: false,
      includeInstruct: false,
    },
    {}
  );
  const text = typeof res === "string" ? res : res?.content || res?.text || "";
  return String(text || "").trim();
}

async function translateText(text) {
  const clean = String(text || "").trim();
  if (!clean) return "";
  const sys = [
    "당신은 한국어 웹소설·로맨스 감성 전문 번역가입니다.",
    "원문의 감정선, 말투, 호흡을 살려 자연스럽고 읽기 좋은 한국어로 번역하세요.",
    "번역문만 출력하고, 설명이나 따옴표 첨가는 하지 마세요.",
  ].join("\n");
  return await callProfileAI(
    [
      { role: "system", content: sys },
      { role: "user", content: clean },
    ],
    4096
  );
}

function extractDialoguesOnly(text) {
  const matches = String(text || "").match(/["“”'‘’]([^"“”'‘’\n]{2,})["“”'‘’]/g);
  if (!matches || matches.length === 0) return "";
  return matches.join("\n");
}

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
    if (entry.totalTurnsSeen === 0 && curLen > 0) {
      entry.totalTurnsSeen = curLen;
    }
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
    if (existing) existing.remove();
    return;
  }

  const chatEl = document.getElementById("chat");
  if (!chatEl || !chatEl.parentElement) return;

  const store = loadStore();
  const entry = getCharEntry(store, charKey);
  const displayName = getDisplayName(entry);
  const scraps = entry.scraps || [];
  const avatarUrl = entry.avatar ? getThumbnailUrl("avatar", entry.avatar) : "";

  let quoteHtml = "마음에 드는 대사 옆 💖 버튼으로 명장면을 박제해보세요";
  if (scraps.length > 0) {
    const idx = ((currentQuoteIndex % scraps.length) + scraps.length) % scraps.length;
    const picked = scraps[idx];
    const preview = (picked.translatedText || picked.originalText || "").replace(/\s+/g, " ").trim();
    const short = preview.length > 65 ? preview.slice(0, 65) + "…" : preview;
    quoteHtml = `“${escapeHtml(short)}”`;
  }

  const widget = existing || document.createElement("div");
  widget.id = "fsb_memory_widget";
  widget.title = "클릭하면 최애 스크랩북이 열립니다";
  widget.innerHTML = `
    <div class="fsb-w-left">
      ${avatarUrl ? `<img class="fsb-w-avatar" src="${escapeHtml(avatarUrl)}" alt="" />` : ""}
      <div class="fsb-w-info">
        <div class="fsb-w-stats">💖 ${escapeHtml(displayName)} · 누적 ${entry.totalTurnsSeen}턴 · 박제 ${scraps.length}개</div>
        <div class="fsb-w-quote">${quoteHtml}</div>
      </div>
    </div>
    <div class="fsb-w-actions">
      ${scraps.length > 1 ? `<button type="button" class="fsb-w-icon-btn fsb-w-next" title="다른 명대사 보기">🔄</button>` : ""}
      <button type="button" class="fsb-w-icon-btn fsb-w-hide" title="이번 세션에서 숨기기">✕</button>
    </div>
  `;

  if (!existing) {
    chatEl.parentElement.insertBefore(widget, chatEl);
  }

  widget.onclick = (e) => {
    if (e.target.closest(".fsb-w-next")) {
      e.stopPropagation();
      currentQuoteIndex += 1;
      renderMemoryWidget();
      return;
    }
    if (e.target.closest(".fsb-w-hide")) {
      e.stopPropagation();
      widgetHiddenSession = true;
      widget.remove();
      return;
    }
    openScrapbookModal();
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
  badge.textContent = `✨ ${msg}`;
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
      btn.textContent = "💖";
      btn.title = "최애 스크랩북에 박제";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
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
    toastr?.info?.("캐릭터 채팅방에서만 스크랩할 수 있어요.");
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

  const selectedTags = new Set(["#명장면"]);

  const wrap = document.createElement("div");
  wrap.className = "fsb_save_popup";
  wrap.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <b>💖 ${escapeHtml(displayName)} 스크랩 박제</b>
      <span class="fsb_hint">${selectedText ? "드래그한 문장이 자동 선택됨" : "원하는 부분만 남기고 지워도 돼요"}</span>
    </div>

    <div class="fsb_btn_row">
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_pick_full">📄 전체 원문</button>
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_pick_dlg">💬 대사만 추출</button>
      <button type="button" class="menu_button fsb_mini_btn" id="fsb_trans_now">🌐 번역해서 담기</button>
    </div>

    <div class="fsb_field">
      <label for="fsb_save_orig">원문 / 박제할 문장</label>
      <textarea id="fsb_save_orig" class="text_pole" rows="5"></textarea>
    </div>

    <div class="fsb_field">
      <label for="fsb_save_trans">한글 번역 (선택)</label>
      <textarea id="fsb_save_trans" class="text_pole" rows="4" placeholder="번역본을 같이 남기려면 직접 적거나 위 [🌐 번역해서 담기]를 누르세요"></textarea>
    </div>

    <div class="fsb_field">
      <label>태그</label>
      <div class="fsb_tag_chips" id="fsb_save_tag_chips">
        ${PRESET_TAGS.map((t) => `<span class="fsb_chip" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</span>`).join("")}
      </div>
      <input id="fsb_save_custom_tag" class="text_pole" type="text" placeholder="직접 입력 (예: #질투 #위스키, 쉼표 구분)" style="margin-top:4px;" />
    </div>

    <div class="fsb_field">
      <label for="fsb_save_memo">내 주접 메모 (선택)</label>
      <input id="fsb_save_memo" class="text_pole" type="text" placeholder="예: 여기서 진짜 심장 떨어지는 줄 ㅠㅠ" />
    </div>
  `;

  const origTa = wrap.querySelector("#fsb_save_orig");
  const transTa = wrap.querySelector("#fsb_save_trans");
  origTa.value = initialOriginal;
  transTa.value = initialTranslated;

  wrap.querySelector("#fsb_pick_full").onclick = () => {
    origTa.value = fullOriginal;
  };
  wrap.querySelector("#fsb_pick_dlg").onclick = () => {
    const dlg = extractDialoguesOnly(origTa.value || fullOriginal);
    if (!dlg) {
      toastr?.info?.("따옴표로 묶인 대사를 찾지 못했어요.");
      return;
    }
    origTa.value = dlg;
  };
  wrap.querySelector("#fsb_trans_now").onclick = async (e) => {
    const btn = e.currentTarget;
    const src = origTa.value.trim();
    if (!src) return;
    btn.disabled = true;
    btn.textContent = "⏳ 번역 중...";
    try {
      const tr = await translateText(src);
      if (tr) transTa.value = tr;
    } catch (err) {
      toastr?.error?.(err?.message || "번역에 실패했습니다.");
    } finally {
      btn.disabled = false;
      btn.textContent = "🌐 번역해서 담기";
    }
  };

  wrap.querySelectorAll("#fsb_save_tag_chips .fsb_chip").forEach((chip) => {
    chip.onclick = () => {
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
    okButton: "💖 박제하기",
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

  injectMessageButtons();
  renderMemoryWidget();
  toastr?.success?.(`${displayName} 스크랩북에 박제했어요!`);
}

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

function loadAvatarImage(url) {
  return new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function downloadPhotocardPng(entry, scrap, themeName = "velvet") {
  const themes = {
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
    },
    rose: {
      bg: "#2b1b24",
      card: "#3a2430",
      border: "#e39ab7",
      title: "#ffeaf2",
      sub: "#d7b4c3",
      text: "#fff5f9",
      trans: "#ffd0e3",
      memoBg: "rgba(255, 180, 210, 0.16)",
      memoText: "#ffe2ee",
      accent: "#ff9bc2",
    },
  };
  const th = themes[themeName] || themes.velvet;
  const W = 960;
  const padOuter = 44;
  const padInner = 46;
  const contentW = W - (padOuter + padInner) * 2;

  const tempCanvas = document.createElement("canvas");
  const mctx = tempCanvas.getContext("2d");

  mctx.font = "400 26px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  const origLines = scrap.originalText ? wrapCanvasText(mctx, scrap.originalText, contentW - 24) : [];
  mctx.font = "500 26px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  const transLines = scrap.translatedText ? wrapCanvasText(mctx, scrap.translatedText, contentW - 24) : [];
  mctx.font = "italic 23px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  const memoLines = scrap.memo ? wrapCanvasText(mctx, `“${scrap.memo}”`, contentW - 36) : [];

  const lineH = 39;
  let bodyH = 0;
  if (origLines.length) bodyH += origLines.length * lineH + 16;
  if (origLines.length && transLines.length) bodyH += 24;
  if (transLines.length) bodyH += transLines.length * lineH + 16;
  if (memoLines.length) bodyH += memoLines.length * 34 + 36;

  const headerH = 110;
  const footerH = 74;
  const H = Math.max(520, padOuter * 2 + padInner * 2 + headerH + bodyH + footerH);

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

  ctx.fillStyle = th.card;
  ctx.strokeStyle = th.border;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(cx, cy, cw, ch, 26);
  ctx.fill();
  ctx.stroke();

  const innerX = cx + padInner;
  let y = cy + padInner;

  const avatarUrl = entry.avatar ? getThumbnailUrl("avatar", entry.avatar) : "";
  const avatarImg = await loadAvatarImage(avatarUrl);

  const avSize = 68;
  ctx.save();
  ctx.beginPath();
  ctx.arc(innerX + avSize / 2, y + avSize / 2, avSize / 2, 0, Math.PI * 2);
  ctx.clip();
  if (avatarImg) {
    ctx.drawImage(avatarImg, innerX, y, avSize, avSize);
  } else {
    ctx.fillStyle = th.accent;
    ctx.fillRect(innerX, y, avSize, avSize);
  }
  ctx.restore();

  ctx.strokeStyle = th.accent;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(innerX + avSize / 2, y + avSize / 2, avSize / 2, 0, Math.PI * 2);
  ctx.stroke();

  const displayName = getDisplayName(entry);
  ctx.fillStyle = th.title;
  ctx.font = "700 30px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  ctx.fillText(displayName, innerX + avSize + 20, y + 32);

  ctx.fillStyle = th.sub;
  ctx.font = "400 21px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  const subLine = `${formatDateKo(scrap.createdAt)}  ·  ${(scrap.tags || []).join(" ")}`;
  ctx.fillText(subLine, innerX + avSize + 20, y + 63);

  y += headerH;

  ctx.strokeStyle = th.border;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(innerX, y - 22);
  ctx.lineTo(innerX + contentW, y - 22);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // 좌측 포인트 바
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
    ctx.roundRect(innerX, y, contentW, mBoxH, 14);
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
  ctx.font = "500 19px 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
  ctx.textAlign = "right";
  ctx.fillText("💖 최애 스크랩북", innerX + contentW, cy + ch - 26);

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeName = displayName.replace(/[\\/:*?"<>|]/g, "_");
    a.href = url;
    a.download = `${safeName}_scrap_${formatDateKo(scrap.createdAt)}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toastr?.success?.("포토카드 이미지를 저장했어요!");
  }, "image/png");
}

async function generateCustomSuggestions(charKey) {
  const ch = characters.find((c) => (c.avatar || "") === charKey);
  if (!ch) throw new Error("캐릭터 정보를 찾을 수 없습니다.");

  const prompt = [
    "아래 캐릭터 시트를 바탕으로 한국어 덕질 커스텀 문구를 JSON으로만 작성하세요.",
    `캐릭터 이름: ${ch.name}`,
    `설명: ${(ch.description || "").slice(0, 1200)}`,
    `성격: ${(ch.personality || "").slice(0, 500)}`,
    `첫 인사: ${(ch.first_mes || "").slice(0, 500)}`,
    "",
    "반드시 아래 JSON 형식만 출력하세요(코드블록 금지):",
    '{',
    '  "nickname": "캐릭터를 부르는 짧은 애칭/이름",',
    '  "placeholder": "채팅 입력창 안내 문구 1줄 (예: 바론과 이어갈 이야기...)",',
    '  "genMessages": [',
    '    "답장 생성 중일 때 뜰 감성 멘트 1 (캐릭터 특유의 행동 포함)",',
    '    "답장 생성 중일 때 뜰 감성 멘트 2",',
    '    "답장 생성 중일 때 뜰 감성 멘트 3"',
    '  ]',
    '}',
  ].join("\n");

  const raw = await callProfileAI([{ role: "user", content: prompt }], 1024);
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("추천 결과를 해석하지 못했습니다.");
  return JSON.parse(jsonMatch[0]);
}

async function openScrapbookModal() {
  const s = getSettings();
  const store = loadStore();

  // 현재 캐릭터가 있으면 store에 보장
  const curKey = getCurrentCharKey();
  if (curKey) getCharEntry(store, curKey);
  saveStore(store);

  const allKeys = Object.keys(store.chars);
  // 현재 실리 캐릭터 목록도 함께 선택 가능하게 병합
  for (const ch of characters || []) {
    const k = ch.avatar || "";
    if (k && !store.chars[k]) {
      getCharEntry(store, k);
    }
  }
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
  let activeTab = "cards"; // cards | custom | widget
  let activeTag = "전체";
  let searchQuery = "";
  let isFullscreen = false;

  const modal = document.createElement("div");
  modal.className = "fsb_modal";

  function renderModal() {
    const latestStore = loadStore();
    const entry = getCharEntry(latestStore, selectedKey);
    const displayName = getDisplayName(entry);
    const avatarUrl = entry.avatar ? getThumbnailUrl("avatar", entry.avatar) : "";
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
          ${avatarUrl ? `<img class="fsb_char_avatar" src="${escapeHtml(avatarUrl)}" alt="" />` : ""}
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
            <div class="fsb_sub_stats">누적 대화 ${entry.totalTurnsSeen}턴 · 박제된 명장면 ${scraps.length}개</div>
          </div>
        </div>
        <div class="fsb_header_right">
          <button type="button" class="menu_button fsb_mini_btn" id="fsb_toggle_fs">
            ${isFullscreen ? "✕ 축소" : "⛶ 크게 보기"}
          </button>
        </div>
      </div>

      <div class="fsb_tabs">
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "cards" ? "active" : ""}" data-tab="cards">📸 포토카드첩 (${scraps.length})</button>
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "custom" ? "active" : ""}" data-tab="custom">✨ 최애 커스텀</button>
        <button type="button" class="menu_button fsb_tab_btn ${activeTab === "widget" ? "active" : ""}" data-tab="widget">🕯️ 추억 위젯</button>
      </div>

      <div id="fsb_tab_body"></div>
    `;

    modal.querySelector("#fsb_modal_char_sel").onchange = (e) => {
      selectedKey = e.target.value;
      activeTag = "전체";
      searchQuery = "";
      renderModal();
    };

    modal.querySelector("#fsb_toggle_fs").onclick = () => {
      isFullscreen = !isFullscreen;
      renderModal();
    };

    modal.querySelectorAll(".fsb_tab_btn").forEach((btn) => {
      btn.onclick = () => {
        activeTab = btn.getAttribute("data-tab");
        renderModal();
      };
    });

    const body = modal.querySelector("#fsb_tab_body");

    if (activeTab === "cards") {
      body.innerHTML = `
        <div class="fsb_filter_bar" style="margin-bottom:10px;">
          <div class="fsb_tag_chips">
            ${Array.from(allTags)
              .map((t) => `<span class="fsb_chip ${t === activeTag ? "active" : ""}" data-filter-tag="${escapeHtml(t)}">${escapeHtml(t)}</span>`)
              .join("")}
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <select id="fsb_png_theme" class="text_pole" style="width:auto;" title="PNG 저장 카드 테마">
              <option value="velvet" ${s.cardTheme === "velvet" ? "selected" : ""}>🕯️ 다크 벨벳</option>
              <option value="cream" ${s.cardTheme === "cream" ? "selected" : ""}>🤍 크림 폴라로이드</option>
              <option value="rose" ${s.cardTheme === "rose" ? "selected" : ""}>🌸 로즈 페이퍼</option>
            </select>
            <input id="fsb_search_box" class="text_pole fsb_search_input" type="search" placeholder="대사·메모 검색" value="${escapeHtml(searchQuery)}" />
          </div>
        </div>
        ${
          filtered.length === 0
            ? `<div class="fsb_empty_state">아직 박제된 명장면이 없어요 💖<br/>채팅방에서 마음에 드는 말풍선 옆 <b>💖 버튼</b>을 눌러 첫 포토카드를 만들어보세요!</div>`
            : `<div class="fsb_card_grid">
                ${filtered
                  .map(
                    (sc) => `
                    <div class="fsb_photocard" data-id="${escapeHtml(sc.id)}">
                      <div class="fsb_card_top">
                        <div class="fsb_card_author">
                          ${avatarUrl ? `<img src="${escapeHtml(avatarUrl)}" alt="" />` : ""}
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
          const text = [sc.originalText, sc.translatedText, sc.memo ? `메모: ${sc.memo}` : ""].filter(Boolean).join("\n\n");
          await navigator.clipboard?.writeText(text);
          toastr?.success?.("클립보드에 복사했어요!");
        };

        cardEl.querySelector(".fsb_act_del").onclick = () => {
          const st = loadStore();
          const en = getCharEntry(st, selectedKey);
          en.scraps = en.scraps.filter((x) => x.id !== scId);
          saveStore(st);
          injectMessageButtons();
          renderMemoryWidget();
          renderModal();
        };
      });
    } else if (activeTab === "custom") {
      body.innerHTML = `
        <div class="fsb_section_box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <label class="checkbox_label">
              <input id="fsb_c_enabled" type="checkbox" ${entry.customEnabled ? "checked" : ""} />
              <span><b>${escapeHtml(entry.name)}</b> 방에서 최애 커스텀 사용</span>
            </label>
            <button type="button" class="menu_button fsb_mini_btn" id="fsb_c_ai_btn">✨ 시트 보고 자동 추천</button>
          </div>

          <div class="fsb_field">
            <label for="fsb_c_nick">최애 별명 / 호칭 (비워두면 원래 이름 사용)</label>
            <input id="fsb_c_nick" class="text_pole" type="text" value="${escapeHtml(entry.nickname || "")}" placeholder="예: 바론, 내 정실" />
          </div>

          <div class="fsb_field">
            <label for="fsb_c_ph">입력창 안내 문구</label>
            <input id="fsb_c_ph" class="text_pole" type="text" value="${escapeHtml(entry.placeholder || "")}" placeholder="예: 바론과 이어갈 이야기..." />
            <div class="fsb_hint">이 캐릭터 채팅방에 있을 때만 입력창 안내 문구가 바뀝니다.</div>
          </div>

          <div class="fsb_field">
            <label for="fsb_c_gen">답장 기다리는 중 상태 배지 문구 (줄바꿈으로 여러 개 등록 시 랜덤)</label>
            <textarea id="fsb_c_gen" class="text_pole" rows="4" placeholder="예: 바론이 위스키 잔을 기울이며 답을 고르는 중...">${escapeHtml((entry.genMessages || []).join("\n"))}</textarea>
            <div class="fsb_hint">AI가 답장을 생성하는 동안 입력창 바로 위에 작은 배지로 뜹니다. 비워두면 뜨지 않아요.</div>
          </div>

          <div class="fsb_btn_row">
            <button type="button" class="menu_button" id="fsb_c_save">💾 커스텀 저장</button>
          </div>
        </div>
      `;

      body.querySelector("#fsb_c_ai_btn").onclick = async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = "⏳ 추천 생성 중...";
        try {
          const rec = await generateCustomSuggestions(selectedKey);
          if (rec.nickname) body.querySelector("#fsb_c_nick").value = rec.nickname;
          if (rec.placeholder) body.querySelector("#fsb_c_ph").value = rec.placeholder;
          if (Array.isArray(rec.genMessages)) {
            body.querySelector("#fsb_c_gen").value = rec.genMessages.join("\n");
          }
          toastr?.success?.("추천 문구를 채웠어요! 마음에 들면 [💾 커스텀 저장]을 눌러주세요.");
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
        en.nickname = body.querySelector("#fsb_c_nick").value.trim();
        en.placeholder = body.querySelector("#fsb_c_ph").value.trim();
        en.genMessages = body
          .querySelector("#fsb_c_gen")
          .value.split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        saveStore(st);
        applyInputPlaceholder();
        renderMemoryWidget();
        renderModal();
        toastr?.success?.("최애 커스텀을 저장했어요!");
      };
    } else {
      body.innerHTML = `
        <div class="fsb_section_box">
          <div><b>🕯️ 채팅창 상단 추억 위젯</b></div>
          <div class="fsb_hint">채팅방 맨 위에 <b>누적 대화 턴 수 · 박제 수 · 랜덤 명대사 리마인드</b>가 조용히 표시됩니다.</div>
          <label class="checkbox_label">
            <input id="fsb_w_toggle" type="checkbox" ${s.showMemoryWidget ? "checked" : ""} />
            <span>상단 추억 위젯 표시하기</span>
          </label>
          <div class="fsb_btn_row">
            <button type="button" class="menu_button fsb_mini_btn" id="fsb_w_show_again">👀 숨긴 위젯 다시 띄우기</button>
          </div>
        </div>
      `;

      body.querySelector("#fsb_w_toggle").onchange = (e) => {
        s.showMemoryWidget = e.target.checked;
        saveSettingsDebounced();
        renderMemoryWidget();
      };
      body.querySelector("#fsb_w_show_again").onclick = () => {
        widgetHiddenSession = false;
        s.showMemoryWidget = true;
        saveSettingsDebounced();
        renderMemoryWidget();
        toastr?.success?.("추억 위젯을 다시 띄웠어요!");
      };
    }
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
  item.innerHTML = `<span class="fsb-wand-emoji">💖</span><span>최애 스크랩북</span>`;
  item.onclick = () => openScrapbookModal();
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
  if (profSel) {
    const profiles = getConnectionProfiles();
    profSel.innerHTML = `<option value="">현재 활성 프로필 사용</option>` +
      profiles.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === s.profileId ? "selected" : ""}>${escapeHtml(p.name || p.id)}</option>`).join("");
    profSel.onchange = () => {
      s.profileId = profSel.value;
      saveSettingsDebounced();
    };
  }
  if (openBtn) openBtn.onclick = () => openScrapbookModal();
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
