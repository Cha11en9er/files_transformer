const DOC_TYPE_RU = {
  INVOICE: "Инвойс",
  PACKING_LIST: "Упаковочный лист",
  SPECIFICATION: "Спецификация",
  CATALOG: "Справочник",
  PERMIT: "РД",
};

const ROLE_RU = {
  invoice: "Инвойс",
  packing: "Пакинг",
  specification: "Спецификация",
  proforma: "Проформа",
  duplicate: "Дубль",
  image: "Картинка",
  scan: "Скан",
  catalog: "Справочник",
};

const STATUS_RU = {
  DRAFT: "Черновик",
  UPLOADING: "Загрузка",
  PARSING: "Обработка",
  RECONCILING: "Сверка",
  NEEDS_REVIEW: "Требуется проверка",
  READY_TO_EXPORT: "Готово к выгрузке",
  EXPORTING: "Выгрузка",
  EXPORTED: "Выгружено",
  FAILED: "Ошибка",
};

const PROFILE_RU = {
  "18233": "Три Excel: Инвойс + Пакинг + Спецификация",
  BEIJING: "Одна книга: Invoice + Packing list + Specification + Описание",
};

const ROLE_FROM = {
  invoice: "инвойса",
  packing: "пакинга",
  specification: "спецификации",
};

function emptyColumnLayout() {
  return {
    invoice: { hidden: [], extra: [] },
    packing: { hidden: [], extra: [] },
    specification: { hidden: [], extra: [] },
  };
}

const state = {
  shipmentId: null,
  historyId: null,
  historyUpdatedAt: null,
  dirty: false,
  workspace: null,
  selectedItemId: null,
  pendingFiles: [],
  lastDupes: [],
  sessionLocked: false,
  role: "invoice",
  columnLayout: emptyColumnLayout(),
  schemes: [],
  schemeId: null,
  schemesProfile: "",
  roleColumns: null,
  roleColumnsKey: "",
  pendingDelete: null,
  pendingAdd: null,
  excelView: false,
  excelPreviewCache: null,
  excelPreviewFile: 0,
  excelPreviewSheet: 0,
};
const extraFiles = new WeakSet();

const $ = (sel) => document.querySelector(sel);
const editField = (id) => document.getElementById(id);

const ACCEPT_RE = /\.(xlsx|xls|xlsm|pdf|png|jpe?g|tif{1,2}|bmp|webp)$/i;
const SKIP_PATH_PARTS = /(^|\/)(дс|ds|__macosx)(\/|$)/i;

function fileKey(file) {
  return file.webkitRelativePath || file.name;
}

function folderOf(file) {
  const rel = String(file.webkitRelativePath || "").replaceAll("\\", "/");
  const parts = rel.split("/").filter(Boolean);
  if (parts.length < 2) return "";
  return parts[0];
}

function fileLabel(file) {
  const rel = String(file.webkitRelativePath || file.name).replaceAll("\\", "/");
  const folder = folderOf(file);
  if (folder && rel.startsWith(`${folder}/`)) return rel.slice(folder.length + 1);
  return file.name;
}

function hexDigest(buffer) {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fnv1a(bytes) {
  let hash = 2166136261;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

async function fileFingerprint(file) {
  const headLen = Math.min(file.size, 256 * 1024);
  const chunks = [await file.slice(0, headLen).arrayBuffer()];
  if (file.size > 256 * 1024) {
    chunks.push(await file.slice(Math.max(0, file.size - 65536)).arrayBuffer());
  }
  const total = chunks.reduce((sum, part) => sum + part.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  chunks.forEach((part) => {
    merged.set(new Uint8Array(part), offset);
    offset += part.byteLength;
  });
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", merged);
    return `${file.size}:${hexDigest(digest)}`;
  }
  return `${file.size}:${fnv1a(merged)}`;
}

function isSkippedRelPath(rel) {
  const normalized = String(rel || "").replaceAll("\\", "/").replace(/^\//, "");
  if (SKIP_PATH_PARTS.test(normalized)) return true;
  return normalized.split("/").some((part) => /^(дс|ds|__macosx)$/i.test(part));
}

function isUsefulUpload(file) {
  if (!file || !file.size) return false;
  const rel = String(file.webkitRelativePath || file.name).replaceAll("\\", "/");
  if (isSkippedRelPath(rel)) return false;
  const base = rel.split("/").pop() || file.name;
  if (/^(thumbs\.db|\.ds_store)$/i.test(base)) return false;
  return ACCEPT_RE.test(base);
}

let syncingInput = false;

function syncFileInput() {
  const input = $("#files");
  const list = $("#file-list");
  try {
    const dt = new DataTransfer();
    state.pendingFiles.forEach((file) => {
      if (extraFiles.has(file)) return;
      try {
        dt.items.add(file);
      } catch {
        /* directory File objects cannot always be copied into another input */
      }
    });
    syncingInput = true;
    input.files = dt.files;
  } catch {
    /* keep pendingFiles even if the native input cannot be synced */
  } finally {
    syncingInput = false;
  }
  list.innerHTML = "";
  const grouped = new Map();
  state.pendingFiles.forEach((file) => {
    const folder = folderOf(file);
    if (!grouped.has(folder)) grouped.set(folder, []);
    grouped.get(folder).push(file);
  });
  [...grouped.keys()]
    .sort((left, right) => String(left).localeCompare(String(right), "ru"))
    .forEach((folder) => {
      if (folder) {
        const title = document.createElement("li");
        title.className = "file-folder";
        title.textContent = `Папка «${folder}»`;
        list.appendChild(title);
      }
      grouped.get(folder).forEach((file, index) => {
        const li = document.createElement("li");
        li.className = extraFiles.has(file) ? "file-chip extra" : "file-chip";
        const name = document.createElement("span");
        name.className = "file-chip-name";
        name.textContent = fileLabel(file);
        name.title = fileLabel(file);
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "file-chip-remove";
        remove.dataset.key = fileKey(file);
        remove.setAttribute("aria-label", `Удалить ${fileLabel(file)}`);
        remove.textContent = "×";
        remove.disabled = state.sessionLocked;
        if (extraFiles.has(file)) {
          const tag = document.createElement("span");
          tag.className = "file-chip-tag";
          tag.textContent = "справочник";
          li.append(name, tag, remove);
        } else {
          li.append(name, remove);
        }
        list.appendChild(li);
      });
    });
  (state.lastDupes || []).forEach((msg) => {
    const li = document.createElement("li");
    li.className = "file-dup";
    li.textContent = msg;
    list.appendChild(li);
  });
  const submitBtn = processButton();
  if (submitBtn && !state.sessionLocked && !processing) {
    submitBtn.disabled = false;
    submitBtn.textContent = "Обработать";
  }
  const hint = $("#kit-check");
  if (!hint) return;
  if (state.sessionLocked) {
    hint.textContent =
      "Файлы зафиксированы. Граф под кнопкой - нажми линии. Новый комплект: обнови страницу.";
    hint.className = "status";
    return;
  }
  if (!state.pendingFiles.length) {
    hint.textContent = "";
    hint.className = "status";
    return;
  }
  hint.textContent = `Выбрано ${fileCountLabel(state.pendingFiles.length)}. Можно добавить ещё или убрать файл, затем нажать Обработать.`;
  hint.className = "status kit-ok";
}

const MAX_UPLOAD_BYTES = 800 * 1024 * 1024;
const WARN_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_UPLOAD_FILES = 80;

function humanizeClientError(text) {
  const blob = String(text || "");
  const low = blob.toLowerCase();
  if (
    low.includes("10061") ||
    low.includes("connection refused") ||
    low.includes("отверг запрос на подключение") ||
    low.includes("econnrefused") ||
    low.includes("failed to establish a new connection")
  ) {
    return "Модель недоступна: OpenCode не отвечает на 127.0.0.1:4096.";
  }
  if (
    low.includes("failed to fetch") ||
    low.includes("networkerror") ||
    low === "network error" ||
    low.includes("network error") ||
    low.includes("load failed") ||
    low.includes("the network connection was lost") ||
    low.includes("ns_error_net") ||
    low.includes("aborted") ||
    low.includes("timeout") ||
    low.includes("etimedout")
  ) {
    return "Связь с сервером оборвалась во время обработки. Повтори загрузку - если код уже прочитал файлы, таблица должна прийти даже без ответа модели.";
  }
  if (low.includes("413") || low.includes("entity too large") || low.includes("request entity too large") || low.includes("payload too large")) {
    return "Файлы слишком большие для сервера. Убери лишние или сожми PDF.";
  }
  if (low.includes("502") || low.includes("bad gateway") || low.includes("503") || low.includes("service unavailable") || low.includes("504")) {
    return "Сервер занят или перезапускается. Подожди минуту и повтори.";
  }
  if (low.includes("creditserror") || low.includes("insufficient balance") || low.includes("no payment method")) {
    return "На OpenCode Zen нет оплаты или закончился баланс.";
  }
  if (low.includes("free usage exceeded")) {
    return "Бесплатный лимит модели кончился.";
  }
  if (low.includes("serveerror") || low.includes("eaddrinuse") || low.includes("address already in use")) {
    return "Порт 4096 уже занят. OpenCode, скорее всего, уже работает в фоне.";
  }
  if (low.includes("unauthorized") || low.includes("password is not set")) {
    return "OpenCode отклонил пароль. Пароль в backend/.env должен совпадать с паролем сервиса.";
  }
  if (low.includes("не удалось получить результат")) {
    return "Сервер не вернул результат обработки. Повтори загрузку.";
  }
  return blob;
}

function uploadGuardMessage(files) {
  const list = [...(files || [])];
  if (list.length > MAX_UPLOAD_FILES) {
    return `Слишком много файлов сразу (${list.length}). Оставь до ${MAX_UPLOAD_FILES}.`;
  }
  const total = list.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
  const heavy = list.filter((file) => (Number(file.size) || 0) > WARN_UPLOAD_BYTES);
  if (total > MAX_UPLOAD_BYTES) {
    return `Сумма файлов больше ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} МБ. Разбей поставку.`;
  }
  if (heavy.length) {
    return `Большие файлы: ${heavy.map((f) => f.name).join(", ")}. Обработка может занять дольше обычного.`;
  }
  return "";
}

function fileCountLabel(n) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return `${n} файл`;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return `${n} файла`;
  return `${n} файлов`;
}

function lotCountLabel(n) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return `${n} лот`;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return `${n} лота`;
  return `${n} лотов`;
}

function roleRu(role) {
  const key = String(role || "").trim().toLowerCase();
  if (!key || key === "unknown") return "";
  return ROLE_RU[key] || "";
}

function guessRoleFromName(name) {
  const text = String(name || "").toLowerCase();
  if (text.includes("инвойс") || text.includes("invoice")) return "invoice";
  if (text.includes("пакинг") || text.includes("packing") || text.includes("упаков")) return "packing";
  if (text.includes("спецификац") || text.includes("specification")) return "specification";
  if (text.includes("заполнител") || text.includes("filler")) return "";
  return "";
}

function sheetCountLabel(n) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return `${n} лист`;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return `${n} листа`;
  return `${n} листов`;
}

function uniqueUploadNames(files) {
  const names = [];
  const seen = new Set();
  for (const file of files || []) {
    const raw = String(file.filename || "").trim();
    if (!raw || raw === "сверка" || raw === "модель") continue;
    const base = raw.split(" / ")[0].trim();
    const key = base.toLowerCase();
    if (!base || seen.has(key)) continue;
    seen.add(key);
    names.push(base);
  }
  return names;
}

function sourceCountText(files, fallback) {
  const uploads = uniqueUploadNames(files);
  const nUp = uploads.length || fallback || 0;
  const nSheets = (files || []).filter((file) => String(file.filename || "").includes(" / ")).length;
  let text = fileCountLabel(nUp);
  if (nSheets > nUp) text += ` (${sheetCountLabel(nSheets)} одной книги)`;
  return text;
}

function rowCountLabel(n) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return `${n} строку таблицы`;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return `${n} строки таблицы`;
  return `${n} строк таблицы`;
}

function showToast(message, { kind = "ok", ms = 3200 } = {}) {
  const text = String(message || "").trim();
  if (!text) return;
  const host = $("#toast-stack");
  if (!host) return;
  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  const mark = kind === "error" ? "!" : kind === "info" ? "i" : "✓";
  el.innerHTML = `<span class="toast-mark" aria-hidden="true">${mark}</span><span class="toast-text"></span>`;
  el.querySelector(".toast-text").textContent = text;
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add("show"));
  window.setTimeout(() => {
    el.classList.add("hide");
    el.classList.remove("show");
    window.setTimeout(() => el.remove(), 220);
  }, ms);
}

function stableJson(value) {
  return JSON.stringify(value ?? null);
}

function headerSnapshot(fields) {
  const src = fields || {};
  const keys = [
    "buyer",
    "buyer_address",
    "seller",
    "seller_address",
    "contract_no",
    "contract_date",
    "invoice_no",
    "invoice_date",
    "delivery_terms",
    "currency",
    "payment_terms",
    "manufacturer",
    "delivery_date",
    "warehouse_address",
  ];
  const out = {};
  keys.forEach((key) => {
    out[key] = String(src[key] ?? "").trim();
  });
  return out;
}

function itemEditSnapshot(item) {
  const c = item?.commercial_data || {};
  const p = item?.packing_data || {};
  const u = item?.customs_data || {};
  return {
    article: item?.article ?? null,
    qty: c.qty ?? null,
    price: c.price ?? null,
    amount: c.amount ?? null,
    rolls: p.rolls ?? p.boxes ?? null,
    meters: p.meters ?? null,
    width: p.width ?? null,
    area: p.area ?? null,
    net_weight: p.net_weight ?? null,
    gross_weight: p.gross_weight ?? null,
    hs_code: u.hs_code ?? null,
    tnved_code: u.tnved_code ?? null,
    description_en: u.description_en || u.description || null,
    description_ru: u.description_ru || null,
  };
}

const GENERIC_TITLES = new Set(["", "export", "комплект документов", "shipment"]);

function isGenericTitle(value) {
  return GENERIC_TITLES.has((value || "").trim().toLowerCase());
}

function shipmentTitleFromHeader(header) {
  return String((header || {}).invoice_no || "").trim();
}

function currentTitleInput() {
  return document.querySelector('#create-form [name="title"]');
}

function applyShipmentTitle(value, { force = false } = {}) {
  const next = (value || "").trim();
  if (!next) return;
  if (state.workspace) state.workspace.title = next;
  const formTitle = currentTitleInput();
  const wsTitle = $("#ws-title");
  if (formTitle && (force || document.activeElement !== formTitle)) formTitle.value = next;
  if (wsTitle && (force || document.activeElement !== wsTitle)) wsTitle.value = next;
}

function markDirty(reason) {
  if (!state.workspace) return;
  state.dirty = true;
  const el = $("#history-dirty");
  if (el) {
    el.classList.remove("hidden");
    el.textContent =
      reason ||
      "Есть несохранённые правки. Сохрани в историю или сформируй Excel — иначе при закрытии страницы они пропадут.";
  }
}

function clearDirty() {
  state.dirty = false;
  const el = $("#history-dirty");
  if (el) {
    el.classList.add("hidden");
    el.textContent = "";
  }
}

