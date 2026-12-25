import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { config, ALLOWED_HOSTS } from './config.js';
import { formatBytes, formatDuration, formatCompactNumber, parsePercent, parseBytes, sanitizeFilename } from './formatters.js';

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const PROGRESS_PREFIX = 'YTDLP_PROGRESS|';

const RESOLUTIONS = [
  { height: 2160, label: '2160p (4K)', badge: '4K' },
  { height: 1440, label: '1440p (QHD)', badge: '2K' },
  { height: 1080, label: '1080p (Full HD)', badge: 'FHD' },
  { height: 720, label: '720p (HD)', badge: 'HD' },
  { height: 480, label: '480p', badge: 'SD' },
  { height: 360, label: '360p', badge: 'SD' },
  { height: 240, label: '240p', badge: 'LD' },
  { height: 144, label: '144p', badge: 'LD' },
];

const AUDIO_DEFS = [
  {
    key: 'a-mp3-320',
    label: 'MP3 · 320 kbps',
    format: 'MP3',
    badge: 'HIGH',
    description: 'Highest bitrate MP3, works everywhere',
    bitrateKbps: 320,
    postArgs: ['--extract-audio', '--audio-format', 'mp3', '--audio-quality', '320K'],
    selector: 'bestaudio/best',
  },
  {
    key: 'a-mp3-192',
    label: 'MP3 · 192 kbps',
    format: 'MP3',
    badge: 'BALANCED',
    description: 'Great quality with a smaller file',
    bitrateKbps: 192,
    postArgs: ['--extract-audio', '--audio-format', 'mp3', '--audio-quality', '192K'],
    selector: 'bestaudio/best',
  },
  {
    key: 'a-m4a-256',
    label: 'M4A (AAC) · 256 kbps',
    format: 'M4A',
    badge: 'APPLE',
    description: 'Efficient AAC audio in an M4A container',
    bitrateKbps: 256,
    postArgs: ['--extract-audio', '--audio-format', 'm4a', '--audio-quality', '256K'],
    selector: 'bestaudio/best',
  },
  {
    key: 'a-opus',
    label: 'Opus · Best quality',
    format: 'OPUS',
    badge: 'AUDIOPHILE',
    description: 'Modern, transparent sound at low size',
    bitrateKbps: 160,
    postArgs: ['--extract-audio', '--audio-format', 'opus', '--audio-quality', '0'],
    selector: 'bestaudio[ext=webm]/bestaudio/best',
  },
  {
    key: 'a-wav',
    label: 'WAV · Lossless PCM',
    format: 'WAV',
    badge: 'LOSSLESS',
    description: 'Uncompressed studio-grade audio (large)',
    bitrateKbps: 1536,
    postArgs: ['--extract-audio', '--audio-format', 'wav', '--audio-quality', '0'],
    selector: 'bestaudio/best',
  },
  {
    key: 'a-original',
    label: 'Original source audio',
    format: 'ORIGINAL',
    badge: 'NO RE-ENCODE',
    description: 'Highest quality stream exactly as uploaded',
    bitrateKbps: null,
    postArgs: [],
    selector: 'bestaudio/best',
  },
];

export class YouTubeError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'YouTubeError';
    this.status = status;
  }
}

// yt-dlp needs a JS runtime to solve YouTube challenges / generate PO tokens.
// Explicitly point it at the Node binary running this server so it is always detected.
function commonArgs() {
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--no-mtime',
    '--newline',
    '--js-runtimes', `node:${process.execPath}`,
    '--socket-timeout', '20',
    '--retries', '2',
    '--fragment-retries', '2',
  ];
  if (fsSync.existsSync(config.cookiesFile)) {
    args.push('--cookies', config.cookiesFile);
  }
  return args;
}

const FALLBACK_CLIENTS = [
  [],
  ['--extractor-args', 'youtube:player_client=tv_embedded'],
  ['--extractor-args', 'youtube:player_client=web_embedded'],
];

