import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 8787);
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT || 2);
const MAX_FILESIZE = process.env.MAX_FILESIZE || '1500M';
const YTDLP_BIN = process.env.YTDLP_BIN || 'yt-dlp';

const YT_ID_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/))([\w-]{11})/;

let activeDownloads = 0;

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
  res.writeHead(status, corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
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

function runYtDlp(videoUrl, outTemplate) {
  return new Promise((resolve, reject) => {
    const args = [
      '--no-playlist',
      '--no-warnings',
      '--max-filesize', MAX_FILESIZE,
      '-f', 'bestvideo[ext=mp4][vcodec^=avc1][height<=1080]+bestaudio[ext=m4a]/best[ext=mp4][height<=1080]/best[ext=mp4]/best',
      '--merge-output-format', 'mp4',
      '-o', outTemplate,
      videoUrl,
    ];

    const proc = spawn(YTDLP_BIN, args);
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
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

async function handleDownload(req, res, rawUrl) {
  const videoId = extractVideoId(rawUrl);
  if (!videoId) {
    return sendJson(res, 400, { error: 'Enter a valid YouTube video, Shorts, or Live link.' });
  }

  if (activeDownloads >= MAX_CONCURRENT) {
    return sendJson(res, 429, { error: 'Server is busy with other downloads. Try again in a moment.' });
  }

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
    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const outTemplate = path.join(jobDir, `${videoId}.%(ext)s`);

    await runYtDlp(canonicalUrl, outTemplate);

    const files = await fsp.readdir(jobDir);
    const mp4File = files.find((f) => f.endsWith('.mp4')) || files[0];
    if (!mp4File) {
      throw new Error('Download finished but no video file was produced.');
    }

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
    res.on('close', () => {
      stream.destroy();
      cleanup();
    });
    stream.on('end', () => cleanup());
    stream.pipe(res);
  } catch (err) {
    await cleanup();
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || 'Could not download YouTube video.' });
    }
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

  if (reqUrl.pathname === '/api/yt-download') {
    if (req.method === 'GET') {
      return handleDownload(req, res, reqUrl.searchParams.get('url'));
    }
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        return handleDownload(req, res, body.url);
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
