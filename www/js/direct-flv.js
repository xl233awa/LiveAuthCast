// Low-delay path for H.264 + optional AAC. Older browsers skip this module.
const supported = window.isSecureContext && window.VideoDecoder && window.MediaStreamTrackGenerator &&
  window.EncodedVideoChunk && window.AbortController && window.ReadableStream;
const minimumReserve = 34; // ms, just over one frame at 30 fps
const maximumReserve = 54;

// Network reads need not line up with FLV tags. Retain only the unfinished tag.
class TagReader {
  constructor(consume) {
    this.consume = consume;
    this.buffer = new Uint8Array(65536);
    this.used = 0;
    this.header = true;
  }

  push(chunk) {
    const size = this.used + chunk.length;
    if (size > 20 * 1024 * 1024) throw new Error('Oversized FLV data');
    if (size > this.buffer.length) {
      const larger = new Uint8Array(Math.max(size, this.buffer.length * 2));
      larger.set(this.buffer.subarray(0, this.used));
      this.buffer = larger;
    }
    const data = this.buffer;
    data.set(chunk, this.used);
    this.used = size;
    const view = new DataView(data.buffer, 0, size);
    let offset = 0;
    if (this.header) {
      if (size < 13) return;
      if (view.getUint32(0) !== 0x464c5601) throw new Error('Invalid FLV header');
      offset = view.getUint32(5) + 4;
      if (offset < 13 || offset > 65536) throw new Error('Invalid FLV offset');
      if (size < offset) return;
      this.header = false;
    }
    while (size - offset >= 15) {
      const length = view.getUint32(offset) & 0xffffff;
      const end = offset + 11 + length;
      if (size < end + 4) break;
      const time = (view.getUint32(offset + 4) >>> 8) + data[offset + 7] * 0x1000000;
      this.consume(data[offset], time, data.subarray(offset + 11, end));
      offset = end + 4;
    }
    if (offset) {
      data.copyWithin(0, offset, size);
      this.used -= offset;
    }
  }
}

// Use presentation timestamps for pacing, with one shared timeline for sound and picture.
// Anchor to video only. AAC packets can arrive well before their matching picture.
class Playout {
  constructor(stream, fail) {
    this.stream = stream;
    this.fail = fail;
    this.outputs = {};
    this.origin = Infinity;
    this.minimum = minimumReserve;
    this.reserve = this.minimum;
    this.nextDecrease = 0;
    this.closed = false;
    this.decoded = 0;
    this.written = 0;
    this.yields = 0;
  }

  add(kind) {
    if (this.outputs[kind]) return;
    const track = new MediaStreamTrackGenerator({kind});
    this.stream.addTrack(track);
    this.outputs[kind] = {track, writer:track.writable.getWriter(), queue:[], pendingWrites:0};
  }

  async waitForCapacity() {
    // Future audio timestamps are not evidence of decoder overload. Waiting on
    // them blocks the shared FLV socket, leaving video even further behind.
    const busy = Object.values(this.outputs).some(out =>
      out.pendingWrites > 1 || (out.pendingWrites && out.writer.desiredSize <= 0));
    if (!document.hidden && (busy || this.outputs.video.queue.length > 6)) {
      this.yields++;
      await new Promise(resolve => setTimeout(resolve, 2));
    }
  }

  enqueue(kind, frame) {
    if (this.closed) return frame.close();
    const now = performance.now();
    const offset = now - frame.timestamp / 1000;
    if (kind === 'video') {
      this.decoded++;
      // Detect sustained high frame rates from media time, not network bursts.
      const step = frame.timestamp - this.lastPts;
      this.lastPts = frame.timestamp;
      this.fast = step > 0 && step <= 20000 ? (this.fast || 0) + 1 : 0;
      if (this.fast === 12) this.minimum = 24;
      if (step > 25000) {
        this.minimum = minimumReserve;
        this.reserve = Math.max(this.minimum, this.reserve);
      }
      if (offset - this.origin > 250 || offset < this.origin - 1000) {
        this.origin = offset;
        // Limit a reset to four expired frames per output. Dropping hundreds of
        // queued frames in one callback creates a visible freeze on tab wake.
        for (const output of Object.values(this.outputs)) {
          clearTimeout(output.timer);
          output.timer = null;
          let expired = 0;
          while (output.queue.length && expired < 4) {
            const head = output.queue[0];
            if (head.timestamp / 1000 + this.origin + this.reserve > now) break;
            output.queue.shift().close();
            expired++;
          }
          this.drain(output);
        }
      }
      // Track slow drift between the publisher clock and local rendering clock.
      this.origin = Math.min(this.origin + (now - (this.lastArrival || now)) * 0.001, offset);
      this.lastArrival = now;
    } else if (!Number.isFinite(this.origin)) {
      return frame.close();
    }
    const output = this.outputs[kind];
    const queue = output.queue;
    queue.push(frame);
    // Don't let a burst, tab suspension or a slow renderer build an unbounded queue.
    while (queue.length > 1 && (queue.length > 12 ||
           frame.timestamp - queue[0].timestamp > 250000 ||
           queue[1].timestamp / 1000 + this.origin + this.reserve <= now)) {
      queue.shift().close();
    }
    // An occluded tab can delay timers by a second. Incoming decoder callbacks
    // are also clock ticks: release due frames without waiting for the timer.
    if (output.timer && queue[0].timestamp/1000 + this.origin + this.reserve <= now) {
      clearTimeout(output.timer);
      output.timer = null;
    }
    if (!output.timer) this.drain(output);
  }

