const $ = (sel) => document.querySelector(sel);

function esc(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;");
}

async function api(path, options = {}) {
  const res = await fetch(path, { credentials: "same-origin", ...options });
  const text = await res.text();
  let body = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { detail: text };
    }
  }
  if (!res.ok) throw new Error(body.detail || res.statusText);
  return body;
}

function rows(items, paint) {
  if (!items.length) return `<p class="history-empty">Пока пусто.</p>`;
  return items.map(paint).join("");
}

async function loadFirms() {
  const data = await api("/api/v1/firms");
  $("#firm-list").innerHTML = rows(data.items || [], (firm) => {
    const mail = firm.email ? ` · ${esc(firm.email)}` : "";
    return `<p class="history-file-row">${esc(firm.name)}${mail}
      <button type="button" class="btn tiny danger" data-firm-del="${esc(firm.id)}">Удалить</button></p>`;
  });
}

async function loadRates() {
  const data = await api("/api/v1/duty-rates");
  $("#rate-list").innerHTML = rows(data.items || [], (rate) => {
    return `<p class="history-file-row">${esc(rate.code)} · пошлина ${esc(rate.duty || "—")} · НДС ${esc(rate.vat || "—")} · акциз ${esc(rate.excise || "—")}
      <button type="button" class="btn tiny danger" data-rate-del="${esc(rate.code)}">Удалить</button></p>`;
  });
}

async function loadTemplates() {
  const data = await api("/api/v1/doc-templates");
  $("#tpl-list").innerHTML = rows(data.items || [], (tpl) => {
    return `<p class="history-file-row">${esc(tpl.name)}${tpl.cargo_note ? ` · ${esc(tpl.cargo_note)}` : ""}</p>`;
  });
}

$("#firm-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/v1/firms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: $("#firm-name").value, email: $("#firm-email").value }),
    });
    $("#firm-name").value = "";
    $("#firm-email").value = "";
    await loadFirms();
  } catch (err) {
    alert(err.message);
  }
});

$("#rate-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/v1/duty-rates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: $("#rate-code").value,
        duty: $("#rate-duty").value,
        vat: $("#rate-vat").value,
        excise: $("#rate-excise").value,
      }),
    });
    $("#rate-form").reset();
    await loadRates();
  } catch (err) {
    alert(err.message);
  }
});

$("#template-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/v1/doc-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: $("#tpl-name").value,
        cargo_note: $("#tpl-cargo").value,
        header_text: $("#tpl-header").value,
        footer_text: $("#tpl-footer").value,
      }),
    });
    $("#template-form").reset();
    $("#tpl-note").textContent = "";
    await loadTemplates();
  } catch (err) {
    $("#tpl-note").textContent = err.message;
  }
});

document.body.addEventListener("click", async (event) => {
  const firm = event.target.closest("[data-firm-del]");
  const rate = event.target.closest("[data-rate-del]");
  try {
    if (firm) {
      await api(`/api/v1/firms/${encodeURIComponent(firm.dataset.firmDel)}`, { method: "DELETE" });
      await loadFirms();
    }
    if (rate) {
      await api(`/api/v1/duty-rates/${encodeURIComponent(rate.dataset.rateDel)}`, { method: "DELETE" });
      await loadRates();
    }
  } catch (err) {
    alert(err.message);
  }
});

Promise.all([loadFirms(), loadRates(), loadTemplates()]).catch((err) => {
  $("#tpl-note").textContent = err.message;
});
