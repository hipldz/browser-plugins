importScripts("function.js", "/action-icon.js");

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "llm_translate_contextmenu",
    title: "翻译选中的文本(LLM Translation)",
    contexts: ["selection"],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "llm_translate_contextmenu" && tab?.id != null) {
    return translateText(tab.id, info.selectionText, info.frameId);
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command === "llm_translate_shortcut") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id != null) await translateText(tab.id);
  }
});

async function translateText(tabId, menuSelection, frameId = 0) {
  const requestId = crypto.randomUUID();
  let hasLoader = false;
  try {
    const { replaceText = false } = await getStorageData(["replaceText"]);
    const selectedText = !replaceText && menuSelection
      ? menuSelection
      : await executeInTab(tabId, getSelectedText, [], frameId);
    if (!selectedText?.trim()) return;

    try {
      await executeInTab(tabId, showLoadingIndicator, [requestId], frameId);
      hasLoader = true;
    } catch (error) {
      // 右键菜单可以提供选中文本，即使扩展无法访问其所在的内嵌框架。
      if (replaceText) throw error;
    }
    if (!replaceText) {
      await executeInTab(tabId, showTranslationCard, [requestId]);
    }

    const result = await fetchInServiceWorker(selectedText);
    if (!replaceText) {
      await executeInTab(tabId, showTranslationCard, [requestId, result]);
    } else if (result.text) {
      await executeInTab(tabId, replaceSelectedText, [requestId, selectedText, result.text], frameId);
    } else if (await executeInTab(tabId, removeLoader, [requestId], frameId)) {
      await executeInTab(tabId, showTranslationCard, [requestId, result, true]);
    }
  } catch (error) {
    console.error("网页翻译失败：", error);
  } finally {
    if (hasLoader) {
      await executeInTab(tabId, removeLoader, [requestId], frameId).catch(() => {});
    }
  }
}

async function executeInTab(tabId, func, args = [], frameId = 0) {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func,
    args,
  });
  return injection?.result;
}

// 推理请求可能超过 Chrome Service Worker 的空闲时限。
async function fetchInServiceWorker(text) {
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 25_000);
  try {
    return await fetchLLM(text);
  } finally {
    clearInterval(keepAlive);
  }
}

function showLoadingIndicator(requestId) {
  document.getElementById("temporary-selection-style")?.remove();
  const style = document.createElement("style");
  style.id = "temporary-selection-style";
  style.dataset.requestId = requestId;
  style.textContent = `
    ::selection {
      background-color: #ffe36c !important;
      color: #181818 !important;
    }
    @media (prefers-color-scheme: dark) {
      ::selection {
        background-color: #674913 !important;
        color: #fff1bd !important;
      }
    }
  `;
  document.head.append(style);
}

function removeLoader(requestId) {
  const style = document.getElementById("temporary-selection-style");
  if (style?.dataset.requestId === requestId) {
    style.remove();
    return true;
  }
  return false;
}

function getSelectedText() {
  const activeElement = document.activeElement;
  if (activeElement?.matches("input, textarea")) {
    return activeElement.value.substring(
      activeElement.selectionStart,
      activeElement.selectionEnd
    );
  }
  return window.getSelection()?.toString();
}

function replaceSelectedText(requestId, original, translation) {
  const style = document.getElementById("temporary-selection-style");
  if (style?.dataset.requestId !== requestId) return;

  const activeElement = document.activeElement;
  if (activeElement?.matches("input, textarea")) {
    const { selectionStart, selectionEnd, value } = activeElement;
    if (value.substring(selectionStart, selectionEnd) !== original) return;
    activeElement.value =
      value.substring(0, selectionStart) + translation + value.substring(selectionEnd);
    activeElement.setSelectionRange(selectionStart, selectionStart + translation.length);
    activeElement.dispatchEvent(new Event("input", { bubbles: true }));
    activeElement.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }

  const selection = window.getSelection();
  if (selection?.rangeCount && selection.toString() === original) {
    const range = selection.getRangeAt(0);
    range.deleteContents();
    range.insertNode(document.createTextNode(translation));
  }
}

