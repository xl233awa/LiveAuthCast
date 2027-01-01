// Deterministic checks for the real FLV parser and playout scheduler, without a server.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const player = fs.readFileSync(require.resolve('../www/js/direct-flv.js'), 'utf8');

function setup() {
  let now = 0, id = 0;
  const timers = new Map();
  const written = {video:[],audio:[]};
  const frames = [];
  const env = {
    window:{}, document:{hidden:false}, performance:{now:()=>now},
    setTimeout(callback,ms) { timers.set(++id,{callback,due:now+ms}); return id; },
    clearTimeout(key) { timers.delete(key); },
    MediaStreamTrackGenerator:class {
      constructor({kind}) {
        this.kind = kind;
        this.writable = {getWriter:()=>({
          desiredSize:1,
          write:async frame=>written[kind].push({pts:frame.timestamp/1000, at:now}),
          abort:async ()=>{}
        })};
      }
      stop() {}
    }
  };
  const {Playout, TagReader} = vm.runInNewContext(player+'\n;({Playout, TagReader})',env);
  const output = new Playout({addTrack() {}},assert.fail);
  output.add('video');
  output.add('audio');
  function advance(to, suspended=false) {
    assert.ok(to>=now);
    while (!suspended && timers.size) {
      const [key,task] = [...timers.entries()].sort((a,b)=>a[1].due-b[1].due)[0];
      if (task.due>to) break;
      now = Math.max(now,task.due);
      timers.delete(key);
      task.callback();
    }
    now = to;
  }
  function push(kind,ms) {
    const frame = {timestamp:ms*1000,closed:0,close(){this.closed++;}};
    frames.push(frame);
    output.enqueue(kind,frame);
  }
  return {TagReader,output,written,timers,frames,advance,push};
}

test('fragmented FLV input retains extended timestamps and tag bytes',()=>{
  const {TagReader} = setup();
  const tags = [];
  const parser = new TagReader((kind,time,data)=>tags.push([kind,time,...data]));
  const stream = Buffer.from('464c560105000000090000000009000003000002010000001701070000000e','hex');
  for (const byte of stream) parser.push(Uint8Array.of(byte));
  assert.deepEqual(tags,[[9,0x1000002,23,1,7]]);
  assert.equal(parser.used,0);
});

for (const fps of [30,60]) test(fps+' fps keeps every frame through small arrival jitter',async ()=>{
  const {output,written,advance,push,frames,timers} = setup();
  for (let i=0; i<fps*10; i++) {
    const pts = Math.round(i*1000/fps);
    advance(pts + (i%4)*3);
    push('video',pts);
    await Promise.resolve();
  }
  advance(10100);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(written.video.length,10*fps);
  assert.ok(written.video.every((s,i)=>s.pts===Math.round(i*1000/fps)));
  assert.ok(written.video.every(s=>s.at-s.pts<=35));
  assert.equal(output.reserve, fps===60 ? 24 : 34);
  output.close();
  assert.ok(frames.every(f=>f.closed===1));
  assert.equal(timers.size,0);
});

test('late timer wakeup releases due frames and bounds future audio',async ()=>{
  const {output,written,advance,push,frames,timers} = setup();
  push('video',0);
  for (let i=0; i<100; i++) push('audio',i*21);
  assert.ok(output.outputs.audio.queue.length<=12);
  assert.equal(output.yields,0);
  await output.waitForCapacity();
  assert.equal(output.yields,0);
  advance(1000,true);
  push('video',1000);
  assert.equal(frames[0].closed,1);
  assert.equal(written.video.length,0); // The old frame exceeded the 250 ms queue limit.
  advance(1045,true);
  push('video',1033);
  assert.equal(written.video[0].pts,1000);
  advance(1100);
  assert.equal(written.video.at(-1).pts,1033);
  output.close();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(frames.every(f=>f.closed===1));
  assert.equal(timers.size,0);
});
