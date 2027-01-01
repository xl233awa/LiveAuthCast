// Optional local benchmark. Use an idle test stream in a disposable server copy.
// Browser samples retain frame IDs/times in Node so multi-minute tests do not grow
// the page's memory without bound. Playback metadata comes from the real rVFC.
const {spawn} = require('node:child_process');
const {existsSync, mkdirSync} = require('node:fs');
const {resolve} = require('node:path');
const {performance} = require('node:perf_hooks');
const {setTimeout: delay} = require('node:timers/promises');

const base = 'http://127.0.0.1:8080';
const ffmpeg = resolve(__dirname, '../ffmpeg/ffmpeg.exe');
const hd = process.argv.includes('--hd');
const pushOnly = process.argv.includes('--push') || process.argv.includes('--reference');
const reference = process.argv.includes('--reference');
const options = {};
const valued = ['duration','warmup','interval','viewers','output','fps','bitrate'];
for (let i=3; i<process.argv.length; i++) {
  const [key, value] = process.argv[i].replace(/^--/,'').split(/=(.*)/);
  if (valued.includes(key)) {
    options[key] = value ?? process.argv[++i];
    if (!options[key] || options[key].startsWith('--')) throw new Error('Missing --'+key+' value');
  } else if (['long','hd','fhd','gpu','visible','compat','push','reference','reconnect','av','strict','fullsize'].includes(key)) options[key]=true;
  else throw new Error('Unknown option: '+key);
}
if (options.reconnect && options.compat) throw new Error('--reconnect requires direct playback');
if (options.av && (pushOnly || options.compat)) throw new Error('--av requires direct playback');
if (pushOnly && (options.strict || options.fullsize || options.reconnect || options.compat)) throw new Error('Requested options require a preview');
function numberOption(name, fallback, min, max) {
  if (options[name] === undefined) return fallback;
  const value = Number(options[name]);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`--${name} 必须是 ${min}～${max} 之间的数字。`);
  }
  return value;
}
const fhd = !!options.fhd;
const fps = numberOption('fps',30,10,60);
const width = fhd ? 1920 : hd ? 1280 : 640;
const height = fhd ? 1080 : hd ? 720 : 360;
const bitrate = numberOption('bitrate', fhd ? 6000 : hd ? 3000 : 1200,256,50000);
const soakSeconds = numberOption('duration', options.long ? 600 : 60, 10, 86400);
const warmupMs = numberOption('warmup', 1500, 0, 600000);
const intervalMs = numberOption('interval', 2000, 100, 60000);
const viewers = numberOption('viewers', 1, 1, 8);
const outputPath = options.output ? resolve(options.output) : null;
if (outputPath) mkdirSync(resolve(outputPath, '..'), {recursive:true});

let stopped = false;
process.on('SIGINT', () => { stopped = true; });
process.on('SIGTERM', () => { stopped = true; });

// Encode the frame ID as black/white bars in the top 64 rows of a YUV420 frame.
const freeBuffers = [];
function frame(id) {
  const buf = freeBuffers.pop() || Buffer.alloc(width * height * 1.5, 128);
  const mark = options.av && id%fps < 3;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      buf[width*y+x] = y < 64 ? ((x < 576 ? ((id >> Math.floor(x/24)) & 1) : x < 608) ? 235 : 16)
        : 16 + ((x + id*6) ^ (y + id)) % 218;
    }
  }
  if (options.av) {
    for (let y=64; y<128; y++) buf.fill(mark ? 235 : 16, width*y, width*y+64);
  }
  return buf;
}

function quantile(sorted, fraction) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}
function summary(values) {
  const sorted = [...values].sort((a,b) => a-b);
  return {count:sorted.length, p50:quantile(sorted,.5), p95:quantile(sorted,.95),
    p99:quantile(sorted,.99), min:sorted[0] ?? null, max:sorted.at(-1) ?? null,
    mean:sorted.length ? sorted.reduce((a,b) => a+b,0)/sorted.length : null};
}
function round(n) {return Math.round(n*100)/100;}

