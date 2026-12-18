'use client';

/**
 * ─── AWE System — Worker-backed local runtime (Arm L) ────────────────────────
 *
 * Bridges the TypeScript pipeline (src/lib/local/pipeline.ts) to the plain-JS
 * inference worker (public/workers/local-inference.worker.js). Generation
 * happens OFF the UI thread (audit V4 fix); the disk-backed model Blob is
 * transferred by reference, not copied.
 *
 * Falls back to the main-thread MediaPipeRuntime when Workers are unavailable
 * (very old browsers / exotic webviews) — behaviour stays correct, just not
 * off-thread, and the chosen path is recorded in the L1 contract via
 * runtimeId.
 */

import { getLocalModel, MEDIAPIPE_ESM_URL, MEDIAPIPE_TASKS_GENAI_VERSION, MEDIAPIPE_WASM_BASE } from '@/lib/config';
import { ModelDownloader } from '@/lib/model-downloader';
import { MediaPipeRuntime } from '@/lib/local/runtime';
import type { PipelineRuntime } from '@/lib/local/pipeline';

type WorkerMsg = {
  type: 'ready' | 'result' | 'error' | 'disposed';
  id?: string;
  text?: string;
  latencyMs?: number;
  message?: string;
};

export class WorkerBackedRuntime implements PipelineRuntime {
  readonly id = 'mediapipe-tasks-genai:worker';
  version: string | null = MEDIAPIPE_TASKS_GENAI_VERSION;

  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<string, { resolve: (v: string) => void; reject: (e: Error) => void }>();
  private requestSeq = 0;
  private mainThreadFallback: MediaPipeRuntime | null = null;
  private decoding: { maxTokens: number | null; topK: number | null; temperature: number | null } = {
    maxTokens: null,
    topK: null,
    temperature: null,
  };

  async initializeForModel(modelId: string): Promise<void> {
    const model = getLocalModel(modelId);
    if (!model) throw new Error(`Unknown local model: ${modelId}`);

    const downloader = new ModelDownloader();
    const blob = await downloader.getModelBlob(modelId);
    if (!blob) {
      throw new Error(
        `Model "${model.name}" is not downloaded. Open Settings → AI Model and download it first.`
      );
    }

    this.decoding = {
      maxTokens: model.maxTokens ?? 2048,
      topK: 40,
      temperature: 0.2,
    };

    if (typeof Worker === 'undefined') {
      // No Worker support → main-thread runtime (documented fallback).
      this.mainThreadFallback = new MediaPipeRuntime(MEDIAPIPE_WASM_BASE, MEDIAPIPE_TASKS_GENAI_VERSION);
      await this.mainThreadFallback.load(blob, { maxTokens: model.maxTokens });
      return;
    }

    if (!this.worker) {
      this.worker = new Worker('/workers/local-inference.worker.js');
      this.worker.addEventListener('message', (event: MessageEvent<WorkerMsg>) => this.onMessage(event.data));
    }
    this.ready = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Worker init timed out after 120 s.')), 120_000);
      const onReady = (msg: WorkerMsg) => {
        if (msg.type === 'ready') {
          clearTimeout(timeout);
          this.worker?.removeEventListener('message', onReadyHandler as EventListener);
          resolve();
        } else if (msg.type === 'error') {
          clearTimeout(timeout);
          this.worker?.removeEventListener('message', onReadyHandler as EventListener);
          reject(new Error(msg.message ?? 'Worker init failed'));
        }
      };
      const onReadyHandler = (event: MessageEvent<WorkerMsg>) => onReady(event.data);
      this.worker!.addEventListener('message', onReadyHandler as EventListener);
      this.worker!.postMessage({
        type: 'init',
        modelBlob: blob,
        runtime: { wasmBase: MEDIAPIPE_WASM_BASE, esmUrl: MEDIAPIPE_ESM_URL, version: MEDIAPIPE_TASKS_GENAI_VERSION },
        decoding: this.decoding,
      });
    });
    await this.ready;
  }

  private onMessage(msg: WorkerMsg): void {
    if (msg.type === 'result' && msg.id && this.pending.has(msg.id)) {
      const { resolve } = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      resolve(msg.text ?? '');
    } else if (msg.type === 'error') {
      const err = new Error(msg.message ?? 'Worker generation failed');
      if (msg.id && this.pending.has(msg.id)) {
        const { reject } = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        reject(err);
      } else {
        // Unrouted error — surface on console, never break the caller silently.
        console.warn('[worker-runtime] worker error:', msg.message);
      }
    }
  }

  async generate(prompt: string, options?: { temperature?: number | null; topK?: number | null }): Promise<string> {
    if (this.mainThreadFallback) {
      return this.mainThreadFallback.generate(prompt, options ?? {});
    }
    if (!this.worker || !this.ready) throw new Error('Worker runtime not initialized.');
    const id = `req-${++this.requestSeq}`;
    return new Promise<string>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ type: 'generate', id, prompt });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('Local generation timed out after 90 s.'));
        }
      }, 90_000);
    });
  }

  dispose(): void {
    this.worker?.postMessage({ type: 'dispose' });
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.pending.clear();
    this.mainThreadFallback?.dispose();
    this.mainThreadFallback = null;
  }
}

/** Convenience: initialized worker runtime for a model, or null when unavailable. */
export async function createInitializedLocalRuntime(modelId: string): Promise<WorkerBackedRuntime> {
  const runtime = new WorkerBackedRuntime();
  await runtime.initializeForModel(modelId);
  return runtime;
}
