// Read-only regression check on an active local stream. Keep credentials out of subprocesses and reports.
const {spawn} = require('node:child_process');
const {resolve} = require('node:path');
const {writeFileSync} = require('node:fs');
const {setTimeout: sleep} = require('node:timers/promises');
const base = 'http://127.0.0.1:8080';
const ffmpeg = resolve(__dirname, '../ffmpeg/ffmpeg.exe');

async function get(url) {
  if (new URL(url).origin !== base) throw new Error('拒绝非本机 HLS 地址');
  const r = await fetch(url, {signal:AbortSignal.timeout(4000), redirect:'error', cache:'no-store'});
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r;
}

// MPEG-TS video PES starts carry the presentation clock in 90 kHz ticks.
// Sorting before checking accommodates B-frame reordering within closed GOPs.
function videoTimes(bytes) {
  const pts = [];
  for (let start=0; start+188<=bytes.length; start+=188) {
    if (!(bytes[start+1]&0x40) || !(bytes[start+3]&0x10)) continue;
    const p = start+4+((bytes[start+3]&0x20) ? 1+bytes[start+4] : 0);
    if (p+14>start+188 || bytes.readUIntBE(p,3)!==1 ||
        (bytes[p+3]&0xf0)!==0xe0 || !(bytes[p+7]&0x80)) continue;
    pts.push((bytes[p+9]>>1&7)*2**30 + (bytes.readUInt16BE(p+10)>>1)*32768 +
      (bytes.readUInt16BE(p+12)>>1));
  }
  return pts.sort((a,b)=>a-b);
}

function decode(bytes) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, [
      '-hide_banner','-loglevel','error','-xerror','-threads','1','-f','mpegts','-i','pipe:0',
      '-map','0:v:0','-map','0:a:0?','-fps_mode','passthrough','-enc_time_base:v','1:90000','-progress','pipe:1','-f','null','-'
    ], {windowsHide:true,timeout:8000});
    let progress = '', diagnostic = '';
    child.on('error', reject);
    child.stdout.on('data', b => progress += b);
    child.stderr.on('data', b => diagnostic += b);
    child.stdin.on('error', () => {}); // A decoder error may close stdin early.
    child.stdin.end(bytes);
    child.on('close', code => {
      const frames = Number([...progress.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1] || 0);
      resolve({frames, decoded:code === 0 && frames > 0 && !diagnostic,
        diagnostic:diagnostic.trim().slice(0, 240)});
    });
  });
}

async function check(id, count, output, fps) {
  if (!id || !Number.isInteger(count) || count < 1 || count > 3600 || !(fps>=0 && fps<=240)) {
    throw new Error('用法：node tools/check-hls.cjs <正在推流的ID> [分片数] [报告.json] [固定帧率]');
  }
  const {streams} = await (await get(base+'/api/streams')).json();
  const stream = streams.find(s => s.id === id && s.enabled);
  if (!stream) throw new Error('未找到启用的直播流');
  const report = {startedAt:new Date(), requested:count, fps, segments:[], missing:[], timingGaps:[]};
  let next, lastPts, lastSeen = Date.now();
  try {
    while (report.segments.length < count) {
      if (Date.now()-lastSeen>15000) throw new Error('播放列表已连续 15 秒没有更新');
      const manifest = await (await get(stream.hlsUrl)).text();
      const start = Number(manifest.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1]);
      const entries = [...manifest.matchAll(/#EXTINF:([\d.]+)[^\n]*\n([^#\r\n]+)/g)];
      if (!Number.isInteger(start) || !entries.length) throw new Error('无有效的 HLS 序列或分片');
      if (next !== undefined && start>next) report.missing.push({from:next,to:start-1});
      for (const [i, [, duration, path]] of entries.entries()) {
        const sequence = start+i;
        if (sequence<next || report.segments.length>=count) continue;
        const item = {sequence, duration:Number(duration), at:new Date()};
        try {
          const segment = new URL(path.trim(), stream.hlsUrl);
          if (!segment.pathname.endsWith('.ts')) throw new Error('非 TS 路径');
          const bytes = Buffer.from(await (await get(segment)).arrayBuffer());
          item.bytes = bytes.length;
          item.aligned = !!bytes.length && bytes.length%188===0;
          for (let pos=0; pos<bytes.length; pos+=188) if (bytes[pos]!==0x47) item.aligned = false;
          const times = videoTimes(bytes);
          item.videoTimestamps = times.length;
          for (const pts of times) {
            if (lastPts!==undefined && fps) {
              const gap = (pts-lastPts+2**33)%(2**33);
              if (gap>1.5*90000/fps || !gap) report.timingGaps.push({sequence,gapMs:gap/90});
            }
            lastPts = pts;
          }
          Object.assign(item, await decode(bytes));
        } catch (err) { item.error = err.code || '分片请求或解码失败'; }
        report.segments.push(item);
        next = sequence+1;
        lastSeen = Date.now();
      }
      if (report.segments.length<count) await sleep(450);
    }
  } finally {
    const failures = report.segments.filter(s => !s.aligned || !s.decoded || (fps && !s.videoTimestamps));
    report.finishedAt = new Date();
    report.failed = failures.length;
    console.log('分片数',report.segments.length,'解码或封包异常',report.failed,'序号缺口',report.missing.length,
      '时间戳异常', fps ? report.timingGaps.length : '未指定固定帧率');
    if (output) writeFileSync(output, JSON.stringify(report,null,2));
    if (failures.length || report.missing.length || report.timingGaps.length || report.segments.length<count) process.exitCode = 1;
  }
}

check(process.argv[2], Number(process.argv[3] || 30), process.argv[4], Number(process.argv[5] || 0)).catch(err => {
  console.error(err.message.replace(/token=[^\s]+/gi,'token=***'));
  process.exitCode = 1;
});