  drain(output) {
    output.timer = null;
    const {queue, writer} = output;
    while (queue.length && !this.closed) {
      const now = performance.now();
      const wait = queue[0].timestamp / 1000 + this.origin + this.reserve - now;
      if (wait > 1) {
        output.timer = setTimeout(() => this.drain(output), Math.min(wait, 33));
        return;
      }
      const frame = queue.shift();
      if (output.track.kind === 'video') {
        if (wait < -12 && !queue.length) {
          this.reserve = Math.min(maximumReserve, this.reserve + 8);
          this.nextDecrease = now + 2000;
        } else if (now > this.nextDecrease && this.reserve > this.minimum) {
          this.reserve -= 1;
          this.nextDecrease = now + 200;
        }
        if (wait < -30 && queue.length) {
          frame.close();
          continue;
        }
      }
      if (writer.desiredSize <= 0) {
        frame.close();
        continue;
      }
      output.pendingWrites++;
      writer.write(frame).then(() => {
        if (output.track.kind === 'video') this.written++;
      }, this.fail).finally(() => {
        output.pendingWrites--;
        frame.close();
      });
    }
  }

  close() {
    this.closed = true;
    for (const output of Object.values(this.outputs)) {
      clearTimeout(output.timer);
      for (const frame of output.queue) frame.close();
      output.writer.abort().catch(() => {});
      output.track.stop();
    }
  }
}

function open(video, url, fallback, ended) {
  const controller = new AbortController();
  const stream = new MediaStream();
  const output = new Playout(stream, fail);
  let picture, sound, started = false, keyNeeded = true, lastTime, watchdog;

  // Keep only cumulative counters; no URLs, frames or timing history on the player.
  video.lacStats = () => ({
    decoded:output.decoded, written:output.written, reserveMs:output.reserve,
    yields:output.yields, queuedAudio:output.outputs.audio?.queue.length || 0,
    pending:picture?.decodeQueueSize || 0, queued:output.outputs.video?.queue.length || 0
  });
  function destroy() {
    if (controller.signal.aborted) return;
    controller.abort();
    delete video.lacStats;
    clearInterval(watchdog);
    if (picture && picture.state !== 'closed') picture.close();
    if (sound && sound.state !== 'closed') sound.close();
    output.close();
    video.srcObject = null;
  }

  function fail() {
    if (!controller.signal.aborted) fallback();
  }

  function videoTag(time, tag) {
    if (tag.length < 5 || (tag[0] & 15) !== 7) throw new Error('Not AVC');
    if (tag[1] === 0) {
      if (tag.length < 12) throw new Error('Invalid AVC configuration');
      const description = tag.subarray(5);
      const profile = Array.from(description.subarray(1, 4), n => n.toString(16).padStart(2, '0')).join('');
      if (!picture) {
        picture = new VideoDecoder({
          output(frame) {
            lastTime = performance.now();
            output.enqueue('video', frame);
          },
          error:fail
        });
      }
      picture.configure({codec:'avc1.' + profile, description, optimizeForLatency:true});
      keyNeeded = true;
      return;
    }
    if (tag[1] !== 1 || !picture) return;
    const key = tag[0] >> 4 === 1;
    if (keyNeeded && !key) return;
    keyNeeded = false;
    const composition = (tag[2] << 24 | tag[3] << 16 | tag[4] << 8) >> 8;
    if (picture.decodeQueueSize > 120) throw new Error('Decoder overloaded');
    picture.decode(new EncodedVideoChunk({
      type:key ? 'key' : 'delta', timestamp:(time + composition) * 1000, data:tag.subarray(5)
    }));
  }

  function audioTag(time, tag) {
    if (tag.length < 2 || tag[0] >> 4 !== 10 || !window.AudioDecoder) throw new Error('Not AAC');
    if (tag[1] === 0) {
      const rate = [96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000,7350];
      const index = (tag[2] & 7) << 1 | tag[3] >> 7;
      const channels = (tag[3] >> 3) & 15;
      if (!rate[index] || !channels || channels > 2) throw new Error('Unsupported AAC layout');
      if (!sound) {
        output.add('audio');
        sound = new AudioDecoder({output:frame => output.enqueue('audio', frame), error:fail});
      }
      sound.configure({codec:'mp4a.40.2', description:tag.subarray(2),
        sampleRate:rate[index], numberOfChannels:channels});
    } else if (sound && tag[1] === 1) {
      if (sound.decodeQueueSize > 180) throw new Error('Audio decoder overloaded');
      sound.decode(new EncodedAudioChunk({type:'key', timestamp:time*1000, data:tag.subarray(2)}));
    }
  }

  async function read() {
    const response = await fetch(url, {cache:'no-store', signal:controller.signal});
    if (!response.ok || !response.body) throw new Error('No stream');
    if (controller.signal.aborted) return;
    output.add('video');
    const reader = response.body.getReader();
    const tags = new TagReader((type, time, tag) => {
      if (type === 9) videoTag(time, tag);
      else if (type === 8) audioTag(time, tag);
    });
    watchdog = setInterval(() => {
      if (performance.now() - lastTime > 3500) fail();
    }, 1000);
    lastTime = performance.now();
    while (!controller.signal.aborted) {
      // A cached GOP can arrive in one burst, especially on a 60 fps stream.
      // Give the decoder a turn before adding another block of compressed data.
      if (picture && picture.decodeQueueSize > 48) {
        await new Promise(resolve => setTimeout(resolve, 2));
        continue;
      }
      await output.waitForCapacity();
      if (controller.signal.aborted) return;
      const {done, value} = await reader.read();
      if (controller.signal.aborted) return;
      if (done) return ended();
      tags.push(value);
      if (!started && picture) {
        started = true;
        video.srcObject = stream;
        video.play().catch(fail);
      }
    }
  }

  read().catch(fail);
  return {destroy};
}

if (supported) window.openDirectFlv = open;