function formatBytes(n) {
  const value = Number(n) || 0;
  if (value < 1024) return `${value} Б`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} КБ`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

function hideOldWorkspace() {
  state.shipmentId = null;
  state.historyId = null;
  state.historyUpdatedAt = null;
  clearDirty();
  state.workspace = null;
  state.selectedItemId = null;
  state.role = "invoice";
  state.columnLayout = emptyColumnLayout();
  state.roleColumns = null;
  state.roleColumnsKey = "";
  state.excelView = false;
  state.excelPreviewCache = null;
  state.excelPreviewFile = 0;
  state.excelPreviewSheet = 0;
  $("#workspace")?.classList.add("hidden");
  setExcelView(false, { refresh: false });
  const preview = $("#export-preview");
  if (preview) preview.innerHTML = "";
  const fileTabs = $("#export-preview-files");
  if (fileTabs) {
    fileTabs.innerHTML = "";
    fileTabs.hidden = true;
  }
  const tbody = $("#items-table tbody");
  if (tbody) tbody.innerHTML = "";
  const thead = $("#items-table thead");
  if (thead) thead.innerHTML = "";
  const tfoot = $("#items-table tfoot");
  if (tfoot) tfoot.innerHTML = "";
}

const fingerprints = new WeakMap();

async function fpOf(file) {
  if (fingerprints.has(file)) return fingerprints.get(file);
  const value = await fileFingerprint(file);
  fingerprints.set(file, value);
  return value;
}

async function addPendingFiles(fileList, { extra = false } = {}) {
  if (state.sessionLocked || processing) return;
  const raw = [...(fileList || [])];
  const incoming = raw.filter(isUsefulUpload);
  const hint = $("#kit-check");
  const beforeCount = state.pendingFiles.length;
  try {
    if (!incoming.length) {
      if (raw.length && hint) {
        const skipped = raw
          .filter((file) => file && file.name && !isUsefulUpload(file))
          .map((file) => file.name);
        const odd = skipped.filter((name) => /\.(doc|docx|rtf|odt)$/i.test(name));
        if (odd.length) {
          hint.textContent =
            `Формат не поддерживается на этапе 1: ${odd.join(", ")}. Нужны Excel (.xlsx/.xls) или PDF.`;
        } else {
          hint.textContent = "В выборе нет Excel, PDF или картинок. Нужны исходники, не папка ДС.";
        }
        hint.className = "status";
      }
      return;
    }
    const rejected = raw.filter((file) => file && file.name && !isUsefulUpload(file) && !isSkippedRelPath(file.webkitRelativePath || file.name));
    const odd = rejected.filter((file) => /\.(doc|docx|rtf|odt)$/i.test(file.name));
    const known = new Map();
    for (const file of state.pendingFiles) {
      known.set(await fpOf(file), file);
    }
    const dupes = [];
    for (const file of incoming) {
      const fp = await fpOf(file);
      const exist = known.get(fp);
      if (exist) {
        dupes.push(`Пропущен дубликат «${fileLabel(file)}» (тот же файл, что «${fileLabel(exist)}»)`);
        continue;
      }
      known.set(fp, file);
      if (extra) extraFiles.add(file);
    }
    state.lastDupes = dupes;
    state.pendingFiles = [...known.values()];
    hideOldWorkspace();
    syncFileInput();
    const added = Math.max(0, state.pendingFiles.length - beforeCount);
    if (added > 0) {
      showToast(`Вы загрузили ${fileCountLabel(added)}`, { kind: "ok" });
    }
    if (odd.length && hint) {
      hint.textContent =
        `Пропущен неподдерживаемый формат: ${odd.map((f) => f.name).join(", ")}. Этап 1: Excel и PDF.`;
      hint.className = "status";
    }
  } catch (err) {
    if (hint) {
      hint.textContent = `Не удалось взять файлы: ${err && err.message ? err.message : err}`;
      hint.className = "status";
    }
    showToast(`Не удалось взять файлы: ${humanizeClientError(err && err.message ? err.message : err)}`, {
      kind: "error",
      ms: 4500,
    });
  }
}

function readAllEntries(reader) {
  return new Promise((resolve, reject) => {
    const all = [];
    const tick = () => {
      reader.readEntries((batch) => {
        if (!batch.length) {
          resolve(all);
          return;
        }
        all.push(...batch);
        tick();
      }, reject);
    };
    tick();
  });
}

function entryToFile(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function walkEntry(entry, out) {
  if (!entry) return;
  const rel = String(entry.fullPath || entry.name).replace(/^\//, "").replaceAll("\\", "/");
  if (isSkippedRelPath(rel)) return;
  if (entry.isFile) {
    const file = await entryToFile(entry);
    try {
      Object.defineProperty(file, "webkitRelativePath", { value: rel });
    } catch {
      /* ignore */
    }
    out.push(file);
    return;
  }
  if (entry.isDirectory) {
    const children = await readAllEntries(entry.createReader());
    for (const child of children) {
      await walkEntry(child, out);
    }
  }
}

async function filesFromDrop(dataTransfer) {
  const items = [...(dataTransfer.items || [])];
  const fromEntries = [];
  let hadDirectory = false;
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    if (!entry) continue;
    if (entry.isDirectory) hadDirectory = true;
    await walkEntry(entry, fromEntries);
  }
  if (hadDirectory || fromEntries.length) return fromEntries;
  return [...(dataTransfer.files || [])];
}

let processing = false;

function processButton() {
  return $("#btn-process") || $("#create-form button[type='submit']");
}

function setSessionLocked(locked, { busy = false, buttonLabel = null } = {}) {
  state.sessionLocked = Boolean(locked);
  processing = Boolean(busy);
  if (processing) paintBusyModelStatus();
  const freeze = state.sessionLocked || processing;
  $("#upload-panel")?.classList.toggle("session-locked", freeze);
  ["#files", "#folder", "#extra-files"].forEach((sel) => {
    const el = $(sel);
    if (el) el.disabled = freeze;
  });
  const title = currentTitleInput();
  const profile = document.querySelector('#create-form [name="profile_type"]');
  if (title) title.disabled = Boolean(busy);
  if (profile) profile.disabled = freeze;
  const btn = processButton();
  if (btn) {
    btn.disabled = freeze;
    if (buttonLabel) btn.textContent = buttonLabel;
    else if (!freeze) btn.textContent = "Обработать";
  }
  syncFileInput();
}

function removePendingFile(key) {
  if (state.sessionLocked || processing) return;
  state.pendingFiles = state.pendingFiles.filter((file) => fileKey(file) !== key);
  syncFileInput();
}

$("#file-list")?.addEventListener("click", (e) => {
  const btn = e.target.closest(".file-chip-remove");
  if (!btn) return;
  e.preventDefault();
  removePendingFile(btn.dataset.key);
});

$("#files").addEventListener("change", (e) => {
  if (syncingInput) return;
  addPendingFiles(e.target.files);
});

$("#folder")?.addEventListener("change", (e) => {
  addPendingFiles(e.target.files);
  e.target.value = "";
});

$("#extra-files")?.addEventListener("change", (e) => {
  addPendingFiles(e.target.files, { extra: true });
  e.target.value = "";
});

const extraZone = $("#dropzone-extra");
["dragenter", "dragover"].forEach((evt) => {
  extraZone?.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    extraZone.classList.add("dragover");
  });
});
["dragleave"].forEach((evt) => {
  extraZone?.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    extraZone.classList.remove("dragover");
  });
});
extraZone?.addEventListener("drop", async (e) => {
  e.preventDefault();
  e.stopPropagation();
  extraZone.classList.remove("dragover");
  if (state.sessionLocked || processing) return;
  const files = await filesFromDrop(e.dataTransfer);
  addPendingFiles(files, { extra: true });
});

const dropzoneWrap = $("#dropzone-wrap");
const dropzone = $("#dropzone");
["dragenter", "dragover"].forEach((evt) => {
  dropzoneWrap?.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone?.classList.add("dragover");
    $("#dropzone-folder")?.classList.add("dragover");
  });
});
["dragleave", "drop"].forEach((evt) => {
  dropzoneWrap?.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone?.classList.remove("dragover");
    $("#dropzone-folder")?.classList.remove("dragover");
  });
});
dropzoneWrap?.addEventListener("drop", async (e) => {
  e.preventDefault();
  if (state.sessionLocked || processing) return;
  const files = await filesFromDrop(e.dataTransfer);
  addPendingFiles(files);
});

const FLOW_NODES = [
  { id: "receive", title: "Приём", x: 70, y: 158 },
  { id: "catalog", title: "Справочник", x: 70, y: 42 },
  { id: "read", title: "Чтение", x: 210, y: 158 },
  { id: "header", title: "Шапка", x: 370, y: 48 },
  { id: "lines", title: "Строки", x: 530, y: 48 },
  { id: "join", title: "Склейка", x: 690, y: 48 },
  { id: "check", title: "Сверка", x: 850, y: 158 },
  { id: "files", title: "Файлы", x: 1010, y: 48 },
  { id: "verdict2", title: "Сильнее", x: 1180, y: 48 },
  { id: "verdict", title: "Модель", x: 1180, y: 158 },
  { id: "assemble", title: "Сборка", x: 1340, y: 158 },
  { id: "done", title: "Готово", x: 1500, y: 158 },
];

const FLOW_EDGES = [
  { id: "receive-catalog", from: "receive", to: "catalog", title: "Справочник в загрузке", mark: "справочник" },
  { id: "receive-read", from: "receive", to: "read", title: "Файлы поставки", mark: "файлы" },
  { id: "catalog-read", from: "catalog", to: "read", title: "Справочник к чтению", mark: "в чтение" },
  { id: "read-header", from: "read", to: "header", title: "Шапка из документов", mark: "шапка" },
  { id: "header-lines", from: "header", to: "lines", title: "Строки тела", mark: "строки" },
  { id: "lines-join", from: "lines", to: "join", title: "Склейка лотов", mark: "склейка" },
  { id: "join-check", from: "join", to: "check", title: "К сверке итогов", mark: "к сверке" },
  { id: "read-check", from: "read", to: "check", title: "Что прочитал код", mark: "код" },
  {
    id: "check-assemble",
    from: "check",
    to: "assemble",
    title: "Без модели",
    mark: "без модели",
    path: "M850,158 C1000,214 1200,214 1340,158",
    lx: 1095,
    ly: 208,
  },
  { id: "check-files", from: "check", to: "files", title: "Файлы на диске для модели", mark: "на диск" },
  { id: "check-verdict", from: "check", to: "verdict", title: "Почему вызвали модель", mark: "в модель" },
  { id: "files-verdict", from: "files", to: "verdict", title: "Какие пути ушли", mark: "пути" },
  { id: "verdict-verdict2", from: "verdict", to: "verdict2", title: "Обычная не уверена", mark: "сильнее" },
  { id: "verdict-assemble", from: "verdict", to: "assemble", title: "Вердикт обычной", mark: "вердикт" },
  { id: "verdict2-assemble", from: "verdict2", to: "assemble", title: "Вердикт сильной", mark: "вердикт+" },
  { id: "assemble-done", from: "assemble", to: "done", title: "Что распозналось", mark: "итог" },
];

/** Этапы кольца: чтение → шапка → строки → склейка → сверка → файлы → модель → сборка. */
const FLOW_RING_STAGES = ["receive", "read", "header", "lines", "join", "check", "files", "verdict", "assemble", "done"];
const MODEL_PHASE_ORDER = ["open", "header", "packing", "lots", "error"];

function formatStepSeconds(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} с`;
  const min = Math.floor(sec / 60);
  const rest = sec % 60;
  return rest ? `${min} мин ${rest} с` : `${min} мин`;
}

function ringArcPaths(cx, cy, r, total, filled, activeIndex) {
  const gap = 0.14;
  const sweep = (Math.PI * 2 - gap * total) / total;
  let angle = -Math.PI / 2;
  const parts = [];
  for (let i = 0; i < total; i += 1) {
    const next = angle + sweep;
    const x0 = cx + r * Math.cos(angle);
    const y0 = cy + r * Math.sin(angle);
    const x1 = cx + r * Math.cos(next);
    const y1 = cy + r * Math.sin(next);
    const large = sweep > Math.PI ? 1 : 0;
    let klass = "flow-seg";
    if (i < filled) klass += " is-done";
    else if (i === activeIndex) klass += " is-active";
    parts.push(
      `<path class="${klass}" d="M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}" />`
    );
    angle = next + gap;
  }
  return parts.join("");
}

function progressSeconds(message) {
  const match = String(message || "").match(/\((\d+)\s*с\)/);
  return match ? Number(match[1]) : null;
}

function pipelineStep(filename, stage, message) {
  const text = `${filename || ""} ${message || ""}`.toLowerCase();
  if (stage === "catalog" || text.includes("справочник")) return "catalog";
  if (stage === "header" || text.startsWith("шапка")) return "header";
  if (stage === "lines" || text.startsWith("строки")) return "lines";
  if (stage === "join" || text.includes("склейк")) return "join";
  if (stage === "check" || text.includes("сверка итог")) return "check";
  if (stage === "model2" || text.includes("улучшенная модель") || text.includes("вторая модель")) return "verdict2";
  if (stage === "model" || text.includes("обычная модель") || text.includes("вердикт модели") || text.includes("вердикт")) return "verdict";
  if (text.includes("сборк")) return "assemble";
  if (stage === "files" || text.includes("файлы на диске") || text.includes("файлы для модели")) return "files";
  if (text.includes("чтени") || text.includes("прочитал")) return "read";
  if (stage === "parse") return "receive";
  return "";
}

const pipeline = {
  timer: null,
  finished: false,
  failed: false,
  current: "receive",
  route: "",
  hasCatalog: false,
  usedSecond: false,
  nodes: {},
  edgeHot: new Set(),
  trace: {},
  reset() {
    this.finished = false;
    this.failed = false;
    this.current = "receive";
    this.route = "";
    this.hasCatalog = state.pendingFiles.some((f) => extraFiles.has(f));
    this.usedSecond = false;
    this.edgeHot = new Set(["receive-read"]);
    if (this.hasCatalog) {
      this.edgeHot.add("receive-catalog");
      this.edgeHot.add("catalog-read");
    }
    this.trace = {
      files: state.pendingFiles.map((f) => ({ name: fileKey(f), size: f.size, catalog: extraFiles.has(f) })),
      reasons: [],
      checks: [],
      leftovers: [],
      unreadable: [],
      diskFiles: [],
      diskNames: [],
      diskCount: 0,
      draftLots: null,
      draftDocs: [],
      draftPreview: [],
      modelPhase: "",
      model: {},
      model2: {},
    };
    this.nodes = Object.fromEntries(
      FLOW_NODES.map((node) => [
        node.id,
        { ...node, state: "wait", started: 0, ended: 0, serverSeconds: null, detail: "", modelPhase: "" },
      ])
    );
    if (!this.hasCatalog) this.nodes.catalog.state = "skip";
    const error = $("#parse-error");
    if (error) {
      error.textContent = "";
      error.classList.add("hidden");
    }
    const graph = $("#flow-graph");
    if (graph) {
      graph.classList.remove("is-idle");
      graph.classList.add("is-live");
    }
    this.reach("receive");
    this.stop();
    this.timer = setInterval(() => this.paint(), 1000);
    this.paint();
    graph?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  },
  idle() {
    this.finished = false;
    this.failed = false;
    this.current = "";
    this.route = "";
    this.hasCatalog = false;
    this.usedSecond = false;
    this.edgeHot = new Set();
    this.trace = {};
    this.nodes = Object.fromEntries(
      FLOW_NODES.map((node) => [
        node.id,
        { ...node, state: "wait", started: 0, ended: 0, serverSeconds: null, detail: "" },
      ])
    );
    const graph = $("#flow-graph");
    if (graph) {
      graph.classList.add("is-idle");
      graph.classList.remove("is-live");
    }
    this.paint();
  },
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  },
  note(extra) {
    if (!extra) return;
    if (extra.route) this.route = extra.route;
    if (Array.isArray(extra.reasons)) this.trace.reasons = extra.reasons;
    if (Array.isArray(extra.checks)) this.trace.checks = extra.checks;
    if (Array.isArray(extra.leftovers)) this.trace.leftovers = extra.leftovers;
    if (Array.isArray(extra.unreadable)) this.trace.unreadable = extra.unreadable;
    if (Array.isArray(extra.disk_files)) this.trace.diskFiles = extra.disk_files;
    if (Array.isArray(extra.disk_names)) this.trace.diskNames = extra.disk_names;
    if (Number.isFinite(extra.disk_count)) this.trace.diskCount = extra.disk_count;
    else if (Array.isArray(extra.disk_names)) this.trace.diskCount = extra.disk_names.length;
    if (Number.isFinite(extra.draft_lots)) this.trace.draftLots = extra.draft_lots;
    if (Array.isArray(extra.draft_docs)) this.trace.draftDocs = extra.draft_docs;
    if (Array.isArray(extra.draft_preview)) this.trace.draftPreview = extra.draft_preview;
    if (extra.model_phase) this.trace.modelPhase = extra.model_phase;
  },
  markPath(id) {
    const map = {
      receive: ["receive-read"],
      catalog: ["receive-catalog", "catalog-read"],
      read: ["receive-read", "read-header", "read-check"],
      header: ["read-header", "header-lines"],
      lines: ["header-lines", "lines-join"],
      join: ["lines-join", "join-check"],
      check: ["join-check", "read-check", "check-files"],
      files: ["check-files", "files-verdict"],
      verdict: ["files-verdict", "verdict-assemble"],
      verdict2: ["verdict-verdict2", "verdict2-assemble"],
      assemble: ["assemble-done"],
      done: ["assemble-done"],
    };
    (map[id] || []).forEach((edge) => this.edgeHot.add(edge));
    if (this.hasCatalog && ["receive", "catalog", "read"].includes(id)) {
      this.edgeHot.add("receive-catalog");
      this.edgeHot.add("catalog-read");
    }
  },
  reach(id, extra) {
    if (!this.nodes[id]) return;
    this.note(extra);
    const seconds = extra && Number.isFinite(extra.seconds) ? extra.seconds : null;
    let detail = extra?.detail || "";
    if (id === "files") {
      const count =
        Number.isFinite(extra?.disk_count) ? extra.disk_count
        : Array.isArray(extra?.disk_names) ? extra.disk_names.length
        : this.trace.diskCount || (this.trace.diskNames || []).length || 0;
      detail = count ? `${count} файлов` : detail || "файлы";
    }
    if ((id === "verdict" || id === "verdict2") && extra?.model_phase) {
      detail = extra.detail || extra.model_phase;
    }
    const now = Date.now();
    const order = FLOW_NODES.map((n) => n.id);
    const cur = order.indexOf(this.current);
    if (id === this.current && this.nodes[id].state === "run") {
      if (seconds != null) this.nodes[id].serverSeconds = seconds;
      if (detail) this.nodes[id].detail = detail;
      if (extra?.model_phase) this.nodes[id].modelPhase = extra.model_phase;
      this.paint();
      return;
    }
    if (cur >= 0 && this.nodes[this.current]?.state === "run") {
      this.nodes[this.current].state = "past";
      this.nodes[this.current].ended = now;
    }
    if (id === "verdict2") this.usedSecond = true;
    this.current = id;
    this.nodes[id].state = "run";
    this.nodes[id].started = this.nodes[id].started || now;
    if (seconds != null) this.nodes[id].serverSeconds = seconds;
    if (detail) this.nodes[id].detail = detail;
    if (extra?.model_phase) this.nodes[id].modelPhase = extra.model_phase;
    this.markPath(id);
    this.paint();
  },
  complete(run) {
    const now = Date.now();
    this.route = run?.route || this.route;
    this.usedSecond = Boolean(run?.used_second);
    Object.values(this.nodes).forEach((node) => {
      if (node.state === "run") {
        node.state = "past";
        node.ended = now;
      }
    });
    const skippedModel = !run?.first && this.route === "known";
    if (skippedModel) {
      ["files", "verdict", "verdict2"].forEach((id) => {
        this.nodes[id].state = "skip";
      });
      this.edgeHot.add("check-assemble");
    } else {
      this.edgeHot.add("check-files");
      this.edgeHot.add("files-verdict");
      this.edgeHot.add(this.usedSecond ? "verdict2-assemble" : "verdict-assemble");
      if (this.usedSecond) this.edgeHot.add("verdict-verdict2");
      else this.nodes.verdict2.state = "skip";
    }
    if (!this.hasCatalog) this.nodes.catalog.state = "skip";
    this.nodes.assemble.state = "past";
    this.nodes.done.state = "past";
    this.edgeHot.add("assemble-done");
    this.finished = true;
    this.current = "done";
    this.stop();
    $("#flow-graph")?.classList.add("is-live");
    this.paint();
  },
  fail(message) {
    const node = this.nodes[this.current];
    if (node && node.state === "run") {
      node.state = "fail";
      node.ended = Date.now();
    }
    this.failed = true;
    this.stop();
    const error = $("#parse-error");
    if (error) {
      error.textContent = message;
      error.classList.remove("hidden");
    }
    this.paint();
  },
  shortCount(node) {
    const id = node?.id || "";
    const tr = this.trace || {};
    const draftN = (tr.draftDocs || []).length;
    const uploadN = (tr.files || []).filter((f) => !f.catalog).length;
    const diskN = tr.diskCount || (tr.diskNames || []).length || 0;
    const fileN = draftN || uploadN || diskN || 0;
    const lots = Number.isFinite(tr.draftLots)
      ? tr.draftLots
      : Array.isArray(state.workspace?.items)
        ? state.workspace.items.length
        : 0;
    if (["receive", "catalog", "read", "header", "files"].includes(id) && fileN) {
      return fileCountLabel(fileN);
    }
    if (["lines", "join", "check", "verdict", "verdict2", "assemble", "done"].includes(id) && lots) {
      return lotCountLabel(lots);
    }
    return "";
  },
  timeLabel(node) {
    // Только секунды + короткий счётчик. Длинный detail (фирмы, имена файлов) на граф не кладём.
    const count = this.shortCount(node);
    const suffix = count ? ` · ${count}` : "";
    if (node.state === "run" && node.started) return `идёт ${formatStepSeconds(Date.now() - node.started)}${suffix}`;
    if ((node.state === "past" || node.state === "fail") && (node.started || node.serverSeconds != null)) {
      const client = node.started ? (node.ended || Date.now()) - node.started : 0;
      const server = node.serverSeconds != null ? node.serverSeconds * 1000 : 0;
      return `${formatStepSeconds(Math.max(client, server))}${suffix}`;
    }
    if (node.state === "skip") return "не было";
    return "";
  },
  edgeLabelAt(edge, a, b) {
    if (Number.isFinite(edge.lx) && Number.isFinite(edge.ly)) return { x: edge.lx, y: edge.ly };
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    if (Math.abs(a.x - b.x) < 8) return { x: mx + 36, y: my };
    if (Math.abs(a.y - b.y) < 8) return { x: mx, y: my - 12 };
    return { x: mx + 10, y: my - 8 };
  },
  ringProgress() {
    const order = FLOW_RING_STAGES;
    let filled = 0;
    let active = -1;
    for (let i = 0; i < order.length; i += 1) {
      const state = this.nodes[order[i]]?.state;
      if (state === "past" || state === "skip") filled = i + 1;
      else if (state === "run" || state === "fail") {
        active = i;
        break;
      }
    }
    if (this.finished) {
      filled = order.length;
      active = -1;
    }
    // На модели кольцо дополнительно дробит текущий сегмент по фазе.
    let modelFrac = 0;
    if (active >= 0 && (order[active] === "verdict" || order[active] === "verdict2")) {
      const phase = this.nodes[order[active]]?.modelPhase || this.trace.modelPhase || "";
      const idx = MODEL_PHASE_ORDER.indexOf(phase);
      modelFrac = idx >= 0 ? (idx + 1) / MODEL_PHASE_ORDER.length : 0.25;
    }
    return { filled, active, total: order.length, modelFrac };
  },
  paint() {
    const svg = $("#flow-svg");
    if (!svg) return;
    const byId = Object.fromEntries(FLOW_NODES.map((n) => [n.id, n]));
    const edgeLines = FLOW_EDGES.map((edge) => {
      const a = byId[edge.from];
      const b = byId[edge.to];
      const d = edge.path || `M${a.x},${a.y} L${b.x},${b.y}`;
      const mid = this.edgeLabelAt(edge, a, b);
      let klass = "flow-edge";
      let labelKlass = "flow-edge-label";
      if (this.edgeHot.has(edge.id)) {
        klass += " is-hot";
        labelKlass += " is-hot";
      } else if (this.nodes[edge.from]?.state === "skip" || this.nodes[edge.to]?.state === "skip") {
        klass += " is-skip";
        labelKlass += " is-skip";
      } else {
        klass += " is-future";
      }
      const mark = edge.mark ? `<text class="${labelKlass}" x="${mid.x}" y="${mid.y}">${escapeHtml(edge.mark)}</text>` : "";
      return `<path class="flow-edge-hit" data-edge="${edge.id}" d="${d}" /><path class="${klass}" data-edge="${edge.id}" d="${d}" />${mark}`;
    }).join("");
    const ring = this.ringProgress();
    const nodeMarks = FLOW_NODES.map((spec) => {
      const node = this.nodes[spec.id] || spec;
      const time = this.timeLabel(node);
      const isActive = node.state === "run";
      const ringSvg = isActive
        ? ringArcPaths(spec.x, spec.y, 24, ring.total, ring.filled, ring.active)
        : "";
      return `<g class="flow-node is-${node.state || "wait"}" data-node="${spec.id}">
        ${ringSvg}
        <circle cx="${spec.x}" cy="${spec.y}" r="18"></circle>
        <circle class="flow-node-hit" cx="${spec.x}" cy="${spec.y}" r="28" fill="transparent" stroke="none"></circle>
        <text x="${spec.x}" y="${spec.y - 28}">${escapeHtml(spec.title)}</text>
        <text class="flow-sub" x="${spec.x}" y="${spec.y + 36}">${escapeHtml(time)}</text>
      </g>`;
    }).join("");
    svg.innerHTML = edgeLines + nodeMarks;
  },
};