// Use timestamps for cadence, but verify their origin against visible frame numbers.
// AAC priming, cached GOPs and MSE can all shift the media clock.
async function installSampler(page) {
  await page.evaluate(({intervalMs, fps, av}) => {
    const video = document.querySelector('[data-benchmark] video');
    const status = document.querySelector('[data-benchmark] .preview-status');
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    const state = window.__benchmark = {samples:[], events:[], resources:[], pulses:[], epoch:0};
    const event = type => state.events.push({at:Date.now(), type, epoch:state.epoch,
      status:status.textContent, hidden:document.hidden, readyState:video.readyState});
    for (const type of ['playing','waiting','stalled','seeking','error','emptied','pause','ended']) {
      video.addEventListener(type, () => {
        if (type === 'emptied') { state.epoch++; state.inEpoch = 0; }
        event(type);
      });
    }
    document.addEventListener('visibilitychange', () => event('visibility'));
    state.inEpoch = 0;
    function read(now, meta) {
      const receivedAt = Date.now();
      // Keep the conservative observation time and the compositor forecast.
      // A blocked JS thread can receive a callback after its frame was presented.
      const forecast = receivedAt + Math.round(meta.expectedDisplayTime-performance.now());
      const sample = {epoch:state.epoch, mediaTime:meta.mediaTime, presented:meta.presentedFrames,
        displayed:Math.max(receivedAt,forecast), forecast,
        receivedAt, tick:Math.round(meta.mediaTime*fps)};
      // Sample infrequently to avoid a synchronous GPU readback on every frame.
      if (state.inEpoch % 60 === 0 || [5,15,30].includes(state.inEpoch)) {
        ctx.drawImage(video,0,28,640,1,0,0,640,1);
        const pixels = ctx.getImageData(0,0,640,1).data;
        let id = 0;
        for (let bit=0; bit<24; bit++) if (pixels[4*(bit*24+12)]>128) id += 1<<bit;
        if (id && pixels[4*590]>160 && pixels[4*622]<90) sample.barcode = id;
      }
      state.inEpoch++;
      state.samples.push(sample);
      state.cb = video.requestVideoFrameCallback(read);
    }
    state.cb = video.requestVideoFrameCallback(read);
    // Observe the decoded audio track without sending a test tone to speakers.
    // The input pulse shares PTS with the first video frame of each second.
    let audio, pollAudio, source, input;
    if (av) {
      audio = new AudioContext({latencyHint:'interactive'});
      const analyser = audio.createAnalyser();
      analyser.fftSize = 256;
      const pcm = new Float32Array(analyser.fftSize);
      let lastPulse = 0;
      pollAudio = setInterval(() => {
        const stream = video.srcObject;
        if (!stream || !stream.getAudioTracks().length) return;
        if (input !== stream) {
          if (source) source.disconnect();
          input = stream;
          source = audio.createMediaStreamSource(stream);
          source.connect(analyser);
          audio.resume().catch(() => {});
        }
        analyser.getFloatTimeDomainData(pcm);
        const now = Date.now();
        if (now-lastPulse > 400 && pcm.some(value => Math.abs(value)>0.06)) {
          state.pulses.push({at:now,epoch:state.epoch});
          lastPulse = now;
        }
      }, 5);
    }
    const timer = setInterval(() => {
      const quality = video.getVideoPlaybackQuality?.();
      state.resources.push({at:Date.now(), heapMiB:performance.memory?.usedJSHeapSize/1048576 || null,
        hidden:document.hidden, focused:document.hasFocus(), currentTime:video.currentTime,
        decodedWidth:video.videoWidth, decodedHeight:video.videoHeight,
        displayWidth:video.clientWidth, displayHeight:video.clientHeight,
        totalFrames:quality?.totalVideoFrames, dropped:quality?.droppedVideoFrames, ...video.lacStats?.()});
    },intervalMs);
    state.collect = stop => {
      if (stop) {
        clearInterval(timer);
        clearInterval(pollAudio);
        if (audio) audio.close();
        video.cancelVideoFrameCallback(state.cb);
      }
      return {samples:state.samples.splice(0), events:state.events.splice(0), pulses:state.pulses.splice(0),
        resources:state.resources.splice(0), status:status.textContent, hidden:document.hidden};
    };
    event('start');
  }, {intervalMs, fps, av:!!options.av});
}

