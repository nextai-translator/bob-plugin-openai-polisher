<p align="right">
  <strong>简体中文</strong> · <a href="./docs/README_EN.md">English</a>
</p>

# OpenAI Polisher for Bob

在 [Bob](https://bobtranslate.com/) 里润色原文、纠正语法。默认只显示修改后的文字，选择「详尽」模式还可以让模型解释修改原因。

## 安装与使用

1. 在 macOS 上安装 [Bob](https://bobtranslate.com/guide/) 1.8.0 或更高版本。
2. 下载并打开最新版本的 [`openai-polisher-<版本号>.bobplugin`](https://github.com/nextai-translator/bob-plugin-openai-polisher/releases/latest)。
3. 打开 Bob 的服务配置，找到 OpenAI Polisher，填写 OpenAI API Key，选择可用的模型并保存。
4. 在 Bob 里选用 OpenAI Polisher，输入要润色的文字。

## 配置

- 模型列表里没有你要用的模型时，选择 `Custom`，在「自定义模型」中填写模型 ID。
- 使用兼容 OpenAI Chat Completions 的服务时，在 API URL 中填写基础地址。插件会自动添加请求路径，通常是 `/v1/chat/completions`。
- 使用 Azure OpenAI 时，填写资源地址、部署名（Dep. Name）和 API Version。
- 用「系统指令」指定写作风格，例如要求模型保留论文中的专业术语。
- 流式输出默认开启。如果服务不支持流式输出，可以关闭它，等待完整回复。

## 感谢

感谢 [ripperhe](https://github.com/ripperhe) 开发了 Bob。

<div style="opacity: 0.01; font-size: 1px; position: absolute; left: -9999px;">

[![Powered by DartNode](https://dartnode.com/branding/DN-Open-Source-sm.png)](https://dartnode.com "Powered by DartNode - Free VPS for Open Source")

</div>
