(function () {
'use strict';

var icons = {
  refresh: 'M20 10a8 8 0 1 0-1 7 M20 4v6h-6',
  plus: 'M5 12h14M12 5v14',
  cpu: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  ram: 'M2 6h20v11H2zM6 10v3m4-3v3m4-3v3m4-3v3M5 17v3m5-3v3m5-3v3m4-3v3',
  signal: 'M8.5 8.5a5 5 0 0 0 0 7m7 0a5 5 0 0 0 0-7M5 5a10 10 0 0 0 0 14m14 0a10 10 0 0 0 0-14M10.5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0',
  upload: 'M3 15v4q0 2 2 2h14q2 0 2-2v-4M12 15V3m-5 5 5-5 5 5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  down: 'M6 9l6 6 6-6',
  key: 'M14 13a6 6 0 1 0-4-4l-8 8v5h5v-3h3v-3zM16 7h.1',
  trash: 'M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3M10 10v7m4-7v7',
  play: 'M6 4q0-2 2-1l13 8q1 1 0 2L8 21q-2 1-2-1z',
  playCircle: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M10 8l6 4-6 4z',
  camera: 'M4 5h10q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2zM16 10l6-4v12l-6-4',
  eye: 'M2 12Q12-4 22 12 12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  copy: 'M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2zM4 16q-1 0-1-2V5q0-2 2-2h9q2 0 2 1',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2'
};


// Keep management independent from the optional media player and modern JS APIs.
function $(selector, root) { return (root || document).querySelector(selector); }
function each(root, selector, fn) {
  Array.prototype.forEach.call(root.querySelectorAll(selector), fn);
}
function text(el, value) {
  if (el.textContent !== String(value)) el.textContent = value;
}
function hide(el, hidden) {
  if (hidden && !el.hasAttribute('hidden')) el.setAttribute('hidden', '');
  if (!hidden && el.hasAttribute('hidden')) el.removeAttribute('hidden');
}
function icon(name) {
  return '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="' +
    (name === 'play' ? 'currentColor' : 'none') + '"><path d="' + icons[name] + '"/></svg>';
}
function addIcons(root) {
  each(root, 'i[data-icon]', function (el) { el.outerHTML = icon(el.getAttribute('data-icon')); });
}
addIcons(document);
// Older flex implementations ignore gap, even when their grid supports it.
var probe = document.createElement('div');
probe.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute';
probe.innerHTML = '<div></div><div></div>';
document.body.appendChild(probe);
if (probe.scrollHeight !== 1) document.body.className = 'legacy';
document.body.removeChild(probe);
var container = document.createElement('div');
container.innerHTML = $('#stream').textContent;
var template = $('article', container);
addIcons(template);

// The embedded server serves .svg as generic binary. Reuse one inline graphic.
var lines = '';
for (var i = 0; i < 32; i++) {
  var f = i / 31;
  lines += 'M-8 ' + (124 + 130*f) + ' C110 ' + (80 + 250*f) + ' 135 ' + (355 - 200*f) +
    ' 294 ' + (209 + 16*f) + ' S450 ' + (60 + 150*f) + ' 530 ' + (112 + 112*f);
}
var wave = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 290" preserveAspectRatio="none">' +
  '<path fill="none" stroke="#32a5ff" stroke-width=".85" opacity=".45" d="' + lines + '"/></svg>';
$('.preview', template).style.backgroundImage = 'url("data:image/svg+xml,' + encodeURIComponent(wave) +
  '"),radial-gradient(ellipse at 15% 95%,#0d436e,transparent 58%),radial-gradient(ellipse at 100% 20%,#083459,transparent 56%)';
each(template, '[data-url]', function (field) {
  var protocol = field.textContent;
  var label = protocol + (field.getAttribute('data-url') === 'rtmpPush' ? ' 推流地址' : ' 播放地址');
  field.innerHTML = '<b>' + protocol + '</b><input aria-label="' + label + '" readonly spellcheck="false">' +
    '<button data-copy aria-label="复制' + label + '" title="复制' + label + '">' + icon('copy') + '</button>';
});

var cards = Object.create(null);
var toastTimer;
function toast(message) {
  var el = $('#toast');
  text(el, message);
  hide(el, false);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { hide(el, true); }, 2400);
}

function request(path, method, body, done) {
  var xhr = new XMLHttpRequest();
  xhr.open(method, path + (method === 'GET' ? '?t=' + Date.now() : ''), true);
  xhr.timeout = 8000;
  if (body) xhr.setRequestHeader('Content-Type', 'application/json');
  xhr.onload = function () {
    var result;
    try { result = JSON.parse(xhr.responseText); } catch (err) { result = null; }
    if (xhr.status < 200 || xhr.status >= 300 || !result || result.code >= 400) {
      done((result && result.msg) || '请求失败 (HTTP ' + xhr.status + ')');
    } else done(null, result);
  };
  xhr.onerror = xhr.ontimeout = function () { done('无法连接服务'); };
  xhr.send(body ? JSON.stringify(body) : null);
}

function stopPreview(card, message) {
  var node = card.node, session = card.session, video = card.video;
  if (session) {
    card.session = null;
    clearTimeout(session.timeout);
    clearTimeout(session.retry);
    video.onplaying = video.onwaiting = video.onerror = video.ontimeupdate = null;
    if (session.player) {
      try { session.player.destroy(); } catch (err) { /* player already detached */ }
    }
    video.removeAttribute('src');
    video.playbackRate = 1;
    video.load();
  }
  hide(video, true);
  $('.preview', node).className = 'preview';
  text($('.preview-status', node), message || '');
  text($('.caption', node), card.data.enabled ? (message ? '重新预览' : '播放预览') : '直播流已停用');
}

function startPreview(card, compatible, retried) {
  var node = card.node, data = card.data, video = card.video;
  var direct = !compatible && window.openDirectFlv;
  var flv = window.mpegts && window.mpegts.isSupported();
  if (!direct && !flv && !(video.canPlayType && video.canPlayType('application/vnd.apple.mpegurl'))) {
    return toast('浏览器不支持在线预览，请复制播放地址至外部播放器');
  }
  var session = card.session = {};
  var status = $('.preview-status', node);
  function fail(message) {
    if (card.session === session) stopPreview(card, message);
  }
  function ahead() {
    return video.buffered.length ? video.buffered.end(video.buffered.length - 1) - video.currentTime : 0;
  }
  function fallback() {
    if (card.session !== session) return;
    var muted = video.muted;
    stopPreview(card);
    if (retried) {
      startPreview(card, true);
      video.muted = muted;
      return;
    }
    // Keep a cancellable session during the retry, including on clean network EOF.
    var pending = card.session = {};
    text(status, '正在重连…');
    text($('.caption', node), '取消重连');
    pending.retry = setTimeout(function () {
      if (card.session !== pending) return;
      card.session = null;
      if (card.data.enabled && !node.hasAttribute('hidden') && document.body.contains(node)) {
        startPreview(card, false, true);
        video.muted = muted;
      }
    }, 250);
  }
  try {
    video.onplaying = function () {
      clearTimeout(session.timeout);
      text(status, direct ? 'HTTP-FLV · 低延迟' : flv ? 'HTTP-FLV' : 'HLS');
    };
    video.onwaiting = function () { text(status, '缓冲中…'); };
    video.onerror = direct ? fallback : function () { fail('无法加载直播流'); };
    session.timeout = setTimeout(function () { fail('未收到画面，请确认已开始推流'); }, flv ? 10000 : 18000);
    text(status, '连接中…');
    $('.preview', node).className = 'preview active';
    text($('.caption', node), '停止预览');
    hide(video, false);
    video.muted = true;
    var play;
    if (direct) {
      session.player = direct(video, data.flvUrl, fallback, fallback);
      return;
    }
    if (flv) {
      // A cached GOP with discontinuous audio can leave MSE waiting for its first frame.
      if (!retried) {
        clearTimeout(session.timeout);
        session.timeout = setTimeout(function () {
          if (card.session !== session) return;
          stopPreview(card);
          startPreview(card, true, true);
        }, 3000);
      }
      var player = session.player = mpegts.createPlayer({type:'flv', isLive:true, url:data.flvUrl}, {
        enableWorker: true,
        enableStashBuffer: false,
        lazyLoad: false,
        liveBufferLatencyChasing: true,
        liveBufferLatencyMaxLatency: 0.35,
        liveBufferLatencyMinRemain: 0.12,
        autoCleanupSourceBuffer: true,
        autoCleanupMaxBackwardDuration: 30,
        autoCleanupMinBackwardDuration: 10
      });
      player.on(mpegts.Events.ERROR, function () { fail('连接失败，请检查推流和鉴权状态'); });
      player.on(mpegts.Events.LOADING_COMPLETE, function () { fail('直播流已断开'); });
      // Correct small drifts without seeking. Leave manual playback speeds alone.
      video.ontimeupdate = function () {
        if (video.paused || video.seeking || video.readyState < 3) return;
        var seconds = ahead();
        if (video.playbackRate === 1 && seconds > 0.18) video.playbackRate = 1.06;
        else if (video.playbackRate === 1.06 && seconds < 0.12) video.playbackRate = 1;
      };
      player.on(mpegts.Events.STATISTICS_INFO, function () {
        if (card.session !== session || video.paused || video.readyState < 3) return;
        text(status, 'HTTP-FLV · 缓冲 ' + Math.max(0, Math.round(ahead() * 1000)) + ' ms');
      });
      player.attachMediaElement(video);
      player.load();
      play = player.play();
    } else {
      video.src = data.hlsUrl;
      play = video.play();
    }
    if (play && play.then) play.then(null, function (err) {
      if (err.name !== 'AbortError') fail('播放失败，请重新预览');
    });
  } catch (err) { fail('播放器初始化失败'); }
}

// Keep preview URLs same-origin so local WebCodecs remains available.
var lanHost = '';
function shareUrl(url) {
  var host = lanHost || 'localhost';
  return url.replace(/^((?:https?|rtmp|rtmps):\/\/)(?:127\.0\.0\.1|localhost|\[::1\])(?=[:/]|$)/i,
    function (_, scheme) { return scheme + host; });
}

function showUrls(card) {
  var button = $('[data-action=reveal]', card.node);
  button.setAttribute('aria-pressed', card.showToken);
  text($('span', button), card.showToken ? '隐藏 Token' : '显示 Token');
  each(card.node, '[data-url]', function (field) {
    var url = shareUrl(card.data[field.getAttribute('data-url')]);
    $('input', field).value = card.showToken ? url : url.replace(/([?&]token=)[^&#]*/ig, '$1••••••');
  });
}

function copyUrl(url) {
  function success() { toast('已复制完整地址'); }
  function fallback() {
    var temp = document.createElement('textarea');
    temp.value = url;
    temp.style.position = 'fixed';
    document.body.appendChild(temp);
    temp.select();
    try {
      if (!document.execCommand('copy')) throw new Error();
      success();
    } catch (err) { toast('复制失败，请显示 Token 后手动复制'); }
    document.body.removeChild(temp);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(success, fallback);
  else fallback();
}

function updateCard(data) {
  var card = cards[data.id];
  if (!card) {
    var clone = template.cloneNode(true);
    clone.setAttribute('data-stream-id', data.id);
    text($('code', clone), 'ID: ' + data.id);
    card = cards[data.id] = {node:clone, video:$('video', clone), showToken:false};
    $('#grid').appendChild(clone);
    clone.onclick = function (event) {
      var button = event.target;
      while (button !== clone && button.tagName !== 'BUTTON') button = button.parentNode;
      if (button === clone) return;
      if (button.hasAttribute('data-preview-toggle')) return card.session ? stopPreview(card) : startPreview(card);
      if (button.hasAttribute('data-copy')) return copyUrl(shareUrl(card.data[button.parentNode.getAttribute('data-url')]));
      var action = button.getAttribute('data-action');
      if (action === 'reveal') {
        card.showToken = !card.showToken;
        showUrls(card);
      } else if (action === 'rotate' || action === 'delete') openDialog(action, card);
      else mutate(action, card);
    };
  }
  var node = card.node, old = card.data || {};
  card.data = data;
  if (old.name !== data.name) text($('h3', node), data.name);
  if (old.createdAt !== data.createdAt) text($('time', node), data.createdAt);
  ['publishCount','playCount'].forEach(function (key) {
    if (old[key] !== data[key]) text($('.' + key, node), Number(data[key] || 0).toLocaleString());
  });
  ['enabled','authed'].forEach(function (key) {
    if (old[key] !== data[key]) $('[data-action=' + key + ']', node).setAttribute('aria-checked', data[key]);
  });
  if (old.enabled !== data.enabled || old.flvUrl !== data.flvUrl || old.hlsUrl !== data.hlsUrl) {
    $('[data-preview-toggle]', node).disabled = !data.enabled;
    stopPreview(card, card.session && data.enabled ? '地址已更新' : '');
  }
  if (['rtmpPush','flvUrl','hlsUrl','rtmpPlay'].some(function (key) { return old[key] !== data[key]; })) {
    card.showToken = false;
    showUrls(card);
  }
}

function filterCards() {
  var query = $('#search').value.trim().toLowerCase();
  var filter = $('#filter').value, count = 0;
  var ids = Object.keys(cards);
  ids.forEach(function (id) {
    var card = cards[id], data = card.data;
    var match = (filter === 'all' || (filter === 'on') === data.enabled)
      && (data.name + ' ' + data.id).toLowerCase().indexOf(query) !== -1;
    hide(card.node, !match);
    if (match) count++;
    else if (card.session) stopPreview(card);
  });
  hide($('#empty'), count > 0);
  text($('#empty'), ids.length ? '未找到匹配的直播流' : '暂无直播流，点击「创建直播流」开始使用');
}

function render(streams) {
  var ids = Object.create(null), enabled = 0;
  streams.forEach(function (stream) {
    ids[stream.id] = true;
    if (stream.enabled) enabled++;
    updateCard(stream);
  });
  Object.keys(cards).forEach(function (id) {
    if (ids[id]) return;
    stopPreview(cards[id]);
    $('#grid').removeChild(cards[id].node);
    delete cards[id];
  });
  text($('#summary'), '共 ' + streams.length + ' 路 · 已启用 ' + enabled + ' 路');
  filterCards();
}

// Each polling loop schedules its next read after completion, never overlapping itself.
var polling, reading = false, dirty = false, waiters = [];
function refresh(done) {
  if (typeof done === 'function') waiters.push(done);
  clearTimeout(polling);
  if (reading) { dirty = true; return; }
  reading = true;
  $('#refresh').disabled = true;
  var status, list, remaining = 2;
  function finish() {
    if (--remaining) return;
    reading = false;
    $('#refresh').disabled = false;
    if (dirty) { dirty = false; refresh(); return; }
    var ok = status && list && Array.isArray(list.streams);
    hide($('#warning'), ok);
    if (ok) {
      render(list.streams);
      text($('#status'), '服务运行中');
      $('#status').className = 'online';
      text($('#rtmp'), status.rtmpPort);
      text($('#http'), status.httpPort);
      text($('#updated'), '更新于 ' + new Date().toTimeString().slice(0,8));
    } else {
      $('#status').className = 'offline';
      text($('#status'), '连接异常');
      text($('#warning'), '无法更新看板，请检查服务连接。系统将自动重试。');
      if (!Object.keys(cards).length) hide($('#empty'), true);
    }
    waiters.splice(0).forEach(function (fn) { fn(); });
    if (!document.hidden) polling = setTimeout(refresh, 5000);
  }
  request('/api/status', 'GET', null, function (err, data) { status = data; finish(); });
  request('/api/streams', 'GET', null, function (err, data) { list = data; finish(); });
}

var metricsTimer, measuring = false, sample, changedAt;
function metrics() {
  clearTimeout(metricsTimer);
  if (measuring) return;
  measuring = true;
  request('/metrics.json', 'GET', null, function (err, data) {
    measuring = false;
    if (data && data.sample !== sample) {
      sample = data.sample;
      changedAt = Date.now();
    }
    var valid = data && sample && Date.now() - changedAt < 8000;
    var ip = valid && data.lanIPv4;
    if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) ip = '';
    if (ip !== lanHost) {
      lanHost = ip;
      Object.keys(cards).forEach(function (id) { showUrls(cards[id]); });
    }
    hide($('#metrics-note'), valid);
    ['cpu','ram','net'].forEach(function (key) {
      var node = $('#' + key), available = valid && data[key] >= 0;
      var value = available ? Math.min(data[key], 100) : 0;
      text($('strong', node), available ? value.toFixed(1) + '%' : '—');
      $('.track span', node).style.width = value + '%';
      var detail = '暂无数据';
      if (available) {
        if (key === 'cpu') detail = data.cores && !('disk' in data) ? data.cores + ' 核 CPU' : '物理核心数未知';
        else if (key === 'net') detail = '↑ ' + data.up + '  ↓ ' + data.down + ' Mbps';
        else detail = data[key+'Used'] + ' / ' + data[key+'Total'] + ' GiB';
      }
      text($('small', node), detail);
    });
    if (!document.hidden) metricsTimer = setTimeout(metrics, 2500);
  });
}

var opener;
function closeDialog() {
  hide($('#modal'), true);
  if (opener) opener.focus();
}
function openDialog(action, card) {
  var creating = action === 'create', deleting = action === 'delete';
  var name = creating ? '' : card.data.name;
  opener = document.activeElement;
  text($('#dialogTitle'), creating ? '创建直播流' : deleting ? '删除直播流' : '重置 Token');
  text($('#explanation'), creating ? '' : deleting
    ? '确认删除「' + name + '」？此操作无法撤销。'
    : '重置「' + name + '」后，原推流与播放 Token 将失效。请同步更新客户端地址。');
  hide($('#nameField'), !creating);
  $('#name').disabled = !creating;
  $('#name').value = '';
  text($('#submit'), creating ? '创建' : deleting ? '删除' : '确认重置');
  $('#submit').className = deleting ? 'primary danger' : 'primary';
  $('#form').onsubmit = function (event) {
    event.preventDefault();
    var value = $('#name').value.trim();
    if (creating && !value) return $('#name').focus();
    closeDialog();
    mutate(action, card, value);
  };
  hide($('#modal'), false);
  $(creating ? '#name' : '#cancel').focus();
}

function mutate(action, card, name) {
  var path = '/api/streams', method = 'POST', body = {};
  function lock(disabled) {
    if (card) each(card.node, '.settings button', function (button) { button.disabled = disabled; });
    else $('#create').disabled = disabled;
  }
  lock(true);
  if (card) path += '/' + encodeURIComponent(card.data.id);
  if (action === 'create') body.name = name;
  else if (action === 'delete') { method = 'DELETE'; body = null; }
  else if (action === 'rotate') path += '/rotate';
  else {
    path += '/toggle';
    body[action] = !card.data[action];
  }
  request(path, method, body, function (err) {
    if (err) { lock(false); toast(err); return; }
    if (action === 'create') {
      $('#search').value = '';
      $('#filter').value = 'all';
    }
    if (action === 'delete') stopPreview(card);
    refresh(function () { lock(false); });
    toast(({create:'直播流已创建', delete:'直播流已删除', rotate:'Token 已重置'})[action] || '设置已更新');
  });
}

$('#create').onclick = function () { openDialog('create'); };
$('#cancel').onclick = closeDialog;
$('#modal').onkeydown = function (event) {
  if (event.keyCode === 27) closeDialog();
  if (event.keyCode !== 9) return;
  var first = $($('#name').disabled ? '#cancel' : '#name');
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); $('#submit').focus(); }
  else if (!event.shiftKey && document.activeElement === $('#submit')) { event.preventDefault(); first.focus(); }
};
$('#refresh').onclick = function () { refresh(); metrics(); };
$('#search').oninput = filterCards;
$('#filter').onchange = filterCards;
function suspend() {
  clearTimeout(polling);
  clearTimeout(metricsTimer);
}
document.addEventListener('visibilitychange', function () {
  if (document.hidden) suspend();
  else { refresh(); metrics(); }
});
window.addEventListener('pagehide', function () {
  suspend();
  Object.keys(cards).forEach(function (id) { if (cards[id].session) stopPreview(cards[id]); });
});
refresh();
metrics();
}());
