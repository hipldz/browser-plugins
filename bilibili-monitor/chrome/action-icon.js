(() => {
  const darkIcon = iconPaths("dark");
  const lightIcon = iconPaths("icon");
  const themeUrl = chrome.runtime.getURL("color-scheme.html");
  const browserThemeUrl = `${themeUrl}?browser`;
  const popupUrl = chrome.runtime.getURL("popup.html");
  const preferenceKey = "toolbarColorScheme";
  const browserThemeReadKey = "toolbarBrowserThemeRead";
  let themeTab;

  function iconPaths(prefix) {
    return {
      16: chrome.runtime.getURL(`icons/${prefix}16.png`),
      48: chrome.runtime.getURL(`icons/${prefix}48.png`),
      128: chrome.runtime.getURL(`icons/${prefix}128.png`),
    };
  }

  function reportError(error) {
    console.error("更新工具栏图标失败：", error);
  }

  function setDefaultIcon(preference) {
    const dark = preference.browserDark ?? preference.systemDark;
    return chrome.action.setIcon({ path: dark ? darkIcon : lightIcon });
  }

  let iconUpdate = chrome.storage.local.get(preferenceKey).then((saved) => {
    if (saved[preferenceKey]) return setDefaultIcon(saved[preferenceKey]);
  }).catch(reportError);

  async function saveColorScheme(dark, fromWindow) {
    const { [preferenceKey]: preference = {} } = await chrome.storage.local.get(preferenceKey);
    if (fromWindow) {
      // 当 Chrome 窗口与系统配色不同时，以窗口配色为准。
      preference.browserDark = preference.systemDark === dark ? null : dark;
    } else {
      preference.systemDark = dark;
    }
    await chrome.storage.local.set({ [preferenceKey]: preference });
    await setDefaultIcon(preference);
  }

  function closeThemeTab(request, tabId) {
    if (themeTab !== request) return;
    themeTab = undefined;
    return chrome.tabs.remove(tabId).catch(() => {});
  }

  async function saveBrowserTheme(dark, tabId, request) {
    if ((await request)?.id !== tabId || themeTab !== request) return;
    try {
      await saveColorScheme(dark, true);
      await chrome.storage.session.set({ [browserThemeReadKey]: true });
    } finally {
      await closeThemeTab(request, tabId);
    }
  }

  // 隐私窗口使用独立的标签页图标，普通窗口使用浏览器主题对应的默认图标。
  function updateIncognitoIcon(tab) {
    if (!tab?.incognito || !Number.isInteger(tab.id)) return;
    // 标签页可能在图标解码期间关闭。
    return chrome.action.setIcon({ tabId: tab.id, path: darkIcon }).catch((error) => {
      if (!error.message.startsWith("No tab with id:")) reportError(error);
    });
  }

  chrome.tabs.onActivated.addListener(({ tabId }) => {
    chrome.tabs.get(tabId).then(updateIncognitoIcon, () => {});
  });

  chrome.tabs.onUpdated.addListener((_tabId, change, tab) => {
    if (change.status === "complete") updateIncognitoIcon(tab);
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const dark = message?.darkColorScheme;
    if (typeof dark !== "boolean") return;
    const tabId = sender.tab?.id;
    if (sender.url === browserThemeUrl && !sender.tab?.incognito && Number.isInteger(tabId)) {
      const request = themeTab;
      iconUpdate = iconUpdate.then(() => saveBrowserTheme(dark, tabId, request)).catch(reportError);
    } else if (sender.url === themeUrl || sender.url === popupUrl) {
      iconUpdate = iconUpdate.then(() => saveColorScheme(dark, sender.url === popupUrl)).catch(reportError);
    } else {
      return;
    }
    sendResponse();
  });

  async function openBrowserThemeTab() {
    const saved = await chrome.storage.session.get(browserThemeReadKey);
    if (saved[browserThemeReadKey]) return;
    const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
    const window = windows.find((candidate) => !candidate.incognito);
    if (!window) return;
    return chrome.tabs.create({ windowId: window.id, url: browserThemeUrl, active: false });
  }

  // 离屏页面读取系统配色。Chrome 单独设置的配色需要在普通窗口中读取一次。
  function readBrowserTheme() {
    if (themeTab || !chrome.storage.session) return;
    const request = openBrowserThemeTab();
    themeTab = request;
    request.then((tab) => {
      if (!tab) {
        themeTab = undefined;
        return;
      }
      // 即使页面未能上报，也关闭临时标签页。
      setTimeout(() => closeThemeTab(request, tab.id), 4000);
    }).catch((error) => {
      themeTab = undefined;
      reportError(error);
    });
  }

  async function openThemeDocument() {
    const reason = chrome.offscreen?.Reason?.MATCH_MEDIA;
    if (!reason) return;

    const exists = chrome.runtime.getContexts
      ? (await chrome.runtime.getContexts({
          contextTypes: ["OFFSCREEN_DOCUMENT"],
          documentUrls: [themeUrl],
        })).length > 0
      : (await clients.matchAll()).some((client) => client.url === themeUrl);
    if (exists) return;

    await chrome.offscreen.createDocument({
      url: themeUrl,
      reasons: [reason],
      justification: "Watch the browser color scheme for the toolbar icon.",
    });
  }

  chrome.tabs.query({ active: true })
    .then((tabs) => Promise.all(tabs.map(updateIncognitoIcon)))
    .catch(reportError);
  openThemeDocument().catch(reportError);

  chrome.runtime.onStartup.addListener(readBrowserTheme);
  chrome.windows.onCreated.addListener((window) => {
    if (window.type === "normal" && !window.incognito) readBrowserTheme();
  });
  readBrowserTheme();
})();