export function normalizeYouTubeUrl(input) {
  if (typeof input !== 'string') throw new YouTubeError('Please enter a YouTube link.');
  const trimmed = input.trim();
  if (!trimmed) throw new YouTubeError('Please paste a YouTube video URL.');

  if (VIDEO_ID_RE.test(trimmed)) {
    return `https://www.youtube.com/watch?v=${trimmed}`;
  }

  let parsed;
  try {
    parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    throw new YouTubeError('That does not look like a valid URL.');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new YouTubeError('Only http(s) YouTube links are supported.');
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new YouTubeError('Only YouTube links (youtube.com, youtu.be) are supported.');
  }

  let videoId = null;
  const host = parsed.hostname.toLowerCase();
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    videoId = parsed.pathname.split('/').filter(Boolean)[0] || null;
  } else if (parsed.pathname === '/watch') {
    videoId = parsed.searchParams.get('v');
  } else if (/^\/(shorts|live|embed|v)\//.test(parsed.pathname)) {
    videoId = parsed.pathname.split('/').filter(Boolean)[1] || null;
  }

  if (!videoId || !VIDEO_ID_RE.test(videoId)) {
    throw new YouTubeError('Could not find a valid YouTube video ID in that URL.');
  }

  return `https://www.youtube.com/watch?v=${videoId}`;
}

function spawnYtdlp(args, { timeoutMs, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.ytdlpBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    const onAbort = () => child.kill('SIGTERM');
    if (signal) {
      if (signal.aborted) child.kill('SIGTERM');
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 20_000_000) child.kill('SIGKILL');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > 2_000_000) child.kill('SIGKILL');
    });

    child.on('error', (err) => finish(new YouTubeError(`Unable to start yt-dlp: ${err.message}`, 500)));
    child.on('close', (code) => {
      if (timedOut) return finish(new YouTubeError('The request timed out. Please try again.', 504));
      if (signal?.aborted) return finish(new YouTubeError('Download cancelled.', 499));
      if (code !== 0) {
        const reason = extractErrorMessage(stderr) || `yt-dlp exited with code ${code}`;
        return finish(new YouTubeError(reason, 502));
      }
      finish(null, { stdout, stderr });
    });
  });
}

