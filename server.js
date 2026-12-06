const express = require('express');
const multer = require('multer');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const ffmpeg = require('ffmpeg-static');

const app = express();
const upload = multer({ dest: '/tmp/tools-uploads', limits: { fileSize: 60 * 1024 * 1024 } });
fs.mkdirSync('/tmp/tools-uploads', { recursive: true });

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/health', (req, res) => res.json({ ok: true, service: 'arabic-tools-server' }));

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, args, { timeout: 600000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve();
    });
  });
}

function cleanup(...files) {
  files.forEach(f => { if (f) fs.promises.unlink(f).catch(() => {}); });
}

app.post('/api/audio-trim', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'missing file' });
  const start = Math.max(0, Number(req.body.start) || 0);
  const end = Math.max(start + 0.1, Number(req.body.end) || start + 10);
  const bitrate = [32, 64, 96, 128].includes(Number(req.body.bitrate)) ? Number(req.body.bitrate) : 64;
  const out = path.join('/tmp/tools-uploads', `${req.file.filename}-cut.mp3`);
  try {
    await runFfmpeg(['-y', '-ss', String(start), '-i', req.file.path, '-t', String(end - start), '-ac', '1', '-ar', '22050', '-b:a', `${bitrate}k`, out]);
    res.download(out, 'audio-cut.mp3', () => cleanup(req.file.path, out));
  } catch (e) {
    cleanup(req.file.path, out);
    res.status(500).json({ error: 'audio failed' });
  }
});

const videoJobs = new Map();

app.post('/api/video/start', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'missing file' });
  const width = [480, 640, 854].includes(Number(req.body.width)) ? Number(req.body.width) : 640;
  const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const out = path.join('/tmp/tools-uploads', `${id}-compressed.mp4`);
  const job = { status: 'processing', out, input: req.file.path, started: Date.now() };
  videoJobs.set(id, job);
  res.json({ id });
  try {
    await runFfmpeg(['-y', '-i', req.file.path, '-vf', `fps=24,scale='min(${width},iw)':-2`, '-c:v', 'libx264', '-crf', '30', '-preset', 'ultrafast', '-threads', '2', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', out]);
    job.status = 'done';
  } catch (e) {
    job.status = 'error';
    job.error = 'video failed';
  } finally {
    cleanup(job.input);
    setTimeout(() => { videoJobs.delete(id); cleanup(out); }, 15 * 60 * 1000);
  }
});

app.get('/api/video/status/:id', (req, res) => {
  const job = videoJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'not found' });
  res.json({ status: job.status, error: job.error || null, seconds: Math.round((Date.now() - job.started) / 1000) });
});

app.get('/api/video/download/:id', (req, res) => {
  const job = videoJobs.get(req.params.id);
  if (!job || job.status !== 'done') return res.status(404).json({ error: 'not ready' });
  res.download(job.out, 'compressed-video.mp4', () => { videoJobs.delete(req.params.id); cleanup(job.out); });
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`arabic-tools-server listening on ${port}`));
