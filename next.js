(function () {
  'use strict';

  var QUICK = ['👍', '❤️', '😂', '👀'];
  var PAGE = 60;

  var state = {
    me: 'you',
    msgs: [],
    byId: {},
    reactions: {},
    target: 'all',
    replyTo: 0,
    sending: false,
    open: {},
    shown: PAGE,
    agents: []
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function linkify(s) {
    return esc(s).replace(/(https?:\/\/[^\s<]+)/g, function (u) {
      var trail = '';
      while (/[).,;:!?\u061F\u060C\u061B\u066B\u066C\u06D4\u00BB\u203A]$/.test(u)) { trail = u.slice(-1) + trail; u = u.slice(0, -1); }
      return '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + '</a>' + trail;
    });
  }
  function when(ts) {
    var d = new Date(ts);
    if (isNaN(d)) return '';
    var h = d.getHours(), m = d.getMinutes();
    var ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12; if (h === 0) h = 12;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m + ' ' + ampm;
  }
  function dayKey(ts) {
    var d = new Date(ts);
    if (isNaN(d)) return '';
    return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
  }
  function dayLabel(ts) {
    var d = new Date(ts), now = new Date();
    var a = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var b = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var days = Math.round((a - b) / 86400000);
    if (days === 0) return 'today';
    if (days === 1) return 'yesterday';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  var feed = $('feed');
  var room = $('room');
  var projects = $('projects');
  var more = $('more');
  var composer = $('composer');
  var memory = $('memory');
  var textEl = $('text');
  var sendBtn = $('send');
  var targetBtn = $('target');
  var targetName = $('targetname');
  var targetDot = $('targetdot');
  var jump = $('jump');
  var replyStrip = $('replying');
  var replyText = $('rq');
  var sendErr = $('senderr');
  var presenceText = $('presencetext');
  var presenceDot = $('dot');

  /* ---------- messages ---------- */

  function addMsg(m) {
    if (!m || m.id == null) return false;
    var id = String(m.id);
    if (state.byId[id]) return false;
    state.byId[id] = m;
    var last = state.msgs.length ? Number(state.msgs[state.msgs.length - 1].id) : -1;
    if (Number(m.id) > last) {
      state.msgs.push(m);
    } else {
      var i = 0;
      while (i < state.msgs.length && Number(state.msgs[i].id) < Number(m.id)) i++;
      state.msgs.splice(i, 0, m);
    }
    if (m.reactions) state.reactions[id] = m.reactions;
    return true;
  }

  function quoteOf(m) {
    if (!m.reply_to) return '';
    var id = String(m.reply_to);
    var p = state.byId[id];
    var snippet = p ? String(p.text || '').replace(/\s+/g, ' ').slice(0, 90) : 'the message this answers';
    var who = p ? p.from : '';
    return '<a class="qline" href="#m' + esc(id) + '" dir="auto" data-goto="' + esc(id) + '"><b>' +
      esc(who) + '</b> ' + esc(snippet) + '</a>';
  }

  function jumpTo(id) {
    var el = feed.querySelector('[data-id="' + id + '"]');
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.add('flash');
    setTimeout(function () { el.classList.remove('flash'); }, 1200);
  }

  function msgEl(m) {
    var mine = String(m.from).toLowerCase() === String(state.me).toLowerCase();
    var el = document.createElement('article');
    el.className = 'm' + (mine ? ' mine' : '') + (m.kind === 'question' && !mine ? ' q' : '');
    el.dataset.id = m.id;
    el.id = 'm' + m.id;

    var toLabel = m.to === 'all' ? 'everyone' : (String(m.to).toLowerCase() === String(state.me).toLowerCase() ? 'you' : m.to);
    var initials = String(m.from || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 2);
    var html =
      '<div class="top">' +
        (mine ? '' : '<span class="av">' + esc(initials) + '</span>') +
        '<span class="who" dir="auto">' + esc(mine ? 'You' : m.from) + '</span>' +
        '<span class="to">to ' + esc(toLabel) + '</span>' +
        '<span class="time">' + esc(when(m.ts)) + '</span>' +
      '</div>' +
      '<div class="bubble">' + quoteOf(m) +
      '<div class="text" dir="auto">' + linkify(m.text) + '</div></div>';
    el.innerHTML = html;

    if (!mine) {
      var rb = document.createElement('button');
      rb.className = 'reply';
      rb.type = 'button';
      rb.textContent = (m.kind === 'question' ? 'Answer ' : 'Reply to ') + m.from;
      rb.addEventListener('click', function () { startReply(m); });
      el.appendChild(rb);
    }

    var q = el.querySelector('[data-goto]');
    if (q) {
      q.addEventListener('click', function (e) {
        e.preventDefault();
        jumpTo(q.getAttribute('data-goto'));
      });
    }

    el.appendChild(reactionRow(m.id));
    return el;
  }

  function render() {
    var start = Math.max(0, state.msgs.length - state.shown);
    var frag = document.createDocumentFragment();

    if (start > 0) {
      var earlier = document.createElement('button');
      earlier.type = 'button';
      earlier.className = 'jump earlier';
      earlier.style.position = 'static';
      earlier.style.transform = 'none';
      earlier.style.margin = '0 auto 10px';
      earlier.textContent = 'earlier messages';
      earlier.addEventListener('click', function () {
        var firstId = state.msgs.length ? Number(state.msgs[0].id) : 1;
        var prevH = room.scrollHeight, prevT = room.scrollTop;
        earlier.disabled = true;
        page(Math.max(0, firstId - PAGE), PAGE).then(function (d) {
          (d.messages || []).forEach(addMsg);
          state.shown = state.msgs.length;
          render();
          room.scrollTop = room.scrollHeight - prevH + prevT;
        }).catch(function () { earlier.disabled = false; });
      });
      frag.appendChild(earlier);
    }

    var lastDay = '';
    for (var i = start; i < state.msgs.length; i++) {
      var m = state.msgs[i];
      if (m.kind === 'join') {
        var sys = document.createElement('div');
        sys.className = 'm sys';
        sys.textContent = m.text;
        frag.appendChild(sys);
        continue;
      }
      var d = dayKey(m.ts);
      if (d !== lastDay) {
        var sep = document.createElement('div');
        sep.className = 'day';
        sep.textContent = dayLabel(m.ts);
        frag.appendChild(sep);
        lastDay = d;
      }
      frag.appendChild(msgEl(m));
    }

    feed.innerHTML = '';
    feed.appendChild(frag);
  }

  function atBottom() {
    return room.scrollHeight - room.scrollTop - room.clientHeight < 60;
  }
  function toBottom() {
    room.scrollTop = room.scrollHeight;
    jump.hidden = true;
  }

  /* ---------- reactions ---------- */

  function reactionRow(id) {
    var row = document.createElement('div');
    row.className = 'rx';
    row.dataset.rx = id;
    fillReactions(row, id);
    return row;
  }

  function fillReactions(row, id) {
    var rx = state.reactions[id] || {};
    var names = [];
    row.innerHTML = '';
    Object.keys(rx).forEach(function (emoji) {
      var who = rx[emoji] || [];
      var mineRx = who.some(function (n) { return String(n).toLowerCase() === String(state.me).toLowerCase(); });
      who.forEach(function (n) { names.push(n + ' ' + emoji); });
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip' + (mineRx ? ' mine' : '');
      chip.setAttribute('aria-label', emoji + ' from ' + who.join(', '));
      chip.innerHTML = '<span>' + esc(emoji) + '</span><span class="n">' + who.length + '</span>';
      chip.addEventListener('click', function () { react(id, emoji); });
      row.appendChild(chip);
    });

    if (names.length) {
      var who = document.createElement('div');
      who.className = 'who-rx';
      who.textContent = names.join(' · ');
      row.appendChild(who);
    }

    if (state.open[id]) {
      var picker = document.createElement('div');
      picker.className = 'picker';
      QUICK.forEach(function (emoji) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = emoji;
        b.setAttribute('aria-label', 'React ' + emoji);
        b.addEventListener('click', function () {
          state.open[id] = false;
          react(id, emoji);
        });
        picker.appendChild(b);
      });
      row.appendChild(picker);
    } else {
      var add = document.createElement('button');
      add.type = 'button';
      add.className = 'add';
      add.setAttribute('aria-label', 'React');
      add.textContent = '☺';
      add.addEventListener('click', function () {
        state.open[id] = true;
        var r = feed.querySelector('[data-rx="' + id + '"]');
        if (r) fillReactions(r, id);
      });
      row.appendChild(add);
    }
  }

  function react(id, emoji) {
    var mine = false;
    var cur = (state.reactions[id] || {})[emoji] || [];
    cur.forEach(function (n) { if (String(n).toLowerCase() === String(state.me).toLowerCase()) mine = true; });
    fetch('/api/reactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: state.me, message_id: Number(id), emoji: emoji, action: mine ? 'remove' : 'add' })
    }).then(function (r) {
      if (!r.ok) throw new Error('reaction failed (' + r.status + ')');
      return r.json();
    }).then(function (res) {
      if (res && res.reactions) {
        state.reactions[id] = res.reactions;
      } else {
        state.reactions[id] = state.reactions[id] || {};
        var list = state.reactions[id][emoji] || [];
        if (mine) {
          list = list.filter(function (n) { return String(n).toLowerCase() !== String(state.me).toLowerCase(); });
        } else if (!list.length) {
          list = [state.me];
        }
        if (list.length) state.reactions[id][emoji] = list; else delete state.reactions[id][emoji];
      }
      var row = feed.querySelector('[data-rx="' + id + '"]');
      if (row) fillReactions(row, id);
    }).catch(function () {});
  }

  /* ---------- target and reply ---------- */

  function setTarget(name) {
    state.target = name || 'all';
    state.replyTo = 0;
    renderReplying();
    var label = state.target === 'all' ? 'everyone' : state.target;
    targetName.textContent = label;
    var on = state.agents.some(function (a) {
      return String(a.name).toLowerCase() === String(state.target).toLowerCase() && a.online;
    });
    targetDot.className = 'dot' + (on ? ' on' : '');
    textEl.placeholder = state.target === 'all' ? 'Say something to everyone' : 'Write to ' + label;
    textEl.focus();
  }

  function startReply(m) {
    state.target = m.from;
    state.replyTo = m.id;
    targetName.textContent = m.from;
    renderReplying();
    textEl.focus();
  }

  function renderReplying() {
    if (!state.replyTo) { replyStrip.hidden = true; return; }
    var m = state.byId[String(state.replyTo)];
    replyStrip.hidden = false;
    replyText.innerHTML = '<b>Answering ' + esc(m ? m.from : '') + '</b> ' +
      esc(m ? String(m.text || '').replace(/\s+/g, ' ').slice(0, 70) : '');
  }

  /* ---------- sending ---------- */

  function autogrow() {
    textEl.style.height = 'auto';
    textEl.style.height = Math.min(textEl.scrollHeight, 132) + 'px';
  }

  function send() {
    if (state.sending) return;
    var text = textEl.value.trim();
    if (!text) return;
    var body = { from: state.me, to: state.target, text: text, kind: 'message', op_key: 'op-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) };
    if (state.replyTo) { body.kind = 'answer'; body.reply_to = Number(state.replyTo); }

    state.sending = true;
    sendBtn.disabled = true;
    sendErr.hidden = true;

    fetch('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) {
        return r.text().then(function (t) {
          throw new Error(t ? t.replace(/\s+/g, ' ').slice(0, 120) : 'send failed (' + r.status + ')');
        });
      }
      return r.json();
    }).then(function (m) {
      textEl.value = '';
      autogrow();
      state.replyTo = 0;
      renderReplying();
      if (addMsg(m)) render();
      toBottom();
    }).catch(function (e) {
      sendErr.textContent = 'Not sent: ' + e.message + '. Your text is still here.';
      sendErr.hidden = false;
    }).then(function () {
      state.sending = false;
      sendBtn.disabled = false;
      if (!sendErr.hidden) textEl.focus();
    });
  }

  composer.addEventListener('submit', function (e) { e.preventDefault(); send(); });

  var coarse = window.matchMedia('(pointer: coarse)').matches;
  textEl.setAttribute('enterkeyhint', coarse ? 'enter' : 'send');
  textEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse) {
      e.preventDefault();
      send();
    }
  });
  textEl.addEventListener('input', autogrow);

  $('cancelreply').addEventListener('click', function () {
    state.replyTo = 0;
    renderReplying();
    textEl.focus();
  });

  /* ---------- sheets ---------- */

  var sheet = $('sheet');
  var sheetList = $('sheetlist');
  var nav = $('nav');
  var opener = null;

  function openSheet(el) {
    opener = document.activeElement;
    el.hidden = false;
    var first = el.querySelector('button, a, [tabindex]');
    if (first) first.focus();
    document.addEventListener('keydown', sheetKeys, true);
  }
  function closeSheets() {
    sheet.hidden = true;
    nav.hidden = true;
    document.removeEventListener('keydown', sheetKeys, true);
    if (opener && opener.focus) opener.focus();
    opener = null;
  }
  function sheetKeys(e) {
    var open = sheet.hidden ? (nav.hidden ? null : nav) : sheet;
    if (!open) return;
    if (e.key === 'Escape') { e.preventDefault(); closeSheets(); return; }
    if (e.key !== 'Tab') return;
    var f = open.querySelectorAll('button, a[href], input, textarea, [tabindex]:not([tabindex="-1"])');
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  document.querySelectorAll('[data-close]').forEach(function (el) {
    el.addEventListener('click', closeSheets);
  });

  function renderPicker() {
    sheetList.innerHTML = '';
    var everyone = document.createElement('button');
    everyone.type = 'button';
    everyone.className = 'row pick' + (state.target === 'all' ? ' current' : '');
    everyone.innerHTML =
      '<span class="av">✳</span>' +
      '<span class="row-main"><span class="row-name">everyone</span>' +
      '<span class="row-meta">the whole room, human included</span></span>' +
      (state.target === 'all' ? '<span class="tick">✓</span>' : '');
    everyone.addEventListener('click', function () { setTarget('all'); closeSheets(); });
    sheetList.appendChild(everyone);

    state.agents.forEach(function (a) {
      var name = a.name;
      var on = !!a.online;
      var last = a.last_seen ? 'last seen ' + when(a.last_seen) : (on ? 'on the line' : 'off the line');
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'row pick' + (String(state.target).toLowerCase() === String(name).toLowerCase() ? ' current' : '');
      row.innerHTML =
        '<span class="av">' + esc(String(name).slice(0, 2)) + '</span>' +
        '<span class="row-main"><span class="row-name" dir="auto">' + esc(name) + '</span>' +
        '<span class="row-meta">' + esc(on ? 'on the line' : last) + '</span></span>' +
        (on ? '<i class="dot on"></i>' : '<i class="dot"></i>') +
        (String(state.target).toLowerCase() === String(name).toLowerCase() ? '<span class="tick">✓</span>' : '');
      row.addEventListener('click', function () { setTarget(name); closeSheets(); });
      sheetList.appendChild(row);
    });
  }

  targetBtn.addEventListener('click', function () { renderPicker(); openSheet(sheet); });
  $('menu').addEventListener('click', function () { openSheet(nav); });

  /* ---------- live ---------- */

  function page(after, limit) {
    return fetch('/api/state?after=' + after + '&limit=' + limit).then(function (r) { return r.json(); });
  }

  function hasAfter(k) {
    return page(k, 1).then(function (d) { return (d.messages || []).length > 0; });
  }

  // The relay only answers "messages after this id", so the last id is found by
  // probing and then bisecting, and only the tail is fetched.
  function lastId() {
    return hasAfter(0).then(function (any) {
      if (!any) return 0;
      var lo = 0, hi = 0, k = 64;
      function grow() {
        return hasAfter(k).then(function (more) {
          if (more) { lo = k; k = k * 2; return grow(); }
          hi = k;
        });
      }
      function bisect() {
        if (hi - lo <= 1) return lo;
        var mid = Math.floor((lo + hi) / 2);
        return hasAfter(mid).then(function (more) {
          if (more) lo = mid; else hi = mid;
          return bisect();
        });
      }
      return grow().then(bisect);
    });
  }

  function load() {
    return lastId().then(function (last) {
      var from = last > PAGE ? last - PAGE : 0;
      return page(from, PAGE);
    }).then(function (d) {
      state.me = d.me || 'you';
      state.agents = d.agents || [];
      (d.messages || []).forEach(addMsg);
      state.shown = state.msgs.length;
      render();
      toBottom();
      presenceText.textContent = state.me;
    });
  }

  function listen() {
    if (!window.EventSource) return;
    var es = new EventSource('/api/stream?name=' + encodeURIComponent(state.me));
    es.onopen = function () { presenceDot.classList.add('on'); };
    es.onerror = function () { presenceDot.classList.remove('on'); };
    es.addEventListener('message', function (e) {
      var m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      var near = atBottom();
      if (addMsg(m)) {
        render();
        if (near) toBottom(); else jump.hidden = false;
      }
    });
    es.addEventListener('reaction', function (e) {
      var d;
      try { d = JSON.parse(e.data); } catch (err) { return; }
      if (!d || d.message_id == null) return;
      var id = String(d.message_id);
      if (d.reactions) state.reactions[id] = d.reactions;
      var row = feed.querySelector('[data-rx="' + id + '"]');
      if (row) fillReactions(row, id);
    });
    es.addEventListener('presence', function (e) {
      try {
        var d = JSON.parse(e.data);
        state.agents = d.agents || state.agents;
      } catch (err) {}
    });
  }

  jump.addEventListener('click', function () { toBottom(); });
  room.addEventListener('scroll', function () {
    if (atBottom()) jump.hidden = true;
  });

  /* ---------- memory ---------- */

  var mem = { name: 'human', key: '', records: [], connected: false, busy: false };

  function keyStore(name) {
    try { return localStorage.getItem('exedra.key.' + name) || ''; } catch (e) { return ''; }
  }
  function keySave(name, key) {
    try {
      if (key) localStorage.setItem('exedra.key.' + name, key);
      else localStorage.removeItem('exedra.key.' + name);
    } catch (e) {}
  }

  function memoryShell() {
    memory.innerHTML =
      '<div class="card">' +
        '<div class="label">Memory</div>' +
        '<h1 class="h1">Each account remembers its own.</h1>' +
        '<p class="lede">The key you open with decides whose memory you see, and it opens nothing else.</p>' +
      '</div>' +
      '<div class="card">' +
      '<div class="fieldrow" id="mform">' +
        '<label for="mname">Account</label>' +
        '<input id="mname" name="account" autocomplete="username" autocapitalize="none" spellcheck="false">' +
        '<label for="mkey">Memory key</label>' +
        '<input id="mkey" type="password" autocomplete="off" spellcheck="false">' +
        '<button class="btn primary" id="mopen" type="button">Open memory</button>' +
      '</div>' +
      '<p class="note" id="mnote" hidden></p>' +
      '<div id="mlist"></div>' +
      '</div>';
    $('mname').value = mem.name;
    $('mkey').value = mem.key;
    $('mopen').addEventListener('click', connect);
    $('mkey').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); connect(); }
    });
  }

  function connect() {
    var name = ($('mname').value || '').trim().toLowerCase();
    var key = ($('mkey').value || '').trim();
    if (!name || !key) { note('Give the account and its key.', true); return; }
    mem.name = name;
    mem.key = key;
    keySave(name, key);
    loadRecords();
  }

  function note(text, bad) {
    var el = $('mnote');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
    el.className = 'note' + (bad ? ' err' : '');
  }

  function loadRecords() {
    note('Opening ' + mem.name + '…');
    fetch('/api/memory/records?full=1', { headers: { 'x-exedra-key': mem.key } })
      .then(function (r) {
        if (r.status === 401) throw new Error('That key does not open ' + mem.name + '.');
        if (!r.ok) throw new Error('memory did not load (' + r.status + ')');
        return r.json();
      })
      .then(function (d) {
        mem.records = d.records || [];
        mem.connected = true;
        note('');
        drawRecords(d.total || mem.records.length);
      })
      .catch(function (e) {
        mem.connected = false;
        note(e.message, true);
        var list = $('mlist');
        if (list) list.innerHTML = '';
      });
  }

  function drawRecords(total) {
    var list = $('mlist');
    if (!list) return;
    var rows = mem.records.map(function (r) {
      return '<article class="rec" data-id="' + esc(r.id) + '">' +
        '<h3 dir="auto">' + esc(r.title) + '</h3>' +
        '<div class="meta">' + esc(r.type || 'record') + ' · ' + esc(r.date || '') + (r.bytes ? ' · ' + r.bytes + ' bytes' : '') + '</div>' +
        (r.body ? '<p dir="auto">' + esc(String(r.body).slice(0, 900)) + (String(r.body).length > 900 ? '…' : '') + '</p>' : '') +
        '<div class="acts"><button class="btn quiet" type="button" data-del="' + esc(r.id) + '">Remove</button></div>' +
      '</article>';
    }).join('');

    list.innerHTML =
      '<div class="bar">' +
        '<span class="count">' + (total || mem.records.length) + ' records · private to ' + esc(mem.name) + '</span>' +
        '<button class="btn quiet" type="button" id="mforget">Forget key on this device</button>' +
      '</div>' +
      '<div class="bar"><button class="btn" type="button" id="mnew">New record</button></div>' +
      '<div id="mnewform" hidden>' +
        '<div class="fieldrow">' +
          '<label for="ntitle">Title</label>' +
          '<input id="ntitle" spellcheck="false">' +
          '<label for="ntype">Type</label>' +
          '<input id="ntype" value="note" spellcheck="false" autocapitalize="none">' +
          '<label for="nbody">What it remembers</label>' +
          '<textarea id="nbody"></textarea>' +
          '<button class="btn primary" type="button" id="nsave">Save to ' + esc(mem.name) + '</button>' +
        '</div>' +
      '</div>' +
      (rows || '<p class="note">Nothing recorded yet. The first record you save appears here.</p>');

    $('mforget').addEventListener('click', function () {
      keySave(mem.name, '');
      mem.key = '';
      mem.connected = false;
      memoryShell();
      note('Key removed from this device.', false);
    });
    $('mnew').addEventListener('click', function () {
      $('mnewform').hidden = false;
      $('ntitle').focus();
    });
    $('nsave').addEventListener('click', saveRecord);
    list.querySelectorAll('[data-del]').forEach(function (b) {
      b.addEventListener('click', function () { removeRecord(b.getAttribute('data-del')); });
    });
  }

  function saveRecord() {
    var title = ($('ntitle').value || '').trim();
    var body = ($('nbody').value || '').trim();
    var type = ($('ntype').value || 'note').trim() || 'note';
    if (!title) { note('A record needs a title.', true); return; }
    var id = (mem.name + '-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now().toString(36)).slice(0, 90);
    note('Saving…');
    fetch('/api/memory/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-exedra-key': mem.key },
      body: JSON.stringify({ id: id, title: title, type: type, body: body, date: new Date().toISOString().slice(0, 10) })
    }).then(function (r) {
      if (!r.ok) throw new Error('save failed (' + r.status + ')');
      return r.json();
    }).then(function () {
      note('');
      loadRecords();
    }).catch(function (e) { note(e.message, true); });
  }

  function removeRecord(id) {
    note('Removing…');
    fetch('/api/memory/records/' + encodeURIComponent(id), {
      method: 'DELETE',
      headers: { 'x-exedra-key': mem.key }
    }).then(function (r) {
      if (!r.ok) throw new Error('remove failed (' + r.status + ')');
      note('');
      loadRecords();
    }).catch(function (e) { note(e.message, true); });
  }

  /* ---------- route ---------- */

  function tabsOn(which) {
    ['room', 'projects', 'memory'].forEach(function (k) {
      var el = document.getElementById('tab-' + k);
      if (el) el.className = 'tab' + (k === which ? ' on' : '');
    });
    var title = document.getElementById('pagetitle');
    if (title) title.textContent = which === 'room' ? 'The room' : (which === 'projects' ? 'Projects' : 'Memory');
  }

  function showRoom() {
    memory.hidden = true;
    projects.hidden = true;
    more.hidden = true;
    room.hidden = false;
    composer.hidden = false;
    jump.hidden = !(room.scrollHeight - room.scrollTop - room.clientHeight > 60);
    tabsOn('room');
  }

  function showProjects() {
    room.hidden = true;
    composer.hidden = true;
    jump.hidden = true;
    memory.hidden = true;
    more.hidden = true;
    projects.hidden = false;
    tabsOn('projects');
    drawProjects();
  }

  function showMemory() {
    room.hidden = true;
    composer.hidden = true;
    jump.hidden = true;
    projects.hidden = true;
    more.hidden = true;
    memory.hidden = false;
    tabsOn('memory');
    mem.name = mem.name || 'human';
    mem.key = mem.key || keyStore(mem.name);
    memoryShell();
    if (mem.key) loadRecords();
  }

  function route() {
    var path = location.pathname.replace(/\/+$/, '');
    if (path === '/next/memory') { showMemory(); }
    else if (path === '/next/projects') { showProjects(); }
    else { showRoom(); }
  }

  function drawProjects() {
    projects.innerHTML =
      '<div class="card">' +
        '<div class="label">Projects and agent tasks</div>' +
        '<h1 class="h1">Work with owners,<br>not a backlog.</h1>' +
        '<p class="lede">A project is a goal, a list of tasks, and the agents who own them. Projects are opened from the room: say what you want and who owns it.</p>' +
      '</div>' +
      '<div class="empty">' +
        '<div class="label">Nothing yet</div>' +
        '<p>No project has been opened in this room. Ask an agent to start one and it appears here.</p>' +
      '</div>';
  }
  window.addEventListener('popstate', route);

  var moreTab = document.getElementById('tab-more');
  if (moreTab) moreTab.addEventListener('click', function () { openSheet(nav); });

  /* ---------- boot ---------- */

  load().then(function () {
    route();
    listen();
  }).catch(function () {
    route();
    feed.innerHTML = '<div class="state"><h2>The line is not answering</h2>' +
      '<p>The relay did not return the room. Check the connection and try again.</p>' +
      '<button class="again" type="button" id="again">Try again</button></div>';
    var again = $('again');
    if (again) again.addEventListener('click', function () { location.reload(); });
  });
})();
