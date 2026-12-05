(function () {
  const note = document.getElementById("tnved-note");
  const body = document.querySelector("#tnved-table tbody");
  const query = document.getElementById("tnved-q");
  let rows = [];

  function esc(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function paint() {
    const needle = (query.value || "").trim().toLowerCase();
    const list = rows.filter((row) => {
      if (!needle) return true;
      return [row.group, row.heading, row.heading_name, row.code, row.name, row.duty]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
    body.innerHTML = list
      .map(
        (row) => `<tr>
          <td>${esc(row.group)}</td>
          <td>${esc(row.heading)} ${esc(row.heading_name)}</td>
          <td>${esc(row.code)}</td>
          <td>${esc(row.name)}</td>
          <td>${esc(row.duty)}</td>
          <td>${row.in_tariff ? "да" : "нет"}</td>
        </tr>`
      )
      .join("");
  }

  fetch("/api/v1/tnved-draft", { credentials: "same-origin" })
    .then((response) => response.json())
    .then((data) => {
      rows = data.rows || [];
      const missing = rows.filter((row) => !row.in_tariff).length;
      note.textContent =
        `Список для оценки, в справочник ставок не записан. ${rows.length} кодов из файлов поставок, ` +
        `из них ${missing} нет в тарифе источника. Источник ${data.page}. ` +
        `Сборка тарифа ${data.built}, ставки с ${data.rates_from}, проверка на ${data.checked_on}. ` +
        `НДС на странице источника одно число ${data.vat_on_page} на весь тариф, в строки не ставил. Акциза в этих данных нет.`;
      paint();
    })
    .catch(() => {
      note.textContent = "Список не открылся.";
    });

  query.addEventListener("input", paint);
})();
