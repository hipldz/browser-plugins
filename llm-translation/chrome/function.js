// 默认提示词配置
const DEFAULT_PROMPTS = {
  cn_en_translation: {
    label: "中英互译",
    id: "cn_en_translation",
    canDelete: false,
    prompt:
      "你是一名顶级的专业翻译家，擅长精准、地道地进行中英互译。请将下面内容翻译成另一种语言。在翻译过程中，严格保持原文的含义、语气和风格，**仅输出翻译结果，无需添加任何解释或评论**：\n\n{{text}}",
  },
  editing_assistant: {
    label: "中英润色",
    id: "editing_assistant",
    canDelete: false,
    prompt:
      "你是一位专业的文档编辑专家，请将下面的原文语言，**润色**为专业、严谨且流畅的官方文档或正式商业文本风格。在润色时，务必保持原文的核心事实和技术术语不变。**仅输出润色后的内容，不要附加任何解释、对比或修改说明**：\n\n{{text}}",
  },
};

// 将默认配置暴露给其他脚本使用
if (typeof window !== "undefined") {
  window.DEFAULT_PROMPTS = DEFAULT_PROMPTS;
}

// 将 chrome.storage.local.get 封装为返回 Promise 的函数
function getStorageData(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, function (result) {
      if (chrome.runtime.lastError) {
        return reject(chrome.runtime.lastError);
      }
      resolve(result);
    });
  });
}

// 生成具体提问的内容
function getUserContent(target, data, prompts = {}) {
  const template =
    (prompts[target] && prompts[target].prompt) ||
    (DEFAULT_PROMPTS[target] && DEFAULT_PROMPTS[target].prompt) ||
    "";

  if (!template) {
    return data || "";
  }

  const placeholderPattern = /\{\{\s*text\s*\}\}/gi;
  if (placeholderPattern.test(template)) {
    return template.replace(placeholderPattern, data);
  }

  return `${template}\n\n${data}`;
}

// 根据 Chat Completions 服务商的格式发送思考程度。
function getReasoningOptions(endpoint, effort) {
  if (!["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(effort)) {
    return {};
  }

  const host = new URL(endpoint).hostname;
  if (host === "openrouter.ai") {
    return { reasoning: { effort } };
  }
  if (host === "api.deepseek.com") {
    if (effort === "none") {
      return { thinking: { type: "disabled" } };
    }
    return { thinking: { type: "enabled" }, reasoning_effort: effort };
  }
  return { reasoning_effort: effort };
}

async function fetchLLM(data) {
  try {
    const {
      endpoint = "",
      apikey = "",
      target = "",
      modelName = "",
      reasoningEffort = "",
      prompts = {},
    } = await getStorageData([
      "endpoint",
      "apikey",
      "target",
      "modelName",
      "reasoningEffort",
      "prompts",
    ]);
    if (!endpoint || !apikey || !target) {
      return { error: "请先在扩展中设置终端节点、API Key 和翻译模式。" };
    }

    const contentText = getUserContent(target, data, prompts);
    if (!contentText) {
      return { error: "尚未为该模式配置提示词。" };
    }

    const validEndpoint = endpoint.replace("{{modelName}}", () => modelName);
    const reasoningOptions = getReasoningOptions(validEndpoint, reasoningEffort);
    const response = await fetch(validEndpoint, {
      headers: {
        accept: "application/json",
        "api-key": apikey,
        "content-type": "application/json",
        authorization: `Bearer ${apikey}`,
      },
      body: JSON.stringify({
        ...(modelName && { model: modelName }),
        ...reasoningOptions,
        messages: [{ role: "user", content: contentText }],
      }),
      method: "POST",
      mode: "cors",
      credentials: "omit",
      signal: AbortSignal.timeout(4 * 60 * 1000),
    });

    if (!response.ok) {
      const hint = reasoningEffort && [400, 422].includes(response.status)
        ? "。请检查模型是否支持当前思考程度，或改用「模型默认」"
        : "";
      return { error: `接口请求失败（HTTP ${response.status}）${hint}。` };
    }

    const result = await response.json();
    const choice = result?.choices?.[0];
    if (choice?.finish_reason === "length") {
      return { error: "回复超出长度限制，请缩短原文或降低思考程度。" };
    }
    const text = choice?.message?.content;
    if (typeof text !== "string" || !text.trim()) {
      return { error: "模型未返回译文，请检查模型设置或调整思考程度。" };
    }
    return { text };
  } catch (error) {
    console.error("翻译请求失败：", error);
    return {
      error: error.name === "TimeoutError"
        ? "翻译请求超时，请稍后重试或降低思考程度。"
        : "翻译请求失败，请检查终端节点和网络连接。",
    };
  }
}

function generateAlphaNumericId() {
  const timestamp = Date.now().toString(36);
  const randomPart = Math.random().toString(16).substring(2, 6);
  return `${timestamp}-${randomPart}`;
}