async function preview(browser, id) {
  const sessions = [];
  for (let i=0; i<viewers; i++) {
    const page = await browser.newPage({viewport:options.fullsize ? {width,height} : {width:1280,height:840}});
    if (options.visible) await page.bringToFront();
    if (options.compat) await page.route('**/js/direct-flv.js', route => route.abort());
    const result = {samples:[], events:[], resources:[], pulses:[], pageErrors:[], reconnects:[]};
    page.on('pageerror', error => result.pageErrors.push(error.name));
    // Terminate only the test viewer's own FLV response, leaving the publisher running.
    if (options.reconnect) await page.addInitScript(() => {
      const fetchOriginal = window.fetch.bind(window);
      let active;
      window.fetch = async (input, init) => {
        const response = await fetchOriginal(input, init);
        if (typeof input !== 'string' || !input.includes('.flv') || !response.body) return response;
        const reader = response.body.getReader();
        let closed = false;
        const body = new ReadableStream({
          start(controller) {
            active = () => {
              if (closed) throw new Error('FLV already closed');
              closed = true;
              controller.error(new Error('Simulated network interruption'));
              reader.cancel().catch(() => {});
            };
          },
          async pull(controller) {
            const item = await reader.read();
            if (closed) return;
            if (item.done) { closed = true; controller.close(); }
            else controller.enqueue(item.value);
          },
          cancel() { closed = true; return reader.cancel(); }
        });
        return new Response(body,{status:response.status, headers:response.headers});
      };
      window.interruptPreview = () => { active(); return Date.now(); };
    });
    await page.goto(base + '/admin');
    await page.waitForFunction(id => {
      const card = [...document.querySelectorAll('[data-stream-id]')].find(el => el.dataset.streamId === id);
      if (card) card.setAttribute('data-benchmark','');
      return !!card;
    },id,{timeout:5000});
    if (options.visible) {
      result.screenAwake = await page.evaluate(async () => {
        try {
          // Scoped to the foreground test tab; the browser releases this on close.
          window.benchmarkWakeLock = await navigator.wakeLock.request('screen');
          return true;
        } catch { return false; }
      });
    }
    await installSampler(page);
    sessions.push({page,result});
  }
  return sessions;
}

function analyze(viewer, sent) {
  const {samples, reconnects, events} = viewer;
  const epochs = new Map();
  for (const sample of samples) {
    if (!epochs.has(sample.epoch)) epochs.set(sample.epoch, []);
    epochs.get(sample.epoch).push(sample);
  }
  const calibration = [];
  for (const [epoch, group] of epochs) {
    const votes = new Map();
    for (const s of group) if (s.barcode !== undefined) {
      const offset = s.tick - s.barcode;
      votes.set(offset,(votes.get(offset)||0)+1);
    }
    const [offset, matches] = [...votes].sort((a,b) => b[1]-a[1])[0] || [null,0];
    const probes = [...votes.values()].reduce((a,b)=>a+b,0);
    const valid = matches >= 2 && matches > probes/2;
    calibration.push({epoch, offset, matches, probes, valid, frames:group.length});
    if (valid) for (const s of group) s.id = s.tick-offset;
  }
  for (const r of reconnects) {
    const first = samples.find(s => s.epoch>r.epoch && s.receivedAt>=r.at);
    r.firstFrameMs = first ? first.displayed-r.at : null;
    r.excludedUntil = first ? first.displayed+warmupMs : Infinity;
  }
  const gaps = [], times = [], allGaps = [], avOffsets = [], lateCallbacks = [];
  const pulses = new Map();
  for (const pulse of viewer.pulses) {
    if (!pulses.has(pulse.epoch)) pulses.set(pulse.epoch, []);
    pulses.get(pulse.epoch).push(pulse.at);
  }
  let last, missingFrames=0, excluded=0, invalid=0, missedCallbacks=0, unpresented=0;
  for (const s of samples) {
    if (s.displayed < viewer.clickedAt+warmupMs) continue;
    if (reconnects.some(r => s.receivedAt>=r.at && s.displayed<r.excludedUntil)) {
      last = null; excluded++; continue;
    }
    if (last) {
      gaps.push(s.displayed-last.displayed);
      if (s.epoch===last.epoch) missedCallbacks += Math.max(0,s.presented-last.presented-1);
      if (s.epoch===last.epoch && last.id != null && s.id != null) {
        missingFrames += Math.max(0,s.id-last.id-1);
        unpresented += Math.max(0,s.id-last.id-(s.presented-last.presented));
      }
    }
    last = s;
    if (sent[s.id] == null) { invalid++; continue; }
    s.latencyMs = s.displayed-sent[s.id];
    times.push(s.latencyMs);
    if (s.receivedAt > s.forecast) lateCallbacks.push(s.receivedAt - s.forecast);
    if (options.av && s.id%fps===0) {
      const candidates = pulses.get(s.epoch);
      if (candidates) {
        while (candidates.length && candidates[0]<s.displayed-500) candidates.shift();
        if (candidates[0]<s.displayed+500) avOffsets.push(candidates.shift()-s.displayed);
      }
    }
  }
  for (let i=1; i<samples.length; i++) allGaps.push(samples[i].displayed-samples[i-1].displayed);
  const count = type => events.filter(e => e.type===type).length;
  const interruptions = events.filter(e => e.at>=viewer.clickedAt+warmupMs &&
    !reconnects.some(r => e.at>=r.at && e.at<r.excludedUntil) &&
    ['waiting','stalled','seeking','error','emptied','ended','pause'].includes(e.type));
  return {calibration, firstFrameMs:samples.length ? samples[0].displayed-viewer.clickedAt : null,
    unpresented, steadyInterruptions:interruptions.length, callbackDelayMs:summary(lateCallbacks),
    stableSamples:times.length, invalidSamples:invalid, missingFrames, missedCallbacks, latencyMs:summary(times),
    negativeSamples:times.filter(t=>t<0).length, over100:times.filter(t=>t>100).length,
    gapMs:summary(gaps), gapsOver50:gaps.filter(g=>g>50).length,
    displayFps:round(1000*gaps.length/gaps.reduce((a,b)=>a+b,0)) || 0,
    maxGapMs:summary(gaps).max, gapsOver100:gaps.filter(g=>g>100).length,
    allMaxGapMs:summary(allGaps).max, reconnectSamplesExcluded:excluded,
    waitingEvents:count('waiting'), stalledEvents:count('stalled'), seekingEvents:count('seeking'),
    errorEvents:count('error'), heapMiB:summary(viewer.resources.map(r => r.heapMiB).filter(Number.isFinite)),
    audioMinusVideoMs:options.av ? summary(avOffsets) : undefined};
}

