import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export const config = {
  root: ROOT,
  publicDir: path.join(ROOT, 'public'),
  tmpDir: path.join(ROOT, 'tmp'),
  ytdlpBin: path.join(ROOT, 'node_modules', 'youtube-dl-exec', 'bin', 'yt-dlp'),
  ffmpegBin: process.env.FFMPEG_PATH || path.join(ROOT, 'node_modules', 'ffmpeg-static', 'ffmpeg'),
  cookiesFile: process.env.YTDLP_COOKIES_FILE || path.join(ROOT, 'cookies.txt'),
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || '0.0.0.0',
  infoTimeoutMs: Number(process.env.INFO_TIMEOUT_MS) || 45_000,
  downloadTimeoutMs: Number(process.env.DOWNLOAD_TIMEOUT_MS) || 15 * 60_000,
  maxConcurrentDownloads: Number(process.env.MAX_CONCURRENT_DOWNLOADS) || 3,
  jobTtlMs: Number(process.env.JOB_TTL_MS) || 30 * 60_000,
  infoCacheTtlMs: 5 * 60_000,
  rateLimitWindowMs: 60_000,
  rateLimitMax: 40,
};

export const ALLOWED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
  'www.youtu.be',
]);