const NODE_STATE_RU = {
  wait: "ещё не было",
  run: "сейчас",
  past: "уже прошло",
  skip: "не вызывали",
  fail: "ошибка",
};

function stepBadge(state) {
  const key = state || "wait";
  return `<span class="step-badge is-${escapeHtml(key)}">${escapeHtml(NODE_STATE_RU[key] || key)}</span>`;
}

function openStepDialog({ title, meta, html }) {
  const dialog = $("#edge-dialog");
  const titleEl = $("#edge-dialog-title");
  const metaEl = $("#edge-dialog-meta");
  const body = $("#edge-dialog-body");
  if (!dialog || !body) return;
  if (titleEl) titleEl.textContent = title || "Шаг обработки";
  if (metaEl) metaEl.textContent = meta || "";
  body.innerHTML = html || "";
  openDialog(dialog);
}

function openEdgeDialog(edgeId) {
  const edge = FLOW_EDGES.find((item) => item.id === edgeId);
  if (!edge) return;
  const from = pipeline.nodes[edge.from];
  const to = pipeline.nodes[edge.to];
  openStepDialog({
    title: edge.title,
    meta: `${from?.title || edge.from} → ${to?.title || edge.to}`,
    html: `${stepBadge(pipeline.edgeHot.has(edgeId) ? "past" : to?.state || from?.state)}${edgeDialogHtml(edgeId)}`,
  });
}

function openNodeDialog(nodeId) {
  const node = pipeline.nodes[nodeId];
  const spec = FLOW_NODES.find((item) => item.id === nodeId);
  if (!node && !spec) return;
  const title = spec?.title || nodeId;
  const time = node ? pipeline.timeLabel(node) : "";
  openStepDialog({
    title,
    meta: time ? `${NODE_STATE_RU[node.state] || node.state} · ${time}` : NODE_STATE_RU[node?.state] || "",
    html: `${stepBadge(node?.state)}${nodeDialogHtml(nodeId)}`,
  });
}

function draftPreviewTableHtml(rows, title) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return "";
  const body = list
    .map((row, index) => {
      const cells = [
        index + 1,
        row.article || "",
        row.description || "",
        row.pieces ?? "",
        row.packages ?? "",
        row.net ?? "",
        row.gross ?? "",
        row.amount ?? "",
        row.hs || "",
      ]
        .map((cell) => `<td>${escapeHtml(cell == null || cell === "" ? "" : String(cell))}</td>`)
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  return `<div class="check-card"><h4>${escapeHtml(title || "Строки")}</h4>
    <div class="table-scroll"><table class="mini-table">
      <thead><tr><th>№</th><th>Артикул</th><th>Описание</th><th>Шт</th><th>Места</th><th>Нетто</th><th>Брутто</th><th>Сумма</th><th>ТН ВЭД</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div></div>`;
}

function readFileEntries() {
  const ws = state.workspace;
  const tr = pipeline.trace || {};
  const sources = reviewSources(ws).files || [];
  const byName = new Map(sources.map((f) => [String(f.filename || ""), f]));
  const seen = new Set();
  const entries = [];
  const pushEntry = (name, role, statusText) => {
    const key = String(name || "").trim();
    if (!key || key === "сверка" || key === "модель" || seen.has(key.toLowerCase())) return;
    seen.add(key.toLowerCase());
    const roleKey = role || guessRoleFromName(key);
    const label = roleRu(roleKey);
    entries.push({
      name: key,
      role: roleKey,
      roleLabel: label,
      statusText: statusText || "",
      file: byName.get(key) || null,
    });
  };
  (tr.draftDocs || []).forEach((d) => {
    const roles = (d.roles || []).map((r) => roleRu(r)).filter(Boolean);
    const one = roleRu(d.role) || roles[0] || "";
    pushEntry(d.name, d.role || guessRoleFromName(d.name), one);
  });
  (ws?.files || []).forEach((f) => {
    if (!f?.filename || f.filename === "сверка" || f.filename === "модель") return;
    const role =
      f.doc_type === "INVOICE"
        ? "invoice"
        : f.doc_type === "PACKING_LIST"
          ? "packing"
          : f.doc_type === "SPECIFICATION"
            ? "specification"
            : guessRoleFromName(f.filename);
    pushEntry(f.filename, role, "");
  });
  sources.forEach((f) => pushEntry(f.filename, guessRoleFromName(f.filename), f.meaning || ""));
  return entries;
}

function draftReadHtml(selectedName) {
  const entries = readFileEntries();
  const tr = pipeline.trace || {};
  const lots = Number.isFinite(tr.draftLots) ? tr.draftLots : null;
  const readDone = ["past", "run", "fail"].includes(pipeline.nodes.read?.state) || pipeline.finished;
  const activeName = selectedName && entries.some((e) => e.name === selectedName) ? selectedName : entries[0]?.name || "";
  const active = entries.find((e) => e.name === activeName) || null;
  let head = "";
  if (lots != null) head = `<p class="check-why">Код прочитал ${lotCountLabel(lots)}. Выбери файл слева, чтобы посмотреть его таблицу.</p>`;
  else if (readDone) head = `<p class="check-why">Чтение закончено. Выбери файл, чтобы посмотреть, что собрал код.</p>`;
  else head = `<p class="check-why">Идёт чтение файлов.</p>`;
  const chips = entries
    .map((entry) => {
      const roleBit = entry.roleLabel ? ` · ${entry.roleLabel}` : "";
      const activeCls = entry.name === activeName ? " active" : "";
      return `<button type="button" class="review-tab${activeCls}" data-draft-file="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}${escapeHtml(roleBit)}</button>`;
    })
    .join("");
  let body = "";
  if (active?.file) {
    body = `<div class="check-card">${renderFilePane(active.file)}</div>`;
  } else if (active) {
    body = `<div class="check-card"><h4>${escapeHtml(active.name)}</h4>
      <p class="check-why">${active.roleLabel ? `Роль: ${escapeHtml(active.roleLabel)}. ` : ""}Таблица по этому листу ещё не собралась или лист без товарных строк.</p></div>`;
  } else if (tr.draftPreview?.length) {
    body = draftPreviewTableHtml(tr.draftPreview, "Что прочитал код");
  } else if (readDone) {
    body = `<p class="hint">По файлам пока нет таблиц. Смотри итоговую таблицу ниже на странице.</p>`;
  }
  return `<div class="check-card"><h4>Чтение файлов</h4>${head}
    ${chips ? `<div class="review-tabs step-file-tabs">${chips}</div>` : ""}
  </div>${body}`;
}

function headerSummaryHtml() {
  const hf = state.workspace?.header_fields || {};
  const fields = [
    ["invoice_no", "№ инвойса"],
    ["invoice_date", "Дата инвойса"],
    ["seller", "Продавец"],
    ["buyer", "Покупатель"],
    ["contract_no", "№ контракта"],
    ["contract_date", "Дата контракта"],
    ["delivery_terms", "Условия поставки"],
    ["currency", "Валюта"],
    ["payment_terms", "Условия оплаты"],
    ["manufacturer", "Производитель"],
  ];
  const rows = fields
    .map(([key, label]) => {
      const value = String(hf[key] || "").trim();
      if (!value) return "";
      return `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`;
    })
    .filter(Boolean)
    .join("");
  if (!rows) {
    return `<div class="check-card"><h4>Шапка</h4>
      <p class="check-why">Код ищет продавца, покупателя, номер и даты. Пока поля пустые или шаг ещё идёт.</p></div>`;
  }
  return `<div class="check-card"><h4>Шапка</h4>
    <p class="check-why">Что код взял из документов для шапки выгрузки.</p>
    <div class="table-scroll"><table class="mini-table header-summary-table"><tbody>${rows}</tbody></table></div></div>`;
}

function roleSourceGroups() {
  const files = reviewSources(state.workspace).files || [];
  const groups = { invoice: [], packing: [], specification: [], other: [] };
  files.forEach((file) => {
    const meaning = String(file.meaning || "").toLowerCase();
    const role = guessRoleFromName(file.filename) || guessRoleFromName(meaning);
    if (role === "invoice" || meaning.includes("инвойс")) groups.invoice.push(file);
    else if (role === "packing" || meaning.includes("пакинг") || meaning.includes("упаков")) groups.packing.push(file);
    else if (role === "specification" || meaning.includes("спецификац")) groups.specification.push(file);
    else groups.other.push(file);
  });
  return groups;
}

function linesStageHtml(selectedRole) {
  const groups = roleSourceGroups();
  const tabs = [
    ["invoice", "Инвойс", groups.invoice],
    ["packing", "Пакинг", groups.packing],
    ["specification", "Спецификация", groups.specification],
  ].filter(([, , list]) => list.length);
  const tr = pipeline.trace || {};
  if (!tabs.length) {
    return `<div class="check-card"><h4>Строки</h4>
      <p class="check-why">Код собирает строки товаров до строки TOTAL по каждому листу.</p></div>
      ${draftPreviewTableHtml(tr.draftPreview || [], "Строки черновика")}`;
  }
  const activeRole = tabs.some(([key]) => key === selectedRole) ? selectedRole : tabs[0][0];
  const chips = tabs
    .map(
      ([key, label, list]) =>
        `<button type="button" class="review-tab${key === activeRole ? " active" : ""}" data-lines-role="${key}">${escapeHtml(label)} · ${list.length}</button>`
    )
    .join("");
  const activeFiles = (tabs.find(([key]) => key === activeRole) || [])[2] || [];
  const panes = activeFiles.map((file) => `<div class="check-card">${renderFilePane(file)}</div>`).join("");
  return `<div class="check-card"><h4>Строки</h4>
    <p class="check-why">Таблицы по ролям документов. Переключи вкладку, чтобы увидеть инвойс, пакинг или спецификацию.</p>
    <div class="review-tabs step-file-tabs">${chips}</div>
  </div>${panes}`;
}

function joinStageHtml() {
  const tr = pipeline.trace || {};
  const lots = Number.isFinite(tr.draftLots) ? tr.draftLots : state.workspace?.items?.length;
  const roles = readFileEntries()
    .map((e) => e.roleLabel)
    .filter(Boolean);
  const uniqRoles = [...new Set(roles)];
  const roleText = uniqRoles.length ? uniqRoles.join(", ") : "инвойс, пакинг и спецификацию";
  return `<div class="check-card"><h4>Склейка</h4>
    <p class="check-why">Код соединяет ${escapeHtml(roleText)} в общие позиции поставки.</p>
    <p class="check-why">${lots != null ? `Получилось ${lotCountLabel(lots)}.` : "Число лотов ещё считается."} Одинаковый товар с разных листов становится одной строкой; разные количества остаются разными лотами.</p>
  </div>`;
}

function checkStageHtml() {
  const tr = pipeline.trace || {};
  const rec = recognitionOf(state.workspace);
  return (
    renderSheetChecks({
      ...rec,
      reasons: rec.reasons?.length ? rec.reasons : tr.reasons,
      checks: rec.checks?.length ? rec.checks : tr.checks,
      leftovers: rec.leftovers?.length ? rec.leftovers : tr.leftovers,
      unreadable: rec.unreadable?.length ? rec.unreadable : tr.unreadable,
      route: rec.route || pipeline.route,
    }) ||
    `<div class="check-card"><h4>Сверка</h4>
      <p class="check-why">Сверяем суммы строк с итогом на листе. Если всё сошлось - замечаний нет.</p></div>`
  );
}

function sourceDownloadHref(name) {
  const hid = state.historyId || state.workspace?.history_id || state.workspace?.id;
  if (!hid || !name) return "";
  const base = String(name).split(" / ")[0].trim();
  if (!base) return "";
  return `/api/v1/history/${encodeURIComponent(hid)}/files/sources/${encodeURIComponent(base)}`;
}

function filesStageHtml() {
  const uploads = uniqueUploadNames(state.workspace?.files || []);
  const tr = pipeline.trace || {};
  const names = uploads.length ? uploads : tr.diskNames || (tr.files || []).filter((f) => !f.catalog).map((f) => f.name);
  if (!names.length) {
    return `<div class="check-card"><h4>Файлы</h4><p class="check-why">Список загруженных файлов появится после обработки.</p></div>`;
  }
  const rows = names
    .map((name) => {
      const href = sourceDownloadHref(name);
      const link = href
        ? `<a class="btn tiny" href="${escapeHtml(href)}" download>Скачать</a>`
        : `<span class="hint">скачивание после сохранения в историю</span>`;
      return `<li class="file-download-row"><strong>${escapeHtml(name)}</strong> ${link}</li>`;
    })
    .join("");
  return `<div class="check-card"><h4>Файлы</h4>
    <p class="check-why">Загруженные исходники этой поставки.</p>
    <ul class="file-download-list">${rows}</ul></div>`;
}

function modelSummaryHtml(strong) {
  const review = state.workspace?.model_review || {};
  const usedSecond = Boolean(pipeline.usedSecond || state.workspace?.verdict_run?.used_second);
  const title = strong ? "Сильная модель" : "Модель";
  const status =
    review.status === "error"
      ? "ошибка"
      : review.status === "ok" || review.status === "ready"
        ? "готово"
        : review.status
          ? String(review.status)
          : pipeline.nodes.verdict?.state === "skip"
            ? "не вызывали"
            : "ещё идёт";
  const changes = Array.isArray(review.items)
    ? review.items.filter((item) => item && (item.verdict === "question" || item.verdict === "extra" || item.notes)).length
    : 0;
  return `<div class="check-card"><h4>${title}</h4>
    <p class="check-why">Модель смотрит исходные файлы и может поправить числа или строки после кода.</p>
    <p class="check-why">Статус: <strong>${escapeHtml(status)}</strong>${usedSecond ? " · вызывали более сильную модель" : ""}.</p>
    <p class="check-why">${escapeHtml(review.meaning || "Краткий вердикт появится после ответа модели.")}</p>
    ${changes ? `<p class="check-why">Замечаний по строкам: ${changes}. Подробности - в предупреждениях под графом и в таблице ниже.</p>` : ""}
    ${review.error ? `<p class="parse-error">${escapeHtml(humanizeClientError(review.error))}</p>` : ""}
  </div>`;
}

function assembleStageHtml() {
  return `<div class="check-card"><h4>Сборка</h4>
    <p class="check-why">Результат уже на странице ниже: реквизиты, таблица позиций и кнопки файлов. Здесь ничего дополнительно не дублируем.</p></div>`;
}

function doneSummaryHtml() {
  const ws = state.workspace;
  if (!ws) {
    return `<div class="check-card"><h4>Готово</h4><p class="check-why">Обработка ещё идёт.</p></div>`;
  }
  const n = (ws.items || []).length;
  const warns = ws.warning_count || 0;
  const sheets = (ws.files || []).filter((f) => {
    const name = String(f.filename || "");
    return name && name !== "сверка" && name !== "модель";
  }).length;
  const roles = [];
  if ((ws.items || []).length) {
    roles.push("инвойс", "пакинг", "спецификация");
  }
  return `<div class="check-card"><h4>Готово</h4>
    <p class="check-why">Всё получилось: ${lotCountLabel(n)}${sheets ? `, ${fileCountLabel(sheets)}` : ""}${roles.length ? ` на листах ${roles.join(", ")}` : ""}${warns ? `, замечаний ${warns}` : ""}.</p>
    <p class="check-why">Проверь таблицу и реквизиты ниже. Если нужно - поправь строку или сохрани в историю.</p></div>`;
}

function receiveStageHtml(catalogOnly) {
  const tr = pipeline.trace || {};
  const rows = (tr.files || [])
    .filter((f) => (catalogOnly ? f.catalog : !f.catalog))
    .map((f) => `<li><strong>${escapeHtml(f.name)}</strong> · ${Math.round((f.size || 0) / 1024)} КБ</li>`)
    .join("");
  return `<div class="check-card"><h4>${catalogOnly ? "Справочник" : "Приём файлов"}</h4>
    <ul>${rows || "<li>пусто</li>"}</ul></div>`;
}

function edgeDialogHtml(edgeId) {
  const edgeToNode = {
    "receive-read": "receive",
    "receive-catalog": "catalog",
    "catalog-read": "catalog",
    "read-check": "read",
    "read-header": "header",
    "header-lines": "lines",
    "lines-join": "join",
    "join-check": "join",
    "check-assemble": "check",
    "check-verdict": "check",
    "check-files": "files",
    "files-verdict": "files",
    "verdict-verdict2": "verdict2",
    "verdict-assemble": "verdict",
    "verdict2-assemble": "verdict2",
    "assemble-done": "done",
  };
  const nodeId = edgeToNode[edgeId];
  if (nodeId) return nodeDialogHtml(nodeId);
  return `<div class="check-card"><p class="check-why">Нет данных по этому шагу.</p></div>`;
}

function nodeDialogHtml(nodeId) {
  if (nodeId === "receive") return receiveStageHtml(false);
  if (nodeId === "catalog") {
    return `${receiveStageHtml(true)}
      <div class="check-card"><h4>Зачем справочник</h4>
      <p class="check-why">Дописывает код и описание только в пустые клетки по артикулу.</p></div>`;
  }
  if (nodeId === "read") return draftReadHtml();
  if (nodeId === "header") return headerSummaryHtml();
  if (nodeId === "lines") return linesStageHtml();
  if (nodeId === "join") return joinStageHtml();
  if (nodeId === "check") return checkStageHtml();
  if (nodeId === "files") return filesStageHtml();
  if (nodeId === "verdict") return modelSummaryHtml(false);
  if (nodeId === "verdict2") return modelSummaryHtml(true);
  if (nodeId === "assemble") return assembleStageHtml();
  if (nodeId === "done") return doneSummaryHtml();
  return `<div class="check-card"><p class="check-why">По этому шагу пока нечего показать.</p></div>`;
}

const photoZoom = { scale: 1, x: 0, y: 0, drag: false, lastX: 0, lastY: 0 };

function applyPhotoZoom() {
  const img = $("#photo-lightbox-img");
  if (!img) return;
  img.style.transform = `translate(${photoZoom.x}px, ${photoZoom.y}px) scale(${photoZoom.scale})`;
}

function openPhotoLightbox(url, title) {
  const dialog = $("#photo-lightbox");
  const img = $("#photo-lightbox-img");
  const heading = $("#photo-lightbox-title");
  if (!dialog || !img || !url) return;
  photoZoom.scale = 1;
  photoZoom.x = 0;
  photoZoom.y = 0;
  img.src = url;
  if (heading) heading.textContent = title || "Фото";
  applyPhotoZoom();
  openDialog(dialog);
}

$("#flow-svg")?.addEventListener("click", (e) => {
  const edge = e.target.closest("[data-edge]");
  if (edge?.dataset.edge) {
    openEdgeDialog(edge.dataset.edge);
    return;
  }
  const node = e.target.closest("[data-node]");
  if (node?.dataset.node) openNodeDialog(node.dataset.node);
});
$("#edge-dialog-close")?.addEventListener("click", () => $("#edge-dialog")?.close());
$("#edge-dialog-body")?.addEventListener("click", (e) => {
  const draftFile = e.target.closest("[data-draft-file]");
  if (draftFile) {
    e.preventDefault();
    const body = $("#edge-dialog-body");
    if (body) body.innerHTML = `${stepBadge(pipeline.nodes.read?.state)}${draftReadHtml(draftFile.dataset.draftFile)}`;
    return;
  }
  const linesRole = e.target.closest("[data-lines-role]");
  if (linesRole) {
    e.preventDefault();
    const body = $("#edge-dialog-body");
    if (body) body.innerHTML = `${stepBadge(pipeline.nodes.lines?.state)}${linesStageHtml(linesRole.dataset.linesRole)}`;
    return;
  }
  const thumb = e.target.closest("[data-photo-url]");
  if (!thumb) return;
  openPhotoLightbox(thumb.dataset.photoUrl, thumb.dataset.photoTitle);
});
$("#photo-lightbox-close")?.addEventListener("click", () => $("#photo-lightbox")?.close());
$("#photo-zoom-stage")?.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const next = photoZoom.scale * (e.deltaY < 0 ? 1.12 : 0.9);
    photoZoom.scale = Math.min(6, Math.max(0.4, next));
    applyPhotoZoom();
  },
  { passive: false }
);
$("#photo-zoom-stage")?.addEventListener("pointerdown", (e) => {
  photoZoom.drag = true;
  photoZoom.lastX = e.clientX;
  photoZoom.lastY = e.clientY;
  e.currentTarget.classList.add("is-dragging");
  e.currentTarget.setPointerCapture?.(e.pointerId);
});
$("#photo-zoom-stage")?.addEventListener("pointermove", (e) => {
  if (!photoZoom.drag) return;
  photoZoom.x += e.clientX - photoZoom.lastX;
  photoZoom.y += e.clientY - photoZoom.lastY;
  photoZoom.lastX = e.clientX;
  photoZoom.lastY = e.clientY;
  applyPhotoZoom();
});
["pointerup", "pointercancel", "pointerleave"].forEach((evt) => {
  $("#photo-zoom-stage")?.addEventListener(evt, (e) => {
    photoZoom.drag = false;
    e.currentTarget.classList.remove("is-dragging");
  });
});

