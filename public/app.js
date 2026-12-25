const $ = (id) => document.getElementById(id);

const el = {
  form: $('url-form'),
  input: $('url-input'),
  analyzeBtn: $('analyze-btn'),
  pasteBtn: $('paste-btn'),
  exampleBtn: $('example-btn'),
  errorBanner: $('error-banner'),
  errorText: $('error-text'),
  loading: $('loading'),
  results: $('results'),
  thumb: $('preview-thumb'),
  duration: $('preview-duration'),
  channel: $('preview-channel'),
  title: $('preview-title'),
  meta: $('preview-meta'),
  desc: $('preview-desc'),
  tabs: document.querySelectorAll('.tab'),
  containerWrap: $('container-wrap'),
  containerHint: $('container-hint'),
  segs: document.querySelectorAll('.seg'),
  options: $('options'),
  summaryLabel: $('summary-label'),
  summaryDetail: $('summary-detail'),
  downloadBtn: $('download-btn'),
  progressCard: $('progress-card'),
  progressDot: $('progress-dot'),
  progressTitle: $('progress-title'),
  progressStatus: $('progress-status'),
  progressPercent: $('progress-percent'),
  progressBar: $('progress-bar'),
  progressError: $('progress-error'),
  statSpeed: $('stat-speed'),
  statEta: $('stat-eta'),
  statSize: $('stat-size'),
  saveBtn: $('save-btn'),
  cancelBtn: $('cancel-btn'),
  dismissBtn: $('dismiss-btn'),
  toast: $('toast'),
};

const CONTAINER_HINTS = {
  mp4: '<strong>MP4 · H.264 + AAC</strong> — plays on phones, TVs, browsers and editors. AV1/VP9-only videos are converted automatically.',
  mkv: '<strong>MKV · original codecs</strong> — highest quality, no re-encode. Best with VLC, mpv or a media player.',
  webm: '<strong>WebM · VP9 / AV1</strong> — compact and browser-friendly, no re-encode.',
};

const state = {
  info: null,
  mode: 'video',
  container: 'mp4',
  selectedVideoKey: 'best',
  selectedAudioKey: 'a-mp3-320',
  jobId: null,
  pollTimer: null,
  autoSaved: false,
};

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 10 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

function formatDate(iso) {
  if (!iso || iso.length !== 8) return null;
  const d = new Date(`${iso.slice(0, 4)}-${iso.slice(4, 6)}-${iso.slice(6, 8)}`);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

let toastTimer;
function showToast(message) {
  el.toast.textContent = message;
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 2600);
}

function showError(message) {
  el.errorText.textContent = message;
  el.errorBanner.classList.remove('hidden');
}

