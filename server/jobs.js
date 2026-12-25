import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { runDownload, YouTubeError } from './youtube.js';

const ACTIVE_STATES = new Set(['queued', 'downloading', 'processing']);
const ERROR_DIR_TTL_MS = 60_000;

export class JobManager {
  constructor() {
    this.jobs = new Map();
    this.controllers = new Map();
    this.sweepTimer = setInterval(() => this.sweep(), 60_000);
    this.sweepTimer.unref();
  }

  activeCount() {
    let count = 0;
    for (const job of this.jobs.values()) {
      if (ACTIVE_STATES.has(job.status)) count++;
    }
    return count;
  }

  create({ url, info, option, optionKey, container }) {
    const id = crypto.randomBytes(12).toString('hex');
    const job = {
      id,
      url,
      title: info.title,
      thumbnail: info.thumbnail,
      optionKey,
      optionLabel: option.label,
      type: option.type,
      ext: option.ext,
      container: option.type === 'video' && optionKey !== 'best-mp4' ? container : 'mp4',
      selector: option.selector,
      postArgs: option.postArgs,
      status: 'queued',
      percent: 0,
      speed: null,
      eta: null,
      downloadedBytes: null,
      totalBytes: null,
      size: null,
      filename: null,
      filePath: null,
      error: null,
      statusText: 'Starting download…',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      expiresAt: null,
    };
    this.jobs.set(id, job);
    this.start(job).catch(() => {});
    return job;
  }

  async start(job) {
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    const jobDir = path.join(config.tmpDir, job.id);

    try {
      job.status = 'downloading';
      job.statusText = 'Downloading from YouTube…';
      job.updatedAt = Date.now();

      const result = await runDownload({
        url: job.url,
        title: job.title,
        option: { selector: job.selector, postArgs: job.postArgs, ext: job.ext },
        jobDir,
        signal: controller.signal,
        onProgress: (progress) => {
          if (job.status === 'cancelled') return;
          job.status = progress.stage === 'processing' ? 'processing' : 'downloading';
          if (progress.percent !== null && progress.percent !== undefined) job.percent = progress.percent;
          if (progress.speed) job.speed = progress.speed;
          if (progress.eta) job.eta = progress.eta;
          if (progress.downloadedBytes) job.downloadedBytes = progress.downloadedBytes;
          if (progress.totalBytes) job.totalBytes = progress.totalBytes;
          job.statusText = progress.statusText
            || (job.status === 'processing' ? 'Processing & merging media…' : 'Downloading from YouTube…');
          job.updatedAt = Date.now();
        },
      });

      job.status = 'completed';
      job.statusText = 'Ready to save';
      job.percent = 100;
      job.filePath = result.filePath;
      job.filename = result.filename;
      job.size = result.size;
      job.expiresAt = Date.now() + config.jobTtlMs;
      job.updatedAt = Date.now();
    } catch (err) {
      if (job.status === 'cancelled') return;
      job.status = 'error';
      job.statusText = 'Download failed';
      job.error = err instanceof YouTubeError ? err.message : 'An unexpected error occurred.';
      job.expiresAt = Date.now() + ERROR_DIR_TTL_MS;
      job.updatedAt = Date.now();
      await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
    } finally {
      this.controllers.delete(job.id);
    }
  }

  get(id) {
    if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) return null;
    return this.jobs.get(id) || null;
  }

  cancel(id) {
    const job = this.get(id);
    if (!job || !ACTIVE_STATES.has(job.status)) return false;
    job.status = 'cancelled';
    job.statusText = 'Cancelled';
    job.expiresAt = Date.now() + ERROR_DIR_TTL_MS;
    this.controllers.get(id)?.abort();
    return true;
  }

  async remove(id) {
    const job = this.get(id);
    if (!job) return false;
    this.cancel(id);
    this.jobs.delete(id);
    await fs.rm(path.join(config.tmpDir, id), { recursive: true, force: true }).catch(() => {});
    return true;
  }

  async sweep() {
    const now = Date.now();
    for (const [id, job] of this.jobs) {
      if (ACTIVE_STATES.has(job.status)) {
        if (now - job.createdAt > config.downloadTimeoutMs + 60_000) this.cancel(id);
        continue;
      }
      if (job.expiresAt && now > job.expiresAt) {
        await this.remove(id);
      }
    }
  }

  async cleanupStaleDirs() {
    await fs.mkdir(config.tmpDir, { recursive: true });
    const entries = await fs.readdir(config.tmpDir);
    await Promise.all(
      entries
        .filter((name) => !this.jobs.has(name) && /^[a-f0-9]{24}$/.test(name))
        .map((name) => fs.rm(path.join(config.tmpDir, name), { recursive: true, force: true }).catch(() => {})),
    );
  }

  destroy() {
    clearInterval(this.sweepTimer);
    for (const controller of this.controllers.values()) controller.abort();
  }
}

export function publicJob(job) {
  return {
    id: job.id,
    title: job.title,
    thumbnail: job.thumbnail,
    type: job.type,
    optionLabel: job.optionLabel,
    ext: job.ext,
    container: job.container,
    status: job.status,
    statusText: job.statusText,
    percent: job.percent,
    speed: job.speed,
    eta: job.eta,
    downloadedBytes: job.downloadedBytes,
    totalBytes: job.totalBytes,
    size: job.size,
    filename: job.filename,
    error: job.error,
    createdAt: job.createdAt,
    expiresAt: job.expiresAt,
  };
}
