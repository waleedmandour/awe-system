/**
 * ─── AWE System — Local runtime abstraction (Arm L, spec L2/L5) ──────────────
 *
 * The L2 bake-off compares candidate runtimes; this interface is what makes
 * that a measurement exercise instead of a rewrite. MediaPipe LLM Inference
 * remains the wired default (pinned, V4 configuration preserved) while
 * LiteRT-LM.js and WebLLM are stub adapters to be filled during the bake-off
 * (see benchmark/local/spike/ for the protocol).
 */

export interface LocalGenerationOptions {
  temperature?: number | null;
  topK?: number | null;
  seed?: number | null;
  maxTokens?: number | null;
  /** Candidate string to prefer (constrained decoding where supported). */
  constraintHint?: 'single-digit' | 'json' | null;
}

export interface LocalRuntime {
  readonly id: string;
  /** Human-readable runtime version for the L1 contract. */
  readonly version: string | null;
  /** True when this runtime can run in a Web Worker. */
  readonly workerCapable: boolean;
  load(modelBlob: Blob, options: { maxTokens?: number | null }): Promise<void>;
  generate(prompt: string, options: LocalGenerationOptions): Promise<string>;
  dispose(): void;
}

export interface RuntimeRegistryEntry {
  id: string;
  status: 'default' | 'stub';
  note: string;
}

export const RUNTIME_REGISTRY: RuntimeRegistryEntry[] = [
  {
    id: 'mediapipe-tasks-genai',
    status: 'default',
    note: 'Pinned @mediapipe/tasks-genai — the current production runtime (WASM/WebGL; maintenance-mode upstream, spec §10.1).',
  },
  {
    id: 'litert-lm-web',
    status: 'stub',
    note: 'LiteRT-LM.js (@litert-lm/core, .litertlm bundles) — Google successor; text-only preview at audit time. Wire during L2 bake-off.',
  },
  {
    id: 'webllm',
    status: 'stub',
    note: 'WebLLM (WebGPU, MLC) — candidate for iPhone 14+/Android-flagship tiers; constrained-decoding support to be measured.',
  },
  {
    id: 'wllama',
    status: 'stub',
    note: 'wllama/llama.cpp-WebGPU — GGUF ecosystem; candidate if .task/.litertlm conversions lag.',
  },
];

/**
 * MediaPipe adapter (main thread). The production assessment path runs the
 * same runtime inside public/workers/local-inference.worker.js; this adapter
 * exists for the bake-off harness, environments without Worker support, and
 * as a documented fallback.
 */
export class MediaPipeRuntime implements LocalRuntime {
  readonly id = 'mediapipe-tasks-genai';
  version: string | null = null;
  readonly workerCapable = true;

  private inference: any = null;
  private blobUrl: string | null = null;

  constructor(private wasmBase: string, private tasksGenaiVersion: string) {
    this.version = tasksGenaiVersion;
  }

  async load(modelBlob: Blob, options: { maxTokens?: number | null }): Promise<void> {
    this.dispose();
    this.blobUrl = URL.createObjectURL(modelBlob);
    const genai = await import('@mediapipe/tasks-genai');
    const filesetResolver = await genai.FilesetResolver.forGenAiTasks(this.wasmBase);
    this.inference = await genai.LlmInference.createFromOptions(filesetResolver, {
      baseOptions: { modelAssetPath: this.blobUrl },
      maxTokens: options.maxTokens ?? 2048,
      topK: 40,
      temperature: 0.2,
    });
  }

  async generate(prompt: string, options: LocalGenerationOptions): Promise<string> {
    if (!this.inference) throw new Error('MediaPipe runtime not loaded.');
    const response = await this.inference.generateResponse(prompt);
    return typeof response === 'string' ? response : String(response ?? '');
  }

  dispose(): void {
    try {
      this.inference?.close?.();
    } catch {
      // ignore — runtime may be gone
    }
    this.inference = null;
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
  }
}

/** Stub for runtimes not yet wired (L2 bake-off). Throws only on USE. */
export class StubRuntime implements LocalRuntime {
  readonly id: string;
  version: string | null = null;
  readonly workerCapable = false;
  private readonly note: string;

  constructor(id: string, note: string) {
    this.id = id;
    this.note = note;
  }

  async load(): Promise<void> {
    throw new Error(`Runtime "${this.id}" is a bake-off stub and not wired: ${this.note}`);
  }

  async generate(): Promise<string> {
    throw new Error(`Runtime "${this.id}" is a bake-off stub and not wired: ${this.note}`);
  }

  dispose(): void {
    // nothing to dispose
  }
}

export function createRuntime(id: string, deps: { wasmBase: string; tasksGenaiVersion: string }): LocalRuntime {
  switch (id) {
    case 'mediapipe-tasks-genai':
      return new MediaPipeRuntime(deps.wasmBase, deps.tasksGenaiVersion);
    case 'litert-lm-web':
      return new StubRuntime(id, RUNTIME_REGISTRY.find((r) => r.id === id)!.note);
    case 'webllm':
      return new StubRuntime(id, RUNTIME_REGISTRY.find((r) => r.id === id)!.note);
    case 'wllama':
      return new StubRuntime(id, RUNTIME_REGISTRY.find((r) => r.id === id)!.note);
    default:
      throw new Error(`Unknown runtime: ${id}`);
  }
}