function clearError() {
  el.errorBanner.classList.add('hidden');
  el.errorText.textContent = '';
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function setBusy(busy) {
  el.analyzeBtn.disabled = busy;
  el.analyzeBtn.querySelector('.btn-label').textContent = busy ? 'Analyzing…' : 'Analyze';
  el.loading.classList.toggle('hidden', !busy);
  if (busy) {
    el.results.classList.add('hidden');
    clearError();
  }
}

async function analyze(url) {
  const value = (url || el.input.value).trim();
  if (!value) {
    showError('Paste a YouTube link first.');
    el.input.focus();
    return;
  }
  clearError();
  setBusy(true);
  try {
    const info = await api(`/api/info?url=${encodeURIComponent(value)}`);
    state.info = info;
    el.input.value = value;
    state.selectedVideoKey = info.videoOptions[0]?.key || 'best';
    state.selectedAudioKey = info.audioOptions[0]?.key || 'a-mp3-320';
    renderPreview(info);
    renderOptions();
    el.results.classList.remove('hidden');
  } catch (err) {
    showError(err.message || 'Could not load video details.');
  } finally {
    setBusy(false);
  }
}

function renderPreview(info) {
  if (info.thumbnail && info.thumbnail.startsWith('https://')) {
    el.thumb.src = info.thumbnail;
    el.thumb.alt = `Thumbnail for ${info.title}`;
  } else {
    el.thumb.removeAttribute('src');
  }
  el.duration.textContent = info.durationText || '';
  el.channel.textContent = info.channel || 'Unknown channel';
  el.title.textContent = info.title || 'Untitled video';

  const meta = [];
  if (info.viewsText) meta.push(info.viewsText);
  if (info.durationText) meta.push(info.durationText);
  const date = formatDate(info.uploadDate);
  if (date) meta.push(date);
  el.meta.replaceChildren(...meta.map((text) => {
    const span = document.createElement('span');
    span.textContent = text;
    return span;
  }));
  el.desc.textContent = info.description || '';
}

function currentOptions() {
  if (!state.info) return [];
  return state.mode === 'video' ? state.info.videoOptions : state.info.audioOptions;
}

function currentKey() {
  return state.mode === 'video' ? state.selectedVideoKey : state.selectedAudioKey;
}

function setSelected(key) {
  if (state.mode === 'video') state.selectedVideoKey = key;
  else state.selectedAudioKey = key;
  renderOptions();
}

function optionMetaChips(option) {
  const chips = [];
  if (state.mode === 'video') {
    const container = state.selectedVideoKey === 'best-mp4' ? 'mp4' : state.container;
    if (option.resolution) chips.push(option.resolution);
    if (option.fps) chips.push(`${Math.round(option.fps)} fps`);
    if (option.codec && container !== 'mp4') chips.push(option.codec);
    chips.push(container === 'mp4' ? 'MP4 · H.264/AAC' : `${container.toUpperCase()} · original`);
  } else {
    chips.push(option.format);
    if (option.bitrateKbps) chips.push(`${option.bitrateKbps} kbps`);
  }
  const size = formatBytes(option.size);
  if (size) chips.push(`~${size}`);
  return chips;
}

function renderOptions() {
  const options = currentOptions();
  const selected = currentKey();
  const fragment = document.createDocumentFragment();

  for (const option of options) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'option' + (option.key === selected ? ' selected' : '') + (option.recommended ? ' recommended' : '');
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', String(option.key === selected));
    card.dataset.key = option.key;

    const head = document.createElement('div');
    head.className = 'option-head';
    const badge = document.createElement('span');
    badge.className = 'option-badge';
    badge.textContent = option.badge;
    const label = document.createElement('span');
    label.className = 'option-label';
    label.textContent = option.label;
    head.append(badge, label);

    const desc = document.createElement('p');
    desc.className = 'option-desc';
    desc.textContent = option.description;

    const meta = document.createElement('div');
    meta.className = 'option-meta';
    for (const chip of optionMetaChips(option)) {
      const span = document.createElement('span');
      span.textContent = chip;
      meta.append(span);
    }

    const check = document.createElement('span');
    check.className = 'option-check';
    check.setAttribute('aria-hidden', 'true');

    card.append(head, desc, meta, check);
    fragment.append(card);
  }

  el.options.replaceChildren(fragment);
  updateSummary();
}

function updateSummary() {
  const option = currentOptions().find((o) => o.key === currentKey());
  if (!option) return;
  el.summaryLabel.textContent = option.label;
  const chips = optionMetaChips(option);
  el.summaryDetail.textContent = chips.join('  •  ');
}

