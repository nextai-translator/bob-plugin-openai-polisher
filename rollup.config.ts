import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "rollup";
import copy from 'rollup-plugin-copy'
import typescript from "@rollup/plugin-typescript";

const parser = import.meta.resolve("eventsource-parser");
const license = readFileSync(new URL("./LICENSE", import.meta.resolve("eventsource-parser/package.json")), "utf8");

export default defineConfig({
  input: "src/main.ts",
  output: {
    file: "dist/main.js",
    format: "cjs",
    banner: `/*!
 * Streaming transport and Chat Completions by Bryan Lee, adapted from yetone's OpenAI Translator
 * https://github.com/nextai-translator/bob-plugin-openai-translator/tree/96e3eafc4267ac6acee677fe5924b4983169c87a/src
 * CC BY-NC-SA 4.0 https://creativecommons.org/licenses/by-nc-sa/4.0/
 * Modified for Polisher's callbacks, partial output, validation and error handling.
 */
/*! eventsource-parser
${license}
*/`,
  },
  cache: true,
  plugins: [
    {
      name: "bundle-eventsource-parser",
      resolveId(id) {
        if (id === "eventsource-parser") return fileURLToPath(parser);
      },
    },
    copy({
      targets: [
        { src: 'public/icon.png', dest: 'dist' },
        { src: 'public/info.json', dest: 'dist' }
      ]
    }),
    typescript(),
  ],
});