async function processShipment() {
  if (processing) return;
  if (state.sessionLocked) {
    const msg = "Эта поставка уже обработана. Обнови страницу, чтобы загрузить новый комплект.";
    $("#upload-status").textContent = msg;
    showToast(msg, { kind: "info", ms: 5000 });
    $("#flow-graph")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return;
  }
  if (!state.pendingFiles.length) {
    $("#upload-status").textContent = "Выберите файлы или папки.";
    showToast("Выберите файлы или папки", { kind: "info" });
    return;
  }
  const guard = uploadGuardMessage(state.pendingFiles);
  if (guard && /Слишком много|больше/.test(guard)) {
    $("#upload-status").textContent = guard;
    showToast(guard, { kind: "error", ms: 6000 });
    return;
  }
  if (guard) showToast(guard, { kind: "info", ms: 5000 });
  pipeline.reset();
  setSessionLocked(true, { busy: true, buttonLabel: "Обработка…" });
  showToast("Началась обработка", { kind: "info", ms: 2500 });
  const form = $("#create-form");
  const fd = new FormData();
  fd.append("title", form.title.value.trim());
  fd.append("profile_type", form.profile_type.value);
  fd.append("stream", "1");
  state.pendingFiles.forEach((f) => {
    const name = fileKey(f);
    if (extraFiles.has(f)) fd.append("extra_files", f, name);
    else fd.append("files", f, name);
  });
  $("#upload-status").textContent = "Идёт обработка - смотри граф под кнопкой.";
  try {
    const created = await parseUploadStream(fd, {
      onProgress(_current, _total, filename, extra) {
        const id = pipelineStep(filename, extra?.stage, extra?.message);
        if (!id) return;
        pipeline.reach(id, {
          seconds: progressSeconds(extra?.message),
          detail: extra?.detail || "",
          route: extra?.route,
          reasons: extra?.reasons,
          checks: extra?.checks,
          leftovers: extra?.leftovers,
          unreadable: extra?.unreadable,
          disk_files: extra?.disk_files,
          disk_names: extra?.disk_names,
          disk_count: extra?.disk_count,
          draft_lots: extra?.draft_lots,
          draft_docs: extra?.draft_docs,
          draft_preview: extra?.draft_preview,
          model_phase: extra?.model_phase,
          message: extra?.message,
        });
      },
      onFile() {
        pipeline.reach("assemble");
      },
    });
    pipeline.reach("assemble");
    await new Promise((resolve) => window.setTimeout(resolve, 400));
    pipeline.complete(created.verdict_run || {});
    if (Array.isArray(created.disk_files)) pipeline.trace.diskFiles = created.disk_files;
    if (Array.isArray(created.disk_names)) pipeline.trace.diskNames = created.disk_names;
    state.shipmentId = created.id;
    state.historyId = created.history_id || created.id || null;
    state.historyUpdatedAt = created.history_updated_at || null;
    state.workspace = created;
    if (state.historyId) state.workspace.history_id = state.historyId;
    applyShipmentTitle(created.title, { force: true });
    clearDirty();
    refreshOpenCodeStatus();
    const skipped = created.skipped_count || 0;
    const modelErr = created.model_review && created.model_review.status === "error"
      ? humanizeClientError(created.model_review.error || created.model_review.meaning || "")
      : "";
    $("#upload-status").textContent =
      `Готово: ${created.item_count} позиций из ${sourceCountText(created.files, state.pendingFiles.length)}` +
      (skipped ? `, пропущено: ${skipped}` : "") +
      `, замечаний: ${created.warning_count}.` +
      (modelErr ? ` Модель: ${modelErr}` : "") +
      ` Нажми линию у «Готово», чтобы открыть распознанное. Чтобы обработать другой комплект, обновите страницу.`;
    setSessionLocked(true, { busy: false, buttonLabel: "Обработано" });
    try {
      renderWorkspace();
    } catch (renderErr) {
      console.error("renderWorkspace", renderErr);
      showToast(
        `Таблица получена, но экран не отрисовался: ${humanizeClientError(renderErr && renderErr.message)}`,
        { kind: "error", ms: 7000 }
      );
    }
    if (modelErr) {
      showToast(`Черновик кода на экране. ${modelErr}`, { kind: "info", ms: 6000 });
    } else {
      showToast("Обработка прошла успешно", { kind: "ok", ms: 4000 });
    }
  } catch (err) {
    console.error("processShipment", err);
    pipeline.fail(`Ошибка: ${humanizeClientError(err.message)}`);
    setSessionLocked(false, { busy: false, buttonLabel: "Обработать" });
  }
}

async function parseUploadStream(fd, hooks) {
  let res;
  try {
    res = await fetch("/api/v1/shipments/", { method: "POST", body: fd });
  } catch (err) {
    throw new Error(humanizeClientError(err && err.message ? err.message : err));
  }
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("ndjson")) {
    if (!res.ok) {
      const text = await res.text();
      let detail = text || res.statusText;
      try {
        const parsed = JSON.parse(text);
        if (parsed?.detail) detail = typeof parsed.detail === "string" ? parsed.detail : JSON.stringify(parsed.detail);
      } catch {
        /* keep */
      }
      throw new Error(humanizeClientError(detail));
    }
    return res.json();
  }
  if (!res.body) throw new Error("Нет ответа сервера");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let donePayload = null;
  try {
    while (true) {
      const { done, value } = await reader.read();
      buf += decoder.decode(value || new Uint8Array(), { stream: !done });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          throw new Error("Ответ сервера повреждён. Повтори загрузку.");
        }
        if (event.event === "progress") {
          hooks.onProgress(event.current, event.total, event.filename, {
            stage: event.stage,
            message: event.message,
            detail: event.detail,
            route: event.route,
            reasons: event.reasons,
            checks: event.checks,
            leftovers: event.leftovers,
            unreadable: event.unreadable,
            disk_files: event.disk_files,
            disk_names: event.disk_names,
            disk_count: event.disk_count,
            draft_lots: event.draft_lots,
            draft_docs: event.draft_docs,
            draft_preview: event.draft_preview,
            model_phase: event.model_phase,
          });
        } else if (event.event === "file") {
          hooks.onFile(event.filename, event.status, event.message);
        } else if (event.event === "error") {
          throw new Error(humanizeClientError(event.detail || "Ошибка обработки"));
        } else if (event.event === "done") {
          donePayload = event;
        }
      }
      if (done) break;
    }
  } catch (err) {
    if (donePayload) {
      const { event: _partial, ...created } = donePayload;
      return created;
    }
    const msg = err && err.message ? err.message : String(err);
    throw new Error(humanizeClientError(msg));
  }
  if (buf.trim()) {
    try {
      const event = JSON.parse(buf);
      if (event.event === "error") throw new Error(humanizeClientError(event.detail || "Ошибка обработки"));
      if (event.event === "done") donePayload = event;
    } catch (err) {
      if (donePayload) {
        const { event: _event, ...created } = donePayload;
        return created;
      }
      if (err && err.message && !String(err.message).includes("JSON")) throw err;
      throw new Error("Ответ сервера обрезан. Повтори загрузку.");
    }
  }
  if (!res.ok && !donePayload) throw new Error(humanizeClientError(res.statusText || "Ошибка сервера"));
  if (!donePayload) throw new Error("Не удалось получить результат обработки");
  const { event: _event, ...created } = donePayload;
  return created;
}

$("#create-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  await processShipment();
});
$("#btn-process")?.addEventListener("click", async (e) => {
  e.preventDefault();
  await processShipment();
});

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const CELL_LIMIT = 50;

function renderLongHtml(value) {
  const raw = value == null || value === "" ? "-" : String(value);
  if (raw === "-" || raw.length <= CELL_LIMIT) return escapeHtml(raw);
  return `<span class="cell-short">${escapeHtml(raw.slice(0, CELL_LIMIT))}…</span><span class="cell-full">${escapeHtml(raw)}</span><button type="button" class="cell-hide" hidden>свернуть</button>`;
}

function longCellClass(value, extra) {
  const raw = value == null || value === "" ? "" : String(value);
  const bits = [extra || ""];
  if (raw.length > CELL_LIMIT) bits.push("cell-long");
  return bits.join(" ").trim();
}

function longCell(value, extra) {
  const raw = value == null || value === "" ? "-" : String(value);
  const edit = extra === "article" ? "edit-article" : extra === "desc" ? "edit-desc-en" : "";
  const editAttr = edit ? ` data-edit="${edit}"` : "";
  return `<td class="${longCellClass(raw, extra)}" data-full="${escapeHtml(raw)}"${editAttr}>${renderLongHtml(raw)}</td>`;
}

let lockedScrollY = 0;

function lockPageScroll() {
  const root = document.documentElement;
  const body = document.body;
  if (root.classList.contains("modal-open")) return;
  lockedScrollY = window.scrollY || window.pageYOffset || 0;
  body.style.position = "fixed";
  body.style.top = `-${lockedScrollY}px`;
  body.style.left = "0";
  body.style.right = "0";
  body.style.width = "100%";
  root.classList.add("modal-open");
}

function unlockPageScroll() {
  const root = document.documentElement;
  const body = document.body;
  if (!root.classList.contains("modal-open")) return;
  root.classList.remove("modal-open");
  body.style.position = "";
  body.style.top = "";
  body.style.left = "";
  body.style.right = "";
  body.style.width = "";
  window.scrollTo(0, lockedScrollY);
}

function setModalScrollLock() {
  const open = [...document.querySelectorAll("dialog")].some((dialog) => dialog.open);
  if (open) lockPageScroll();
  else unlockPageScroll();
}

function openDialog(dialog) {
  if (!dialog) return;
  // Lock before showModal so the browser does not jump the page to top.
  lockPageScroll();
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
  setModalScrollLock();
}

function severityClass(errors) {
  // Full-row tint only for hard mismatches - yellow wash made the table look "all white"
  if (!errors?.length) return "";
  if (errors.some((e) => e.severity === "RED" && !e.resolved)) return "sev-RED";
  return "";
}

function formatNum(value, digits = 2) {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return escapeHtml(value);
  const whole = Number.isInteger(n) || Math.abs(n - Math.round(n)) < 1e-9;
  return n.toLocaleString("ru-RU", {
    useGrouping: true,
    minimumFractionDigits: whole && digits === 0 ? 0 : whole ? 0 : Math.min(2, digits),
    maximumFractionDigits: digits,
  }).replace(/\s/g, "\u00a0");
}

function formatMoney(value) {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return escapeHtml(value);
  return n.toLocaleString("ru-RU", {
    useGrouping: true,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).replace(/\s/g, "\u00a0");
}

// Цена за единицу бывает 0,1030 или 0,0655: два знака её искажают. Знаки после двух показываются, пока они не нули.
function formatPrice(value) {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return escapeHtml(value);
  return n.toLocaleString("ru-RU", {
    useGrouping: true,
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).replace(/\s/g, "\u00a0");
}

const SEVERITY_RU = {
  RED: "Расхождение",
  YELLOW: "Пропуск",
  ORANGE: "Распознавание",
  BLUE: "РД",
};

const FIELD_RU = {
  article: "артикул",
  rolls: "рулоны",
  meters: "метры",
  width: "ширина",
  area: "площадь",
  net_weight: "нетто",
  gross_weight: "брутто",
  price: "цена",
  amount: "сумма",
  qty: "кол-во",
  hs_code: "HS",
  tnved_code: "ТН ВЭД",
  description: "описание",
  design_family: "группа",
  ocr: "распознавание",
};

const ERROR_TYPE_RU = {
  SCAN_MISMATCH: "Скан",
  MODEL_CORRECTION: "Модель",
  MISSING_PAIR: "Нет пары",
  MISMATCH: "Расхождение",
  LOW_OCR_CONFIDENCE: "Распознавание",
  CATALOG_NOT_FOUND: "Справочник",
  PERMIT_MULTIPLE_CANDIDATES: "РД",
  catalog_not_found: "Справочник",
  description_missing: "Описание",
  mismatch: "Расхождение",
  weight_pl_vs_spec: "Вес",
};

const SCAN_VERDICT_RU = {
  ok: "совпало",
  question: "проверить",
  extra: "только на скане",
  missing: "нет на скане",
};

function renderFlags(errors) {
  const active = (errors || []).filter((e) => !e.resolved);
  if (!active.length) {
    return '<span class="flag-pill flag-pill-ok" title="Расхождений нет">✓ Без замечаний</span>';
  }
  return `<div class="flags-wrap">${active
    .map((e) => {
      const typeLabel = ERROR_TYPE_RU[e.error_type] || "";
      const label = typeLabel || SEVERITY_RU[e.severity] || e.severity;
      const field = FIELD_RU[e.field_name] || e.field_name || "";
      const msg = e.message || e.error_type || "";
      const title = escapeHtml([field, msg].filter(Boolean).join(" - "));
      const text = field ? `${label}: ${field}` : label;
      return `<span class="flag-pill flag-pill-${e.severity}" title="${title}">${escapeHtml(text)}</span>`;
    })
    .join("")}</div>`;
}

function fieldSeverity(errors, field) {
  const hit = (errors || []).find((e) => e.field_name === field && !e.resolved);
  return hit ? `sev-${hit.severity}` : "";
}

function articleLabel(item) {
  const raw = item?.article;
  const art = raw == null || raw === "" || raw === "-" ? "" : String(raw);
  const color = item?.commercial_data?.color;
  if (color == null || color === "") return art;
  const c = String(color).trim();
  if (!c) return art;
  if (!art) return c;
  if (String(art).toUpperCase().includes(c.toUpperCase())) return art;
  return `${art} ${c}`;
}

function itemQty(item) {
  const qty = item?.commercial_data?.qty;
  if (qty !== null && qty !== undefined && qty !== "") return qty;
  return item?.packing_data?.meters;
}

function sumField(items, getter, skip) {
  let total = 0;
  let any = false;
  (items || []).forEach((item) => {
    if (skip && skip(item)) return;
    const value = getter(item);
    const n = Number(value);
    if (value === null || value === undefined || value === "" || !Number.isFinite(n)) return;
    total += n;
    any = true;
  });
  return any ? total : null;
}

function isContinuedPackages(item) {
  return Boolean(item?.packing_data?.rolls_continued);
}

function isFabricItems(items) {
  const rows = (items || []).filter((item) => item?.article && item.article !== "-");
  if (!rows.length) return false;
  const hits = rows.filter((item) => {
    const packing = item.packing_data || {};
    return packing.width != null && packing.width !== "" || packing.meters != null && packing.meters !== "";
  });
  return hits.length >= Math.max(1, rows.length * 0.4);
}

function isTsdItems(items) {
  const rows = (items || []).filter((item) => item?.article && item.article !== "-");
  if (rows.length < 2) return false;
  const n = rows.length;
  let hs = 0;
  let mfr = 0;
  let country = 0;
  let color = 0;
  let volume = 0;
  let fabric = 0;
  let areaish = 0;
  rows.forEach((item) => {
    const customs = item.customs_data || {};
    const commercial = item.commercial_data || {};
    const packing = item.packing_data || {};
    if (customs.tnved_code || customs.hs_code) hs += 1;
    if (customs.manufacturer) mfr += 1;
    if (customs.country) country += 1;
    if (commercial.color) color += 1;
    if (packing.volume != null && packing.volume !== "") volume += 1;
    if ((packing.meters != null && packing.meters !== "") || (packing.width != null && packing.width !== "")) {
      fabric += 1;
    }
    const unit = String(commercial.unit || "").toLowerCase();
    if ((packing.area != null && packing.area !== "") || /m2|м2|кв/.test(unit)) areaish += 1;
  });
  if (fabric >= Math.max(2, Math.floor(n * 0.3))) return false;
  if (areaish >= Math.max(2, Math.floor(n * 0.3))) return false;
  if (color > n * 0.25 || volume > n * 0.25) return false;
  if (hs < n * 0.6) return false;
  return mfr >= n * 0.4 || country >= n * 0.4;
}

function itemField(item, key) {
  const commercial = item?.commercial_data || {};
  const packing = item?.packing_data || {};
  const customs = item?.customs_data || {};
  if (key === "article") return articleLabel(item);
  if (key === "description") return customs.description || customs.description_ru || customs.description_en;
  if (key === "hs_code") return customs.hs_code;
  if (key === "hs_alt") return customs.tnved_code;
  if (key === "qty") return commercial.qty ?? packing.meters;
  if (key === "packages") return packing.rolls ?? packing.boxes;
  if (key === "unit") return commercial.unit;
  if (key === "price") return commercial.price;
  if (key === "amount") return commercial.amount;
  if (key === "discount") return commercial.discount;
  if (key === "price_discounted") {
    if (commercial.price_discounted != null && commercial.price_discounted !== "") return commercial.price_discounted;
    const amount = Number(commercial.amount);
    const discount = Number(commercial.discount);
    if (Number.isFinite(amount) && Number.isFinite(discount)) return amount - discount;
    return null;
  }
  if (key === "color") return commercial.color;
  if (key === "size") return commercial.size;
  if (key === "brand") return customs.brand;
  if (key === "manufacturer") return customs.manufacturer;
  if (key === "country") return customs.country;
  if (key === "net_weight") return packing.net_weight;
  if (key === "gross_weight") return packing.gross_weight;
  if (key === "width") return packing.width;
  if (key === "area") return packing.area;
  if (key === "volume") return packing.volume;
  if (key === "gsm") return packing.gsm;
  if (key === "measurement") return packing.measurement;
  if (key === "package_type") return packing.package_type;
  if (key === "pcs_per_carton") return packing.pcs_per_carton;
  return null;
}

const EDIT_FOR = {
  article: "edit-article",
  qty: "edit-qty",
  packages: "edit-rolls",
  width: "edit-width",
  area: "edit-area",
  net_weight: "edit-net-weight",
  gross_weight: "edit-gross-weight",
  price: "edit-price",
  amount: "edit-amount",
  hs_code: "edit-hs",
  hs_alt: "edit-tnved",
  description: "edit-desc-en",
};

function fallbackRoleColumns(role) {
  const common = [
    { key: "article", title: "Art No. / Артикул", kind: "text" },
    { key: "description", title: "Description / Наименование", kind: "text" },
    { key: "qty", title: "Quantity / Количество", kind: "num" },
    { key: "packages", title: "Packages / Места", kind: "num" },
    { key: "amount", title: "Amount / Сумма", kind: "money" },
  ];
  if (role === "packing") {
    return [
      ...common,
      { key: "net_weight", title: "Net weight / Нетто", kind: "num" },
      { key: "gross_weight", title: "Gross weight / Брутто", kind: "num" },
    ];
  }
  if (role === "specification") {
    return [
      ...common,
      { key: "hs_code", title: "HS code / Код ТН ВЭД", kind: "code" },
      { key: "brand", title: "Brand / Торговая марка", kind: "text" },
      { key: "manufacturer", title: "Manufacturer / Производитель", kind: "text" },
      { key: "country", title: "Country / Страна", kind: "text" },
      { key: "color", title: "Color / Цвет", kind: "text" },
      { key: "size", title: "Size / Размер", kind: "text" },
    ];
  }
  return [
    ...common,
    { key: "hs_code", title: "H.S. Code / Код ТН ВЭД", kind: "code" },
    { key: "price", title: "Price / Цена", kind: "money" },
    { key: "color", title: "Color / Цвет", kind: "text" },
    { key: "brand", title: "Brand / Торговая марка", kind: "text" },
  ];
}

function columnHasValues(items, key) {
  return (items || []).some((item) => {
    const value = itemField(item, key);
    if (value == null || value === "") return false;
    if (typeof value === "string" && value.trim() === "-") return false;
    return true;
  });
}

function visibleRoleColumns() {
  const role = state.role || "invoice";
  const base = (state.roleColumns && state.roleColumns[role]) || fallbackRoleColumns(role);
  const layout = state.columnLayout[role] || { hidden: [], extra: [] };
  const hidden = new Set(layout.hidden || []);
  const items = state.workspace?.items || [];
  const keepAlways = new Set(["article", "description", "qty", "amount", "price"]);
  const cols = base.filter((col) => {
    if (hidden.has(col.key)) return false;
    if (keepAlways.has(col.key) || String(col.key).startsWith("extra:")) return true;
    return columnHasValues(items, col.key);
  });
  const hasDiscount = items.some((item) => {
    const commercial = item?.commercial_data || {};
    return (commercial.discount != null && commercial.discount !== "") || (commercial.price_discounted != null && commercial.price_discounted !== "");
  });
  if (hasDiscount && (role === "invoice" || role === "specification") && !cols.some((col) => col.key === "discount")) {
    cols.push({ key: "discount", title: "Discount / Скидка", kind: "money" });
    cols.push({ key: "price_discounted", title: "Price with discount / Цена со скидкой", kind: "money" });
  }
  (layout.extra || []).forEach((extra) => {
    cols.push({
      key: `extra:${extra.id}`,
      title: extra.title,
      kind: "text",
      extra: true,
    });
  });
  const order = layout.order || [];
  if (order.length) {
    const rank = new Map(order.map((key, index) => [key, index]));
    const natural = new Map(cols.map((col, index) => [col.key, index]));
    cols.sort((a, b) => {
      const ra = rank.has(a.key) ? rank.get(a.key) : order.length;
      const rb = rank.has(b.key) ? rank.get(b.key) : order.length;
      if (ra !== rb) return ra - rb;
      return (natural.get(a.key) ?? 0) - (natural.get(b.key) ?? 0);
    });
  }
  return cols;
}

function extraItemValue(item, columnId) {
  return ((item.extra_columns || {})[state.role] || {})[columnId];
}

function formatRoleCell(item, col) {
  const key = col.key || "";
  const value = key.startsWith("extra:") ? extraItemValue(item, key.slice(6)) : itemField(item, key);
  if (col.kind === "money") return formatMoney(value);
  if (col.kind === "num") {
    if (key === "packages") return formatNum(value, 0);
    if (key === "width" || key === "area" || key === "volume") return formatNum(value, 3);
    return formatNum(value);
  }
  if (value == null || value === "" || value === "-") return "";
  return escapeHtml(value);
}

function cellClassFor(col, errs) {
  const bits = [];
  if (col.kind === "num") bits.push("num");
  if (col.kind === "money") bits.push("money");
  if (col.kind === "code") bits.push("code");
  if (col.key === "article") bits.push("article");
  if (col.key === "description") bits.push("desc");
  const field = col.key === "packages" ? "rolls" : col.key === "hs_alt" ? "tnved_code" : col.key;
  const sev = fieldSeverity(errs, field);
  if (sev) bits.push(sev);
  return bits.join(" ");
}

async function ensureRoleColumns() {
  const ws = state.workspace;
  if (!ws) return;
  const tsd = isTsdItems(ws.items || []);
  const fabric = !tsd && isFabricItems(ws.items || []);
  const key = `${ws.profile_type}:${fabric}:${tsd}`;
  if (state.roleColumnsKey === key && state.roleColumns) return;
  const data = await api(
    `/api/v1/shipments/columns?profile_type=${encodeURIComponent(ws.profile_type)}&fabric=${fabric ? "true" : "false"}&tsd=${tsd ? "true" : "false"}`
  );
  state.roleColumns = data.roles;
  state.roleColumnsKey = key;
}

function fillExcelTotals(items, review) {
  const row = $("#items-totals-row");
  if (!row) return;
  const stated = review?.totals || {};
  const sumKeys = new Set(["packages", "qty", "area", "net_weight", "gross_weight", "amount", "volume"]);
  row.querySelectorAll("[data-total]").forEach((cell) => {
    const key = cell.getAttribute("data-total");
    if (!sumKeys.has(key)) {
      cell.textContent = key === "article" ? "TOTAL / ИТОГО" : "";
      return;
    }
    // Итог — сумма клеток таблицы, не TOTAL из файла. Слитое число мест в сумму один раз.
    const value = sumField(
      items,
      (item) => itemField(item, key),
      key === "packages" ? isContinuedPackages : null
    );
    const fmt = key === "amount" ? formatMoney : (n) => formatNum(n, key === "packages" ? 0 : 2);
    cell.textContent = value == null ? "" : fmt(value);
    const fileKey = key === "packages" ? "rolls" : key === "qty" ? "meters" : key;
    const fileValue = stated[fileKey] ?? (key === "qty" ? stated.qty : null);
    const altRaw = stated[`${fileKey}_alt`] ?? (key === "qty" ? stated.qty_alt : null);
    const fileNums = []
      .concat(fileValue == null || fileValue === "" ? [] : [fileValue])
      .concat(altRaw == null ? [] : Array.isArray(altRaw) ? altRaw : [altRaw])
      .map(Number)
      .filter((n) => Number.isFinite(n));
    const tableNum = value == null ? null : Number(value);
    const tableOk = tableNum != null && Number.isFinite(tableNum);
    // Красный только если сумма строк не совпала ни с одним итогом из файлов.
    // Пустые места в строках сами по себе цвет не ставят — иначе ложное красное на нормальных поставках.
    const matchesAny =
      tableOk && fileNums.some((n) => Math.abs(n - tableNum) <= 0.05);
    const differs = fileNums.length > 0 && ((tableOk && !matchesAny) || !tableOk);
    cell.classList.toggle("sev-RED", differs);
    const bits = [];
    if (tableOk) bits.push(`сумма строк ${fmt(tableNum)}`);
    if (fileNums.length) bits.push(`в файле ${fileNums.map((n) => fmt(n)).join(" / ")}`);
    cell.title = bits.join(", ");
  });
}

function recountWorkspaceWarnings() {
  const ws = state.workspace;
  if (!ws) return;
  const itemFlags = (ws.items || []).reduce(
    (n, item) => n + (item.validation_errors || []).filter((err) => !err.resolved).length,
    0
  );
  ws.warning_count = itemFlags + (ws.skipped_count || 0) + (ws.model_review?.totals_mismatch ? 1 : 0);
}

function contextCell(value) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "number") return formatNum(value);
  const text = String(value).trim();
  if (!text || text === "-") return "";
  return escapeHtml(value);
}