function setMode(mode) {
  state.mode = mode;
  for (const tab of el.tabs) {
    const active = tab.dataset.mode === mode;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  el.containerWrap.classList.toggle('hidden', mode !== 'video');
  el.containerHint.classList.toggle('hidden', mode !== 'video');
  renderOptions();
}

function setContainer(container) {
  state.container = container;
  const mp4Only = state.selectedVideoKey === 'best-mp4';
  for (const seg of el.segs) seg.disabled = mp4Only && seg.dataset.container !== 'mp4';
  if (mp4Only) state.container = 'mp4';
  for (const seg of el.segs) {
    const active = seg.dataset.container === state.container;
    seg.classList.toggle('active', active);
    seg.setAttribute('aria-checked', String(active));
  }
  el.containerHint.innerHTML = CONTAINER_HINTS[state.container];
  renderOptions();
}

function updateProgress(job) {
  el.progressTitle.textContent = job.type === 'audio' ? 'Extracting audio' : 'Downloading video';
  el.progressStatus.textContent = job.statusText || job.status;
  el.progressPercent.textContent = `${Math.round(job.percent || 0)}%`;
  el.progressBar.style.width = `${Math.min(100, job.percent || 0)}%`;

  el.statSpeed.textContent = `Speed: ${job.speed || '—'}`;
  el.statEta.textContent = `ETA: ${job.eta || '—'}`;
  const downloaded = formatBytes(job.downloadedBytes);
  const total = formatBytes(job.totalBytes || job.size);
  el.statSize.textContent = downloaded
    ? `Downloaded: ${downloaded}${total ? ` / ${total}` : ''}`
    : (formatBytes(job.size) ? `File size: ~${formatBytes(job.size)}` : 'Downloaded: —');

  const done = job.status === 'completed';
  const failed = job.status === 'error' || job.status === 'cancelled';
  el.progressDot.className = 'status-dot' + (done ? ' done' : failed ? ' error' : ' active');
  el.cancelBtn.classList.toggle('hidden', done || failed);
  el.dismissBtn.classList.toggle('hidden', !done && !failed);
  el.saveBtn.classList.toggle('hidden', !done);
  el.progressError.classList.toggle('hidden', !job.error);
  if (job.error) el.progressError.textContent = job.error;
}

function clearPolling() {
  if (state.pollTimer) clearTimeout(state.pollTimer);
  state.pollTimer = null;
}

function triggerSave(jobId) {
  const a = document.createElement('a');
  a.href = `/api/jobs/${encodeURIComponent(jobId)}/file`;
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}

function pollJob(jobId) {
  clearPolling();
  const tick = async () => {
    if (state.jobId !== jobId) return;
    try {
      const { job } = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
      if (state.jobId !== jobId) return;
      updateProgress(job);
      if (job.status === 'completed') {
        if (!state.autoSaved) {
          state.autoSaved = true;
          triggerSave(jobId);
          showToast('Download ready — saving file');
        }
        return;
      }
      if (job.status === 'error' || job.status === 'cancelled') return;
      state.pollTimer = setTimeout(tick, 700);
    } catch (err) {
      el.progressStatus.textContent = 'Lost connection to server';
      el.progressError.textContent = err.message;
      el.progressError.classList.remove('hidden');
    }
  };
  tick();
}

async function startDownload() {
  if (!state.info) return;
  el.downloadBtn.disabled = true;
  clearError();

  try {
    const payload = {
      url: state.info.url,
      optionKey: currentKey(),
      container: state.mode === 'video' ? state.container : 'mp4',
    };
    const { job } = await api('/api/download', { method: 'POST', body: JSON.stringify(payload) });
    state.jobId = job.id;
    state.autoSaved = false;
    el.progressCard.classList.remove('hidden');
    updateProgress(job);
    el.progressCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    pollJob(job.id);
  } catch (err) {
    showError(err.message || 'Could not start download.');
  } finally {
    el.downloadBtn.disabled = false;
  }
}

async function cancelJob() {
  if (!state.jobId) return;
  try {
    await api(`/api/jobs/${encodeURIComponent(state.jobId)}/cancel`, { method: 'POST' });
    clearPolling();
    el.progressDot.className = 'status-dot error';
    el.progressStatus.textContent = 'Cancelled';
    el.cancelBtn.classList.add('hidden');
    el.dismissBtn.classList.remove('hidden');
    showToast('Download cancelled');
  } catch (err) {
    showToast(err.message);
  }
}

function dismissProgress() {
  clearPolling();
  const id = state.jobId;
  state.jobId = null;
  state.autoSaved = false;
  el.progressCard.classList.add('hidden');
  if (id) api(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
}

// Events
el.form.addEventListener('submit', (e) => {
  e.preventDefault();
  analyze();
});

el.pasteBtn.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim()) return showToast('Clipboard is empty');
    el.input.value = text.trim();
    clearError();
    showToast('Pasted from clipboard');
  } catch {
    el.input.focus();
    showToast('Press Ctrl+V to paste your link');
  }
});

el.exampleBtn.addEventListener('click', () => {
  el.input.value = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
  analyze(el.input.value);
});

el.input.addEventListener('input', clearError);

for (const tab of el.tabs) {
  tab.addEventListener('click', () => setMode(tab.dataset.mode));
}
for (const seg of el.segs) {
  seg.addEventListener('click', () => setContainer(seg.dataset.container));
}
el.options.addEventListener('click', (e) => {
  const card = e.target.closest('.option');
  if (!card) return;
  setSelected(card.dataset.key);
  if (state.mode === 'video') setContainer(state.container);
});
el.downloadBtn.addEventListener('click', startDownload);
el.saveBtn.addEventListener('click', () => { if (state.jobId) triggerSave(state.jobId); });
el.cancelBtn.addEventListener('click', cancelJob);
el.dismissBtn.addEventListener('click', dismissProgress);
