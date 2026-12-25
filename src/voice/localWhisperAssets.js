/**
 * The ONNX Runtime wasm binaries the local speech engine loads with the app
 * itself, never from a CDN: the engine points onnxruntime-web at these local
 * assets (localWhisper.js), so speech-to-text runs on this device from the
 * first load to the last.
 *
 * This module is the only place the binary assets are referenced, and it is
 * reached only through a dynamic import from localWhisper.js — the engine's
 * logic stays unit-testable in Node, where these asset imports do not exist.
 *
 * onnxruntime-web is MIT (Microsoft); the files are the package's own
 * prebuilt wasm, served unmodified. The version is pinned with the direct
 * dependency in package.json so the binaries match the glue
 * @huggingface/transformers imports.
 *
 * @module localWhisperAssets
 */
import wasmUrl from 'onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm?url';
import mjsUrl from 'onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs?url';

/** The local wasm binaries, as the URLs this build serves them from. */
export const WHISPER_WASM_ASSETS = Object.freeze({
  wasm: wasmUrl,
  mjs: mjsUrl,
});