function isIndexHeader(title) {
  return /^(№|no\.?|n[°º]|#|item|poz\.?)$/i.test(String(title || "").trim());
}

function recognizedRows(file) {
  return (file?.table || []).filter((row) => {
    if (!row) return false;
    if (row.article || row.description || row.hs_code || row.customs_code) return true;
    if (
      row.qty != null ||
      row.amount != null ||
      row.net_weight != null ||
      row.gross_weight != null ||
      row.price != null ||
      row.rolls != null ||
      row.meters != null
    ) {
      return true;
    }
    return Object.keys(row.raw || {}).length > 0;
  });
}

function renderRecognizedTable(rows, file) {
  const list = recognizedRows({ table: rows });
  if (!list.length) {
    return "<p class=\"hint\">В этом файле таблица товаров не собралась.</p>";
  }
  // Слева уже есть порядковый № — колонку №/No из документа не дублируем.
  const headers = sourceColumnHeaders(file || { table: rows }).filter((title) => !isIndexHeader(title));
  const plus = file
    ? (title) =>
        `<button type="button" class="col-action" data-col-add="${escapeHtml(title)}" aria-label="Добавить столбец">+</button>`
    : "";
  const body = list
    .slice(0, 250)
    .map((row, index) => {
      const cells = headers
        .map((title) => `<td>${contextCell(sourceColumnValue(row, title))}</td>`)
        .join("");
      return `<tr><td class="row-no">${index + 1}</td>${cells}</tr>`;
    })
    .join("");
  const head = headers
    .map(
      (title) =>
        `<th><span class="th-inner">${escapeHtml(title)}${plus ? plus(title) : ""}</span></th>`
    )
    .join("");
  return `<div class="table-wrap"><table class="context-mini">
    <thead><tr><th class="row-no">№</th>${head}</tr></thead>
    <tbody>${body}</tbody>
  </table></div>`;
}

function renderTotalsStrip(review) {
  const excelTotals = review?.excel_totals || {};
  const scanTotals = review?.totals || {};
  const hasExcel = Boolean(review?.excel_attached || (review?.context?.excel || []).length);
  const parts = [
    ["rolls", "Места"],
    ["qty", "Кол-во"],
    ["amount", "Сумма"],
    ["net_weight", "Нетто"],
    ["gross_weight", "Брутто"],
  ]
    .map(([key, label]) => {
      const tableVal = excelTotals[key] ?? (key === "qty" ? excelTotals.meters : null);
      const pdfVal = scanTotals[key] ?? (key === "qty" ? scanTotals.meters : null);
      if (tableVal == null && pdfVal == null) return "";
      const tableOk = tableVal != null && tableVal !== "" && Number.isFinite(Number(tableVal));
      const fileOk = pdfVal != null && pdfVal !== "" && Number.isFinite(Number(pdfVal));
      const mismatch =
        fileOk &&
        ((tableOk && Math.abs(Number(tableVal) - Number(pdfVal)) > (key === "rolls" ? 0.05 : 0.5)) ||
          !tableOk);
      const fmt = key === "amount" ? formatMoney : (n) => formatNum(n, key === "rolls" ? 0 : 2);
      const shown = (n) => (n == null || n === "" ? "нет" : fmt(n));
      const left = hasExcel ? `таблица ${shown(tableVal)}` : `собрано ${shown(tableVal)}`;
      return `<div class="scan-total${mismatch ? " mismatch" : ""}"><div class="k">${escapeHtml(label)}</div><div class="v">${left} · в файле ${shown(pdfVal)}</div></div>`;
    })
    .filter(Boolean)
    .join("");
  return parts ? `<div class="scan-totals">${parts}</div>` : "";
}

function renderCompareTable(ws, review) {
  const hits = review?.items || [];
  if (!hits.length) return "";
  const hasExcel = Boolean(review?.excel_attached || (review?.context?.excel || []).length);
  const leftQty = hasExcel ? "Excel кол-во" : "В таблице";
  const rightQty = "В PDF";
  const leftSum = hasExcel ? "Excel сумма" : "Сумма";
  const byId = Object.fromEntries((ws.items || []).map((item) => [String(item.id), item]));
  const body = hits
    .map((hit, index) => {
      const item = hit.item_id ? byId[String(hit.item_id)] : null;
      const excelQty = item ? itemQty(item) : null;
      const scanQty = hit.qty ?? hit.meters;
      const excelAmount = item?.commercial_data?.amount ?? null;
      const canApply = Boolean(item) && hit.verdict === "question";
      const canAdd = !item && hit.verdict === "extra";
      let action = "";
      if (canApply) action = `<button type="button" class="btn" data-scan-action="apply" data-index="${index}">Подставить из PDF</button>`;
      else if (canAdd) action = `<button type="button" class="btn" data-scan-action="add" data-index="${index}">Добавить в таблицу</button>`;
      return `<tr>
        <td>${escapeHtml(hit.article || hit.matched_article || "-")}</td>
        <td class="num">${formatNum(excelQty)}</td>
        <td class="num">${formatNum(scanQty)}</td>
        <td class="money">${formatMoney(excelAmount)}</td>
        <td class="money">${formatMoney(hit.amount)}</td>
        <td class="verdict-${escapeHtml(hit.verdict || "question")}">${escapeHtml(SCAN_VERDICT_RU[hit.verdict] || hit.verdict || "")}${hit.notes ? ` · ${escapeHtml(hit.notes)}` : ""}</td>
        <td>${action}</td>
      </tr>`;
    })
    .join("");
  return `<h4>Сверка с таблицей поставки</h4>
    <div class="table-wrap"><table class="context-mini" id="scan-table">
      <thead><tr>
        <th>Артикул</th>
        <th class="num">${escapeHtml(leftQty)}</th>
        <th class="num">${escapeHtml(rightQty)}</th>
        <th class="money">${escapeHtml(leftSum)}</th>
        <th class="money">PDF сумма</th>
        <th>Вердикт</th>
        <th></th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
}

function reviewSources(ws) {
  const ctx = ws?.model_review?.context || {};
  const pdfs = ctx.pdfs || [];
  const excel = ctx.excel || [];
  const raw = [...pdfs, ...excel];
  return {
    pdfs,
    excel,
    files: raw.filter((file) => recognizedRows(file).length > 0 || file.note),
  };
}

function renderReviewMeta(ws, _review) {
  if (ws && pipeline.finished) {
    pipeline.route = ws.verdict_run?.route || pipeline.route;
    pipeline.paint();
  }
}

function sourceKind(file) {
  const name = String(file?.filename || "").toLowerCase().split(" / ")[0];
  if (file?.kind === "pdf" || name.endsWith(".pdf")) return "PDF";
  if (file?.kind === "image" || /\.(jpe?g|png)$/.test(name)) return "Картинка";
  if (/\.(xlsx|xls|xlsm)$/.test(name) || file?.kind === "excel") return "Excel";
  return "Файл";
}

function findReviewFile(files, filename) {
  if (!filename) return files[0] || null;
  const wanted = String(filename).toLowerCase();
  return (
    files.find((file) => String(file.filename || "").toLowerCase() === wanted) ||
    files.find((file) => wanted.endsWith(String(file.filename || "").toLowerCase())) ||
    files.find((file) => String(file.filename || "").toLowerCase().endsWith(wanted)) ||
    null
  );
}

function finalReviewRows(ws) {
  return (ws.items || []).map((item) => {
    const c = item.commercial_data || {};
    const p = item.packing_data || {};
    const u = item.customs_data || {};
    return {
      article: articleLabel(item),
      rolls: p.rolls ?? p.boxes,
      qty: c.qty,
      meters: p.meters,
      price: c.price,
      amount: c.amount,
      net_weight: p.net_weight,
      gross_weight: p.gross_weight,
      hs_code: u.hs_code,
      customs_code: u.tnved_code,
      description: u.description || u.description_ru || u.description_en,
    };
  });
}

function renderFilePane(file) {
  const pages = (file.pages || []).length ? `стр. ${(file.pages || []).join(", ")}` : "";
  const sheets = (file.sheets || []).length ? `листы: ${(file.sheets || []).join(", ")}` : "";
  const n = recognizedRows(file).length;
  const kind = sourceKind(file);
  const capped =
    file.total_rows && file.total_rows > (file.table || []).length
      ? `<p class="hint">Показаны первые ${(file.table || []).length} из ${file.total_rows} строк.</p>`
      : "";
  const note = file.note ? `<p class="hint">${escapeHtml(file.note)}</p>` : "";
  const table = n
    ? renderRecognizedTable(file.table, file)
    : (note ? "" : "<p class=\"hint\">В этом файле таблица товаров не собралась.</p>");
  return `
    <div class="review-file-meta">
      <strong>${escapeHtml(kind)} ${escapeHtml(file.filename || "")}</strong>
      <span class="hint">${escapeHtml([pages || sheets, file.meaning, n ? `${n} строк` : "без строк"].filter(Boolean).join(" · "))}</span>
    </div>
    ${note}
    ${table}
    ${capped}
  `;
}

const CHECK_FIELD_RU = {
  pieces: "штуки",
  packages: "места",
  amount: "сумма",
  net: "нетто",
  gross: "брутто",
  volume: "объём",
  area: "площадь",
};

function recognitionOf(ws) {
  const ctx = ws?.model_review?.context || {};
  return {
    route: ctx.route || ws?.verdict_run?.route || "",
    reasons: ctx.reasons || ws?.verdict_run?.reasons || [],
    checks: ctx.checks || [],
    leftovers: ctx.leftovers || [],
    unreadable: ctx.unreadable || [],
  };
}

function renderSheetChecks(recognition) {
  const checks = recognition?.checks || [];
  const leftovers = recognition?.leftovers || [];
  const unreadable = recognition?.unreadable || [];
  const reasons = recognition?.reasons || [];
  const cards = [];
  if (reasons.length) {
    cards.push(
      `<div class="check-card"><h4>На что обратить внимание</h4><ul>${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul></div>`
    );
  }
  checks.forEach((check) => {
    (check.gaps || []).forEach((gap) => {
      const field = CHECK_FIELD_RU[gap.field] || gap.field || "";
      cards.push(`<div class="check-card">
        <h4>${escapeHtml(check.name || "лист")}</h4>
        <p class="check-why">По столбцу «${escapeHtml(field)}» сумма строк ${formatNum(gap.rows)}, а в итоге листа написано ${formatNum(gap.printed)}. Оба числа оставляем - сверь глазами по документу.</p>
      </div>`);
    });
  });
  leftovers.forEach((item) => {
    cards.push(`<div class="check-card">
      <h4>${escapeHtml(item.name || "лист")}</h4>
      <p class="check-why">${escapeHtml(item.why || "Часть строк с количеством не попала в итоговые позиции")}. Лист не потерялся - проверь вручную.</p>
    </div>`);
  });
  unreadable.forEach((item) => {
    cards.push(`<div class="check-card">
      <h4>${escapeHtml(item.name || "файл")}</h4>
      <p class="check-why">Это скан без текста. Числа смотрит модель по картинке файла.</p>
    </div>`);
  });
  if (!cards.length) {
    const route = recognition?.route;
    if (route === "known") {
      return `<div class="check-card"><h4>Сверка</h4><p class="check-why">Суммы строк совпали с итогом листов. Замечаний нет.</p></div>`;
    }
    if (route === "similar") {
      return `<div class="check-card"><h4>Сверка</h4><p class="check-why">На части листов нет напечатанного итога. Модель дополнительно сверит файлы.</p></div>`;
    }
    return "";
  }
  return `<div class="check-card"><h4>Сверка</h4><p class="check-why">Сравниваем суммы строк с итогом на листе.</p></div>${cards.join("")}`;
}

function openAlertNotice(kind, message) {
  const title = kind === "модель" ? "Замечание модели" : "Замечание по сверке";
  openStepDialog({
    title,
    meta: "Это только предупреждение",
    html: `<div class="check-card">
      <p class="check-why">${escapeHtml(message || "Нужно проверить документы.")}</p>
      <p class="hint">Полная таблица поставки - ниже на странице. Здесь только текст замечания.</p>
    </div>`,
  });
}

function fillReviewDialog(ws, filename) {
  const tabs = $("#review-dialog-tabs");
  const body = $("#review-dialog-body");
  const meta = $("#review-dialog-meta");
  if (!tabs || !body) return;
  const { files } = reviewSources(ws);
  const finalRows = finalReviewRows(ws);
  const askFile = filename && filename !== "__final__" ? String(filename) : "";
  const wanted = askFile ? findReviewFile(files, askFile) : null;
  const showFinal = !askFile;
  const title = $("#review-dialog-title");
  if (title) {
    title.textContent = wanted
      ? `Файл: ${wanted.filename || ""}`
      : askFile
        ? `Файл: ${askFile}`
        : "Итоговая таблица";
  }
  const fileTabs = files
    .map((file) => {
      const n = recognizedRows(file).length;
      const active = wanted && file.filename === wanted.filename ? " active" : "";
      const role = roleRu(guessRoleFromName(file.filename) || guessRoleFromName(file.meaning)) || "";
      const label = role ? `${file.filename || "файл"} · ${role}` : `${file.filename || "файл"} · ${n}`;
      return `<button type="button" class="review-tab${active}" data-review-file="${escapeHtml(file.filename || "")}">${escapeHtml(label)}</button>`;
    })
    .join("");
  tabs.innerHTML =
    fileTabs +
    `<button type="button" class="review-tab${showFinal ? " active" : ""}" data-review-file="__final__">Итоговая таблица · ${finalRows.length}</button>`;
  if (wanted) {
    if (meta) meta.textContent = `${recognizedRows(wanted).length} строк в этом файле`;
    body.innerHTML = renderFilePane(wanted);
    body.dataset.reviewFile = wanted.filename || "";
    return;
  }
  if (askFile) {
    if (meta) meta.textContent = "Лист без товарных строк";
    body.innerHTML = `<div class="check-card"><h4>${escapeHtml(askFile)}</h4>
      <p class="check-why">Этот лист пустой или без товарных строк. Его не используем. Открой лист с таблицей вкладкой выше.</p></div>`;
    body.dataset.reviewFile = "";
    return;
  }
  body.dataset.reviewFile = "";
  if (meta) meta.textContent = `${finalRows.length} строк в итоге`;
  if (!finalRows.length) {
    body.innerHTML = `<p class="hint">Итоговую таблицу собрать не удалось. Открой отдельный файл вкладкой выше.</p>`;
    return;
  }
  body.innerHTML = `
    <div class="review-file-meta">
      <strong>Итоговая таблица</strong>
      <span class="hint">${finalRows.length} строк после кода и модели</span>
    </div>
    ${renderRecognizedTable(finalRows)}
  `;
}

function renderScanReview(ws, review) {
  renderReviewMeta(ws, review);
}

function openReviewPanel(filename) {
  const ws = state.workspace;
  if (!ws) return;
  const dialog = $("#review-dialog");
  if (!dialog) return;
  fillReviewDialog(ws, filename);
  openDialog(dialog);
}

function applyScanToItem(hit) {
  const ws = state.workspace;
  if (!ws) return;
  const item = (ws.items || []).find((row) => String(row.id) === String(hit.item_id));
  if (!item) return;
  item.commercial_data = { ...(item.commercial_data || {}) };
  item.packing_data = { ...(item.packing_data || {}) };
  if (hit.qty != null) item.commercial_data.qty = hit.qty;
  if (hit.meters != null) item.packing_data.meters = hit.meters;
  else if (hit.qty != null) item.packing_data.meters = hit.qty;
  if (hit.amount != null) item.commercial_data.amount = hit.amount;
  if (hit.price != null) item.commercial_data.price = hit.price;
  if (hit.rolls != null) item.packing_data.rolls = hit.rolls;
  if (hit.net_weight != null) item.packing_data.net_weight = hit.net_weight;
  if (hit.gross_weight != null) item.packing_data.gross_weight = hit.gross_weight;
  if (hit.area != null) item.packing_data.area = hit.area;
  item.validation_errors = (item.validation_errors || []).map((err) =>
    err.error_type === "SCAN_MISMATCH" ? { ...err, resolved: true } : err
  );
  hit.verdict = "ok";
  hit.notes = "подставлено из скана";
  recountWorkspaceWarnings();
  renderWorkspace();
}

function addItemFromScan(hit) {
  const ws = state.workspace;
  if (!ws) return;
  const id = crypto.randomUUID();
  ws.items.push({
    id,
    article: hit.article || null,
    model: hit.article || null,
    normalized_article: String(hit.article || "").replace(/\s+/g, "").toUpperCase(),
    commercial_data: { qty: hit.qty ?? null, price: hit.price ?? null, amount: hit.amount ?? null, unit: hit.unit ?? null },
    packing_data: {
      meters: hit.meters ?? hit.qty ?? null,
      rolls: hit.rolls ?? null,
      net_weight: hit.net_weight ?? null,
      gross_weight: hit.gross_weight ?? null,
      area: hit.area ?? null,
    },
    customs_data: {},
    source_traces: { scan: { article: hit.article } },
    validation_errors: [],
  });
  hit.item_id = id;
  hit.verdict = "ok";
  hit.notes = "добавлено из скана";
  recountWorkspaceWarnings();
  renderWorkspace();
}

function previewFileLabel(file, index) {
  const name = String(file?.filename || `Файл ${index + 1}`);
  const low = name.toLowerCase();
  if (low.includes("инвойс") || low.includes("invoice")) return "Инвойс";
  if (low.includes("пакинг") || low.includes("packing")) return "Пакинг";
  if (low.includes("спецификац") || low.includes("specification")) return "Спецификация";
  if (low.includes("описан") || low.includes("description")) return "Описание";
  const stem = name.replace(/\.xlsx$/i, "");
  return stem || `Файл ${index + 1}`;
}

function renderExportPreview(data) {
  const host = $("#export-preview");
  const meta = $("#export-preview-meta");
  const fileTabs = $("#export-preview-files");
  if (!host) return;
  host.innerHTML = "";
  state.excelPreviewCache = data || null;
  const files = data?.files || [];
  if (state.excelPreviewFile >= files.length) state.excelPreviewFile = 0;
  const file = files[state.excelPreviewFile];
  const sheets = file?.sheets || [];
  if (state.excelPreviewSheet >= sheets.length) state.excelPreviewSheet = 0;
  if (meta) {
    meta.textContent = files.length
      ? `Так уйдут в ZIP ${files.length} файл(ов) профиля ${data?.profile_type || ""}. Один файл на экране, соседний открывается кнопкой.`
      : "Нет файлов для выгрузки.";
  }
  if (fileTabs) {
    fileTabs.hidden = files.length <= 1;
    fileTabs.innerHTML = files
      .map(
        (item, index) =>
          `<button type="button" class="preview-tab${index === state.excelPreviewFile ? " active" : ""}" data-preview-file="${index}">${escapeHtml(previewFileLabel(item, index))}</button>`
      )
      .join("");
  }
  if (!file) return;
  const card = document.createElement("article");
  card.className = "preview-file";
  const sheetTabs =
    sheets.length > 1
      ? `<div class="preview-tabs" role="tablist">${sheets
          .map(
            (sheet, sheetIndex) =>
              `<button type="button" class="preview-tab${sheetIndex === state.excelPreviewSheet ? " active" : ""}" data-preview-sheet="${sheetIndex}">${escapeHtml(sheet.title || `Лист ${sheetIndex + 1}`)}</button>`
          )
          .join("")}</div>`
      : "";
  const sheet = sheets[state.excelPreviewSheet] || sheets[0] || { headers: [], rows: [], title: "" };
  const headers = (sheet.headers || []).map((h) => `<th>${escapeHtml(h)}</th>`).join("");
  const rows = sheet.rows || [];
  const body = rows
    .slice(0, 120)
    .map((row) => {
      const cells = (row || [])
        .map((cell) => {
          const text = cell == null || cell === "" ? "" : String(cell);
          return longCell(text);
        })
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  const more = rows.length > 120 ? `<p class="hint">Показаны первые 120 из ${rows.length} строк</p>` : "";
  card.innerHTML = `<h3>${escapeHtml(file.filename || "")}</h3>${sheetTabs}
    <div class="preview-sheet">
      <h4>${escapeHtml(sheet.title || "")} · ${rows.length} строк</h4>
      <div class="table-wrap"><table class="preview-table"><thead><tr>${headers}</tr></thead><tbody>${body || `<tr><td colspan="${Math.max((sheet.headers || []).length, 1)}">Пусто</td></tr>`}</tbody></table></div>${more}
    </div>`;
  host.appendChild(card);
}

async function refreshExportPreview() {
  const meta = $("#export-preview-meta");
  if (!state.workspace) return;
  if (meta) meta.textContent = "Собираю вид как в Excel…";
  try {
    const data = await api("/api/v1/shipments/export/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(exportPayload()),
    });
    renderExportPreview(data);
  } catch (err) {
    if (meta) meta.textContent = `Предпросмотр недоступен: ${humanizeClientError(err.message)}`;
  }
}

function setExcelView(on, { refresh = true } = {}) {
  state.excelView = Boolean(on);
  const work = $("#work-table-panel");
  const excel = $("#excel-view-panel");
  const btn = $("#btn-excel-view");
  if (work) {
    work.classList.toggle("hidden", state.excelView);
    work.hidden = state.excelView;
  }
  if (excel) {
    excel.classList.toggle("hidden", !state.excelView);
    excel.hidden = !state.excelView;
  }
  if (btn) {
    btn.setAttribute("aria-pressed", state.excelView ? "true" : "false");
    btn.textContent = state.excelView ? "Обычный вид" : "Посмотреть как в Excel";
    btn.title = state.excelView
      ? "Вернуть таблицу с ошибками и предупреждениями"
      : "Показать те же книги и листы, что уйдут в скачиваемый Excel";
  }
  if (state.excelView && refresh) {
    refreshExportPreview();
  }
}

async function api(path, options = {}) {
  const res = await fetch(path, options);
  if (!res.ok) {
    const text = await res.text();
    let detail = text || res.statusText;
    try {
      const parsed = JSON.parse(text);
      if (parsed?.detail) {
        detail = typeof parsed.detail === "string" ? parsed.detail : JSON.stringify(parsed.detail);
      }
    } catch {
      /* keep raw text */
    }
    throw new Error(detail);
  }
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return res.json();
  return res;
}

async function downloadBlob(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

async function loadWorkspace(_id) {
  renderWorkspace();
}

function renderHeaderChanges(ws, form) {
  const box = $("#header-changes");
  const badge = $("#header-summary-badge");
  const panel = $("#header-panel");
  if (!box || !form) return;
  form.querySelectorAll("label.header-changed, label.header-filled").forEach((label) => {
    label.classList.remove("header-changed", "header-filled");
    label.querySelectorAll(".header-was").forEach((node) => node.remove());
  });
  const changes = ws.header_changes || [];
  const notes = ws.header_notes || [];
  const rows = [];
  changes.forEach((change) => {
    const label = form[change.field]?.closest("label");
    const filled = change.kind === "filled";
    if (label) {
      label.classList.add(filled ? "header-filled" : "header-changed");
      const was = document.createElement("span");
      was.className = "header-was";
      was.textContent = filled
        ? "Код поля не нашёл, значение вписала модель по файлу"
        : `Код прочитал: ${change.before}`;
      label.appendChild(was);
    }
    rows.push(
      filled
        ? `<li><strong>${escapeHtml(change.label)}</strong>: код не нашёл, модель вписала «${escapeHtml(change.after)}»</li>`
        : `<li><strong>${escapeHtml(change.label)}</strong>: код прочитал «${escapeHtml(change.before)}», модель по файлу поставила «${escapeHtml(change.after)}»</li>`
    );
  });
  const noteRows = notes.map((text) => `<li class="header-note-row">${escapeHtml(text)}</li>`);
  const parts = [];
  if (rows.length) parts.push(`<p class="header-changes-title">Что изменила модель в шапке</p><ul>${rows.join("")}</ul>`);
  if (noteRows.length) parts.push(`<p class="header-changes-title">Замечания к разбору</p><ul>${noteRows.join("")}</ul>`);
  box.innerHTML = parts.join("");
  box.hidden = !parts.length;
  if (badge) {
    const bits = [];
    if (changes.length) bits.push(`изменено моделью: ${changes.length}`);
    if (notes.length) bits.push(`замечаний: ${notes.length}`);
    badge.textContent = bits.join(" · ");
    badge.hidden = !bits.length;
  }
  if (panel && parts.length && !ws._headerShown) {
    panel.open = true;
    ws._headerShown = true;
  }
}

function renderWorkspace() {
  const ws = state.workspace;
  if (!ws) return;
  $("#workspace").classList.remove("hidden");
  applyShipmentTitle(ws.title);
  $("#ws-meta").textContent =
    `${PROFILE_RU[ws.profile_type] || ws.profile_type} · ${STATUS_RU[ws.status] || ws.status} · ${(ws.items || []).length} позиций`;
  if (window.ftRefreshDesk) window.ftRefreshDesk();

  const badges = $("#files-badges");
  badges.innerHTML = "";
  // Файлы с таблицей + оповещения. Пустые Лист2/Лист3 без строк не рисуем.
  const reviewNames = new Set(reviewSources(ws).files.map((entry) => entry.filename));
  (ws.files || []).forEach((f) => {
    const named = String(f.filename || "");
    const parseStatus = f.parse_status || "ok";
    if (named === "сверка" || named === "модель") {
      const alertBtn = document.createElement("button");
      alertBtn.type = "button";
      alertBtn.className = `badge clickable ${named === "сверка" ? "review" : "alert-model"}`;
      const msg = String(f.parse_message || named).replace(/\s+/g, " ").trim();
      alertBtn.textContent = msg.slice(0, 160);
      alertBtn.title = msg;
      alertBtn.addEventListener("click", (event) => {
        event.preventDefault();
        openAlertNotice(named, msg);
      });
      badges.appendChild(alertBtn);
      return;
    }
    const isCatalog = f.doc_type === "CATALOG";
    const hasOwnTable = reviewNames.has(f.filename);
    if (!hasOwnTable && !isCatalog) return;
    const name = named.toLowerCase().split(" / ")[0];
    const isPdf = name.endsWith(".pdf");
    const isExcel = /\.(xlsx|xls|xlsm)$/.test(name);
    const clickable = parseStatus !== "skipped";
    const span = document.createElement(clickable ? "button" : "span");
    span.type = clickable ? "button" : undefined;
    const roleGuess =
      f.doc_type === "INVOICE"
        ? "invoice"
        : f.doc_type === "PACKING_LIST"
          ? "packing"
          : f.doc_type === "SPECIFICATION"
            ? "specification"
            : guessRoleFromName(named);
    const typeRu =
      roleRu(roleGuess) || DOC_TYPE_RU[f.doc_type] || (isCatalog ? "Справочник" : isPdf ? "PDF" : isExcel ? "Excel" : "");
    span.className = `badge ${parseStatus === "ok" ? "" : parseStatus} ${clickable ? "clickable" : ""}`.trim();
    let statusHint = "";
    if (parseStatus === "skipped") statusHint = " · пропущен";
    else if (parseStatus === "review") statusHint = " · проверить";
    else if (hasOwnTable) statusHint = " · есть строки";
    span.title = clickable ? "Открыть этот файл" : "";
    span.setAttribute("aria-controls", "review-dialog");
    span.textContent = typeRu ? `${f.filename} - ${typeRu}${statusHint}` : `${f.filename}${statusHint}`;
    if (clickable) {
      span.addEventListener("click", (event) => {
        event.preventDefault();
        openReviewPanel(f.filename);
      });
    }
    badges.appendChild(span);
  });

  renderScanReview(ws, ws.model_review);

  const hf = ws.header_fields || {};
  const headerForm = $("#header-form");
  [
    "buyer",
    "buyer_address",
    "seller",
    "seller_address",
    "contract_no",
    "contract_date",
    "invoice_no",
    "invoice_date",
    "delivery_terms",
    "currency",
    "payment_terms",
    "manufacturer",
    "delivery_date",
    "warehouse_address",
  ].forEach((k) => {
    if (headerForm[k]) headerForm[k].value = hf[k] || "";
  });
  renderHeaderChanges(ws, headerForm);

  syncRoleTabs();
  ensureRoleColumns()
    .catch(() => {
      state.roleColumns = state.roleColumns || {};
    })
    .finally(() => {
      paintItemsTable();
      setExcelView(state.excelView, { refresh: state.excelView });
      loadSchemes();
    });
}

function paintItemsTable() {
  const ws = state.workspace;
  if (!ws) return;
  const cols = visibleRoleColumns();
  const thead = $("#items-table thead");
  const tbody = $("#items-table tbody");
  const tfoot = $("#items-table tfoot");
  if (!thead || !tbody || !tfoot) return;
  const headCells = [
    `<th class="row-no">№</th>`,
    ...cols.map(
      (col) =>
        `<th class="${col.kind === "num" ? "num" : col.kind === "money" ? "money" : ""}" data-col-key="${escapeHtml(col.key)}">
          <span class="th-inner">${escapeHtml(col.title)}<span class="col-move-group"><button type="button" class="col-action col-move" data-col-move-left="${escapeHtml(col.key)}" aria-label="Сдвинуть столбец влево" title="Сдвинуть столбец влево">◀</button><button type="button" class="col-action col-move" data-col-move-right="${escapeHtml(col.key)}" aria-label="Сдвинуть столбец вправо" title="Сдвинуть столбец вправо">▶</button></span><button type="button" class="col-action" data-col-delete="${escapeHtml(col.key)}" aria-label="Удалить столбец">×</button></span>
        </th>`
    ),
    `<th>Отметки</th>`,
  ];
  thead.innerHTML = `<tr>${headCells.join("")}</tr>`;
  tbody.innerHTML = "";
  (ws.items || []).forEach((item, idx) => {
    const tr = document.createElement("tr");
    const errs = item.validation_errors || [];
    tr.className = `item-row ${severityClass(errs)}`.trim();
    tr.dataset.id = item.id;
    tr.title = "Нажмите ячейку или «Изменить», чтобы править позицию";
    const body = cols
      .map((col) => {
        if (col.key === "article" || col.key === "description") {
          const raw = itemField(item, col.key) || "";
          return longCell(raw, col.key === "article" ? "article" : "desc");
        }
        const edit = EDIT_FOR[col.key] ? ` data-edit="${EDIT_FOR[col.key]}"` : "";
        const klass = cellClassFor(col, errs);
        const text = col.kind === "money" && col.key === "price" ? formatPrice(itemField(item, col.key)) : formatRoleCell(item, col);
        return `<td class="${klass}"${edit}>${text}</td>`;
      })
      .join("");
    tr.innerHTML = `
      <td class="row-no"><span class="row-no-inner">${idx + 1}<button type="button" class="row-action" data-row-delete="${escapeHtml(item.id)}" aria-label="Удалить строку" title="Удалить строку">×</button></span></td>
      ${body}
      <td class="flags-cell">
        <button type="button" class="btn compact-btn item-edit-btn" data-edit-item="${escapeHtml(item.id)}">Изменить</button>
        ${renderFlags(errs)}
      </td>
    `;
    tbody.appendChild(tr);
  });
  const totalCells = [
    `<th></th>`,
    ...cols.map((col) => {
      const klass = col.kind === "num" ? "num" : col.kind === "money" ? "money" : "";
      return `<th class="${klass}" data-total="${escapeHtml(col.key)}">${col.key === "article" ? "TOTAL / ИТОГО" : ""}</th>`;
    }),
    `<th></th>`,
  ];
  tfoot.innerHTML = `<tr id="items-totals-row">${totalCells.join("")}</tr>`;
  fillExcelTotals(ws.items || [], ws.model_review);
}

function askDeleteRow(itemId) {
  if (!state.workspace) return;
  const items = state.workspace.items || [];
  const item = items.find((row) => String(row.id) === String(itemId));
  if (!item) return;
  const label = (item.article || itemField(item, "description") || `строка`).toString().trim().slice(0, 80);
  if (!window.confirm(`Удалить строку ${label}?`)) return;
  state.workspace.items = items.filter((row) => String(row.id) !== String(itemId));
  state.workspace.item_count = state.workspace.items.length;
  renderWorkspace();
  markDirty("Строка удалена. Сохрани в историю или сформируй Excel.");
  $("#upload-status").textContent =
    "Правки пока только в этом сеансе. Сохрани в историю или сформируй Excel — иначе при обновлении страницы они пропадут.";
  showToast("Строка удалена", { kind: "ok" });
}

function toggleLongCell(td, open) {
  if (!td?.classList.contains("cell-long")) return;
  td.classList.toggle("is-open", open);
  const hide = td.querySelector(".cell-hide");
  if (hide) hide.hidden = !td.classList.contains("is-open");
}

$("#items-table")?.addEventListener("click", (e) => {
  const delRow = e.target.closest("[data-row-delete]");
  if (delRow) {
    e.preventDefault();
    e.stopPropagation();
    askDeleteRow(delRow.dataset.rowDelete);
    return;
  }
  const del = e.target.closest("[data-col-delete]");
  if (del) {
    e.preventDefault();
    e.stopPropagation();
    askDeleteColumn(del.dataset.colDelete);
    return;
  }
  const moveLeft = e.target.closest("[data-col-move-left]");
  if (moveLeft) {
    e.preventDefault();
    e.stopPropagation();
    moveColumn(moveLeft.dataset.colMoveLeft, -1);
    return;
  }
  const moveRight = e.target.closest("[data-col-move-right]");
  if (moveRight) {
    e.preventDefault();
    e.stopPropagation();
    moveColumn(moveRight.dataset.colMoveRight, 1);
    return;
  }
  if (e.target.closest(".cell-short, .cell-hide")) return;
  const row = e.target.closest("tbody tr.item-row");
  if (!row?.dataset.id) return;
  const focusId = e.target.closest("[data-edit]")?.dataset.edit || "";
  openEdit(row.dataset.id, focusId);
});

$("#role-tabs")?.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-role]");
  if (!tab) return;
  state.role = tab.dataset.role;
  syncRoleTabs();
  paintItemsTable();
});

function columnTitle(key) {
  const cols = visibleRoleColumns();
  const hit = cols.find((col) => col.key === key);
  if (hit) return hit.title;
  return key;
}

function askDeleteColumn(key) {
  const roleName = ROLE_FROM[state.role] || state.role;
  const title = columnTitle(key);
  state.pendingDelete = { key, role: state.role };
  const text = $("#column-delete-text");
  if (text) text.textContent = `Вы точно хотите удалить столбец ${title} из ${roleName}?`;
  openDialog($("#column-delete-dialog"));
}

function applyDeleteColumn() {
  const pending = state.pendingDelete;
  if (!pending) return;
  const layout = state.columnLayout[pending.role] || { hidden: [], extra: [] };
  if (String(pending.key).startsWith("extra:")) {
    const id = pending.key.slice(6);
    layout.extra = (layout.extra || []).filter((col) => col.id !== id);
    (state.workspace?.items || []).forEach((item) => {
      if (item.extra_columns && item.extra_columns[pending.role]) {
        delete item.extra_columns[pending.role][id];
      }
    });
  } else if (!layout.hidden.includes(pending.key)) {
    layout.hidden = [...(layout.hidden || []), pending.key];
  }
  state.columnLayout[pending.role] = layout;
  state.pendingDelete = null;
  paintItemsTable();
  markDirty("Столбец удалён. Сохрани в историю или сформируй Excel.");
}

$("#column-delete-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  applyDeleteColumn();
  $("#column-delete-dialog")?.close();
});
$("#column-delete-cancel")?.addEventListener("click", () => $("#column-delete-dialog")?.close());
$("#column-add-roles")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-add-role]");
  if (!btn) return;
  previewAddColumn(btn.dataset.addRole);
});
$("#column-add-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  applyAddColumn();
  $("#column-add-dialog")?.close();
});
$("#column-add-cancel")?.addEventListener("click", () => $("#column-add-dialog")?.close());

function moveColumn(key, dir) {
  if (!state.workspace) return;
  const role = state.role || "invoice";
  const layout = state.columnLayout[role] || { hidden: [], extra: [], order: [] };
  const keys = visibleRoleColumns().map((col) => col.key);
  const index = keys.indexOf(key);
  const swapWith = index + dir;
  if (index < 0 || swapWith < 0 || swapWith >= keys.length) return;
  [keys[index], keys[swapWith]] = [keys[swapWith], keys[index]];
  layout.order = keys;
  state.columnLayout[role] = layout;
  paintItemsTable();
  markDirty("Столбец переставлен. Сохрани в историю или в схему выгрузки.");
}

// --- Схемы выгрузки: набор и порядок столбцов на профиль ---

function currentSchemeProfile() {
  return String(state.workspace?.profile_type || "").toUpperCase() || "18233";
}

function deepCopyLayout(layout) {
  return JSON.parse(JSON.stringify(layout || {}));
}

function syncSchemeBar() {
  const select = $("#scheme-select");
  if (!select) return;
  const current = state.schemeId;
  select.innerHTML = "";
  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = "— не выбрана —";
  select.appendChild(blank);
  state.schemes.forEach((scheme) => {
    const option = document.createElement("option");
    option.value = scheme.id;
    option.textContent = scheme.name;
    select.appendChild(option);
  });
  select.value = current && state.schemes.some((scheme) => scheme.id === current) ? current : "";
  if (!select.value) state.schemeId = null;
  const picked = Boolean(select.value);
  $("#btn-scheme-update").disabled = !picked;
  $("#btn-scheme-delete").disabled = !picked;
}

async function loadSchemes() {
  const profile = currentSchemeProfile();
  if (state.workspace && state.schemesProfile === profile) {
    syncSchemeBar();
    return;
  }
  try {
    const data = await api(`/api/v1/schemes/?profile_type=${encodeURIComponent(profile)}`);
    state.schemes = data.items || [];
  } catch {
    state.schemes = [];
  }
  state.schemesProfile = profile;
  syncSchemeBar();
}

function applyScheme(scheme) {
  if (!scheme) return;
  state.columnLayout = deepCopyLayout(scheme.column_layout);
  paintItemsTable();
  setExcelView(state.excelView, { refresh: state.excelView });
  markDirty(`Схема «${scheme.name}» применена. Проверь таблицу, затем сохрани в историю или сформируй Excel.`);
  showToast(`Схема «${scheme.name}» применена`, { kind: "ok" });
}

$("#scheme-select")?.addEventListener("change", (e) => {
  const id = e.target.value;
  state.schemeId = id || null;
  syncSchemeBar();
  const scheme = state.schemes.find((item) => item.id === id);
  if (scheme) applyScheme(scheme);
});

$("#btn-scheme-save")?.addEventListener("click", () => {
  if (!state.workspace) return;
  const input = $("#scheme-name");
  if (input) {
    const selected = state.schemes.find((item) => item.id === state.schemeId);
    input.value = selected ? selected.name : "";
  }
  openDialog($("#scheme-save-dialog"));
});

$("#scheme-save-cancel")?.addEventListener("click", () => $("#scheme-save-dialog")?.close());

$("#scheme-save-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.workspace) return;
  const name = ($("#scheme-name")?.value || "").trim();
  if (!name) return;
  const btn = $("#scheme-save-ok");
  if (btn) btn.disabled = true;
  try {
    const created = await api("/api/v1/schemes/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        profile_type: currentSchemeProfile(),
        column_layout: state.columnLayout,
      }),
    });
    state.schemeId = created.id;
    state.schemesProfile = "";
    await loadSchemes();
    $("#scheme-save-dialog")?.close();
    showToast(`Схема «${name}» сохранена`, { kind: "ok" });
    markDirty(`Схема «${name}» сохранена. Она применяется к комплектам профиля ${currentSchemeProfile()}.`);
  } catch (err) {
    showToast(String(err.message || err), { kind: "err" });
  } finally {
    if (btn) btn.disabled = false;
  }
});

$("#btn-scheme-update")?.addEventListener("click", async () => {
  if (!state.schemeId || !state.workspace) return;
  const scheme = state.schemes.find((item) => item.id === state.schemeId);
  if (!scheme) return;
  try {
    await api(`/api/v1/schemes/${encodeURIComponent(state.schemeId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ column_layout: state.columnLayout }),
    });
    state.schemesProfile = "";
    await loadSchemes();
    showToast(`Схема «${scheme.name}» обновлена`, { kind: "ok" });
    markDirty(`Схема «${scheme.name}» обновлена по текущей таблице.`);
  } catch (err) {
    showToast(String(err.message || err), { kind: "err" });
  }
});

