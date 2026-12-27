import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT || 2);
const MAX_FILESIZE = process.env.MAX_FILESIZE || '1500M';
const YTDLP_BIN = process.env.YTDLP_BIN || 'yt-dlp';
const DEFAULT_COOKIES = path.join(__dirname, 'cookies.txt');
const JOB_TTL_MS = 10 * 60 * 1000;

const YT_ID_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/))([\w-]{11})/;

let activeDownloads = 0;
const jobs = new Map();

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Expose-Headers': 'Content-Disposition, Content-Length, X-Video-Id',
    ...extra,
  };
}

function sendJson(res, status, data) {
  res.writeHead(status, corsHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }));
  res.end(JSON.stringify(data));
}

function extractVideoId(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const match = rawUrl.trim().match(YT_ID_RE);
  return match ? match[1] : null;
}

function checkYtDlp() {
  return new Promise((resolve) => {
    const proc = spawn(YTDLP_BIN, ['--version']);
    let version = '';
    proc.stdout.on('data', (d) => { version += d.toString(); });
    proc.on('error', () => resolve({ ok: false, version: null }));
    proc.on('close', (code) => resolve({ ok: code === 0, version: version.trim() || null }));
  });
}

function runYtDlp(videoUrl, outTemplate, onProgress, maxRes = 720) {
  return new Promise((resolve, reject) => {
    const cap = [720, 1080, 1440].includes(Number(maxRes)) ? Number(maxRes) : 720;
    const fmt = cap <= 720
      // Prefer fast pre-muxed 720p MP4 so downloads finish quickly without heavy ffmpeg merging
      ? 'best[ext=mp4][height<=720][acodec!=none][vcodec!=none]/best[ext=mp4][height<=720]/bestvideo[ext=mp4][vcodec^=avc1][height<=720]+bestaudio[ext=m4a]/best[ext=mp4]/best'
      : `bestvideo[ext=mp4][vcodec^=avc1][height<=${cap}]+bestaudio[ext=m4a]/bestvideo[height<=${cap}]+bestaudio/best[ext=mp4][height<=${cap}]/best[ext=mp4]/best`;
    const cookiesFile = process.env.YTDLP_COOKIES || (fs.existsSync(DEFAULT_COOKIES) ? DEFAULT_COOKIES : '');
    const args = [
      '--no-playlist',
      '--no-warnings',
      '--newline',
      '--concurrent-fragments', '16',
      '--http-chunk-size', '10M',
      '--buffer-size', '64K',
      '--throttled-rate', '100K',
      '--retries', '3',
      '--socket-timeout', '15',
      '--max-filesize', MAX_FILESIZE,
      ...(cookiesFile ? ['--cookies', cookiesFile] : []),
      '-f', fmt,
      '--merge-output-format', 'mp4',
      '-o', outTemplate,
      videoUrl,
    ];

    const proc = spawn(YTDLP_BIN, args);
    let stderr = '';
    const parseLine = (chunk) => {
      const text = chunk.toString();
      const pct = text.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
      if (pct && onProgress) onProgress(Math.min(0.95, Number(pct[1]) / 100));
      if (text.includes('[Merger]') && onProgress) onProgress(0.97, 'merging');
    };
    proc.stdout.on('data', parseLine);
    proc.stderr.on('data', (chunk) => {
      parseLine(chunk);
      stderr += chunk.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    proc.on('error', (err) => reject(new Error(`Failed to start yt-dlp: ${err.message}`)));
    proc.on('close', (code) => {
      if (code === 0) return resolve();
      const cleanErr = stderr.trim().split('\n').pop() || `yt-dlp exited with code ${code}`;
      reject(new Error(cleanErr));
    });
  });
}

async function readJsonBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 8192) throw new Error('Request body too large.');
  }
  return body ? JSON.parse(body) : {};
}

async function cleanupJob(job) {
  if (!job || job.cleaned) return;
  job.cleaned = true;
  clearTimeout(job.timer);
  jobs.delete(job.id);
  await fsp.rm(job.jobDir, { recursive: true, force: true }).catch(() => {});
}

async function startJob(videoId, maxRes = 720) {
  const id = crypto.randomUUID();
  const jobDir = path.join(os.tmpdir(), `nexra-yt-${id}`);
  const job = {
    id,
    videoId,
    jobDir,
    status: 'downloading',
    progress: 0,
    filePath: null,
    fileSize: 0,
    error: null,
    cleaned: false,
    timer: null,
  };
  job.timer = setTimeout(() => cleanupJob(job), JOB_TTL_MS);
  jobs.set(id, job);
  activeDownloads++;

  (async () => {
    try {
      await fsp.mkdir(jobDir, { recursive: true });
      const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
      const outTemplate = path.join(jobDir, `${videoId}.%(ext)s`);
      await runYtDlp(canonicalUrl, outTemplate, (p, stage) => {
        job.progress = p;
        if (stage) job.status = stage;
      }, maxRes);
      const files = await fsp.readdir(jobDir);
      const mp4File = files.find((f) => f.endsWith('.mp4')) || files[0];
      if (!mp4File) throw new Error('Download finished but no video file was produced.');
      const filePath = path.join(jobDir, mp4File);
      const stat = await fsp.stat(filePath);
      job.filePath = filePath;
      job.fileSize = stat.size;
      job.progress = 1;
      job.status = 'ready';
    } catch (err) {
      job.status = 'error';
      job.error = err.message || 'Could not download YouTube video.';
      setTimeout(() => cleanupJob(job), 30000);
    } finally {
      activeDownloads = Math.max(0, activeDownloads - 1);
    }
  })();

  return job;
}