export function extractErrorMessage(stderr) {
  const lines = String(stderr || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errorLine = lines.find((l) => /^ERROR:|Video unavailable|Private video|Join this channel|age-restricted|Sign in to confirm/i.test(l));
  if (!errorLine) return null;
  if (/403:?\s*Forbidden/i.test(errorLine) || /403:?\s*Forbidden/i.test(stderr)) {
    return 'YouTube refused the video stream (403 Forbidden). Try again or choose a lower quality; for restricted videos, add a cookies.txt file (see README).';
  }
  return errorLine
    .replace(/^ERROR:\s*/i, '')
    .replace(/https?:\/\/\S+/g, '')
    .slice(0, 240);
}

function isRetryable403(err) {
  return err instanceof YouTubeError && (err.status === 502 || err.status === 504) && /403:?\s*Forbidden|timed out/i.test(err.message);
}

const infoCache = new Map();

export async function fetchVideoInfo(urlInput) {
  const url = normalizeYouTubeUrl(urlInput);
  const cached = infoCache.get(url);
  if (cached && Date.now() - cached.at < config.infoCacheTtlMs) return cached.data;

  let stdout;
  let lastError;
  for (const clientArgs of FALLBACK_CLIENTS) {
    try {
      ({ stdout } = await spawnYtdlp(
        [...commonArgs(), '--dump-single-json', '--skip-download', ...clientArgs, url],
        { timeoutMs: config.infoTimeoutMs },
      ));
      break;
    } catch (err) {
      lastError = err;
      if (!isRetryable403(err)) throw err;
    }
  }
  if (stdout === undefined) throw lastError;

  let raw;
  try {
    raw = JSON.parse(stdout.slice(stdout.indexOf('{')));
  } catch {
    throw new YouTubeError('Could not read video information from YouTube.', 502);
  }

  const data = buildInfoResponse(raw, url);
  infoCache.set(url, { at: Date.now(), data });
  if (infoCache.size > 100) {
    const oldest = infoCache.keys().next().value;
    infoCache.delete(oldest);
  }
  return data;
}

function bestEstimate(formats, duration, fallbackBitrateKbps = 250) {
  if (duration > 0) {
    const bitrate = formats.reduce((max, f) => Math.max(max, Number(f.tbr) || 0), 0) || fallbackBitrateKbps;
    return Math.round((bitrate * 1000 * duration) / 8);
  }
  const sizes = formats.map((f) => Number(f.filesize || f.filesize_approx) || 0).filter(Boolean);
  return sizes.length ? Math.max(...sizes) : null;
}

function describeCodec(vcodec) {
  if (!vcodec || vcodec === 'none') return null;
  if (vcodec.startsWith('avc1')) return 'H.264';
  if (vcodec.startsWith('vp09') || vcodec === 'vp9') return 'VP9';
  if (vcodec.startsWith('av01')) return 'AV1';
  return vcodec.split('.')[0];
}

function buildInfoResponse(raw, canonicalUrl) {
  const formats = Array.isArray(raw.formats) ? raw.formats : [];
  const videoFormats = formats.filter((f) => f.vcodec && f.vcodec !== 'none' && f.height);
  const audioFormats = formats.filter((f) => f.acodec && f.acodec !== 'none' && !f.height);
  const duration = Number(raw.duration) || 0;
  const maxHeight = videoFormats.reduce((m, f) => Math.max(m, Number(f.height) || 0), 0);
  const bestAudioBitrate = audioFormats.reduce((m, f) => Math.max(m, Number(f.tbr) || 0), 0);

  const allVideoEstimate = bestEstimate(videoFormats.concat(audioFormats), duration);
  const h264Formats = videoFormats.filter((f) => String(f.vcodec).startsWith('avc1'));
  const m4aAudio = audioFormats.filter((f) => f.ext === 'm4a');
  const hasH264 = h264Formats.length > 0;
  const highestQualityVideo = [...videoFormats].sort((a, b) =>
    (Number(b.height) || 0) - (Number(a.height) || 0) || (Number(b.tbr) || 0) - (Number(a.tbr) || 0),
  )[0];

  const videoOptions = [];

  if (hasH264) {
    const h264Height = Math.max(...h264Formats.map((f) => Number(f.height) || 0));
    videoOptions.push({
      key: 'best-mp4',
      label: 'Best MP4 (H.264 + AAC)',
      badge: 'RECOMMENDED',
      resolution: `${h264Height}p`,
      description: 'Highest H.264 quality — plays on every device',
      ext: 'mp4',
      fps: h264Formats.reduce((m, f) => Math.max(m, Number(f.fps) || 0), 0) || null,
      codec: 'H.264',
      size: bestEstimate(h264Formats.concat(m4aAudio.length ? m4aAudio : audioFormats), duration),
      recommended: true,
    });
  }

  videoOptions.push({
    key: 'best',
    label: hasH264 ? 'Best original (AV1 / VP9)' : 'Best available quality',
    badge: maxHeight >= 2160 ? '4K+' : maxHeight >= 1080 ? 'MAX' : 'BEST',
    resolution: maxHeight ? `${maxHeight}p` : 'Best',
    description: hasH264
      ? 'Untouched highest bitrate — use MKV/WebM or VLC'
      : 'Highest resolution; converted to H.264 for MP4 playback',
    ext: hasH264 ? 'mkv' : 'mp4',
    fps: videoFormats.reduce((m, f) => Math.max(m, Number(f.fps) || 0), 0) || null,
    codec: describeCodec(highestQualityVideo?.vcodec),
    size: allVideoEstimate,
    recommended: !hasH264,
  });

  const displayHeight = hasH264
    ? Math.max(...h264Formats.map((f) => Number(f.height) || 0))
    : maxHeight;

  for (const res of RESOLUTIONS) {
    if (res.height > displayHeight || res.height === displayHeight) continue;
    const pool = hasH264 ? h264Formats : videoFormats;
    const matching = pool.filter((f) => Number(f.height) <= res.height);
    if (!matching.length) continue;
    const peak = Math.max(...matching.map((f) => Number(f.height) || 0));
    const bestForRes = matching.filter((f) => Number(f.height) === peak);
    const audio = hasH264 && m4aAudio.length ? m4aAudio : audioFormats;
    videoOptions.push({
      key: `v-${res.height}`,
      label: res.label,
      badge: res.badge,
      resolution: `${peak}p`,
      description: hasH264
        ? 'H.264 + AAC in MP4, or original codecs in MKV/WebM'
        : 'Video + audio, muxed into your chosen container',
      ext: hasH264 ? 'mp4' : 'mkv',
      fps: bestForRes.reduce((m, f) => Math.max(m, Number(f.fps) || 0), 0) || null,
      codec: hasH264 ? 'H.264' : describeCodec(bestForRes.sort((a, b) => (Number(b.tbr) || 0) - (Number(a.tbr) || 0))[0]?.vcodec),
      size: bestEstimate(bestForRes.concat(audio), duration),
      recommended: false,
    });
  }

  const audioOptions = AUDIO_DEFS.map((def) => ({
    key: def.key,
    label: def.label,
    format: def.format,
    badge: def.badge,
    description: def.description,
    bitrateKbps: def.bitrateKbps || (bestAudioBitrate ? Math.round(bestAudioBitrate) : null),
    size: duration > 0 && def.bitrateKbps ? Math.round((def.bitrateKbps * 1000 * duration) / 8) : null,
  }));

  return {
    url: canonicalUrl,
    id: raw.id,
    title: raw.title || 'Untitled video',
    channel: raw.channel || raw.uploader || 'Unknown channel',
    channelUrl: raw.channel_url || raw.uploader_url || null,
    duration,
    durationText: formatDuration(duration),
    viewCount: raw.view_count ?? null,
    viewsText: formatCompactNumber(raw.view_count),
    uploadDate: raw.upload_date || null,
    thumbnail: raw.thumbnail || (raw.id ? `https://i.ytimg.com/vi/${raw.id}/hqdefault.jpg` : null),
    description: (raw.description || '').slice(0, 300),
    availability: raw.live_status || null,
    hasH264,
    videoOptions,
    audioOptions,
    sizeLegend: 'Sizes are approximate',
  };
}

export function resolveOption(info, optionKey, container = 'mp4') {
  const videoOption = info.videoOptions.find((o) => o.key === optionKey);
  if (videoOption) {
    const safeContainer = optionKey === 'best-mp4'
      ? 'mp4'
      : (['mp4', 'mkv', 'webm'].includes(container) ? container : 'mp4');
    const hasH264 = Boolean(info.hasH264);
    let selector;
    let postArgs = ['--merge-output-format', safeContainer];

    const heightFilter = optionKey.startsWith('v-') ? (() => {
      const height = Number(optionKey.replace('v-', ''));
      if (!Number.isInteger(height) || height < 144 || height > 4320) {
        throw new YouTubeError('Invalid video quality option.', 400);
      }
      return `[height<=${height}]`;
    })() : '';

    if (safeContainer === 'mp4') {
      if (hasH264) {
        // Always mux H.264 + AAC into MP4 so picture plays on every device.
        const h264 = `bv*[vcodec^=avc1]${heightFilter}`;
        selector = `${h264}+ba[ext=m4a]/${h264}+ba/b[ext=mp4]${heightFilter}`;
        postArgs.push('--postprocessor-args', 'ffmpeg:-movflags +faststart');
      } else {
        // No H.264 stream exists — transcode AV1/VP9 + Opus to H.264/AAC.
        selector = `bv*${heightFilter}+ba/b${heightFilter}`;
        postArgs.push(
          '--postprocessor-args',
          'ffmpeg:-c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart',
        );
      }
    } else if (safeContainer === 'webm') {
      selector = `bv*${heightFilter}[ext=webm]+ba[ext=webm]/bv*${heightFilter}+ba/b${heightFilter}`;
    } else {
      // MKV accepts virtually any codec without re-encoding.
      selector = `bv*${heightFilter}+ba/b${heightFilter}`;
    }

    return {
      type: 'video',
      label: videoOption.label,
      ext: safeContainer,
      selector,
      postArgs,
    };
  }

  const audioDef = AUDIO_DEFS.find((o) => o.key === optionKey);
  if (audioDef) {
    return {
      type: 'audio',
      label: audioDef.label,
      ext: audioDef.key === 'a-original' ? null : audioDef.format.toLowerCase(),
      selector: audioDef.selector,
      postArgs: audioDef.postArgs,
    };
  }

  throw new YouTubeError('Unknown download option. Please analyze the video again.', 400);
}

function attemptDownload({ url, title, option, jobDir, clientArgs, onProgress, signal }) {
  const outputTemplate = path.join(jobDir, '%(id)s.%(ext)s');
  const args = [
    ...commonArgs(),
    '--ffmpeg-location', config.ffmpegBin,
    '--progress-template', `${PROGRESS_PREFIX}%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress._downloaded_bytes_str)s|%(progress._total_bytes_str)s|%(progress.status)s`,
    ...clientArgs,
    '-f', option.selector,
    ...option.postArgs,
    '-o', outputTemplate,
    url,
  ];

  return new Promise((resolve, reject) => {
    const child = spawn(config.ytdlpBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, config.downloadTimeoutMs);

    const onAbort = () => child.kill('SIGTERM');
    if (signal) {
      if (signal.aborted) child.kill('SIGTERM');
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const handleLine = (line) => {
      const text = line.trim();
      if (!text) return;
      const progressIndex = text.indexOf(PROGRESS_PREFIX);
      if (progressIndex !== -1) {
        const parts = text.slice(progressIndex + PROGRESS_PREFIX.length).split('|');
        onProgress({
          stage: 'downloading',
          percent: parsePercent(parts[0]),
          speed: parts[1] || null,
          eta: parts[2] || null,
          downloadedBytes: parseBytes(parts[3]),
          totalBytes: parseBytes(parts[4]),
        });
      } else if (/^\[(Merger|ExtractAudio|VideoConvertor|ffmpeg|MoveFiles)\]/.test(text)) {
        onProgress({ stage: 'processing', percent: 100, statusText: 'Processing & merging media…' });
      }
    };

    let outRemainder = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const lines = (outRemainder + chunk).split(/\r?\n/);
      outRemainder = lines.pop() || '';
      for (const line of lines) handleLine(line);
    });
    child.stdout.on('end', () => {
      if (outRemainder) handleLine(outRemainder);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > 2_000_000) stderr = stderr.slice(-1_000_000);
    });

    child.on('error', (err) => finish(new YouTubeError(`Unable to start downloader: ${err.message}`, 500)));
    child.on('close', async (code) => {
      if (timedOut) return finish(new YouTubeError('Download timed out. Try a lower quality or try again later.', 504));
      if (signal?.aborted) return finish(new YouTubeError('Download cancelled.', 499));
      if (code !== 0) {
        const reason = extractErrorMessage(stderr) || `Download failed (exit code ${code}).`;
        return finish(new YouTubeError(reason, 502));
      }

      try {
        const entries = await fs.readdir(jobDir);
        const files = await Promise.all(
          entries
            .filter((name) => !/\.(part|ytdl|temp)$/i.test(name))
            .map(async (name) => {
              const full = path.join(jobDir, name);
              const stat = await fs.stat(full);
              return stat.isFile() ? { name, full, size: stat.size } : null;
            }),
        );
        const valid = files.filter(Boolean).sort((a, b) => b.size - a.size);
        if (!valid.length) {
          return finish(new YouTubeError('No media file was produced. Please try another format.', 502));
        }
        const source = valid[0];
        const ext = path.extname(source.name).toLowerCase() || `.${option.ext || 'mp4'}`;
        const finalName = `${sanitizeFilename(title)}${ext}`;
        const finalPath = path.join(jobDir, finalName);
        if (source.full !== finalPath) await fs.rename(source.full, finalPath);
        finish(null, { filePath: finalPath, filename: finalName, size: source.size });
      } catch (err) {
        finish(new YouTubeError(`Could not finalize the file: ${err.message}`, 500));
      }
    });
  });
}

export async function runDownload({ url, title, option, jobDir, onProgress, signal }) {
  await fs.mkdir(jobDir, { recursive: true });

  let lastError;
  for (let i = 0; i < FALLBACK_CLIENTS.length; i++) {
    const clientArgs = FALLBACK_CLIENTS[i];
    try {
      return await attemptDownload({ url, title, option, jobDir, clientArgs, onProgress, signal });
    } catch (err) {
      lastError = err;
      const hasNext = i < FALLBACK_CLIENTS.length - 1;
      if (!hasNext || signal?.aborted || !isRetryable403(err)) throw err;
      onProgress({ stage: 'downloading', percent: 0, statusText: 'Retrying with an alternative YouTube stream…' });
      const entries = await fs.readdir(jobDir).catch(() => []);
      await Promise.all(entries.map((name) => fs.rm(path.join(jobDir, name), { recursive: true, force: true }).catch(() => {})));
    }
  }
  throw lastError;
}