$("#btn-scheme-delete")?.addEventListener("click", async () => {
  if (!state.schemeId) return;
  const scheme = state.schemes.find((item) => item.id === state.schemeId);
  if (!scheme) return;
  if (!window.confirm(`Удалить схему «${scheme.name}»?`)) return;
  try {
    await api(`/api/v1/schemes/${encodeURIComponent(state.schemeId)}`, { method: "DELETE" });
    state.schemeId = null;
    state.schemesProfile = "";
    await loadSchemes();
    showToast(`Схема «${scheme.name}» удалена`, { kind: "ok" });
  } catch (err) {
    showToast(String(err.message || err), { kind: "err" });
  }
});

function sourceColumnHeaders(file) {
  const fromFile = file?.headers || [];
  if (fromFile.length) return fromFile;
  const seen = [];
  const known = new Set();
  (file?.table || []).forEach((row) => {
    Object.keys(row?.raw || {}).forEach((title) => {
      if (known.has(title)) return;
      known.add(title);
      seen.push(title);
    });
  });
  if (seen.length) return seen;
  return ["article", "rolls", "qty", "price", "amount", "net_weight", "gross_weight", "hs_code", "description"];
}

function sourceColumnValue(row, header) {
  if (row?.raw && row.raw[header] != null && row.raw[header] !== "") return row.raw[header];
  if (row?.[header] != null && row[header] !== "") return row[header];
  const h = String(header || "").toLowerCase();
  const aliases = [
    [["description", "наименован"], ["description"]],
    [["hs", "code", "код", "тн"], ["hs_code", "customs_code"]],
    [["qty", "q-ty", "quantity", "кол"], ["qty"]],
    [["amount", "сумм"], ["amount"]],
    [["price", "цена"], ["price"]],
    [["netto", "net wt", "net_weight", "нетто"], ["net_weight"]],
    [["brutto", "gross", "брутто"], ["gross_weight"]],
    [["packag", "carton", "мест", "rolls"], ["rolls"]],
    [["country", "origin", "стран"], ["country"]],
    [["manufacturer", "изготов"], ["manufacturer"]],
    [["model", "design", "art", "артикул"], ["article", "model"]],
  ];
  for (const [needles, keys] of aliases) {
    if (!needles.some((n) => h.includes(n))) continue;
    for (const key of keys) {
      if (row?.[key] != null && row[key] !== "") return row[key];
    }
  }
  return null;
}

