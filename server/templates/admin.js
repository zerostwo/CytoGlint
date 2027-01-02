"use strict";

// The owner uses unprefixed studio preferences. Follow the same 07:00–19:00
// light interval in Auto mode, including when a different tab changes theme.
const root = document.documentElement;
function refreshTheme() {
  let mode;
  try {
    mode = localStorage.getItem("flowforge.web.studio.theme.v1");
  } catch {
    /* Auto */
  }
  const hour = new Date().getHours();
  root.dataset.theme =
    mode === "Dark" || (mode !== "Light" && (hour < 7 || hour >= 19)) ? "dark" : "light";
}
refreshTheme();
window.addEventListener("storage", refreshTheme);
document.addEventListener("visibilitychange", refreshTheme);
window.setInterval(refreshTheme, 30000);

function selectPage() {
  const page = location.hash.slice(1);
  root.dataset.page = ["overview", "users", "invites", "settings"].includes(page)
    ? page
    : root.dataset.start;
}
selectPage();

document.addEventListener("DOMContentLoaded", () => {
  const zh = root.lang === "zh-CN";
  const language = document.querySelector("header [lang]");
  const dialog = document.getElementById("account");
  const nav = Array.from(document.querySelectorAll("nav a"));
  function navigate(event) {
    selectPage();
    const hash = "#" + root.dataset.page;
    language.hash = hash;
    for (const link of nav) {
      if (link.hash === hash) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    if (event) {
      dialog.close();
      const notice = document.querySelector(".notice");
      if (notice) notice.hidden = true;
      window.scrollTo(0, 0);
    }
  }
  navigate();
  window.addEventListener("hashchange", navigate);
  document.querySelectorAll("[data-new]").forEach((link) =>
    link.addEventListener("click", () => {
      requestAnimationFrame(() => document.querySelector(".generator input[name=days]")?.focus());
    }),
  );

  function directory(id) {
    const pane = document.getElementById(id);
    const controls = pane.querySelector(".filters");
    const search = controls.querySelector("input");
    const filter = controls.querySelector("[data-status]");
    const order = controls.querySelector("[data-sort]");
    const body = pane.querySelector("tbody");
    const rows = Array.from(body.rows, (row) => ({
      row,
      text: row.dataset.search.toLowerCase(),
      tags: row.dataset.tags.split(" "),
    }));
    if (!rows.length) return;
    const empty = pane.querySelector(".empty");
    const pager = pane.querySelector(".pager");
    const prev = pager.querySelector("[data-prev]");
    const next = pager.querySelector("[data-next]");
    controls.hidden = false;
    const length = 20;
    let start = 0;
    function render() {
      const query = search.value.trim().toLowerCase();
      const key = order.value;
      const status = filter.value;
      const matches = rows.filter(({ text, tags }) =>
        text.includes(query) && (!status || tags.includes(status)),
      );
      if (key) matches.sort((a, b) => Number(b.row.dataset[key]) - Number(a.row.dataset[key]));
      const count = matches.length;
      body.replaceChildren(...matches.slice(start, start + length).map(({ row }) => row));
      empty.hidden = count !== 0;
      pager.hidden = count === 0;
      const end = Math.min(start + length, count);
      pager.querySelector("span").textContent =
        start +
        1 +
        "–" +
        end +
        " / " +
        count +
        (rows.length === count
          ? ""
          : zh
            ? "（共 " + rows.length + " 条）"
            : " of " + rows.length + " total");
      prev.hidden = next.hidden = count <= length;
      prev.disabled = !start;
      next.disabled = end === count;
    }
    function reset(status = "", sort = "") {
      search.value = "";
      filter.value = status;
      order.value = sort;
      start = 0;
      render();
    }
    document.querySelectorAll('[data-filter][href="#' + id + '"]').forEach((link) => {
      link.addEventListener("click", () => reset(link.dataset.filter, link.dataset.order));
    });
    controls.addEventListener("input", () => {
      start = 0;
      render();
    });
    pane.querySelector("[data-clear]").addEventListener("click", () => {
      reset();
      search.focus();
    });
    function move(delta) {
      start += delta;
      render();
      controls.scrollIntoView({ block: "start" });
    }
    prev.addEventListener("click", () => move(-length));
    next.addEventListener("click", () => move(length));
    render();
  }
  const users = new Map(
    Array.from(document.querySelectorAll("tr[data-uid]"), (row) => [row.dataset.uid, row]),
  );
  dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
  for (const button of document.querySelectorAll("[data-detail]")) {
    button.addEventListener("click", () => {
      const row = users.get(button.dataset.detail);
      if (!row) return;
      const { uid, tags, quota, search } = row.dataset;
      const action = tags.includes("disabled") ? "enable" : "disable";
      const info = {
        ...row.dataset,
        last: row.cells[3].textContent,
        duration: row.cells[5].textContent,
      };
      dialog.querySelector("h2").textContent = search;
      dialog
        .querySelector("[data-badge]")
        .replaceChildren(row.querySelector(".status").cloneNode(true));
      dialog
        .querySelector("[data-usage]")
        .replaceChildren(row.querySelector(".usage").cloneNode(true));
      dialog
        .querySelectorAll("[data-field]")
        .forEach((field) => (field.textContent = info[field.dataset.field]));
      dialog.querySelectorAll("input[name=uid]").forEach((field) => (field.value = uid));
      dialog.querySelector("#user-quota").value = quota;
      dialog
        .querySelectorAll("[data-when]")
        .forEach((element) => (element.hidden = element.dataset.when !== action));
      dialog.querySelector(".quota").hidden = dialog.querySelector(".access").hidden =
        uid === "owner";
      dialog.showModal();
      dialog.scrollTop = 0;
    });
  }

  for (const form of document.querySelectorAll("form[data-confirm]")) {
    form.addEventListener("submit", (event) => {
      if (!window.confirm(form.dataset.confirm)) event.preventDefault();
    });
  }

  // Index every account and bind actions before paging detaches any rows.
  directory("users");
  directory("invites");

  const code = document.getElementById("invite-code");
  if (code) {
    const copy = document.getElementById("copy-code");
    const status = document.getElementById("copy-result");
    copy.hidden = false;
    code.addEventListener("click", () => code.select());
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.value);
        status.textContent = zh ? "已复制" : "Copied";
      } catch {
        code.focus();
        code.select();
        status.textContent = zh ? "请手动复制已选代码。" : "Copy the selected code manually.";
      }
    });
    // Leave the issue result via a fresh GET. Do not leave a POST in the
    // history that prompts to regenerate an invitation on Back or Reload.
    const forget = () => {
      code.value = "";
      code.defaultValue = "";
      document.getElementById("issued").hidden = true;
    };
    window.addEventListener("pagehide", forget);
    document.querySelector("#issued .done").addEventListener("click", (event) => {
      event.preventDefault();
      forget();
      location.replace(event.currentTarget.href);
    });
    window.addEventListener("hashchange", () => {
      if (root.dataset.page !== "invites") {
        forget();
        const next = new URL(document.querySelector("#issued .done").href);
        next.hash = root.dataset.page;
        location.replace(next.href);
      }
    });
  }
});