// An acceptance gate for controlled benchmarks. A late callback is a reason to
// investigate, not proof that a physical display froze.
function qualityIssues(viewer, targetFps, compat) {
  const a = viewer.analysis;
  const issues = [];
  if (!compat && !viewer.status.includes('低延迟')) issues.push('未保持直解');
  if (a.steadyInterruptions || viewer.pageErrors.length) issues.push('播放中断或页面异常');
  if (a.displayFps < targetFps*0.99) issues.push('采样帧率低于目标的 99%');
  if (a.gapsOver50) issues.push('稳态帧间隔超过 50 ms');
  if (a.latencyMs.p95 == null || a.latencyMs.p95>100) issues.push('P95 未达到 100 ms 目标');
  return issues;
}

async function runPreview(browser, stream, sent, encoderStartedAt, report) {
  await delay(Math.max(0, encoderStartedAt+2400-Date.now()));
  const sessions = await preview(browser, stream.id);
  report.sessions = sessions.map(s=>s.result);
  await Promise.all(sessions.map(async ({page,result}) => {
    result.clickedAt = Date.now();
    await page.locator('[data-benchmark] [data-preview-toggle]').click();
    if (options.fullsize) {
      await page.addStyleTag({content:'[data-benchmark] video {position:fixed!important;inset:0!important;'+
        'width:100vw!important;height:100vh!important;z-index:2147483647!important;object-fit:contain!important}'});
    }
  }));
  const start = Date.now();
  const until = start+soakSeconds*1000;
  let nextLog = start, interrupted = false;
  try {
    while (!stopped && Date.now()<until) {
      await delay(Math.min(1000,Math.max(1,until-Date.now())));
      const now = Date.now();
      const finish = now>=until || stopped;
      await Promise.all(sessions.map(async ({page,result},index) => {
        const batch = await page.evaluate(stop=>window.__benchmark.collect(stop), finish);
        for (const key of ['samples','events','resources','pulses']) result[key].push(...batch[key]);
        result.status = batch.status;
        result.hidden = batch.hidden;
        if (report.encoderExit) throw new Error("推流提前结束");
        const last = result.samples.at(-1);
        if (now-(last?.receivedAt ?? result.clickedAt)>10000) {
          throw new Error('观看端 '+(index+1)+' 连续 10 秒没有新帧。状态 '+result.status+'，后台 '+result.hidden);
        }
        if (!interrupted && options.reconnect && now-start>=soakSeconds*500) {
          if (!last) throw new Error('主动断流前没有视频帧');
          const at = await page.evaluate(()=>window.interruptPreview());
          result.reconnects.push({at,epoch:last.epoch});
        }
      }));
      if (now-start>=soakSeconds*500) interrupted = true;
      if (now>=nextLog || finish) {
        nextLog = now+10000;
        console.log('进度',Math.round((now-start)/1000)+'/'+soakSeconds+'s',sessions.map(({result:r}) => {
          const q = r.resources.at(-1);
          return [r.samples.length,q?.decoded,q?.written,q?.totalFrames,r.hidden?'hidden':'visible'].join('/');
        }).join(' '));
      }
    }
  } finally {
    report.observedSeconds = round((Date.now()-start)/1000);
    for (const {result} of sessions) {
      const a = result.analysis = analyze(result,sent);
      result.qualityIssues = qualityIssues(result,fps,options.compat);
      if (result.qualityIssues.length) console.log('需复核',result.qualityIssues.join('，'));
      if (options.av) console.log('解码音频减画面预计显示时间 (ms)', a.audioMinusVideoMs);
      console.log(width+'×'+height,result.status,'P50/P95/P99',a.latencyMs.p50,a.latencyMs.p95,a.latencyMs.p99,
        'ms，采样 fps',a.displayFps,'>100ms',a.over100,'未观测帧',a.missingFrames,'最大稳态间隔',a.maxGapMs,'ms，重连',result.reconnects);
    }
  }
  if (stopped) throw new Error('测试提前停止');
  for (const v of report.sessions) {
    const a = v.analysis;
    const excludedMs = v.reconnects.reduce((sum,r)=>sum+(r.firstFrameMs||0)+warmupMs,0);
    if (a.stableSamples < 0.9*fps*(report.observedSeconds-(warmupMs+excludedMs)/1000)) {
      throw new Error('采样覆盖率不足 90%，检查播放质量、可见性和解码计数');
    }
    if (a.stableSamples<30 || a.invalidSamples>0 || a.negativeSamples>0) throw new Error('帧号或时钟校验未通过，请查看原始报告');
    if (v.reconnects.some(r=>r.firstFrameMs===null)) throw new Error('重连未恢复');
    if (options.av && a.audioMinusVideoMs.count<3) throw new Error('音画同步有效样本不足');
    if (options.fullsize && !v.resources.some(r=>r.decodedWidth===width && r.decodedHeight===height &&
        r.displayWidth===width && r.displayHeight===height)) throw new Error('未确认原分辨率播放');
    if (options.strict && v.qualityIssues.length) throw new Error('严格验收未通过，请查看报告');
  }
}


