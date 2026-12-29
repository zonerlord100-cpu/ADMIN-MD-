// lib/webpanim.js — turns a WhatsApp sticker (.webp) into a normal video / image.
//
// Why this is its own file: ffmpeg CANNOT decode animated WebP by itself (it
// prints "skipping unsupported chunk: ANIM" and gives one frame, or fails).
// So we split the animated WebP into its frames ourselves, let ffmpeg decode
// each still frame, then ffmpeg stitches them into an mp4 with the right timing.
// Needs only ffmpeg (pkg install ffmpeg) — no sharp, no python.
'use strict';
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { run } = require('./tools');

const u24 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);

function parseWebp(buf) {
  if (buf.length < 16 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const info = { animated: false, width: 0, height: 0, frames: [] };
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + size);
    if (id === 'VP8X' && data.length >= 10) {
      info.animated = !!(data[0] & 0x02);
      info.width  = u24(data, 4) + 1;
      info.height = u24(data, 7) + 1;
    } else if (id === 'ANMF' && data.length > 16) {
      info.frames.push({
        x: u24(data, 0) * 2, y: u24(data, 3) * 2,
        w: u24(data, 6) + 1, h: u24(data, 9) + 1,
        dur: Math.max(20, u24(data, 12)),
        noBlend: !!(data[15] & 0x02), disposeBg: !!(data[15] & 0x01),
        payload: Buffer.from(data.subarray(16)),
      });
    }
    off += 8 + size + (size & 1);
  }
  return info;
}

// builds a stand-alone still .webp out of one animation frame
function frameToWebp(f) {
  let hasAlpha = false, off = 0;
  while (off + 8 <= f.payload.length) {
    const id = f.payload.toString('ascii', off, off + 4);
    const size = f.payload.readUInt32LE(off + 4);
    if (id === 'ALPH' || id === 'VP8L') hasAlpha = true;
    off += 8 + size + (size & 1);
  }
  const vp8x = Buffer.alloc(18);
  vp8x.write('VP8X', 0, 'ascii'); vp8x.writeUInt32LE(10, 4);
  vp8x[8] = hasAlpha ? 0x10 : 0;
  vp8x.writeUIntLE(f.w - 1, 12, 3); vp8x.writeUIntLE(f.h - 1, 15, 3);
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), vp8x, f.payload]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

const BG = process.env.STICKER_VIDEO_BG || 'black';

// returns { kind: 'video', buffer } for animated stickers or { kind: 'image', buffer } for still ones
async function stickerToMedia(webpBuf) {
  const info = parseWebp(webpBuf);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin_stk_'));
  const P = (n) => path.join(dir, n);
  try {
    // ── still sticker → PNG ──
    if (!info || !info.animated || !info.frames.length) {
      fs.writeFileSync(P('in.webp'), webpBuf);
      await run('ffmpeg', ['-y', '-i', P('in.webp'), '-frames:v', '1', P('out.png')], 30000);
      return { kind: 'image', buffer: fs.readFileSync(P('out.png')) };
    }

    // ── animated sticker → mp4 ──
    const frames = info.frames.slice(0, 200);
    const W = info.width || frames[0].w, H = info.height || frames[0].h;
    frames.forEach((f, i) => fs.writeFileSync(P(`f${String(i).padStart(4, '0')}.webp`), frameToWebp(f)));
    // frames that cover the whole canvas can be used as they are; smaller ones
    // (WebP "sub-frames") must be painted onto the previous picture.
    const fullCanvas = frames.every(f => f.x === 0 && f.y === 0 && f.w === W && f.h === H);
    if (fullCanvas) {
      // same size everywhere → one ffmpeg call decodes them all
      await run('ffmpeg', ['-y', '-start_number', '0', '-i', P('f%04d.webp'), '-start_number', '0', P('p%04d.png')], 120000);
    } else {
      // different sizes → decode one by one (ffmpeg would stretch them to the first size otherwise)
      for (let i = 0; i < frames.length; i++) {
        const n = String(i).padStart(4, '0');
        await run('ffmpeg', ['-y', '-i', P(`f${n}.webp`), '-frames:v', '1', P(`p${n}.png`)], 30000);
      }
    }
    const pic = (i) => P(`p${String(i).padStart(4, '0')}.png`);
    const shown = [];
    if (fullCanvas) {
      frames.forEach((_, i) => shown.push(pic(i)));
    } else {
      let canvas = P('canvas.png');
      await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', `color=c=black@0.0:s=${W}x${H},format=rgba`, '-frames:v', '1', canvas], 30000);
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i], out = P(`c${String(i).padStart(4, '0')}.png`);
        await run('ffmpeg', ['-y', '-i', canvas, '-i', pic(i), '-filter_complex',
          `[0:v][1:v]overlay=${f.x}:${f.y}:format=auto,format=rgba`, '-frames:v', '1', out], 30000);
        shown.push(out);
        if (f.disposeBg) {
          canvas = P('canvas.png');                   // next frame starts from a clear canvas
        } else {
          canvas = out;
        }
      }
    }

    // concat list with each frame's own duration
    const lines = [];
    shown.forEach((file, i) => { lines.push(`file '${file}'`); lines.push(`duration ${(frames[i].dur / 1000).toFixed(3)}`); });
    lines.push(`file '${shown[shown.length - 1]}'`);
    fs.writeFileSync(P('list.txt'), lines.join('\n'));

    const even = (n) => n + (n % 2);
    await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', P('list.txt'),
      '-f', 'lavfi', '-i', `color=c=${BG}:s=${even(W)}x${even(H)}`,
      '-filter_complex', `[0:v]format=rgba,pad=${even(W)}:${even(H)}:0:0:color=0x00000000[fg];[1:v][fg]overlay=shortest=1:format=auto,fps=20,format=yuv420p`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-movflags', 'faststart', '-an', P('out.mp4')], 180000);
    return { kind: 'video', buffer: fs.readFileSync(P('out.mp4')) };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

module.exports = { stickerToMedia, parseWebp };
