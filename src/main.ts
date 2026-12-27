import type {
  HttpResponse,
  PluginValidate,
  ServiceError,
  TextTranslate,
  TextTranslateQuery
} from "@bob-translate/types";
import { asRecord, chatCompletions, invalidToken } from "./chat";
import { DEFAULT_PROMPT, languageMapping } from "./const";
import { langMap, supportLanguageList } from "./lang";
import { streamText } from "./stream";
import type { PolishingMode } from "./types";
import {
  buildHeader,
  ensureHttpsAndNoTrailingSlash,
  getApiKey,
  handleGeneralError,
  handleValidateError,
  httpError,
  replacePromptKeywords
} from "./utils";

const pluginTimeoutInterval = () => 60;

function requestError({ data, response, error }: HttpResponse): ServiceError | undefined {
  const status = response?.statusCode;
  const reason = chatCompletions.findError(data);
  if (status === 401 || reason === invalidToken) return invalidToken;
  if (status >= 400) return httpError(status);
  if (error) {
    return {
      type: "network",
      message: "message" in error ? error.message : error.localizedDescription,
    };
  }
  return reason;
}

const pluginValidate: PluginValidate = (completion) => {
  const { apiKeys, apiUrl, deploymentName } = $option;
  if (!apiKeys) return handleValidateError(completion, invalidToken);

  const apiKey = getApiKey(apiKeys);
  const baseUrl = ensureHttpsAndNoTrailingSlash(apiUrl || "https://api.openai.com");
  let apiUrlPath = baseUrl.includes("gateway.ai.cloudflare.com") ? "/models" : "/v1/models";

  const isAzureServiceProvider = baseUrl.includes("openai.azure.com");
  if (isAzureServiceProvider) {
    if (!deploymentName) {
      handleValidateError(completion, {
        type: "secretKey",
        message: "配置错误 - 未填写 Deployment Name",
        addition: "请在插件配置中填写 Deployment Name",
        troubleshootingLink: "https://bobtranslate.com/service/translate/azureopenai.html"
      });
      return;
    }
    apiUrlPath = `/openai/deployments/${deploymentName}/chat/completions?api-version=2023-05-15`;
  }

  const handler = (result: HttpResponse) => {
    const { data, error, response } = result;
    const status = response?.statusCode;
    const body = asRecord(data);
    const list = isAzureServiceProvider ? body.choices : body.data;
    // Azure's five-token probe can stop at the limit and still prove connectivity.
    if (!error && status < 400 && Array.isArray(list) && list.length && !body.error) {
      return completion({ result: true });
    }
    handleValidateError(completion, {
      ...(requestError(result) ?? { type: "api", message: "接口未返回结果" }),
      troubleshootingLink: isAzureServiceProvider
        ? "https://bobtranslate.com/service/translate/azureopenai.html"
        : "https://bobtranslate.com/service/translate/openai.html",
    });
  };

  try {
    $http.request({
      method: isAzureServiceProvider ? "POST" : "GET",
      url: baseUrl + apiUrlPath,
      header: buildHeader(isAzureServiceProvider, apiKey),
      ...(isAzureServiceProvider && {
        body: {
          messages: [
            { role: "system", content: "You are a helpful assistant." },
            { role: "user", content: "Test connection." },
          ],
          max_tokens: 5,
        },
      }),
      handler,
    });
  } catch (error) {
    handleValidateError(completion, { type: "network", message: String(error) });
  }
}

function supportLanguages() {
  return supportLanguageList.map(([standardLang]) => standardLang);
}

const generateSystemPrompt = (
  basePrompt: string | null,
  polishingMode: PolishingMode,
  query: TextTranslateQuery
): string => {
  const isDetailedPolishingMode = polishingMode === "detailed";

  const promptInfo = languageMapping[query.detectFrom] || {
    prompt: DEFAULT_PROMPT.simplicity,
    detailed: DEFAULT_PROMPT.detailed,
  };

  let systemPrompt = basePrompt || promptInfo.prompt;
  if (isDetailedPolishingMode) {
    systemPrompt += promptInfo.detailed;
  }

  return systemPrompt;
}

