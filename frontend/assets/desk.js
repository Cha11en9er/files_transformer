/* Фирма, курс, акцепт и разрешительные на открытой поставке. Excel не трогает. */
(function () {
  const $ = (sel) => document.querySelector(sel);
  let loadedFor = "";
  let firms = [];
  let templates = [];

  function app() {
    return window.ftApp || null;
  }

  function esc(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/"/g, "&quot;");
  }

  function currencyCode(header) {
    const raw = String((header || {}).currency || "").toUpperCase();
    if (raw.includes("EUR") || raw.includes("€")) return "EUR";
    if (raw.includes("CNY") || raw.includes("RMB") || raw.includes("YUAN")) return "CNY";
    if (raw.includes("GBP")) return "GBP";
    if (raw.includes("RUB") || raw.includes("РУБ")) return "RUB";
    if (raw.includes("USD") || raw.includes("US$") || raw.includes("$")) return "USD";
    const match = raw.match(/[A-Z]{3}/);
    return match ? match[0] : "USD";
  }

  function fillSelect(select, rows, selected, empty) {
    if (!select) return;
    const options = [`<option value="">${empty}</option>`].concat(
      rows.map((row) => `<option value="${esc(row.id)}">${esc(row.name)}</option>`)
    );
    select.innerHTML = options.join("");
    select.value = selected || "";
  }

  function setStatus(text) {
    const node = $("#desk-status");
    if (node) node.textContent = text || "";
  }

  async function loadMeta(id) {
    const host = app();
    const [firmBody, saved, templateBody, permitBody] = await Promise.all([
      host.api("/api/v1/firms"),
      host.api(`/api/v1/history/${encodeURIComponent(id)}/classification`),
      host.api("/api/v1/doc-templates"),
      host.api(`/api/v1/history/${encodeURIComponent(id)}/permits`),
    ]);
    firms = firmBody.items || [];
    templates = templateBody.items || [];
    fillSelect($("#desk-firm"), firms, saved.firm_id, "не привязана");
    fillSelect($("#desk-template"), templates, saved.template_id, "не выбран");
    const basis = $("#desk-basis");
    if (basis) basis.value = saved.rate_basis || "";
    const date = $("#desk-rate-date");
    if (date) date.value = saved.rate_date || "";
    const rate = $("#desk-rate-value");
    if (rate) {
      rate.textContent = saved.rate_value
        ? `${saved.rate_value} ${saved.rate_code || ""} на ${saved.rate_date || "дату"}`
        : "Курс ещё не взят";
    }
    paintPermits(id, permitBody.items || []);
    paintStatus(saved.accept_status, saved.review);
  }

  function paintStatus(status, review) {
    const labels = { review: "проверка", rework: "доработка", accepted: "акцептован" };
    const problems = review && review.problem_count ? `, замечаний ${review.problem_count}` : "";
    setStatus(`Статус: ${labels[status] || "не отмечен"}${problems}`);
    const buttons = { review: "#desk-review", rework: "#desk-rework", accepted: "#desk-accept" };
    Object.entries(buttons).forEach(([key, selector]) => {
      const button = $(selector);
      if (!button) return;
      button.setAttribute("aria-pressed", status === key ? "true" : "false");
    });
  }

  function paintLines(review) {
    const box = $("#desk-lines");
    if (!box) return;
    const lines = (review && review.lines) || [];
    if (!lines.length) {
      box.innerHTML = `<p class="hint">В поставке нет товарных строк для проверки кодов.</p>`;
      return;
    }
    box.innerHTML = lines
      .map((line) => {
        const mark = line.problem ? `<span class="desk-bad">${esc(line.problem)}</span>` : `<span class="desk-ok">ставка есть</span>`;
        const rates = [line.duty, line.vat, line.excise].filter(Boolean).join(" · ");
        return `<article class="desk-line${line.problem ? " is-bad" : ""}" data-index="${line.index}">
          <p><b>${esc(line.article || line.description || "строка")}</b> · код ${esc(line.hs_code || "—")} ${mark}</p>
          <p class="field-note">${esc(rates || "пошлина, НДС и акциз пустые")}</p>
          <button type="button" class="btn tiny" data-desk-find data-index="${line.index}">Найти в архиве</button>
          <div class="desk-hits" data-hits="${line.index}"></div>
        </article>`;
      })
      .join("");
  }

  function paintPermits(id, items) {
    const box = $("#desk-permits");
    if (!box) return;
    if (!items.length) {
      box.innerHTML = "";
      return;
    }
    box.innerHTML = items
      .map(
        (file) => `<p class="history-file-row"><a href="/api/v1/history/${encodeURIComponent(id)}/permits/${encodeURIComponent(file.name)}">${esc(file.name)}</a>
          <button type="button" class="btn tiny danger" data-permit-del data-name="${esc(file.name)}">Удалить</button></p>`
      )
      .join("");
  }

  async function refreshDesk() {
    const host = app();
    const panel = $("#desk");
    if (!host || !panel) return;
    const id = host.state.historyId;
    if (!id || !host.state.workspace) {
      panel.hidden = true;
      loadedFor = "";
      return;
    }
    panel.hidden = false;
    try {
      if (loadedFor !== id) {
        loadedFor = id;
        await loadMeta(id);
      }
      const review = await host.api(`/api/v1/history/${encodeURIComponent(id)}/classification/check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: host.state.workspace.items || [] }),
      });
      paintLines(review);
    } catch (err) {
      setStatus(err.message || "Панель не открылась");
    }
  }

  window.ftRefreshDesk = () => {
    refreshDesk();
  };

  async function saveDesk() {
    const host = app();
    const id = host && host.state.historyId;
    if (!id) return;
    const basis = $("#desk-basis").value;
    const on = $("#desk-rate-date").value;
    const code = currencyCode(host.state.workspace.header_fields);
    let rateValue = "";
    let rateCode = "";
    if (basis && on && code !== "RUB") {
      const quote = await host.api(`/api/v1/cbr?currency=${encodeURIComponent(code)}&on=${encodeURIComponent(on)}`);
      rateValue = String(quote.text || quote.per_unit || "");
      rateCode = quote.currency || code;
      $("#desk-rate-value").textContent = `${rateValue} ₽ за 1 ${rateCode}, дата ${quote.date}`;
    } else if (basis && code === "RUB") {
      rateValue = "1";
      rateCode = "RUB";
      $("#desk-rate-value").textContent = "Валюта уже рубли, курс 1";
    }
    await host.api(`/api/v1/history/${encodeURIComponent(id)}/firm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ firm_id: $("#desk-firm").value }),
    });
    const saved = await host.api(`/api/v1/history/${encodeURIComponent(id)}/classification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rate_basis: basis,
        rate_date: on,
        rate_value: rateValue,
        rate_code: rateCode,
        template_id: $("#desk-template").value,
      }),
    });
    paintStatus(saved.accept_status, saved.review);
    host.showToast("Фирма и курс записаны", { kind: "ok" });
  }

  async function setAccept(status) {
    const host = app();
    const id = host && host.state.historyId;
    if (!id) return;
    if (host.state.dirty) {
      host.showToast("Сначала сохрани поставку в историю: акцепт смотрит сохранённые строки", { kind: "info", ms: 5000 });
      return;
    }
    const saved = await host.api(`/api/v1/history/${encodeURIComponent(id)}/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    paintStatus(saved.accept_status, saved.review);
    paintLines(saved.review);
    host.showToast(status === "accepted" ? "Инвойс акцептован" : "Статус записан", { kind: "ok" });
  }

  function lineOf(index) {
    const items = app().state.workspace.items || [];
    return items[index] || {};
  }

  $("#desk")?.addEventListener("click", async (event) => {
    const host = app();
    if (!host) return;
    const id = host.state.historyId;
    try {
      if (event.target.closest("#desk-save")) {
        await saveDesk();
        return;
      }
      if (event.target.closest("#desk-review")) {
        await setAccept("review");
        return;
      }
      if (event.target.closest("#desk-rework")) {
        await setAccept("rework");
        return;
      }
      if (event.target.closest("#desk-accept")) {
        await setAccept("accepted");
        return;
      }
      const find = event.target.closest("[data-desk-find]");
      if (find) {
        const index = Number(find.dataset.index);
        const item = lineOf(index);
        const customs = item.customs_data || {};
        const found = await host.api("/api/v1/archive/match", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            article: item.article || "",
            model: item.model || customs.model || "",
            description: customs.description_ru || customs.description || "",
            hs_code: customs.hs_code || customs.tnved_code || "",
            exclude_id: id,
          }),
        });
        const box = document.querySelector(`[data-hits="${index}"]`);
        const hits = found.items || [];
        if (!box) return;
        box.innerHTML = hits.length
          ? hits
              .map(
                (hit) => `<p>${esc(hit.title)} · ${esc(hit.article)} · код ${esc(hit.hs_code || "—")}
                  <button type="button" class="btn tiny" data-desk-apply data-index="${index}" data-code="${esc(hit.hs_code)}">Подставить</button></p>`
              )
              .join("")
          : `<p class="field-note">В архиве совпадений нет.</p>`;
        return;
      }
      const apply = event.target.closest("[data-desk-apply]");
      if (apply) {
        const index = Number(apply.dataset.index);
        const item = lineOf(index);
        if (!item.customs_data) item.customs_data = {};
        item.customs_data.hs_code = apply.dataset.code || "";
        host.markDirty("Код подставлен из архива. Сохрани поставку, чтобы он остался.");
        host.renderWorkspace();
        return;
      }
      const del = event.target.closest("[data-permit-del]");
      if (del) {
        await host.api(`/api/v1/history/${encodeURIComponent(id)}/permits/${encodeURIComponent(del.dataset.name)}`, {
          method: "DELETE",
        });
        const permitBody = await host.api(`/api/v1/history/${encodeURIComponent(id)}/permits`);
        paintPermits(id, permitBody.items || []);
      }
    } catch (err) {
      setStatus(err.message || "Не сохранилось");
      host.showToast(err.message || "Не сохранилось", { kind: "error", ms: 5200 });
    }
  });

  $("#desk-permit-file")?.addEventListener("change", async (event) => {
    const host = app();
    const file = event.target.files && event.target.files[0];
    const id = host && host.state.historyId;
    if (!file || !id) return;
    const body = new FormData();
    body.append("file", file, file.name);
    try {
      await host.api(`/api/v1/history/${encodeURIComponent(id)}/permits`, { method: "POST", body });
      const permitBody = await host.api(`/api/v1/history/${encodeURIComponent(id)}/permits`);
      paintPermits(id, permitBody.items || []);
      host.showToast("Файл приложен", { kind: "ok" });
    } catch (err) {
      host.showToast(err.message || "Файл не принят", { kind: "error", ms: 5200 });
    }
    event.target.value = "";
  });
})();