function showTranslationCard(requestId, result, create = !result) {
  const cardId = "llm_translate_div";
  let host = document.getElementById(cardId);

  if (create) {
    host?.remove();
    host = document.createElement("div");
    host.id = cardId;
    host.dataset.requestId = requestId;
    host.lang = "zh-CN";
    const shadow = host.attachShadow({ mode: "open" });

    const css = `
      :host {
        all: initial;
        position: fixed !important;
        inset: 20px 16px auto auto !important;
        z-index: 2147483647 !important;
        width: min(380px, calc(100vw - 32px)) !important;
        max-width: none !important;
        max-height: none !important;
        overflow: visible !important;
        margin: 0 !important;
        padding: 0 !important;
        border: 0 !important;
        background: transparent !important;
        color-scheme: light dark !important;
        transform: none !important;
      }
      .card {
        --border: #d5deeb;
        --surface: #fff;
        --bubble: #eef4ff;
        --text: #192637;
        --muted: #52627a;
        --accent: #245ab2;
        --error: #a02030;
        --shadow: #1f344c33;
        position: relative;
        display: flex;
        flex-direction: column;
        box-sizing: border-box;
        max-height: min(480px, calc(100vh - 36px));
        padding: 12px;
        border: 1px solid var(--border);
        border-radius: 16px;
        background: var(--surface);
        box-shadow: 0 10px 28px var(--shadow);
        color: var(--text);
        text-align: left;
        font: 14px/1.5 system-ui, sans-serif;
      }
      .card::before {
        position: absolute;
        top: -6px;
        right: 22px;
        width: 10px;
        height: 10px;
        transform: rotate(45deg);
        border-top: 1px solid var(--border);
        border-left: 1px solid var(--border);
        background: var(--surface);
        content: "";
      }
      .header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
        margin-bottom: 8px;
      }
      strong {
        margin-right: auto;
        color: var(--muted);
        font-size: 13px;
      }
      button {
        min-height: 28px;
        padding: 0 8px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--accent);
        font: inherit;
        font-size: 12px;
        cursor: pointer;
      }
      button:disabled {
        visibility: hidden;
      }
      button:hover, button:focus-visible {
        background: var(--bubble);
      }
      button:focus-visible, .message:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
      .close {
        color: var(--muted);
        font-size: 20px;
        line-height: 1;
      }
      .message {
        margin: 0;
        padding: 10px 12px;
        overflow: auto;
        overscroll-behavior: contain;
        border-radius: 12px;
        background: var(--bubble);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        unicode-bidi: plaintext;
        user-select: text;
      }
      .message[data-state="pending"] { color: var(--muted); }
      .message[data-state="error"] { color: var(--error); }
      .message::selection {
        background-color: #ffe36c;
        color: #181818;
      }
      @media (prefers-color-scheme: dark) {
        .message::selection {
          background-color: #674913;
          color: #fff1bd;
        }
        .card {
          --border: #46536b;
          --surface: #171f2d;
          --bubble: #253348;
          --text: #f0f4fb;
          --muted: #b9c7dc;
          --accent: #a9c9ff;
          --error: #ffb4bb;
          --shadow: #0008;
        }
      }
    `;

    if ("adoptedStyleSheets" in shadow) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      shadow.adoptedStyleSheets = [sheet];
    } else {
      const style = document.createElement("style");
      style.textContent = css;
      shadow.append(style);
    }

    const card = document.createElement("section");
    card.className = "card";
    card.setAttribute("aria-labelledby", "translation-title");
    const header = document.createElement("div");
    header.className = "header";
    const title = document.createElement("strong");
    title.id = "translation-title";
    title.textContent = "LLM 翻译";

    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "copy";
    copy.textContent = "复制";
    copy.disabled = true;

    const close = document.createElement("button");
    close.type = "button";
    close.className = "close";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭翻译卡片");
    close.addEventListener("click", () => host.remove());

    const message = document.createElement("div");
    message.className = "message";
    message.tabIndex = 0;
    message.setAttribute("role", "status");
    message.dataset.state = "pending";
    message.textContent = "正在翻译…";

    let copyFeedbackTimer;
    copy.addEventListener("click", async () => {
      clearTimeout(copyFeedbackTimer);
      try {
        await navigator.clipboard.writeText(message.textContent);
        copy.textContent = "已复制";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(message);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        copy.textContent = "请手动复制";
      }
      copyFeedbackTimer = setTimeout(() => {
        copy.textContent = "复制";
      }, 2500);
    });

    header.append(title, copy, close);
    card.append(header, message);
    shadow.append(card);
    document.documentElement.append(host);

    if (typeof host.showPopover === "function") {
      host.setAttribute("popover", "manual");
      host.showPopover();
      if (!host.matches(":popover-open")) {
        host.removeAttribute("popover");
      }
    }
  }

  if (result && host?.dataset.requestId === requestId) {
    const message = host.shadowRoot.querySelector(".message");
    message.dataset.state = result.error ? "error" : "result";
    message.textContent = result.text ?? result.error;
    host.shadowRoot.querySelector(".copy").disabled = !result.text;
  }
}
