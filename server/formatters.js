export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatCompactNumber(value) {
  if (!Number.isFinite(value) || value < 0) return null;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M views`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K views`;
  return `${value} views`;
}

export function parsePercent(str) {
  if (!str) return null;
  const n = Number.parseFloat(String(str).replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null;
}

export function parseBytes(str) {
  if (!str) return null;
  const match = String(str).trim().match(/^([\d.,]+)\s*([KMGTP]?i?B|KiB|MiB|GiB|B)?$/i);
  if (!match) return null;
  const num = Number.parseFloat(match[1].replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  const unit = (match[2] || 'B').toUpperCase().replace('IB', '');
  const multipliers = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4, P: 1024 ** 5 };
  return Math.round(num * (multipliers[unit] ?? 1));
}

export function sanitizeFilename(name, maxLength = 90) {
  const cleaned = String(name || 'youtube-download')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '')
    .trim();
  return (cleaned || 'youtube-download').slice(0, maxLength);
}