async function handleLegacyDownload(req, res, rawUrl) {
  const videoId = extractVideoId(rawUrl);
  if (!videoId) return sendJson(res, 400, { error: 'Enter a valid YouTube video, Shorts, or Live link.' });
  if (activeDownloads >= MAX_CONCURRENT) return sendJson(res, 429, { error: 'Server is busy with other downloads. Try again in a moment.' });

  activeDownloads++;
  const jobDir = path.join(os.tmpdir(), `nexra-yt-${crypto.randomUUID()}`);
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    activeDownloads = Math.max(0, activeDownloads - 1);
    await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    await fsp.mkdir(jobDir, { recursive: true });
    await runYtDlp(`https://www.youtube.com/watch?v=${videoId}`, path.join(jobDir, `${videoId}.%(ext)s`));
    const files = await fsp.readdir(jobDir);
    const mp4File = files.find((f) => f.endsWith('.mp4')) || files[0];
    if (!mp4File) throw new Error('Download finished but no video file was produced.');
    const filePath = path.join(jobDir, mp4File);
    const stat = await fsp.stat(filePath);
    res.writeHead(200, corsHeaders({
      'Content-Type': 'video/mp4',
      'Content-Length': String(stat.size),
      'Content-Disposition': `attachment; filename="youtube-${videoId}.mp4"`,
      'X-Video-Id': videoId,
      'Cache-Control': 'no-store',
    }));
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => cleanup());
    res.on('close', () => { stream.destroy(); cleanup(); });
    stream.on('end', () => cleanup());
    stream.pipe(res);
  } catch (err) {
    await cleanup();
    if (!res.headersSent) sendJson(res, 500, { error: err.message || 'Could not download YouTube video.' });
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders());
    return res.end();
  }

  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && reqUrl.pathname === '/health') {
    const status = await checkYtDlp();
    return sendJson(res, status.ok ? 200 : 503, {
      ok: status.ok,
      ytdlp: status.version,
      activeDownloads,
      maxConcurrent: MAX_CONCURRENT,
    });
  }

  if (req.method === 'POST' && reqUrl.pathname === '/api/yt-start') {
    try {
      const body = await readJsonBody(req);
      const videoId = extractVideoId(body.url);
      if (!videoId) return sendJson(res, 400, { error: 'Enter a valid YouTube video, Shorts, or Live link.' });
      if (activeDownloads >= MAX_CONCURRENT) return sendJson(res, 429, { error: 'Server is busy with other downloads. Try again in a moment.' });
      const job = await startJob(videoId, body.maxRes);
      return sendJson(res, 200, { jobId: job.id, videoId: job.videoId, status: job.status, progress: job.progress });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || 'Invalid JSON body.' });
    }
  }

  if (req.method === 'GET' && reqUrl.pathname.startsWith('/api/yt-job/')) {
    const id = reqUrl.pathname.slice('/api/yt-job/'.length);
    const job = jobs.get(id);
    if (!job) return sendJson(res, 404, { error: 'Download job expired or not found.' });
    return sendJson(res, 200, {
      jobId: job.id,
      videoId: job.videoId,
      status: job.status,
      progress: job.progress,
      fileSize: job.fileSize,
      error: job.error,
    });
  }

  if (req.method === 'GET' && reqUrl.pathname.startsWith('/api/yt-file/')) {
    const id = reqUrl.pathname.slice('/api/yt-file/'.length);
    const job = jobs.get(id);
    if (!job || job.status !== 'ready' || !job.filePath) {
      return sendJson(res, 404, { error: 'Video file not ready or expired.' });
    }
    res.writeHead(200, corsHeaders({
      'Content-Type': 'video/mp4',
      'Content-Length': String(job.fileSize),
      'Content-Disposition': `attachment; filename="youtube-${job.videoId}.mp4"`,
      'X-Video-Id': job.videoId,
      'Cache-Control': 'no-store',
    }));
    const stream = fs.createReadStream(job.filePath);
    stream.on('error', () => cleanupJob(job));
    res.on('close', () => { stream.destroy(); cleanupJob(job); });
    stream.on('end', () => cleanupJob(job));
    return stream.pipe(res);
  }

  if (reqUrl.pathname === '/api/yt-download') {
    if (req.method === 'GET') return handleLegacyDownload(req, res, reqUrl.searchParams.get('url'));
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        return handleLegacyDownload(req, res, body.url);
      } catch (err) {
        return sendJson(res, 400, { error: err.message || 'Invalid JSON body.' });
      }
    }
  }

  sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Nexra YT downloader listening on http://0.0.0.0:${PORT}`);
});
