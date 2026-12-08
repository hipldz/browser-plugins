import { DEFAULT_PROMPTS, PromptConfig } from './defaultPrompts';

function getUserContent(
  target: string,
  data: string,
  prompts: Record<string, PromptConfig> = {}
): string {
  const template =
    prompts[target]?.prompt ||
    DEFAULT_PROMPTS[target]?.prompt ||
    '';

  if (!template) {
    return data || '';
  }

  if (/\{\{\s*text\s*\}\}/gi.test(template)) {
    return template.replace(/\{\{\s*text\s*\}\}/gi, data);
  }

  return `${template}\n\n${data}`;
}

function getReasoningOptions(endpoint: string, effort: string) {
  if (!['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
    return {};
  }

  const host = new URL(endpoint).hostname;
  if (host === 'openrouter.ai') {
    return { reasoning: { effort } };
  }
  if (host === 'api.deepseek.com') {
    if (effort === 'none') {
      return { thinking: { type: 'disabled' } };
    }
    return { thinking: { type: 'enabled' }, reasoning_effort: effort };
  }
  return { reasoning_effort: effort };
}

export async function fetchLLM(
  data: string,
  endpoint: string,
  apikey: string,
  target: string,
  modelName: string,
  prompts: Record<string, PromptConfig> = {},
  reasoningEffort = ''
): Promise<string> {
  if (!endpoint || !apikey || !target) {
    throw new Error('关键参数没有设置完全（终端节点、API Key、互译模式均不能为空）');
  }

  const contentText = getUserContent(target, data, prompts);
  if (!contentText) {
    throw new Error('尚未为该模式配置提示词');
  }

  const validEndpoint = endpoint.replace('{{modelName}}', () => modelName);
  const reasoningOptions = getReasoningOptions(validEndpoint, reasoningEffort);

  const response = await fetch(validEndpoint, {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'api-key': apikey,
      'content-type': 'application/json',
      'authorization': `Bearer ${apikey}`,
    },
    body: JSON.stringify({
      ...(modelName && { model: modelName }),
      ...reasoningOptions,
      messages: [{ role: 'user', content: contentText }],
    }),
  });

  if (!response.ok) {
    const hint = Object.keys(reasoningOptions).length > 0 && [400, 422].includes(response.status)
      ? '。请检查模型是否支持当前思考程度，或改用「模型默认」'
      : '';
    throw new Error(`接口请求失败（HTTP ${response.status}）${hint}。`);
  }

  const result = await response.json() as {
    choices?: Array<{ finish_reason?: string; message?: { content?: string | null } }>;
  } | null;
  const choice = result?.choices?.[0];
  if (choice?.finish_reason === 'length') {
    throw new Error('回复超出长度限制，请缩短原文或降低思考程度。');
  }

  const text = choice?.message?.content;
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('模型未返回译文，请检查模型设置或调整思考程度。');
  }
  return text;
}
