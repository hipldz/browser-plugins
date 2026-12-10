const colorScheme = matchMedia("(prefers-color-scheme: dark)");

function updateColorScheme() {
  chrome.runtime.sendMessage({ darkColorScheme: colorScheme.matches })
    .catch((error) => console.error("发送浏览器主题失败：", error));
}

async function watchColorScheme() {
  if (location.pathname === "/popup.html" && (await chrome.windows.getCurrent()).incognito) return;
  if (location.search !== "?browser") colorScheme.addEventListener("change", updateColorScheme);
  updateColorScheme();
}

watchColorScheme().catch((error) => console.error("读取浏览器主题失败：", error));
