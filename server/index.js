import express from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { fetchVideoInfo, resolveOption, normalizeYouTubeUrl, YouTubeError } from './youtube.js';
import { JobManager, publicJob } from './jobs.js';

const MIME_TYPES = {
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.opus': 'audio/opus',
  '.wav': 'audio/wav',
};

const rateBuckets = new Map();

function rateLimiter(req, res, next) {
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start > config.rateLimitWindowMs) {
    bucket = { start: now, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count++;
  if (bucket.count > config.rateLimitMax) {
    return res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
  }
  if (rateBuckets.size > 500) {
    for (const [ip, entry] of rateBuckets) {
      if (now - entry.start > config.rateLimitWindowMs) rateBuckets.delete(ip);
    }
  }
  next();
}

export function createApp(jobManager = new JobManager()) {
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  app.use(express.json({ limit: '8kb' }));
  app.use(express.static(config.publicDir, { extensions: ['html'] }));
  app.use(['/api/info', '/api/download'], rateLimiter);

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, activeDownloads: jobManager.activeCount() });
  });

  app.get('/api/info', async (req, res, next) => {
    try {
      const info = await fetchVideoInfo(req.query.url);
      res.json(info);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/download', async (req, res, next) => {
    try {
      const { url, optionKey, container } = req.body || {};
      if (typeof optionKey !== 'string' || !optionKey) {
        throw new YouTubeError('Please choose a video or audio quality.', 400);
      }
      const canonicalUrl = normalizeYouTubeUrl(url);
      if (jobManager.activeCount() >= config.maxConcurrentDownloads) {
        throw new YouTubeError('Server is busy with other downloads. Please try again in a moment.', 429);
      }

      const info = await fetchVideoInfo(canonicalUrl);
      const option = resolveOption(info, optionKey, container);
      const job = jobManager.create({
        url: canonicalUrl,
        info,
        option,
        optionKey,
        container: typeof container === 'string' ? container : 'mp4',
      });
      res.status(202).json({ job: publicJob(job) });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/jobs/:id', (req, res) => {
    const job = jobManager.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Download job not found or expired.' });
    res.json({ job: publicJob(job) });
  });

  app.post('/api/jobs/:id/cancel', (req, res) => {
    const ok = jobManager.cancel(req.params.id);
    if (!ok) return res.status(404).json({ error: 'Active job not found.' });
    res.json({ ok: true });
  });

  app.delete('/api/jobs/:id', async (req, res, next) => {
    try {
      const ok = await jobManager.remove(req.params.id);
      if (!ok) return res.status(404).json({ error: 'Job not found.' });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/jobs/:id/file', async (req, res, next) => {
    try {
      const job = jobManager.get(req.params.id);
      if (!job || job.status !== 'completed' || !job.filePath) {
        return res.status(404).json({ error: 'File is not ready yet.' });
      }
      if (!fs.existsSync(job.filePath)) {
        return res.status(410).json({ error: 'This file has expired. Please download again.' });
      }
      const mime = MIME_TYPES[path.extname(job.filename).toLowerCase()] || 'application/octet-stream';
      res.setHeader('Content-Type', mime);
      res.download(job.filePath, job.filename, (err) => {
        if (err && !res.headersSent) next(err);
      });
    } catch (err) {
      next(err);
    }
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'API endpoint not found.' }));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err instanceof YouTubeError ? err.status : 500;
    const message = status === 500 ? 'Something went wrong on our side. Please try again.' : err.message;
    if (status === 500) console.error('[error]', err);
    res.status(status).json({ error: message });
  });

  return { app, jobManager };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const { app, jobManager } = createApp();
  await jobManager.cleanupStaleDirs().catch(() => {});

  const server = app.listen(config.port, config.host, () => {
    console.log(`YT Downloader running at http://localhost:${config.port}`);
  });

  const shutdown = async () => {
    console.log('\nShutting down…');
    server.close();
    jobManager.destroy();
    await fsp.rm(config.tmpDir, { recursive: true, force: true }).catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
