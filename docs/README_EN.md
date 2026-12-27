<p align="right">
  <a href="../README.md">简体中文</a> · <strong>English</strong>
</p>

# OpenAI Polisher for Bob

Polish text and correct grammar in [Bob](https://bobtranslate.com/). By default, you get just the revised text. Choose detailed mode to ask the model to explain its edits.

## Install and use

1. Install [Bob](https://bobtranslate.com/guide/) 1.8.0 or later on macOS.
2. Download and open the latest [`openai-polisher-<version>.bobplugin`](https://github.com/nextai-translator/bob-plugin-openai-polisher/releases/latest).
3. In Bob's service settings, find OpenAI Polisher, enter your OpenAI API key, choose an available model, and save.
4. Select OpenAI Polisher in Bob and enter the text you want to revise.

## Configuration

- If your model isn't listed, select `Custom` and enter its model ID.
- For a service compatible with OpenAI Chat Completions, enter the base address in API URL. The plugin adds the request path, usually `/v1/chat/completions`.
- For Azure OpenAI, enter the resource URL, deployment name (Dep. Name), and API Version.
- Use the system prompt to specify a writing style. For example, ask the model to preserve technical terms in a paper.
- Streaming is on by default. If your service doesn't support it, turn it off to wait for the full reply.

## Thanks

Thanks to [ripperhe](https://github.com/ripperhe) for creating Bob.
