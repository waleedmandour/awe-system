/**
 * ─── AWE System — Local inference worker (Arm L, spec §10.2-3) ───────────────
 *
 * Runs MediaPipe LLM Inference OFF the UI thread (audit V4: inference ran on
 * the main thread and froze the UI during generation, which is exactly the
 * pattern that gets mobile tabs killed under memory pressure).
 *
 * Protocol (postMessage):
 *   → { type: 'init', modelBlob, runtime: { wasmBase, version }, decoding: { maxTokens, topK, temperature } }
 *     (modelBlob is a disk-backed Blob — structured clone by reference, not a copy)
 *   → { type: 'generate', id, prompt }
 *   → { type: 'dispose' }
 *   ← { type: 'ready', runtime, version }
 *   ← { type: 'result', id, text, latencyMs }
 *   ← { type: 'error', id | null, message }
 *
 * The worker is deliberately plain JS in public/ (no build step): it must load
 * identically in dev, production builds and installed-PWA mode. The TypeScript
 * layer (src/lib/local/pipeline.ts + runtime.ts) owns prompts, parsing and
 * the scoring contract; this worker only moves tokens.
 */

let inference = null;
let blobUrl = null;
let runtimeVersion = null;
let initSeq = 0;

async function init({ modelBlob, runtime, decoding }) {
  runtimeVersion = runtime?.version ?? null;
  if (blobUrl) URL.revokeObjectURL(blobUrl);
  blobUrl = URL.createObjectURL(modelBlob);

  // Import the pinned tasks-genai ESM bundle. jsdelivr's /+esm endpoint
  // resolves the package's module entry reliably; direct bundle paths are
  // fallbacks. The WASM fileset itself comes from the same pinned
  // MEDIAPIPE_WASM_BASE the main thread uses.
  const base = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-genai@${runtime.version}`;
  const candidates = [
    `${base}/+esm`,
    `${base}/genai_bundle.mjs`,
    `https://unpkg.com/@mediapipe/tasks-genai@${runtime.version}?module`,
  ];
  let mod = null;
  let lastErr = null;
  for (const url of candidates) {
    try {
      mod = await import(/* webpackIgnore: true */ url);
      if (mod?.FilesetResolver && mod?.LlmInference) break;
      mod = null;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!mod) throw new Error(`Could not load tasks-genai in worker: ${lastErr?.message ?? 'all sources failed'}`);

  const filesetResolver = await mod.FilesetResolver.forGenAiTasks(runtime.wasmBase);
  inference = await mod.LlmInference.createFromOptions(filesetResolver, {
    baseOptions: { modelAssetPath: blobUrl },
    maxTokens: decoding?.maxTokens ?? 2048,
    topK: decoding?.topK ?? 40,
    temperature: decoding?.temperature ?? 0.2,
  });
}

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (msg.type === 'init') {
    const seq = ++initSeq;
    init(msg)
      .then(() => self.postMessage({ type: 'ready', runtime: 'mediapipe-tasks-genai', version: runtimeVersion, seq }))
      .catch((err) => {
        self.postMessage({ type: 'error', message: `Local runtime init failed: ${err?.message ?? String(err)}`, seq });
      });
    return;
  }
  if (msg.type === 'generate') {
    if (!inference) {
      self.postMessage({ type: 'error', id: msg.id, message: 'Worker runtime not initialized.' });
      return;
    }
    const startedAt = Date.now();
    Promise.resolve()
      .then(() => inference.generateResponse(msg.prompt))
      .then((response) => {
        self.postMessage({
          type: 'result',
          id: msg.id,
          text: typeof response === 'string' ? response : String(response ?? ''),
          latencyMs: Date.now() - startedAt,
        });
      })
      .catch((err) => {
        self.postMessage({ type: 'error', id: msg.id, message: err?.message ?? String(err) });
      });
    return;
  }
  if (msg.type === 'dispose') {
    try {
      inference?.close?.();
    } catch {
      // already gone
    }
    inference = null;
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      blobUrl = null;
    }
    self.postMessage({ type: 'disposed' });
  }
});