async function main(id) {
  if (!id) throw new Error('用法：node tools/measure-latency.cjs <空闲测试流ID> [--hd] [--duration 600] [--output report.json]');
  if (!existsSync(ffmpeg)) throw new Error('请先准备 ffmpeg/ffmpeg.exe');
  const list = await (await fetch(base + '/api/streams')).json();
  const stream = list.streams.find(s => s.id === id && s.enabled);
  if (!stream || !stream.rtmpPush.startsWith('rtmp://127.0.0.1:1935/')) {
    throw new Error('需要已启用的本机测试流。');
  }
  const browser = pushOnly ? null : await require('playwright').chromium.launch({channel:'msedge', headless:!options.visible,
    args:process.argv.includes('--gpu') ? [] : ['--disable-gpu']});
  const report = {startedAt:new Date().toISOString(), streamId:id, width, height, fps, bitrateKbps:bitrate,
    mode:pushOnly ? (reference ? 'reference-push' : 'push') : (options.compat ? 'compat' : 'direct'),
    durationSeconds:pushOnly ? 120/fps : soakSeconds, warmupMs, visible:!!options.visible, gpu:!!options.gpu,
    strict:!!options.strict, fullsize:!!options.fullsize, viewers:pushOnly?0:viewers};
  let encoder, timer, actualFrames=0;
  const sent = [];
  try {
    const lowDelay = ['-preset','ultrafast','-tune','zerolatency','-bf','0',
      '-maxrate',bitrate+'k','-bufsize',bitrate/2+'k','-flush_packets','1','-max_interleave_delta',fps>50?'10000':'20000',
      '-tcp_nodelay','1','-flvflags','no_duration_filesize'];
    encoder = spawn(ffmpeg, [
      '-loglevel','error','-f','rawvideo','-pix_fmt','yuv420p','-s',width+'x'+height,'-framerate',String(fps),'-i','pipe:0',
      '-re','-readrate_initial_burst','0.1',
      '-f','lavfi','-i',options.av ? String.raw`aevalsrc=0.2*sin(2*PI*900*t)*lt(mod(t\,1)\,0.08):s=48000`
        : 'anullsrc=r=48000:cl=stereo','-c:v','libx264',...(reference ? [] : lowDelay),
      '-pix_fmt','yuv420p','-g',String(fps === 60 ? 30 : fps),'-sc_threshold','0','-b:v',bitrate+'k','-c:a','aac','-f','flv',stream.rtmpPush
    ], {windowsHide:true, stdio:['pipe','ignore','pipe']});
    let encoderError = null;
    let diagnostic = '';
    encoder.stderr.on('data', chunk => diagnostic = (diagnostic + chunk).slice(-2048));
    encoder.once('exit', (code, signal) => {
      if (stopped) return;
      report.encoderExit = {code,signal,at:Date.now(),
        diagnostic:diagnostic.replaceAll(stream.rtmpPush, '[stream]').replace(/token=[^\s]+/gi,'token=***')};
      console.error('FFmpeg 提前退出',report.encoderExit);
    });
    encoder.on('error', error => { encoderError = error; });
    encoder.stdin.on('error', () => {});

    const start = performance.now();
    let firstFrameAt = null;
    function write() {
      if (encoder.stdin.destroyed || stopped) return;
      const buf = frame(sent.length);
      const now = Date.now();
      sent.push(now);
      firstFrameAt ??= now;
      actualFrames++;
      const schedule = () => {
        if (!stopped) timer = setTimeout(write, Math.max(1, start + sent.length*1000/fps - performance.now()));
      };
      // A 1080p60 pipe carries about 187 MB/s. Reuse only after the write completes.
      if (encoder.stdin.write(buf, () => freeBuffers.push(buf))) schedule();
      else encoder.stdin.once('drain',schedule);
    }
    write();
    if (pushOnly) {
      report.pushLatencyMs = await measurePush(stream.flvUrl, sent, reference);
      return;
    }
    await runPreview(browser,stream,sent,firstFrameAt,report);
    if (encoderError) throw encoderError;
    if (report.encoderExit) throw new Error("推流提前结束");
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    stopped = true;
    report.submittedFrames = actualFrames;
    report.sent = sent;
    const intervals = sent.slice(1).map((time,i)=>time-sent[i]);
    report.encoderInput = {intervalMs:summary(intervals),fps:round((sent.length-1)*1000/(sent.at(-1)-sent[0]))};
    clearTimeout(timer);
    encoder?.kill();
    await browser?.close();
    report.finishedAt = new Date().toISOString();
    if (outputPath) {
      require('node:fs').writeFileSync(outputPath, JSON.stringify(report));
      console.log('JSON 报告：' + outputPath);
    }
  }
}

