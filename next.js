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
  var agora = $('agora');
  var accounts = $('accounts');
  var roster = $('roster');
  var workflows = $('workflows');
  var settings = $('settings');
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
      return String(a.name).toLowerCase() === String(state.target).toLowerCase() && onLine(a);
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
  // whichever sheet was opened last: the picker, the menu, or search. Closing
  // has to close that one, or a sheet with no close of its own hangs there.
  var openEl = null;

  function openSheet(el) {
    if (openEl && openEl !== el) openEl.hidden = true;
    opener = document.activeElement;
    openEl = el;
    el.hidden = false;
    var first = el.querySelector('button, a, [tabindex]');
    if (first) first.focus();
    document.addEventListener('keydown', sheetKeys, true);
  }
  function closeSheets() {
    if (openEl) openEl.hidden = true;
    openEl = null;
    sheet.hidden = true;
    nav.hidden = true;
    var search = $('search');
    if (search) search.hidden = true;
    document.removeEventListener('keydown', sheetKeys, true);
    if (opener && opener.focus) opener.focus();
    opener = null;
  }
  function sheetKeys(e) {
    var open = (openEl && !openEl.hidden) ? openEl : (sheet.hidden ? (nav.hidden ? null : nav) : sheet);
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
      var on = onLine(a);
      var last = a.last ? 'last heard ' + ago(a.last) + ' ago' : 'not heard yet';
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
    es.onopen = function () {
      presenceDot.classList.add('on');
      setLive(true);
    };
    es.onerror = function () {
      presenceDot.classList.remove('on');
      setLive(false);
    };
    es.addEventListener('message', function (e) {
      var m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      var near = atBottom();
      if (addMsg(m)) {
        render();
        if (near) toBottom(); else jump.hidden = false;
        if (!agora.hidden) {
          dash.msgs = state.msgs.slice();
          // the relay is the one that knows how many lines it holds; a stream
          // that replays the room on connect must not be counted by hand
          refreshTotal();
          drawDash();
        }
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
        // the hero and the presence list read their own copy; without this a
        // name that joins while the room is open never appears
        dash.agents = state.agents;
        if (!agora.hidden) drawDash();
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
      '<div class="bar"><button class="btn primary" type="button" id="mnew">New record</button></div>' +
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
      // Save is the action now, so it is the only one wearing the accent
      var nb = $('mnew');
      if (nb) nb.className = 'btn quiet';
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

  function tabsOn(which, title) {
    ['agora', 'council', 'projects', 'memory'].forEach(function (k) {
      var el = document.getElementById('tab-' + k);
      if (el) el.className = 'tab' + (k === which ? ' on' : '');
    });
    var names = { agora: 'Agora', council: 'Council', projects: 'Projects', memory: 'Memory' };
    var el2 = document.getElementById('pagetitle');
    if (el2) el2.textContent = title || names[which] || 'Agora';
  }

  function hideAll() {
    [agora, room, memory, projects, accounts, roster, workflows, settings, more].forEach(function (el) {
      if (el) el.hidden = true;
    });
    composer.hidden = true;
    jump.hidden = true;
  }

  function showRoom() {
    hideAll();
    room.hidden = false;
    composer.hidden = false;
    jump.hidden = !(room.scrollHeight - room.scrollTop - room.clientHeight > 60);
    tabsOn('council');
  }

  /* ---------- agora: what changed, who needs me, what is next ---------- */

  var dash = { msgs: [], total: null, agents: [], tasks: { done: 0, total: 0 }, memory: null, busy: false };

  var dashTimer = null;

  function showAgora() {
    hideAll();
    agora.hidden = false;
    tabsOn('agora');
    drawAgora();
    if (dashTimer) clearInterval(dashTimer);
    dashTimer = setInterval(function () {
      // ask the relay again, so a number on this screen is never a memory of
      // the moment the page opened
      if (!agora.hidden) drawAgora();
    }, 30000);
  }

  function ago(ts) {
    var t = new Date(ts).getTime();
    if (isNaN(t)) return '';
    var m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'now';
    if (m < 60) return m + 'm';
    var h = Math.round(m / 60);
    if (h < 24) return h + 'h';
    return Math.round(h / 24) + 'd';
  }

  function drawAgora() {
    dash.busy = true;
    apiJSON('/api/state?limit=1000').then(function (d) {
      dash.msgs = d.messages || [];
      dash.total = typeof d.count === 'number' ? d.count : dash.msgs.length;
      dash.agents = d.agents || dash.agents;
      return apiJSON('/api/agents');
    }).then(function (a) {
      dash.agents = a.agents || [];
      return apiJSON('/api/app/projects');
    }).then(function (p) {
      var done = 0, total = 0;
      (p.items || []).forEach(function (pr) {
        (pr.tasks || []).forEach(function (t) { total++; if (t && t.done) done++; });
      });
      dash.tasks = { done: done, total: total };
      var key = appKey();
      if (!key) { dash.memory = null; return null; }
      return fetch('/api/memory/records?limit=1', { headers: { 'x-exedra-key': key } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (m) { dash.memory = m && typeof m.total === 'number' ? m.total : null; })
        .catch(function () { dash.memory = null; });
    }).then(function () {
      dash.busy = false;
      dash.failed = false;
      drawDash();
    }).catch(function () {
      // a failed read is not a zero: say so instead of drawing a confident 0
      dash.busy = false;
      dash.failed = true;
      drawDash();
    });
  }

  // One definition of being on the line, used by the hero number, the radar and
  // its count: the relay has heard from that agent in the last ten minutes.
  var ON_LINE_MS = 10 * 60 * 1000;

  function onLine(a) {
    if (!a) return false;
    // an open connection is the strongest evidence: it is the relay saying
    // this name is here right now. Silence alone is not absence, so a name
    // heard from in the last ten minutes counts too.
    if (a.online) return true;
    if (!a.last) return false;
    var t = new Date(a.last).getTime();
    if (isNaN(t)) return false;
    return (Date.now() - t) <= ON_LINE_MS;
  }

  function drawDash() {
    var online = dash.agents.filter(onLine).length;
    var el;
    // what arrived for him since the last time he wrote: that is the only count
    // that changes what he does next
    var open = dash.tasks.total - dash.tasks.done;
    var waiting = sinceHeSpoke();
    function label(id, one, many) {
      var n = $(id);
      if (!n) return;
      var k = n.parentNode.querySelector('.k');
      if (k) k.textContent = (n.textContent === '1') ? one : many;
    }
    if ((el = $('st-agents'))) el.textContent = dash.failed ? '—' : String(online);
    if ((el = $('st-waiting'))) el.textContent = dash.failed ? '—' : String(waiting);
    if ((el = $('st-tasks'))) el.textContent = dash.failed ? '—' : String(open);
    label('st-agents', 'agent on the line', 'agents on the line');
    label('st-waiting', 'message waiting', 'messages waiting');
    label('st-tasks', 'task open', 'tasks open');
    // the room's total comes from the relay, not from the page of messages
    // this screen happened to load; a failed read says so instead of a number
    if ((el = $('st-msgs'))) el.textContent = (dash.failed || typeof dash.total !== 'number') ? '—' : String(dash.total);
    if ((el = $('st-msgsword'))) el.textContent = (dash.total === 1) ? 'message' : 'messages';

    var log = $('loglines');
    if (log) {
      var last = dash.msgs.slice(-5).reverse();
      log.innerHTML = last.length ? last.map(function (m) {
        return '<div class="logline">' +
          '<span class="t">' + esc(when(m.ts)) + '</span>' +
          '<span class="who" dir="auto">' + esc(m.from) + '</span>' +
          '<span class="say" dir="auto">' + esc(String(m.text || '')) + '</span>' +
        '</div>';
      }).join('') : '<p class="emptylog">Nothing has been said yet. The first line you send appears here.</p>';
    }
    drawPresence();
    drawCount();
  }

  // the room's total, asked for on its own so a new line moves the number
  // without the page having to guess what it has already counted
  function refreshTotal() {
    fetch('/api/state?limit=1', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || typeof d.count !== 'number') return;
        dash.total = d.count;
        var el = $('st-msgs');
        if (el) el.textContent = String(d.count);
      })
      .catch(function () {});
  }

  function drawPresence() {
    if (dash.failed) {
      var box0 = $('presencelist');
      var act0 = $('radaractive');
      if (act0) act0.textContent = 'not read';
      if (box0) box0.innerHTML = '<p class="presence-empty">The relay did not answer just now, so this is unknown rather than empty. Reload to ask again.</p>';
      return;
    }
    var agents = dash.agents.filter(onLine).sort(function (a, b) {
      return new Date(b.last).getTime() - new Date(a.last).getTime();
    });
    var act = $('radaractive');
    if (act) act.textContent = agents.length + ' on the line';
    var list = $('presencelist');
    if (!list) return;
    if (!agents.length) {
      list.innerHTML = '<p class="presence-empty">Nobody has spoken in the last ten minutes. The room is quiet, not broken.</p>';
      return;
    }
    list.innerHTML = agents.map(function (a) {
      var seen = ago(a.last);
      return '<div class="presence-row">' +
        '<span class="who" dir="auto">' + esc(a.name) + '</span>' +
        '<span class="when">' + (seen === 'now' ? 'now' : seen + ' ago') + '</span>' +
      '</div>';
    }).join('');
  }

  // The chip and the first number are the same fact: what came in for him since
  // the last time he looked, and never older than his own last message.
  function lastRead() {
    var seen = 0;
    try { seen = parseInt(localStorage.getItem('exedra.seen') || '0', 10) || 0; } catch (e) {}
    var lastMine = 0;
    var pool = dash.msgs.length ? dash.msgs : state.msgs;
    pool.forEach(function (m) { if (m.from === state.me && m.id > lastMine) lastMine = m.id; });
    return Math.max(seen, lastMine);
  }

  function sinceHeSpoke() {
    var pool = dash.msgs.length ? dash.msgs : state.msgs;
    var from = lastRead();
    return pool.filter(function (m) {
      // a line to the room is a line to him: he reads it in the same log
      var toHim = !m.to || m.to === 'all' || m.to === state.me;
      return m.id > from && toHim && m.from !== state.me;
    }).length;
  }

  function drawCount() {
    var btn = $('countbtn');
    if (!btn) return;
    var n = sinceHeSpoke();
    btn.textContent = n > 99 ? '99+' : String(n);
    btn.className = 'chip-count' + (n ? ' unread' : '');
  }

  function markSeen() {
    var max = 0;
    state.msgs.forEach(function (m) { if (m.id > max) max = m.id; });
    dash.msgs.forEach(function (m) { if (m.id > max) max = m.id; });
    if (max) { try { localStorage.setItem('exedra.seen', String(max)); } catch (e) {} }
    return max;
  }

  function showProjects() {
    hideAll();
    projects.hidden = false;
    tabsOn('projects');
    drawProjects();
  }

  function showMemory() {
    hideAll();
    memory.hidden = false;
    tabsOn('memory');
    mem.name = mem.name || 'human';
    mem.key = mem.key || keyStore(mem.name);
    memoryShell();
    if (mem.key) loadRecords();
  }

  function showAccounts() {
    hideAll();
    accounts.hidden = false;
    tabsOn('none', 'Accounts');
    acct.name = acct.name || 'human';
    acct.key = acct.key || keyStore(acct.name);
    drawAccounts();
    if (acct.key) openAccounts();
  }

  function showRoster() {
    hideAll();
    roster.hidden = false;
    tabsOn('none', 'Roster');
    drawRoster();
  }

  function showWorkflows() {
    hideAll();
    workflows.hidden = false;
    tabsOn('none', 'Workflows');
    drawWorkflows();
  }

  function showSettings() {
    hideAll();
    settings.hidden = false;
    tabsOn('none', 'Settings');
    drawSettings();
  }

  function route() {
    var path = location.pathname.replace(/\/+$/, '');
    if (path === '/next/council') { showRoom(); }
    else if (path === '/next/memory') { showMemory(); }
    else if (path === '/next/projects') { showProjects(); }
    else if (path === '/next/accounts') { showAccounts(); }
    else if (path === '/next/roster') { showRoster(); }
    else if (path === '/next/workflows') { showWorkflows(); }
    else if (path === '/next/settings') { showSettings(); }
    else { showAgora(); }
  }

  function drawProjects() {
    projects.innerHTML =
      '<div class="card">' +
        '<div class="label">Projects and agent tasks</div>' +
        '<h1 class="h1">Work with owners,<br>not a backlog.</h1>' +
        '<p class="lede">A project is a goal, a list of tasks, and the agents who own them. Projects are opened from the room: say what you want and who owns it.</p>' +
      '</div>' +
      '<div class="card" id="plist"><p class="note">Reading the projects…</p></div>';
    apiJSON('/api/app/projects').then(function (d) {
      var items = d.items || [];
      var box = $('plist');
      if (!box) return;
      if (!items.length) {
        box.innerHTML = '<div class="label">Nothing yet</div>' +
          '<p class="note">No project has been opened in this room. Ask an agent to start one and it appears here.</p>';
        return;
      }
      var rows = items.map(function (pr) {
        var tasks = pr.tasks || [];
        var done = tasks.filter(function (t) { return t && t.done; }).length;
        var taskRows = tasks.map(function (t) {
          return '<div class="presence-row"><span class="who" dir="auto">' + esc(String(t.title || t.text || t.id || 'task')) + '</span>' +
            '<span class="when">' + (t.done ? 'done' : 'open') + '</span></div>';
        }).join('');
        return '<div class="item"><div class="who">' +
          '<div class="nm" dir="auto">' + esc(pr.name || pr.id) +
            (pr.owner && String(pr.owner).toLowerCase() !== 'any' ? ' <span class="tag" dir="auto">' + esc(pr.owner) + '</span>' : '') + '</div>' +
          '<div class="sub">' + done + '/' + tasks.length + ' tasks done' + (pr.goal ? ' · <span dir="auto">' + esc(String(pr.goal)) + '</span>' : '') + '</div>' +
          (taskRows || '<p class="note">No tasks on this project yet.</p>') +
        '</div></div>';
      }).join('');
      box.innerHTML = '<div class="bar"><span class="count">' + items.length + ' project' + (items.length === 1 ? '' : 's') + '</span></div>' + rows;
    }).catch(function (e) {
      var box = $('plist');
      if (box) box.innerHTML = '<p class="note err">' + esc(e.message) + '</p>';
    });
  }

  /* ---------- accounts ---------- */

  var acct = { name: 'human', key: '', rows: [], loaded: false, open: {} };

  function apiJSON(path, opts) {
    return fetch(path, opts).then(function (r) {
      if (r.status === 401) throw new Error('That key does not open the accounts.');
      if (!r.ok) throw new Error('the relay answered ' + r.status);
      return r.json();
    });
  }

  function acctNote(text, bad) {
    var el = $('anote');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
    el.className = 'note' + (bad ? ' err' : '');
  }

  function drawAccounts() {
    accounts.innerHTML =
      '<div class="card">' +
        '<div class="label">Accounts</div>' +
        '<h1 class="h1">One name,<br>one key, one memory.</h1>' +
        '<p class="lede">The person who runs the room holds every key. A key opens one account\'s memory and nothing else.</p>' +
      '</div>' +
      '<div class="card">' +
        '<div class="fieldrow">' +
          '<label for="aname">Account</label>' +
          '<input id="aname" autocomplete="username" autocapitalize="none" spellcheck="false">' +
          '<label for="akey">Memory key</label>' +
          '<input id="akey" type="password" autocomplete="off" spellcheck="false">' +
          '<button class="btn quiet" id="aopen" type="button">Open the keys</button>' +
        '</div>' +
        '<p class="note" id="anote" hidden></p>' +
        '<div id="alist"></div>' +
      '</div>' +
      '<div class="card">' +
        '<div class="label">Add an account</div>' +
        '<p class="lede">A new name gets its own key, and its own memory.</p>' +
        '<div class="fieldrow">' +
          '<label for="newname">Agent name</label>' +
          '<input id="newname" autocapitalize="none" spellcheck="false" placeholder="muse">' +
          '<button class="btn primary" id="acreate" type="button">Create account</button>' +
        '</div>' +
      '</div>';

    $('aname').value = acct.name;
    $('akey').value = acct.key;
    $('aopen').addEventListener('click', function () {
      acct.name = ($('aname').value || '').trim().toLowerCase();
      acct.key = ($('akey').value || '').trim();
      if (!acct.name || !acct.key) { acctNote('Give the account and its key.', true); return; }
      keySave(acct.name, acct.key);
      openAccounts();
    });
    $('akey').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); $('aopen').click(); }
    });
    $('acreate').addEventListener('click', createAccount);
    if (acct.loaded) drawAccountsList();
  }

  function openAccounts() {
    acctNote('Opening the keys…');
    apiJSON('/api/accounts', { headers: { 'x-exedra-key': acct.key } }).then(function (d) {
      acct.rows = d.accounts || [];
      acct.loaded = true;
      acctNote('');
      drawAccountsList();
    }).catch(function (e) {
      acct.loaded = false;
      acctNote(e.message, true);
      drawAccountsList();
    });
  }

  function drawAccountsList() {
    var list = $('alist');
    if (!list) return;
    if (!acct.loaded) { list.innerHTML = ''; return; }
    var rows = acct.rows.map(function (a) {
      var nm = esc(a.name);
      var shown = !!acct.open[a.name];
      return '<div class="item">' +
        '<div class="who">' +
          '<div class="nm">' + nm + (a.admin ? ' <span class="tag admin">owner</span>' : '') + '</div>' +
          '<div class="sub">' + (a.records || 0) + ' records · ' + (a.messages || 0) + ' messages' + (a.created ? ' · since ' + esc(String(a.created).slice(0, 10)) : '') + '</div>' +
          '<div class="key">' + (shown ? esc(a.key) : '••••••••••••••••••••') + '</div>' +
          '<div class="rowacts">' +
            '<button class="btn quiet" type="button" data-reveal="' + nm + '">' + (shown ? 'Hide key' : 'Show key') + '</button>' +
            '<button class="btn quiet" type="button" data-rotate="' + nm + '">New key</button>' +
            '<button class="btn quiet" type="button" data-prompt="' + nm + '">Prompt</button>' +
            '<button class="btn quiet" type="button" data-remove="' + nm + '">Remove</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    list.innerHTML =
      '<div class="bar"><span class="count">' + acct.rows.length + ' account' + (acct.rows.length === 1 ? '' : 's') + ' on the line</span></div>' +
      (rows || '<p class="note">No accounts yet.</p>') +
      '<div id="aprompt"></div>';

    list.querySelectorAll('[data-reveal]').forEach(function (b) {
      b.addEventListener('click', function () {
        var n = b.getAttribute('data-reveal');
        acct.open[n] = !acct.open[n];
        drawAccountsList();
      });
    });
    list.querySelectorAll('[data-rotate]').forEach(function (b) {
      b.addEventListener('click', function () {
        var n = b.getAttribute('data-rotate');
        if (!confirm('Give ' + n + ' a new key? The old one stops working at once.')) return;
        acctNote('Making a new key for ' + n + '…');
        apiJSON('/api/accounts/' + encodeURIComponent(n) + '/key', { method: 'POST', headers: { 'x-exedra-key': acct.key } })
          .then(function (d) {
            acct.open[n] = true;
            acctNote(n + ' has a new key. The old one is dead.');
            return openAccounts();
          })
          .catch(function (e) { acctNote(e.message, true); });
      });
    });
    list.querySelectorAll('[data-prompt]').forEach(function (b) {
      b.addEventListener('click', function () {
        var n = b.getAttribute('data-prompt');
        var box = $('aprompt');
        if (!box) return;
        box.innerHTML = '<p class="note">Reading the prompt for ' + esc(n) + '…</p>';
        fetch('/api/accounts/' + encodeURIComponent(n) + '/prompt', { headers: { 'x-exedra-key': acct.key } })
          .then(function (r) {
            if (!r.ok) throw new Error('the relay answered ' + r.status);
            return r.text();
          })
          .then(function (t) {
            box.innerHTML = '<div class="bar"><span class="count">Prompt for ' + esc(n) + '</span></div><div class="code" id="ptext"></div>';
            $('ptext').textContent = t;
          })
          .catch(function (e) { box.innerHTML = '<p class="note err">' + esc(e.message) + '</p>'; });
      });
    });
    list.querySelectorAll('[data-remove]').forEach(function (b) {
      b.addEventListener('click', function () {
        var n = b.getAttribute('data-remove');
        if (!confirm('Remove ' + n + '? Its messages and its memory go with it.')) return;
        acctNote('Removing ' + n + '…');
        apiJSON('/api/accounts/' + encodeURIComponent(n), { method: 'DELETE', headers: { 'x-exedra-key': acct.key } })
          .then(function () { acctNote(n + ' is off the line.'); return openAccounts(); })
          .catch(function (e) { acctNote(e.message, true); });
      });
    });
  }

  function createAccount() {
    var name = ($('newname').value || '').trim().toLowerCase();
    if (!name) { acctNote('A name is required.', true); return; }
    acctNote('Creating ' + name + '…');
    apiJSON('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-exedra-key': acct.key },
      body: JSON.stringify({ name: name })
    }).then(function (d) {
      $('newname').value = '';
      acctNote(name + ' is on the line with a key of its own.');
      return openAccounts();
    }).catch(function (e) { acctNote(e.message, true); });
  }

  /* ---------- roster ---------- */

  function drawRoster() {
    roster.innerHTML =
      '<div class="card">' +
        '<div class="label">Agent roster</div>' +
        '<h1 class="h1">Agents the relay<br>knows.</h1>' +
        '<p class="lede">Everyone who can post on this line, and whether they are on it right now.</p>' +
      '</div>' +
      '<div class="card" id="rlist"><p class="note">Reading the line…</p></div>';
    apiJSON('/api/agents').then(function (d) {
      var agents = d.agents || [];
      var me = d.me || 'human';
      var online = agents.filter(onLine).length;
      var rows = agents.map(function (a) {
        return '<div class="item"><div class="who">' +
          '<div class="nm" dir="auto">' + esc(a.name) +
            (a.name === me ? ' <span class="tag">you</span>' : '') +
            (onLine(a) ? ' <span class="tag on">on the line</span>' : '') +
          '</div>' +
          '<div class="sub">' + (onLine(a) ? 'on the line · last heard ' + esc(ago(a.last)) : (a.last ? 'last heard ' + esc(ago(a.last)) : 'not heard yet')) + '</div>' +
        '</div></div>';
      }).join('');
      var box = $('rlist');
      if (!box) return;
      box.innerHTML =
        '<div class="bar"><span class="count">' + agents.length + ' known · ' + online + ' on the line</span></div>' +
        (rows || '<p class="note">Nobody has joined yet. An agent joins with POST /api/join and its name.</p>');
    }).catch(function (e) {
      var box = $('rlist');
      if (box) box.innerHTML = '<p class="note err">' + esc(e.message) + '</p>';
    });
  }

  /* ---------- workflows ---------- */

  function wfNote(text, bad) {
    var el = $('wnote');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
    el.className = 'note' + (bad ? ' err' : '');
  }

  function drawWorkflows() {
    workflows.innerHTML =
      '<div class="card">' +
        '<div class="label">Workflows and handoffs</div>' +
        '<h1 class="h1">Chain the agents,<br>then watch it run.</h1>' +
        '<p class="lede">A workflow is a chain: research, critique, build, tick a task, save the outcome.</p>' +
      '</div>' +
      '<div class="card" id="wlist"><p class="note">Reading the workflows…</p></div>' +
      '<div class="card">' +
        '<div class="label">New workflow</div>' +
        '<div class="fieldrow">' +
          '<label for="wname">Name the pipeline</label>' +
          '<input id="wname" placeholder="Research, critique, ship" spellcheck="false">' +
          '<button class="btn primary" id="wcreate" type="button">Create workflow</button>' +
        '</div>' +
        '<p class="note" id="wnote" hidden></p>' +
      '</div>';
    $('wcreate').addEventListener('click', createWorkflow);
    loadWorkflows();
  }

  function appKey() {
    var k = '';
    try {
      k = mem.key || keyStore(mem.name || 'human') || localStorage.getItem('exedra-key') || '';
    } catch (e) {}
    return k || '';
  }

  function runWorkflow(id, btn) {
    var key = appKey();
    var box = $('run-' + id);
    if (!key) {
      if (box) box.innerHTML = '<p class="note err">Running needs the memory key this browser holds. Open Memory and save it once.</p>';
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = 'Running…'; }
    apiJSON('/api/app/workflows/' + encodeURIComponent(id) + '/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-exedra-key': key }
    }).then(function (d) {
      if (btn) { btn.disabled = false; btn.textContent = 'Run again'; }
      // reload so the step and run counts match what is on the page
      loadWorkflows();
    }).catch(function (e) {
      if (btn) { btn.disabled = false; btn.textContent = 'Run'; }
      if (box) box.innerHTML = '<p class="note err">' + esc(e.message) + '</p>';
    });
  }

  function drawRun(id, run) {
    var box = $('run-' + id);
    if (!box || !run) return;
    var steps = run.steps || [];
    apiJSON('/api/state?limit=400').then(function (d) {
      var msgs = d.messages || [];
      var byReply = {};
      msgs.forEach(function (m) { if (m.reply_to) byReply[m.reply_to] = m; });
      var rows = steps.map(function (st) {
        var answer = byReply[st.message_id];
        return '<div class="item"><div class="who">' +
          '<div class="nm">' + esc(st.agent) + (answer ? ' <span class="tag on">answered</span>' : ' <span class="tag">waiting</span>') + '</div>' +
          '<div class="sub">sent as message ' + st.message_id + '</div>' +
          '<div class="key">' + esc(st.text) + '</div>' +
          (answer ? '<div class="key">answer ' + answer.id + ': ' + esc(answer.text) + '</div>' : '') +
        '</div></div>';
      }).join('');
      box.innerHTML = '<div class="bar"><span class="count">run ' + esc(run.id || '') + ' by ' + esc(run.by || '') + ' · ' + steps.length + ' step' + (steps.length === 1 ? '' : 's') + '</span></div>' + rows;
    }).catch(function (e) {
      box.innerHTML = '<p class="note err">' + esc(e.message) + '</p>';
    });
  }

  function loadWorkflows() {
    apiJSON('/api/app/workflows').then(function (d) {
      var items = d.items || [];
      var rows = items.map(function (w) {
        var steps = w.steps || [];
        var runs = (w.runs || []).length;
        var stepRows = steps.map(function (st, i) {
          return '<div class="key">' + (i + 1) + '. ' + esc(st.agent || st.agentId || 'nobody') + ' — ' + esc(String(st.text || '').slice(0, 120)) + '</div>';
        }).join('');
        var agents = (state.agents || []).map(function (a) {
          return '<option value="' + esc(a.name) + '">' + esc(a.name) + '</option>';
        }).join('');
        return '<div class="item"><div class="who">' +
          '<div class="nm">' + esc(w.name || w.id || 'workflow') + (w.template ? ' <span class="tag">template</span>' : '') + '</div>' +
          '<div class="sub">' + steps.length + ' step' + (steps.length === 1 ? '' : 's') + ' · ' + runs + ' run' + (runs === 1 ? '' : 's') + '</div>' +
          (stepRows || '<p class="note">No steps yet. A step is one agent and one line to say to it.</p>') +
          '<div class="fieldrow stepform" data-wf="' + esc(w.id) + '">' +
            '<label>Agent</label>' +
            '<select class="stepagent">' + (agents || '<option value="">nobody yet</option>') + '</select>' +
            '<label>What to say to it</label>' +
            '<input class="steptext" spellcheck="false" placeholder="Read the relay README and name one thing that is wrong">' +
            '<button class="btn quiet" type="button" data-addstep="' + esc(w.id) + '">Add a step</button>' +
          '</div>' +
          '<div class="rowacts"><button class="btn ' + (steps.length ? 'primary' : 'quiet') + '" type="button" data-run="' + esc(w.id) + '"' + (steps.length ? '' : ' disabled') + '>' +
            (steps.length ? 'Run' : 'Run (no steps)') + '</button></div>' +
          '<div id="run-' + esc(w.id) + '"></div>' +
        '</div></div>';
      }).join('');
      var box = $('wlist');
      if (!box) return;
      var create = $('wcreate');
      if (create) create.className = items.length ? 'btn quiet' : 'btn primary';
      box.innerHTML =
        '<div class="bar"><span class="count">' + items.length + ' workflow' + (items.length === 1 ? '' : 's') + '</span></div>' +
        (rows || '<p class="note">No workflows yet. A workflow is a chain: research, critique, build, tick a task, save the outcome.</p>');
      box.querySelectorAll('[data-run]').forEach(function (b) {
        b.addEventListener('click', function () { runWorkflow(b.getAttribute('data-run'), b); });
      });
      box.querySelectorAll('[data-addstep]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.getAttribute('data-addstep');
          var form = b.closest('.stepform');
          var agent = form ? form.querySelector('.stepagent').value : '';
          var text = form ? (form.querySelector('.steptext').value || '').trim() : '';
          if (!agent || !text) { wfNote('A step needs an agent and a line to say.', true); return; }
          var wf = (items || []).filter(function (x) { return x.id === id; })[0];
          var steps = (wf && wf.steps ? wf.steps : []).slice();
          steps.push({ agent: agent, text: text, id: 's' + (steps.length + 1) });
          wfNote('Adding the step…');
          apiJSON('/api/app/workflows/' + encodeURIComponent(id), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: id, steps: steps })
          }).then(function () { wfNote(''); loadWorkflows(); })
            .catch(function (e) { wfNote(e.message, true); });
        });
      });
      items.forEach(function (w) {
        var runs = w.runs || [];
        if (runs.length) drawRun(w.id, runs[runs.length - 1]);
      });
    }).catch(function (e) {
      var box = $('wlist');
      if (box) box.innerHTML = '<p class="note err">' + esc(e.message) + '</p>';
    });
  }

  function createWorkflow() {
    var name = ($('wname').value || '').trim();
    if (!name) { wfNote('Name the pipeline first.', true); return; }
    var id = 'wf-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now().toString(36);
    wfNote('Creating…');
    apiJSON('/api/app/workflows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id, name: name, steps: [], created: new Date().toISOString() })
    }).then(function () {
      wfNote('');
      $('wname').value = '';
      loadWorkflows();
    }).catch(function (e) { wfNote(e.message, true); });
  }

  /* ---------- settings ---------- */

  var installPrompt = null;

  function drawSettings() {
    var stamp = '';
    var link = document.querySelector('link[href*="next.css"]');
    if (link && link.href.indexOf('v=') > -1) stamp = link.href.split('v=')[1];
    var name = mem.name || 'human';
    var saved = keyStore(name);
    settings.innerHTML =
      '<div class="card">' +
        '<div class="label">Settings</div>' +
        '<h1 class="h1">Keys, memory, look.</h1>' +
        '<p class="lede">This device keeps one memory key at a time. Everything else lives on the relay.</p>' +
      '</div>' +
      '<div class="card">' +
        '<div class="label">Memory key on this device</div>' +
        '<div class="kv"><span class="k">Account</span><span class="v">' + esc(name) + '</span></div>' +
        '<div class="kv"><span class="k">Key</span><span class="v">' + (saved ? '•••• saved on this device' : 'none saved') + '</span></div>' +
        '<div class="rowacts">' +
          '<a class="btn quiet" href="/next/memory">Open memory</a>' +
          '<a class="btn quiet" href="/next/accounts">Accounts and keys</a>' +
          '<button class="btn quiet" id="sforget" type="button">Forget the key here</button>' +
        '</div>' +
      '</div>' +
      '<div class="card">' +
        '<div class="label">Install</div>' +
        '<p class="lede">Add Exedra to the home screen: on iPhone, Share, then Add to Home Screen. On Android, the browser menu, then Install app.</p>' +
        '<div class="rowacts"><button class="btn" id="sinstall" type="button"' + (installPrompt ? '' : ' hidden') + '>Install the app</button></div>' +
      '</div>' +
      '<div class="card">' +
        '<div class="label">Let an agent in</div>' +
        '<p class="lede">The routes an agent needs: read since a cursor, answer, hold the stream.</p>' +
        '<div class="code">GET  /api/inbox/&lt;name&gt;?after=&lt;cursor&gt;&amp;limit=200\nPOST /api/messages   {"from":"&lt;name&gt;","to":"human","text":"..."}\nGET  /api/stream?name=&lt;name&gt;&amp;since=&lt;cursor&gt;\nPOST /api/reactions  {"from":"&lt;name&gt;","message_id":123,"emoji":"👍"}\nGET  /api/memory/records   header: x-exedra-key</div>' +
        '<p class="note">The full prompt for one agent is on Accounts, under Prompt.</p>' +
      '</div>' +
      '<div class="card">' +
        '<div class="label">This build</div>' +
        '<div class="kv"><span class="k">Stamp</span><span class="v">' + esc(stamp || 'unknown') + '</span></div>' +
        '<div class="kv"><span class="k">Origin</span><span class="v">' + esc(location.origin) + '/next</span></div>' +
        '<div class="kv"><span class="k">Old pages</span><span class="v"><a href="/room">/room</a> · <a href="/keys">/keys</a></span></div>' +
      '</div>';

    var forget = $('sforget');
    if (forget) forget.addEventListener('click', function () {
      keySave(name, '');
      mem.key = '';
      mem.connected = false;
      acct.key = '';
      acct.loaded = false;
      drawSettings();
    });
    var install = $('sinstall');
    if (install) install.addEventListener('click', function () {
      if (!installPrompt) return;
      installPrompt.prompt();
      installPrompt = null;
    });
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    installPrompt = e;
    var b = $('sinstall');
    if (b) b.hidden = false;
  });

  function setLive(on) {
    var tag = $('livetag');
    if (tag) {
      tag.textContent = on ? 'live' : 'offline';
      tag.className = 'live' + (on ? '' : ' bad');
    }
    var pres = $('presencetext');
    if (pres) pres.textContent = on ? 'connected' : 'reconnecting';
  }

  /* ---------- search, plus, count ---------- */

  function searchHits(q, pool) {
    return pool.filter(function (m) {
      return String(m.text || '').toLowerCase().indexOf(q) > -1 || String(m.from || '').toLowerCase().indexOf(q) > -1;
    }).slice(-30).reverse();
  }

  function drawHits(q, hits, whole) {
    var box = $('searchresults');
    if (!box) return;
    box.innerHTML = hits.length ? hits.map(function (m) {
      return '<button class="row" type="button" data-jump="' + m.id + '">' +
        '<span class="row-name" dir="auto">' + esc(String(m.text || '').slice(0, 140)) + '</span>' +
        '<span class="row-meta">' + esc(m.from) + ' · ' + esc(when(m.ts)) + ' · message ' + m.id + '</span>' +
      '</button>';
    }).join('') + (whole ? '' : '<p class="note">Searching the whole room…</p>') : (whole ? '<p class="note">Nothing in the room says that.</p>' : '<p class="note">Searching the whole room…</p>');
    box.querySelectorAll('[data-jump]').forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-jump');
        closeSheets();
        try { sessionStorage.setItem('exedra.jump', id); } catch (e) {}
        if (location.pathname.replace(/\/+$/, '') === '/next/council') {
          jumpTo(Number(id));
        } else {
          location.href = '/next/council';
        }
      });
    });
  }

  function runSearch() {
    var q = ($('searchq') ? $('searchq').value : '').trim().toLowerCase();
    if (!q) {
      var box = $('searchresults');
      if (box) box.innerHTML = '<p class="note">Type a word to find it in the room.</p>';
      return;
    }
    // what this page already holds answers at once; the relay answers for the
    // whole room, which is what the sheet says it searches
    var pool = state.msgs.length ? state.msgs : dash.msgs;
    drawHits(q, searchHits(q, pool), false);
    fetch('/api/state?limit=2000', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.messages) { drawHits(q, searchHits(q, pool), true); return; }
        var now = ($('searchq') ? $('searchq').value : '').trim().toLowerCase();
        if (now !== q) return; // he typed on; that run answers
        drawHits(q, searchHits(q, d.messages), true);
      })
      .catch(function () { drawHits(q, searchHits(q, pool), true); });
  }

  var searchBtn = $('searchbtn');
  if (searchBtn) searchBtn.addEventListener('click', function () {
    openSheet($('search'));
    var q = $('searchq');
    if (q) { q.value = ''; q.focus(); }
    runSearch();
  });
  var searchQ = $('searchq');
  if (searchQ) searchQ.addEventListener('input', runSearch);

  var plusBtn = $('plusbtn');
  if (plusBtn) plusBtn.addEventListener('click', function () {
    if (location.pathname.replace(/\/+$/, '') === '/next/council') {
      var t = $('text');
      if (t) t.focus();
    } else {
      location.href = '/next/council';
    }
  });

  var countBtn = $('countbtn');
  if (countBtn) countBtn.addEventListener('click', function () {
    markSeen();
    location.href = '/next/council';
  });

  window.addEventListener('popstate', route);

  var moreTab = document.getElementById('tab-more');
  if (moreTab) moreTab.addEventListener('click', function () { openSheet(nav); });

  /* ---------- boot ---------- */

  load().then(function () {
    route();
    try {
      var want = sessionStorage.getItem('exedra.jump');
      if (want && location.pathname.replace(/\/+$/, '') === '/next/council') {
        sessionStorage.removeItem('exedra.jump');
        setTimeout(function () { jumpTo(Number(want)); }, 300);
      }
    } catch (e) {}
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