document.addEventListener("click", (e) => {
  const hide = e.target.closest(".cell-hide");
  if (hide) {
    e.preventDefault();
    e.stopPropagation();
    toggleLongCell(hide.closest("td.cell-long"), false);
    return;
  }
  const short = e.target.closest(".cell-short");
  if (!short) return;
  e.preventDefault();
  e.stopPropagation();
  toggleLongCell(short.closest("td.cell-long"), true);
});

$("#review-dialog")?.addEventListener("click", (e) => {
  const add = e.target.closest("[data-col-add]");
  if (add) {
    e.preventDefault();
    const filename = $("#review-dialog-body")?.dataset.reviewFile || "";
    const { files } = reviewSources(state.workspace);
    const file = findReviewFile(files, filename);
    openAddColumn(add.dataset.colAdd, file);
    return;
  }
  const tab = e.target.closest("[data-review-file]");
  if (tab) {
    e.preventDefault();
    fillReviewDialog(state.workspace, tab.dataset.reviewFile);
    return;
  }
  const btn = e.target.closest("[data-scan-action]");
  if (!btn) return;
  const index = Number(btn.dataset.index);
  const hit = state.workspace?.model_review?.items?.[index];
  if (!hit) return;
  if (btn.dataset.scanAction === "apply") applyScanToItem(hit);
  if (btn.dataset.scanAction === "add") addItemFromScan(hit);
  fillReviewDialog(state.workspace, $("#review-dialog-tabs .review-tab.active")?.dataset.reviewFile);
});

$("#review-dialog-close")?.addEventListener("click", () => $("#review-dialog")?.close());
document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("close", setModalScrollLock);
});
document.addEventListener(
  "wheel",
  (event) => {
    if (!document.documentElement.classList.contains("modal-open")) return;
    if (event.target.closest("dialog")) return;
    event.preventDefault();
  },
  { passive: false }
);

function editFlagHtml(errors) {
  const active = (errors || []).filter((e) => !e.resolved);
  if (!active.length) {
    return '<p class="hint">Замечаний по строке нет. Можно править значения вручную.</p>';
  }
  return active
    .map((e) => {
      const typeLabel = ERROR_TYPE_RU[e.error_type] || SEVERITY_RU[e.severity] || e.error_type || "";
      const field = FIELD_RU[e.field_name] || e.field_name || "";
      const details = e.details || {};
      const sources = Array.isArray(details.sources) ? details.sources.join("; ") : "";
      const compared = [
        details.was != null ? `было ${details.was}` : "",
        details.excel != null ? `Excel ${details.excel}` : "",
        details.scan != null ? `скан ${details.scan}` : "",
        details.catalog != null ? `справочник: ${details.catalog}` : "",
      ]
        .filter(Boolean)
        .join(", ");
      const reason = e.message || details.reason || "";
      return `<div class="edit-flag ${escapeHtml(e.severity || "")}">
        <strong>${escapeHtml(typeLabel)}${field ? ` · ${escapeHtml(field)}` : ""}</strong>
        <div>${escapeHtml(reason)}</div>
        ${compared ? `<div class="hint">С чем сравнить: ${escapeHtml(compared)}</div>` : ""}
        ${sources ? `<div class="hint">Откуда значение: ${escapeHtml(sources)}</div>` : ""}
      </div>`;
    })
    .join("");
}

function editLotsHtml(item) {
  const lots = item?.commercial_data?.lots || [];
  const lines = item?.packing_data?.lines || [];
  if (!lots.length && !lines.length) return "";
  const n = Math.max(lots.length, lines.length);
  const body = [];
  for (let i = 0; i < n; i += 1) {
    const lot = lots[i] || {};
    const line = lines[i] || {};
    body.push(`<tr>
      <td>${i + 1}</td>
      <td class="num">${formatNum(lot.qty ?? "")}</td>
      <td class="money">${formatMoney(lot.amount ?? "")}</td>
      <td class="num">${formatNum(line.net_weight ?? "")}</td>
      <td class="num">${formatNum(line.gross_weight ?? "")}</td>
      <td>${escapeHtml(line.measurement || lot.color || "")}</td>
    </tr>`);
  }
  return `<p class="hint">Строки-продолжения внутри этой позиции (не отдельные номера товара)</p>
    <table><thead><tr><th>№</th><th class="num">Кол-во</th><th>Сумма</th><th class="num">Нетто</th><th class="num">Брутто</th><th>Упаковка</th></tr></thead><tbody>${body.join("")}</tbody></table>`;
}

function openEdit(itemId, focusId) {
  if (!state.workspace?.items) {
    alert("Сначала загрузите и обработайте документы.");
    return;
  }
  const item = state.workspace.items.find((i) => String(i.id) === String(itemId));
  if (!item) {
    alert("Позиция не найдена. Загрузите документы повторно.");
    return;
  }
  state.selectedItemId = itemId;
  editField("edit-item-id").value = itemId;
  editField("edit-article").value = item.article || "";
  editField("edit-rolls").value = item.packing_data?.rolls ?? item.packing_data?.boxes ?? "";
  editField("edit-qty").value = item.packing_data?.meters ?? item.commercial_data?.qty ?? "";
  editField("edit-width").value = item.packing_data?.width ?? "";
  editField("edit-area").value = item.packing_data?.area ?? "";
  editField("edit-price").value = item.commercial_data?.price ?? "";
  editField("edit-amount").value = item.commercial_data?.amount ?? "";
  editField("edit-net-weight").value = item.packing_data?.net_weight ?? "";
  editField("edit-gross-weight").value = item.packing_data?.gross_weight ?? "";
  editField("edit-hs").value = item.customs_data?.hs_code ?? "";
  editField("edit-tnved").value = item.customs_data?.tnved_code ?? "";
  editField("edit-desc-en").value =
    item.customs_data?.description ?? item.customs_data?.description_en ?? "";
  editField("edit-desc-ru").value = item.customs_data?.description_ru ?? "";
  $("#edit-status").textContent = "";
  const flagsEl = $("#edit-flags");
  if (flagsEl) flagsEl.innerHTML = editFlagHtml(item.validation_errors);
  const srcEl = $("#edit-sources");
  if (srcEl) {
    const traces = item.source_traces || {};
    const sources = traces.sources || Object.keys(traces);
    srcEl.textContent = sources && sources.length
      ? `Откуда взяты данные: ${[].concat(sources).join("; ")}`
      : "";
  }
  const lotsEl = $("#edit-lots");
  if (lotsEl) lotsEl.innerHTML = editLotsHtml(item);
  openDialog($("#edit-dialog"));
  autosizeEditAreas();
  const focusEl = focusId ? editField(focusId) : editField("edit-article");
  if (focusEl && typeof focusEl.focus === "function") {
    requestAnimationFrame(() => {
      focusEl.focus({ preventScroll: true });
      if (typeof focusEl.select === "function") focusEl.select();
    });
  }
}

function autosizeEditAreas() {
  $("#edit-dialog")?.querySelectorAll("textarea").forEach((area) => {
    const fit = () => {
      area.style.height = "auto";
      area.style.height = `${Math.max(area.scrollHeight, 40)}px`;
    };
    fit();
    area.oninput = fit;
  });
}

async function saveEditedItem() {
  if (!state.workspace) {
    alert("Данные сеанса недоступны. Загрузите документы повторно.");
    return;
  }
  const itemId = editField("edit-item-id").value;
  if (!itemId) return;

  const saveBtn = $("#edit-save");
  const status = $("#edit-status");
  saveBtn.disabled = true;
  status.textContent = "Сохранение…";

  const payload = {
    article: editField("edit-article").value || null,
    commercial_data: {
      qty: numOrNull(editField("edit-qty").value),
      price: numOrNull(editField("edit-price").value),
      amount: numOrNull(editField("edit-amount").value),
    },
    packing_data: {
      rolls: numOrNull(editField("edit-rolls").value),
      boxes: numOrNull(editField("edit-rolls").value),
      meters: numOrNull(editField("edit-qty").value),
      width: numOrNull(editField("edit-width").value),
      area: numOrNull(editField("edit-area").value),
      net_weight: numOrNull(editField("edit-net-weight").value),
      gross_weight: numOrNull(editField("edit-gross-weight").value),
    },
    customs_data: {
      hs_code: editField("edit-hs").value || null,
      tnved_code: editField("edit-tnved").value || null,
      description: editField("edit-desc-en").value || null,
      description_en: editField("edit-desc-en").value || null,
      description_ru: editField("edit-desc-ru").value || null,
    },
  };

  try {
    const idx = state.workspace.items.findIndex((row) => String(row.id) === String(itemId));
    if (idx < 0) throw new Error("Позиция не найдена");
    const item = state.workspace.items[idx];
    const nextItem = {
      ...item,
      article: payload.article,
      commercial_data: { ...(item.commercial_data || {}), ...payload.commercial_data },
      packing_data: { ...(item.packing_data || {}), ...payload.packing_data },
      customs_data: { ...(item.customs_data || {}), ...payload.customs_data },
      validation_errors: (item.validation_errors || []).map((err) => ({ ...err, resolved: true })),
    };
    const changed = stableJson(itemEditSnapshot(item)) !== stableJson(itemEditSnapshot(nextItem));
    if (!changed) {
      status.textContent = "";
      $("#edit-dialog").close();
      return;
    }
    state.workspace.items[idx] = nextItem;
    $("#edit-dialog").close();
    renderWorkspace();
    markDirty("Строка изменена. Сохрани в историю или сформируй Excel.");
    $("#upload-status").textContent =
      "Правки пока только в этом сеансе. Сохрани в историю или сформируй Excel — иначе при обновлении страницы они пропадут.";
    showToast(`Вы изменили ${rowCountLabel(1)}`, { kind: "ok" });
  } catch (err) {
    status.textContent = `Ошибка: ${err.message}`;
    alert(`Не удалось сохранить позицию: ${err.message}`);
    showToast(`Не удалось сохранить строку: ${err.message}`, { kind: "error", ms: 4500 });
  } finally {
    saveBtn.disabled = false;
  }
}

$("#edit-form").addEventListener("submit", (e) => {
  e.preventDefault();
  saveEditedItem();
});

$("#edit-cancel").addEventListener("click", () => {
  $("#edit-dialog").close();
});