// In push mode, match FLV presentation timestamps against the submitted frames.
async function measurePush(url, sent, reference) {
  await delay(reference ? 1750 : 440);
  const response = await fetch(url, {signal:AbortSignal.timeout(12000)});
  if (!response.ok) throw new Error('无法拉取 HTTP-FLV');
  let bytes = Buffer.alloc(0), header = true, first;
  const times = [];
  for await (const chunk of response.body) {
    bytes = Buffer.concat([bytes, chunk]);
    if (header) {
      if (bytes.length < 13) continue;
      if (bytes.toString('ascii', 0, 3) !== 'FLV') throw new Error('未收到 FLV 文件头');
      bytes = bytes.subarray(13);
      header = false;
    }
    while (bytes.length >= 15) {
      const size = bytes.readUIntBE(1, 3);
      if (bytes.length < size + 15) break;
      if (bytes[0] === 9 && size >= 5 && bytes[12] === 1) {
        const pts = bytes.readUIntBE(4, 3) + bytes.readIntBE(13, 3);
        first ??= pts;
        if (first > 200) throw new Error('未捕获首个 GOP，请重新测试');
        const frameId = Math.round((pts - first) * fps / 1000);
        if (frameId >= 45 && sent[frameId] !== undefined) times.push(Date.now() - sent[frameId]);
      }
      bytes = bytes.subarray(15 + size);
    }
    if (times.length >= 120) break;
  }
  if (times.length < 120) throw new Error('推流中断');
  console.log(reference ? 'x264 对照组' : '低延迟推流', '送入编码器至收到本机 FLV 视频包', summary(times));
  return summary(times);
}

main(process.argv[2]).catch(err => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
