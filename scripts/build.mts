import { cp, rm } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const dist = resolve(root, "dist");
const license = await Bun.file(
  new URL("./LICENSE", import.meta.resolve("eventsource-parser/package.json")),
).text();

await rm(dist, { recursive: true, force: true });
await Bun.build({
  entrypoints: [resolve(root, "src/main.ts")],
  outdir: dist,
  target: "browser",
  format: "cjs",
  minify: true,
  // Bun replaces module.exports, but Bob's exports object must keep its identity.
  banner: `/*!
 * Streaming transport and Chat Completions by Bryan Lee, adapted from yetone's OpenAI Translator
 * https://github.com/nextai-translator/bob-plugin-openai-translator/tree/96e3eafc4267ac6acee677fe5924b4983169c87a/src
 * CC BY-NC-SA 4.0 https://creativecommons.org/licenses/by-nc-sa/4.0/
 * Modified for Polisher's callbacks, partial output, validation and error handling.
 */
/*! eventsource-parser
${license}
*/
(function (module) {`,
  footer: "Object.assign(exports, module.exports); })({});",
});
for (const file of ["icon.png", "info.json"]) {
  await cp(resolve(root, "public", file), resolve(dist, file));
}