function numOrNull(v) {
  if (v === "" || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function readHeaderForm() {
  const form = $("#header-form");
  if (!form) return {};
  return {
    buyer: form.buyer?.value || "",
    buyer_address: form.buyer_address?.value || "",
    seller: form.seller?.value || "",
    seller_address: form.seller_address?.value || "",
    contract_no: form.contract_no?.value || "",
    contract_date: form.contract_date?.value || "",
    invoice_no: form.invoice_no?.value || "",
    invoice_date: form.invoice_date?.value || "",
    delivery_terms: form.delivery_terms?.value || "",
    currency: form.currency?.value || "",
    payment_terms: form.payment_terms?.value || "",
    manufacturer: form.manufacturer?.value || "",
    delivery_date: form.delivery_date?.value || "",
    warehouse_address: form.warehouse_address?.value || "",
  };
}

function applyHeaderFields(payload, { syncItems = false } = {}) {
  if (!state.workspace) return;
  const prevInvoice = shipmentTitleFromHeader(state.workspace.header_fields);
  const nextInvoice = shipmentTitleFromHeader(payload);
  state.workspace.header_fields = { ...(state.workspace.header_fields || {}), ...payload };
  if (syncItems && payload.manufacturer) {
    const maker = String(payload.manufacturer || "").trim();
    if (maker) {
      state.workspace.items = (state.workspace.items || []).map((item) => ({
        ...item,
        customs_data: { ...(item.customs_data || {}), manufacturer: maker },
      }));
    }
  }
  const titleNow = (state.workspace.title || "").trim();
  if (nextInvoice && (isGenericTitle(titleNow) || titleNow === prevInvoice)) {
    applyShipmentTitle(nextInvoice, { force: true });
  }
}

function exportPayload() {
  // Always take the latest form values so unsaved реквизиты still go into Excel.
  applyHeaderFields(readHeaderForm(), { syncItems: true });
  return {
    title: state.workspace.title,
    profile_type: state.workspace.profile_type,
    header_fields: state.workspace.header_fields || {},
    items: state.workspace.items || [],
    column_layout: state.columnLayout,
    recognition: recognitionOf(state.workspace),
  };
}

function syncRoleTabs() {
  document.querySelectorAll("#role-tabs .role-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.role === state.role);
  });
}

function syncAddRoleButtons() {
  const beijing = String(state.workspace?.profile_type || "").toUpperCase() === "BEIJING";
  const labels = beijing
    ? { invoice: "Лист Invoice", packing: "Лист Packing list", specification: "Лист Specification" }
    : { invoice: "Файл инвойс", packing: "Файл пакинг", specification: "Файл спецификация" };
  document.querySelectorAll("#column-add-roles [data-add-role]").forEach((btn) => {
    btn.textContent = labels[btn.dataset.addRole] || btn.textContent;
  });
}

async function openAddColumn(header, file) {
  if (!file || !state.workspace) return;
  state.pendingAdd = { header, file, preview: null, role: null };
  const title = $("#column-add-title");
  if (title) title.textContent = `Столбец «${header}» из ${file.filename || "файла"}`;
  const match = $("#column-add-match");
  if (match) match.textContent = "Выберите файл или лист, затем проверьте склейку.";
  const confirmBtn = $("#column-add-confirm");
  if (confirmBtn) confirmBtn.disabled = true;
  syncAddRoleButtons();
  document.querySelectorAll("#column-add-roles [data-add-role]").forEach((btn) => {
    btn.classList.remove("primary");
  });
  openDialog($("#column-add-dialog"));
}

async function previewAddColumn(role) {
  const pending = state.pendingAdd;
  if (!pending || !state.workspace) return;
  pending.role = role;
  document.querySelectorAll("#column-add-roles [data-add-role]").forEach((btn) => {
    btn.classList.toggle("primary", btn.dataset.addRole === role);
  });
  const match = $("#column-add-match");
  const confirmBtn = $("#column-add-confirm");
  if (match) match.textContent = "Сверяю строки источника с таблицей после склейки…";
  if (confirmBtn) confirmBtn.disabled = true;
  try {
    const preview = await api("/api/v1/shipments/columns/attach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: state.workspace.items || [],
        source_rows: pending.file.table || [],
        column: pending.header,
      }),
    });
    pending.preview = preview;
    const keyHint = {
      "article+qty": "по артикулу и количеству",
      "article-sum": "по артикулу: количество источника равно сумме лотов",
      article: "по артикулу, значение копируется на все лоты этой позиции",
      "description+qty": "по названию и количеству",
      "description-sum": "по названию: количество источника равно сумме лотов",
      description: "по названию",
      order: "по порядку строк",
    };
    if (match) {
      let text =
        `В источнике ${preview.source_rows} строк, в таблице ${preview.item_rows}. ` +
        `Склейка ${keyHint[preview.key] || preview.key}: заполнено ${preview.matched} из ${preview.item_rows}.`;
      if (preview.unmatched_source) {
        text += ` Из источника не вошло ${preview.unmatched_source}.`;
      }
      match.textContent = text;
    }
    if (confirmBtn) confirmBtn.disabled = preview.matched < 1;
  } catch (err) {
    if (match) match.textContent = `Не удалось склеить столбец: ${humanizeClientError(err.message)}`;
  }
}

function applyAddColumn() {
  const pending = state.pendingAdd;
  if (!pending?.preview || !pending.role || !state.workspace) return;
  const layout = state.columnLayout[pending.role] || { hidden: [], extra: [] };
  const id = pending.preview.column_id;
  layout.extra = [...(layout.extra || []), { id, title: pending.header }];
  state.columnLayout[pending.role] = layout;
  const values = pending.preview.values || {};
  (state.workspace.items || []).forEach((item) => {
    const value = values[String(item.id)];
    if (value == null || value === "") return;
    item.extra_columns = item.extra_columns || {};
    item.extra_columns[pending.role] = { ...(item.extra_columns[pending.role] || {}), [id]: value };
  });
  state.role = pending.role;
  state.pendingAdd = null;
  syncRoleTabs();
  paintItemsTable();
  markDirty("Столбец добавлен. Сохрани в историю или сформируй Excel.");
  showToast("Столбец добавлен в конец таблицы", { kind: "ok" });
}

$("#header-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.workspace) return;
  try {
    const before = headerSnapshot(state.workspace.header_fields);
    const next = headerSnapshot(readHeaderForm());
    if (stableJson(before) === stableJson(next)) {
      return;
    }
    applyHeaderFields(readHeaderForm(), { syncItems: true });
    renderWorkspace();
    if (state.excelView) {
      await refreshExportPreview();
    }
    markDirty("Реквизиты изменены. Сохрани в историю или сформируй Excel.");
    $("#upload-status").textContent =
      "Реквизиты пока только в этом сеансе. Сохрани в историю или сформируй Excel — иначе при обновлении страницы они пропадут.";
    showToast("Реквизиты изменились", { kind: "ok" });
  } catch (err) {
    alert(`Не удалось сохранить шапку: ${err.message}`);
    showToast(`Не удалось сохранить реквизиты: ${err.message}`, { kind: "error", ms: 4500 });
  }
});

$("#btn-excel-view")?.addEventListener("click", () => {
  if (!state.workspace) {
    showToast("Сначала обработай поставку", { kind: "info" });
    return;
  }
  setExcelView(!state.excelView);
});

$("#export-preview-files")?.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-preview-file]");
  if (!tab) return;
  const next = Number(tab.dataset.previewFile);
  if (!Number.isFinite(next) || next === state.excelPreviewFile) return;
  state.excelPreviewFile = next;
  state.excelPreviewSheet = 0;
  renderExportPreview(state.excelPreviewCache);
});

$("#export-preview")?.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-preview-sheet]");
  if (!tab) return;
  const next = Number(tab.dataset.previewSheet);
  if (!Number.isFinite(next) || next === state.excelPreviewSheet) return;
  state.excelPreviewSheet = next;
  renderExportPreview(state.excelPreviewCache);
});

function historySavePayload(force = false) {
  const base = exportPayload();
  const ws = state.workspace || {};
  return {
    history_id: state.historyId || ws.history_id || ws.id,
    title: base.title,
    profile_type: base.profile_type,
    header_fields: base.header_fields,
    items: base.items,
    column_layout: base.column_layout,
    recognition: base.recognition,
    files: ws.files || [],
    status: ws.status || null,
    header_changes: ws.header_changes || [],
    header_notes: ws.header_notes || [],
    model_review: ws.model_review || null,
    verdict_run: ws.verdict_run || {},
    item_count: ws.item_count ?? (base.items || []).length,
    warning_count: ws.warning_count ?? 0,
    skipped_count: ws.skipped_count ?? 0,
    base_updated_at: state.historyUpdatedAt || null,
    force: Boolean(force),
  };
}

async function postHistorySave(hid, force = false) {
  const res = await fetch("/api/v1/history/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...historySavePayload(force), history_id: hid }),
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (res.status === 409) {
    const detail = body?.detail && typeof body.detail === "object" ? body.detail : {};
    const err = new Error(detail.message || "Конфликт сохранения");
    err.code = "history_conflict";
    err.updatedAt = detail.updated_at || "";
    throw err;
  }
  if (!res.ok) {
    let detail = text || res.statusText;
    if (body?.detail) {
      detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    }
    throw new Error(detail);
  }
  return body;
}

async function saveWorkspaceToHistory() {
  if (!state.workspace) throw new Error("Нет открытой поставки");
  const hid = state.historyId || state.workspace.history_id || state.workspace.id;
  if (!hid) throw new Error("Нет записи в истории для этой поставки");
  state.historyId = hid;
  let saved;
  try {
    saved = await postHistorySave(hid, false);
  } catch (err) {
    if (err?.code !== "history_conflict") throw err;
    const ok = window.confirm(
      "Эту поставку уже сохранил кто-то другой.\n\nОК - перезаписать своей версией.\nОтмена - оставить чужую и не сохранять."
    );
    if (!ok) throw new Error("Сохранение отменено: на сервере уже другая версия");
    saved = await postHistorySave(hid, true);
  }
  if (saved?.updated_at) state.historyUpdatedAt = saved.updated_at;
  clearDirty();
  return saved;
}

async function exportWithHistory() {
  const payload = exportPayload();
  const hid = state.historyId || state.workspace?.history_id || state.workspace?.id;
  const url = hid ? `/api/v1/history/${encodeURIComponent(hid)}/export` : "/api/v1/shipments/export";
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || res.statusText);
  }
  const blob = await res.blob();
  const zipName = `${state.workspace.title || "export"}_Excel.zip`;
  await downloadBlob(blob, zipName);
  if (hid) {
    state.historyId = hid;
    clearDirty();
  }
  return zipName;
}

async function openHistoryShipment(id) {
  if (state.dirty && !window.confirm("Есть несохранённые правки. Открыть другую поставку и потерять их?")) {
    return;
  }
  const detail = await api(`/api/v1/history/${encodeURIComponent(id)}`);
  const ws = detail.workspace;
  if (!ws || typeof ws !== "object") {
    throw new Error("В истории нет сохранённого workspace");
  }
  state.historyId = detail.id;
  state.historyUpdatedAt = detail.updated_at || null;
  state.shipmentId = ws.id || detail.id;
  state.workspace = { ...ws, history_id: detail.id, title: detail.title || ws.title };
  if (ws.column_layout && typeof ws.column_layout === "object") {
    state.columnLayout = {
      invoice: { hidden: [], extra: [], ...(ws.column_layout.invoice || {}) },
      packing: { hidden: [], extra: [], ...(ws.column_layout.packing || {}) },
      specification: { hidden: [], extra: [], ...(ws.column_layout.specification || {}) },
    };
  } else {
    state.columnLayout = emptyColumnLayout();
  }
  applyShipmentTitle(state.workspace.title, { force: true });
  setSessionLocked(true, { busy: false, buttonLabel: "Из истории" });
  clearDirty();
  renderWorkspace();
  showToast("Поставка открыта из истории", { kind: "ok" });
}

async function maybeOpenHistoryFromQuery() {
  const params = new URLSearchParams(window.location.search || "");
  const hid = (params.get("open_history") || "").trim();
  if (!hid) return;
  try {
    await openHistoryShipment(hid);
    params.delete("open_history");
    const next = params.toString();
    const url = next ? `${window.location.pathname}?${next}` : window.location.pathname;
    window.history.replaceState({}, "", url);
  } catch (err) {
    showToast(`Не удалось открыть из истории: ${humanizeClientError(err.message)}`, {
      kind: "error",
      ms: 5200,
    });
  }
}

$("#btn-save-history")?.addEventListener("click", async () => {
  const btn = $("#btn-save-history");
  if (!state.workspace) {
    showToast("Сначала обработай поставку", { kind: "info" });
    return;
  }
  btn.disabled = true;
  const prev = btn.textContent;
  btn.textContent = "Сохраняю…";
  try {
    const saved = await saveWorkspaceToHistory();
    const exports = Number(saved?.export_count || 0);
    showToast(exports > 0 ? "Сохранено в историю (Excel в архивах)" : "Сохранено в историю", { kind: "ok" });
    $("#export-result").textContent =
      exports > 0
        ? `Текущая версия и Excel-архив записаны в историю (${exports}).`
        : "Текущая версия записана в историю.";
  } catch (err) {
    showToast(`Не удалось сохранить: ${humanizeClientError(err.message)}`, { kind: "error", ms: 5200 });
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
});

$("#btn-export").addEventListener("click", async () => {
  const btn = $("#btn-export");
  const box = $("#export-result");
  if (!state.workspace) {
    box.textContent = "Сначала загрузите и обработайте документы.";
    showToast("Сначала загрузите и обработайте документы", { kind: "info" });
    return;
  }
  btn.disabled = true;
  const prevLabel = btn.textContent;
  btn.textContent = "Формирование…";
  box.textContent = "Формирование Excel…";
  showToast("Формирование Excel", { kind: "info", ms: 2200 });
  try {
    const zipName = await exportWithHistory();
    box.textContent = `Файл сохранен: ${zipName}` + (state.historyId ? " (версия записана в историю)" : "");
    showToast("Excel сформирован", { kind: "ok" });
  } catch (err) {
    box.textContent = `Ошибка экспорта: ${err.message}`;
    showToast(`Ошибка экспорта: ${humanizeClientError(err.message)}`, { kind: "error", ms: 5200 });
  } finally {
    btn.disabled = false;
    btn.textContent = prevLabel;
  }
});

$("#btn-export-sql")?.addEventListener("click", async () => {
  const btn = $("#btn-export-sql");
  const box = $("#export-result");
  if (!state.workspace) {
    box.textContent = "Сначала загрузите и обработайте документы.";
    showToast("Сначала загрузите и обработайте документы", { kind: "info" });
    return;
  }
  btn.disabled = true;
  const prevLabel = btn.textContent;
  btn.textContent = "Формирование…";
  box.textContent = "Формирование SQL…";
  try {
    const sqlName = await exportSql();
    box.textContent = `Файл сохранен: ${sqlName}`;
    showToast("SQL сформирован", { kind: "ok" });
  } catch (err) {
    box.textContent = `Ошибка экспорта: ${err.message}`;
    showToast(`Ошибка экспорта: ${humanizeClientError(err.message)}`, { kind: "error", ms: 5200 });
  } finally {
    btn.disabled = false;
    btn.textContent = prevLabel;
  }
});

async function exportSql() {
  const payload = { ...exportPayload(), format: "sql" };
  const hid = state.historyId || state.workspace?.history_id || state.workspace?.id;
  const url = hid ? `/api/v1/history/${encodeURIComponent(hid)}/export` : "/api/v1/shipments/export";
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || res.statusText);
  }
  const text = await res.text();
  const sqlName = `${state.workspace.title || "export"}.sql`;
  await downloadBlob(new Blob([text], { type: "application/sql" }), sqlName);
  return sqlName;
}

function onTitleEdited(event) {
  const value = (event.target.value || "").trim();
  if (state.workspace && value) {
    if (state.workspace.title !== value) markDirty("Название изменено. Сохрани в историю или сформируй Excel.");
    state.workspace.title = value;
  }
  const other = event.target === $("#ws-title") ? currentTitleInput() : $("#ws-title");
  if (other && document.activeElement !== other) other.value = event.target.value;
}

window.addEventListener("beforeunload", (event) => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = "";
});

currentTitleInput()?.addEventListener("input", onTitleEdited);
$("#ws-title")?.addEventListener("input", onTitleEdited);

function paintServiceStatus({ siteOk, model }) {
  const el = $("#opencode-status");
  const label = $("#opencode-status-label");
  const money = $("#opencode-status-money");
  if (!el || !label) return;
  const modelStatus = model && model.status ? model.status : "down";
  let tone = "ok";
  let text = "Сайт активен";
  let title = "Сайт отвечает";
  if (!siteOk) {
    tone = "down";
    text = "Сайт недоступен";
    title = "Нет ответа от http://…:8200. Обнови страницу или подожди пару секунд.";
  } else if (modelStatus === "ok") {
    tone = "ok";
    text = "Сайт активен";
    title = model.detail || model.title || "Сайт и модель отвечают";
  } else if (modelStatus === "busy") {
    tone = "ok";
    text = "Сайт активен · модель занята";
    title = model.detail || model.title || "Модель разбирает поставку. Это не падение сайта.";
  } else if (modelStatus === "off") {
    tone = "off";
    text = "Сайт активен · модель выкл.";
    title = model.detail || "Модель выключена в .env";
  } else if (modelStatus === "auth") {
    tone = "auth";
    text = "Сайт активен · пароль модели";
    title = model.detail || model.title || "OpenCode отклонил пароль";
  } else if (modelStatus === "credits") {
    tone = "credits";
    text = "Сайт активен · нет оплаты модели";
    title = model.detail || model.title || "Нужна оплата Zen";
  } else {
    tone = "auth";
    text = "Сайт активен · модель молчит";
    title = model.detail || model.title || "Модель на :4096 не отвечает. Обработку можно повторить.";
  }
  el.className = `model-status ${tone}`;
  label.textContent = text;
  if (money) {
    money.textContent = "";
    money.hidden = true;
  }
  el.title = title;
}

async function fetchJsonWithTimeout(url, ms) {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    window.clearTimeout(timer);
  }
}

const serviceStatus = {
  siteOk: true,
  siteFails: 0,
  model: { status: "unknown", title: "Модель не проверена" },
  inFlight: null,
};

function paintBusyModelStatus() {
  paintServiceStatus({
    siteOk: true,
    model: {
      status: "busy",
      title: "Модель занята обработкой",
      detail: "Идёт разбор поставки. Пока модель считает, индикатор не дёргаем проверкой :4096.",
    },
  });
}

async function refreshOpenCodeStatus({ force = false } = {}) {
  if (serviceStatus.inFlight) return serviceStatus.inFlight;
  serviceStatus.inFlight = (async () => {
    // Во время разбора OpenCode занят запросом с файлами и не отвечает на probe —
    // не красим индикатор в «модель молчит» / «сайт недоступен» из-за этого.
    if (processing && !force) {
      paintBusyModelStatus();
      return;
    }
    let siteOk = false;
    try {
      const site = await fetchJsonWithTimeout("/api/health", 4000);
      siteOk = Boolean(site.ok && site.data && site.data.status === "ok");
    } catch {
      siteOk = false;
    }
    if (siteOk) {
      serviceStatus.siteFails = 0;
      serviceStatus.siteOk = true;
    } else {
      serviceStatus.siteFails += 1;
      // Один сорванный опрос при живом сайте не считаем падением.
      if (serviceStatus.siteFails < 2) siteOk = serviceStatus.siteOk;
      else serviceStatus.siteOk = false;
    }
    let model = { status: "down", title: "Модель не проверена" };
    if (siteOk) {
      try {
        const probe = await fetchJsonWithTimeout("/api/health/opencode", 8000);
        if (probe.ok && probe.data) model = probe.data;
        else {
          model = {
            status: "down",
            title: probe.status === 404 ? "Сайт ещё без проверки модели" : "Модель не отвечает",
            detail: humanizeClientError((probe.data && (probe.data.detail || probe.data.title)) || `HTTP ${probe.status}`),
          };
        }
      } catch (err) {
        // Краткий обрыв связи с :4096 не затирает последний хороший статус.
        if (serviceStatus.model && serviceStatus.model.status === "ok") {
          model = {
            ...serviceStatus.model,
            title: serviceStatus.model.title || "Модель",
            detail: "Краткий обрыв проверки. Модель могла быть занята.",
          };
        } else {
          model = {
            status: "down",
            title: "Модель не отвечает",
            detail: humanizeClientError(err && err.message),
          };
        }
      }
    }
    serviceStatus.model = model;
    paintServiceStatus({ siteOk, model });
  })().finally(() => {
    serviceStatus.inFlight = null;
  });
  return serviceStatus.inFlight;
}

async function pingOpenCode() {
  const label = $("#opencode-status-label");
  if (label) label.textContent = "Проверяю…";
  await refreshOpenCodeStatus({ force: true });
}

$("#opencode-status")?.addEventListener("click", pingOpenCode);
refreshOpenCodeStatus();
setInterval(() => refreshOpenCodeStatus(), 15000);
pipeline.idle();
maybeOpenHistoryFromQuery();
window.ftApp = { state, markDirty, showToast, api, renderWorkspace };