const buildRequestBody = (
  model: string,
  query: TextTranslateQuery
) => {
  const { customSystemPrompt, customUserPrompt, polishingMode } = $option;

  const systemPrompt = generateSystemPrompt(
    replacePromptKeywords(customSystemPrompt, query),
    polishingMode as PolishingMode,
    query
  );

  const userPrompt = customUserPrompt
    ? `${replacePromptKeywords(customUserPrompt, query)}:\n\n"${query.text}"`
    : query.text;

  return {
    model,
    temperature: 0.2,
    max_tokens: 1000,
    top_p: 1,
    frequency_penalty: 1,
    presence_penalty: 1,
    messages: [
      {
        role: "system",
        content: systemPrompt,
      },
      {
        role: "user",
        content: userPrompt,
      },
    ],
  };
}

const handleGeneralResponse = (query: TextTranslateQuery, result: HttpResponse) => {
  const error = requestError(result);
  if (error) return handleGeneralError(query, error);

  let targetText = chatCompletions.readText(asRecord(result.data)).trim()
    .replace(/^(『|「|"|“)|(』|」|"|”)$/g, "");
  if (targetText.endsWith('" =>')) targetText = targetText.slice(0, -4);
  if (!targetText.trim()) {
    return handleGeneralError(query, { type: "api", message: "接口未返回结果" });
  }

  query.onCompletion({
    result: {
      from: query.detectFrom,
      to: query.detectTo,
      toParagraphs: targetText.split("\n"),
    },
  });
}

const translate: TextTranslate = (query) => {
  if (!langMap.get(query.detectTo)) {
    return handleGeneralError(query, {
      type: "unsupportedLanguage",
      message: "不支持该语种",
      addition: "不支持该语种",
    });
  }

  const {
    apiKeys,
    apiUrl,
    apiVersion,
    customModel,
    deploymentName,
    model,
    stream,
  } = $option;

  const isCustomModelRequired = model === "custom";
  if (isCustomModelRequired && !customModel) {
    return handleGeneralError(query, {
      type: "param",
      message: "配置错误 - 请确保您在插件配置中填入了正确的自定义模型名称",
      addition: "请在插件配置中填写自定义模型名称",
    });
  }

  if (!apiKeys) {
    return handleGeneralError(query, {
      type: "secretKey",
      message: "配置错误 - 请确保您在插件配置中填入了正确的 API Keys",
      addition: "请在插件配置中填写 API Keys",
    });
  }

  const modelValue = isCustomModelRequired ? customModel : model;

  const apiKey = getApiKey($option.apiKeys);

  const baseUrl = ensureHttpsAndNoTrailingSlash(apiUrl || "https://api.openai.com");
  let apiUrlPath = baseUrl.includes("gateway.ai.cloudflare.com") ? "/chat/completions" : "/v1/chat/completions";
  const apiVersionQuery = apiVersion ? `?api-version=${apiVersion}` : "?api-version=2023-03-15-preview";

  const isAzureServiceProvider = baseUrl.includes("openai.azure.com");
  if (isAzureServiceProvider) {
    if (deploymentName) {
      apiUrlPath = `/openai/deployments/${deploymentName}/chat/completions${apiVersionQuery}`;
    } else {
      return handleGeneralError(query, {
        type: "secretKey",
        message: "配置错误 - 未填写 Deployment Name",
        addition: "请在插件配置中填写 Deployment Name",
        troubleshootingLink: "https://bobtranslate.com/service/translate/azureopenai.html"
      });
    }
  }

  const header = buildHeader(isAzureServiceProvider, apiKey);
  const body = buildRequestBody(modelValue, query);

  if (Number(stream)) {
    streamText(query, {
      method: "POST",
      url: baseUrl + apiUrlPath,
      header,
      body: { ...body, stream: true },
      cancelSignal: query.cancelSignal,
    });
    return;
  }

  (async () => {
    const result = await $http.request({
      method: "POST",
      url: baseUrl + apiUrlPath,
      header,
      body,
    });

    handleGeneralResponse(query, result);
  })().catch((error) => {
    handleGeneralError(query, error);
  });
}

export {
  pluginTimeoutInterval,
  pluginValidate,
  supportLanguages,
  translate,
}
