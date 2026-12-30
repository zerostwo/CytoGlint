"use strict";

// The owner uses unprefixed studio preferences. Follow the same 07:00–19:00
// light interval in Auto mode, including when a different tab changes theme.
const root = document.documentElement;
function refreshTheme() {
  let mode;
  try { mode = localStorage.getItem("flowforge.web.studio.theme.v1"); } catch { /* Auto */ }
  const hour = new Date().getHours();
  root.dataset.theme = mode === "Dark" || (mode !== "Light" && (hour < 7 || hour >= 19)) ? "dark" : "light";
}
refreshTheme();
window.addEventListener("storage", refreshTheme);
document.addEventListener("visibilitychange", refreshTheme);
window.setInterval(refreshTheme, 30000);

function selectPage() {
  const page = location.hash.slice(1);
  root.dataset.page = ["users","invites","settings"].includes(page) ? page : root.dataset.start;
}
selectPage();

document.addEventListener("DOMContentLoaded", () => {
  const language = document.querySelector("header [lang]");
  function navigate() {
    selectPage();
    const hash = "#" + root.dataset.page;
    language.hash = hash;
    for (const link of document.querySelectorAll("nav a")) {
      if (link.hash === hash) link.setAttribute("aria-current","page");
      else link.removeAttribute("aria-current");
    }
  }
  navigate();
  window.addEventListener("hashchange", navigate);
  const search = document.querySelector("#users input[type=search]");
  const rows = Array.from(document.querySelectorAll("#users tbody tr"));
  const empty = document.querySelector("#users .empty");
  search.parentElement.hidden = false;
  const filterUsers = () => {
    const query = search.value.trim().toLowerCase();
    for (const row of rows) row.hidden = !row.cells[0].textContent.toLowerCase().includes(query);
    empty.hidden = rows.some(row => !row.hidden);
  };
  search.addEventListener("input", filterUsers);
  filterUsers();

  for (const form of document.querySelectorAll("form[data-confirm]")) {
    form.addEventListener("submit", event => {
      if (!window.confirm(form.dataset.confirm)) event.preventDefault();
    });
  }

  const code = document.getElementById("invite-code");
  if (code) {
    const copy = document.getElementById("copy-code");
    const status = document.getElementById("copy-result");
    const zh = document.documentElement.lang === "zh-CN";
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
    document.querySelector("#issued .done").addEventListener("click", event => {
      event.preventDefault();
      forget();
      location.replace(event.currentTarget.href);
    });
    window.addEventListener("hashchange", () => {
      if (root.dataset.page !== "invites") forget();
    });
  }
});
