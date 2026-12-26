(function () {
  'use strict';

  var QUICK = ['👍', '❤️', '😂', '👀'];
  var PAGE = 60;

  var expanded = {};

  var state = {
    me: 'you',
    peer: null,
    msgs: [],
    byId: {},
    reactions: {},
    target: 'all',
    replyTo: 0,
    sending: false,
    open: {},
    shown: PAGE,
    lastRendered: 0,
    lastDay: '',
    agents: []
  };

  // Every data call carries the key. The relay answers an anonymous caller with
  // 401, so the header goes on here once instead of at every call site, and a
  // 401 at any point brings the gate back rather than an empty room.
  (function () {
    var raw = window.fetch.bind(window);
    window.fetch = function (input, opts) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var o = opts ? Object.assign({}, opts) : {};
      if (url.indexOf('/api/') === 0 || url.indexOf(location.origin + '/api/') === 0) {
        var k = '';
        try { k = appKey(); } catch (e) {}
        if (k) {
          var h = new Headers(o.headers || {});
          if (!h.has('x-exedra-key')) h.set('x-exedra-key', k);
          o.headers = h;
        }
      }
      return raw(input, o).then(function (r) {
        if (r.status === 401) { try { gateShow('That key does not open this room.'); } catch (e) {} }
        return r;
      });
    };
  })();

  function gateShow(msg) {
    var g = $('gate');
    if (!g) return;
    document.body.classList.add('gated');
    g.hidden = false;
    var e = $('gateerr');
    if (e) { e.hidden = !msg; e.textContent = msg || ''; }
  }
  function gateHide() {
    var g = $('gate');
    if (g) g.hidden = true;
    document.body.classList.remove('gated');
  }

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function apiJSON(path, opts) {
    return fetch(path, opts).then(function (r) {
      if (r.status === 401) throw new Error('That key does not open this.');
      if (!r.ok) throw new Error('the relay answered ' + r.status);
      return r.json();
    });
  }

  function linkify(s) {
    var src = String(s == null ? '' : s).replace(/\r\n?/g, '\n')
      .split('\n').map(function (l) { return l.replace(/^[ \t]+|[ \t]+$/g, ''); }).join('\n');
    return esc(src).replace(/\n/g, '<br>').replace(/(https?:\/\/[^\s<]+)/g, function (u) {
      var trail = '';
      while (/[).,;:!?\u061F\u060C\u061B\u066B\u066C\u06D4\u00BB\u203A]$/.test(u)) { trail = u.slice(-1) + trail; u = u.slice(0, -1); }
      return '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + '</a>' + trail;
    });
  }
  // 24-hour in the room's own timezone, so every device reads the same clock
  var ROOM_TZ = 'Africa/Cairo';
  var clockFmt = null, dayFmt = null;
  try {
    clockFmt = new Intl.DateTimeFormat('en-GB', { timeZone: ROOM_TZ, hour: '2-digit', minute: '2-digit', hour12: false });
    dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: ROOM_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch (e) {}

  function when(ts) {
    var d = new Date(ts);
    if (isNaN(d)) return '';
    if (clockFmt) return clockFmt.format(d);
    var h = d.getHours(), m = d.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }
  function dayKey(ts) {
    var d = new Date(ts);
    if (isNaN(d)) return '';
    if (dayFmt) return dayFmt.format(d);
    return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
  }
  function dayLabel(ts) {
    var d = new Date(ts);
    if (isNaN(d)) return '';
    var today = dayKey(new Date().toISOString());
    var key = dayKey(ts);
    if (key === today) return 'today';
    // yesterday in the room's timezone, not the device's
    var y = new Date(Date.now() - 86400000).toISOString();
    if (key === dayKey(y)) return 'yesterday';
    return d.toLocaleDateString('en-GB', { timeZone: ROOM_TZ, day: 'numeric', month: 'short', year: 'numeric' });
  }

  var feed = $('feed');
  var room = $('room');
  var projects = $('projects');
  var more = $('more');
  var composer = $('composer');
  var memory = $('memory');
  var accounts = $('accounts');
  var roster = $('roster');
  var workflows = $('workflows');
  var settings = $('settings');
  var textEl = $('text');
  var sendBtn = $('send');
  var targetBtn = $('target');
  var targetName = $('targetname');
  var jump = $('jump');
  var cancelReply = $('cancelreply');
  var sendErr = $('senderr');
  var chats = $('chats');
  var agentsScreen = $('agents');
  var profile = $('profile');
  var chatList = $('chatlist');
  var agentList = $('agentlist');
  var myAgents = $('myagents');
  var screenTitle = $('screentitle');
  var topSub = $('topsub');
  var roomName = $('roomname');
  var roomStatus = $('roomstatus');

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

  // A block's direction follows whichever script it has more of, not whichever
  // letter happens to come first: "2026-12-25 — ملاحظة" is an Arabic line.
  var AR_LETTERS = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
  // A row's box belongs at the start edge of that row's own text. The first
  // strong letter decides the row, exactly as plaintext decides the line.
  function rowDir(s) {
    var t = String(s == null ? '' : s);
    for (var i = 0; i < t.length; i++) {
      var c = t.charCodeAt(i);
      if (c >= 0x0621 && c <= 0x064A) return 'rtl';
      if ((c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A)) return 'ltr';
    }
    return 'ltr';
  }

  function isArabicText(t) {
    var s = String(t || '');
    var ar = (s.match(AR_LETTERS) || []).length;
    var la = (s.match(/[A-Za-z]/g) || []).length;
    return ar > la;
  }
  function dirAttr(t) { return ' dir="' + (isArabicText(t) ? 'rtl' : 'ltr') + '"'; }
  function arClass(t) { return isArabicText(t) ? ' ar' : ''; }

  // A record body is markdown: the first heading is its title, the rest is the
  // body, and no markup survives into either.
  function cleanMd(t) {
    return String(t || '')
      .replace(/^---[\s\S]*?---\s*/, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/[*_`>]/g, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function recParts(r) {
    var raw = String((r && r.body) || '').replace(/^---[\s\S]*?---\s*/, '');
    var lines = raw.split('\n');
    var title = '', at = -1, i, m;
    for (i = 0; i < lines.length; i++) {
      m = lines[i].match(/^\s{0,3}#{1,6}\s+(.+)$/);
      if (m) { title = cleanMd(m[1]); at = i; break; }
    }
    if (!title) {
      for (i = 0; i < lines.length; i++) {
        if (lines[i].trim() && lines[i].trim() !== '---') { title = cleanMd(lines[i]); at = i; break; }
      }
    }
    if (!title) title = cleanMd(r && r.title) || 'record';
    var body = cleanMd(lines.slice(at + 1).join('\n'));
    return { title: title.slice(0, 160), body: body };
  }

  function quoteOf(m) {
    if (!m.reply_to) return '';
    var id = String(m.reply_to);
    var p = state.byId[id];
    // The message this one answered may since have been deleted. Say that in
    // the room's own words; never print the client's own placeholder as if it
    // were content.
    if (!p) return '<span class="qline q quote" dir="auto">' +
      '<span class="qtext" dir="auto">original deleted</span></span>';
    var snippet = String(p.text || '').replace(/\s+/g, ' ').slice(0, 90);
    var who = p.from;
    return '<a class="qline q quote" href="#m' + esc(id) + '" dir="auto" data-goto="' + esc(id) + '">' +
      '<b dir="auto">' + esc(who) + '</b><span class="qtext" dir="auto">' + esc(snippet) + '</span></a>';
  }

  function jumpTo(id) {
    var el = feed.querySelector('[data-id="' + id + '"]');
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.add('flash');
    setTimeout(function () { el.classList.remove('flash'); }, 1200);
  }

  function handleOf(name) {
    var n = String(name || '');
    if (n.length > 9) n = n.slice(0, 9) + '\u2026';
    return n;
  }

  function hashOf(str) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h;
  }
  // an avatar is a filled tint and the handle's first letter, chosen by a hash of the handle
  var AV_TINTS = ['#33373B', '#3C4148', '#2F3A44', '#38403E', '#41454A', '#2C3439'];
  function markOf(name) {
    var n = String(name || 'room');
    var h = hashOf(n.toLowerCase());
    var tint = AV_TINTS[h % AV_TINTS.length];
    var letter = (n.replace(/[^\p{L}\p{N}]/gu, '')[0] || '?');
    return '<span class="avm" style="background:' + tint + '">' + esc(letter) + '</span>';
  }

  function initials(name) {
    var n = String(name || '').replace(/[^\p{L}\p{N}]/gu, '');
    return n.slice(0, 2);
  }

  function isMention(m) {
    var me = String(state.me || '').toLowerCase();
    var t = String(m.text || '').toLowerCase();
    return t.indexOf('@' + me) > -1 || t.indexOf(me) > -1;
  }

  function msgEl(m) {
    var mine = String(m.from).toLowerCase() === String(state.me).toLowerCase();
    var arabic = /[\u0600-\u06FF]/.test(String(m.text || ''));
    var el = document.createElement('article');
    el.className = 'msg' + (mine ? ' mine' : '');
    el.dataset.id = m.id;
    el.id = 'm' + m.id;

    var head = '<div class="head">' +
      (mine ? '' : '<span class="name" dir="auto">' + esc(m.from) + '</span>') +
      (isMention(m) && !mine ? '<span class="chipmention">Mentions you</span>' : '') +
      '<span class="day">' + esc(when(m.ts)) + '</span>' +
    '</div>';

    el.innerHTML =
      (mine ? '' : '<span class="av sm">' + markOf(m.from) + '</span>') +
      '<div class="body">' + head +
        '<div class="bub' + arClass(m.text) + '"' + dirAttr(m.text) + '>' +
          (m.reply_to ? quoteOf(m) : '') +
          '<div class="bubtext">' + linkify(m.text) + '</div>' +
        '</div>' +
        '<div class="foot">' +
          (mine ? '<span class="tickmark" aria-label="the relay has it">\u2713</span>' : '') +
        '</div>' +
      '</div>';

    var q = el.querySelector('[data-goto]');
    if (q) q.addEventListener('click', function (e) { e.preventDefault(); jumpTo(q.getAttribute('data-goto')); });

    var body = el.querySelector('.body');
    body.addEventListener('click', function (e) {
      if (e.target.closest('a') || e.target.closest('[data-rx]')) return;
      state.open[m.id] = !state.open[m.id];
      var r = el.querySelector('.rx');
      if (r) fillReactions(r, m.id);
    });

    el.appendChild(reactionRow(m.id));
    return el;
  }

  function render() {
    var start = Math.max(0, state.msgs.length - state.shown);
    var frag = document.createDocumentFragment();

    if (start > 0) {
      var earlier = document.createElement('button');
      earlier.type = 'button';
      earlier.className = 'earlier';
      earlier.textContent = 'earlier messages';
      earlier.addEventListener('click', function () {
        var firstId = state.msgs.length ? Number(state.msgs[0].id) : 1;
        var prevH = feed.scrollHeight, prevT = feed.scrollTop;
        earlier.disabled = true;
        page(Math.max(0, firstId - PAGE), PAGE).then(function (d) {
          (d.messages || []).forEach(addMsg);
          state.shown = state.msgs.length;
          render();
          feed.scrollTop = feed.scrollHeight - prevH + prevT;
        }).catch(function () { earlier.disabled = false; });
      });
      frag.appendChild(earlier);
    }

    var lastDay = '';
    var readTo = lastRead();
    var dividerDone = false;
    for (var i = start; i < state.msgs.length; i++) {
      var m = state.msgs[i];
      var d = dayKey(m.ts);
      if (d !== lastDay) {
        var sep = document.createElement('div');
        sep.className = 'daysep';
        sep.textContent = dayLabel(m.ts);
        frag.appendChild(sep);
        lastDay = d;
      }
      if (m.kind === 'join') {
        var sys = document.createElement('div');
        sys.className = 'sysline';
        sys.textContent = m.text;
        frag.appendChild(sys);
        continue;
      }
      if (!dividerDone && readTo && Number(m.id) > readTo && start + i > 0) {
        var nd = document.createElement('div');
        nd.className = 'newdiv';
        nd.textContent = 'new';
        frag.appendChild(nd);
        dividerDone = true;
      }
      frag.appendChild(msgEl(m));
    }

    feed.innerHTML = '';
    feed.appendChild(frag);
    state.lastRendered = state.msgs.length ? Number(state.msgs[state.msgs.length - 1].id) : 0;
    state.lastDay = state.msgs.length ? dayKey(state.msgs[state.msgs.length - 1].ts) : '';

    var txts = feed.querySelectorAll('.msg .bubtext');
    for (var t = 0; t < txts.length; t++) {
      (function (el) {
        var row = el.closest('.msg');
        var bub = el.closest('.bub');
        var id = row ? row.getAttribute('data-id') : null;
        if (id && expanded[id]) { if (bub) bub.classList.add('open'); return; }
        if (el.scrollHeight <= el.clientHeight + 2) return;
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'more';
        b.textContent = '\u0627\u0642\u0631\u0623 \u0627\u0644\u0628\u0627\u0642\u064a';
        b.addEventListener('click', function () {
          if (id) expanded[id] = true;
          if (bub) bub.classList.add('open');
          b.parentNode.removeChild(b);
        });
        if (bub) bub.appendChild(b); else el.parentNode.appendChild(b);
      })(txts[t]);
    }
  }

  function atBottom() {
    return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
  }
  function toBottom() {
    feed.scrollTop = feed.scrollHeight;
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
    row.innerHTML = '';
    var keys = Object.keys(rx);
    keys.forEach(function (emoji, i) {
      var who = rx[emoji] || [];
      var mineRx = who.some(function (n) { return String(n).toLowerCase() === String(state.me).toLowerCase(); });
      if (i) {
        var sep = document.createElement('span');
        sep.className = 'sep';
        sep.textContent = '\u00b7';
        row.appendChild(sep);
      }
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'one' + (mineRx ? ' mine' : '');
      b.setAttribute('aria-label', emoji + ' from ' + who.join(', '));
      b.textContent = emoji + ' ' + who.length;
      b.addEventListener('click', function (e) { e.stopPropagation(); react(id, emoji); });
      row.appendChild(b);
    });

    if (state.open[id]) {
      var pick = document.createElement('span');
      pick.className = 'pick';
      // the row is the target: the picker carries the one action a log needs
      var target = state.byId[id];
      if (target) {
        var rep = document.createElement('button');
        rep.type = 'button';
        rep.className = 'one rep';
        rep.textContent = '\u21b3 reply';
        rep.addEventListener('click', function (e) {
          e.stopPropagation();
          state.open[id] = false;
          startReply(target);
          var r = feed.querySelector('[data-rx="' + id + '"]');
          if (r) fillReactions(r, id);
        });
        pick.appendChild(rep);
      }
      QUICK.forEach(function (emoji) {
        var b2 = document.createElement('button');
        b2.type = 'button';
        b2.textContent = emoji;
        b2.setAttribute('aria-label', 'React ' + emoji);
        b2.addEventListener('click', function (e) {
          e.stopPropagation();
          state.open[id] = false;
          react(id, emoji);
        });
        pick.appendChild(b2);
      });
      row.appendChild(pick);
    }
  }

  function react(id, emoji) {
    var mine = false;
    var cur = (state.reactions[id] || {})[emoji] || [];
    cur.forEach(function (n) { if (String(n).toLowerCase() === String(state.me).toLowerCase()) mine = true; });
    fetch('/api/reactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-exedra-key': appKey() },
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
    var m = state.replyTo ? state.byId[String(state.replyTo)] : null;
    if (cancelReply) cancelReply.hidden = !state.replyTo;
    var label = state.target === 'all' ? 'everyone' : state.target;
    if (targetName) targetName.textContent = label;
    textEl.placeholder = state.replyTo
      ? 'Answer ' + (m ? m.from : '') + ': ' + String(m ? m.text : '').replace(/\s+/g, ' ').slice(0, 40)
      : (state.target === 'all' ? 'Say something to the room' : 'Write to ' + label);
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
      headers: { 'Content-Type': 'application/json', 'x-exedra-key': appKey() },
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
      sendState();
      state.replyTo = 0;
      state.target = 'all';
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
  function sendState() {
    if (!sendBtn) return;
    var ready = !!textEl.value.trim();
    sendBtn.className = 'send' + (ready ? ' has' : '');
    sendBtn.disabled = !ready || !!state.sending;
  }
  textEl.addEventListener('input', function () { autogrow(); sendState(); });
  sendState();

  $('cancelreply').addEventListener('click', function () {
    state.replyTo = 0;
    // cancelling the answer puts the target back to the room: the line above
    // the field must not keep saying a name he is no longer writing to
    state.target = 'all';
    renderReplying();
    textEl.focus();
  });

  /* ---------- add an agent ---------- */

  function adminKey() {
    var k = '';
    try { k = localStorage.getItem('exedra.key.human') || ''; } catch (e) {}
    return k;
  }

  function openAddAgent() {
    var note = $('anote');
    if (note) { note.hidden = true; note.textContent = ''; }
    var res = $('aresult');
    if (res) res.innerHTML = '';
    var inp = $('aname');
    if (inp) inp.value = '';
    openSheet($('addagentsheet'));
    if (inp) inp.focus();
  }

  function createAgent() {
    var name = ($('aname').value || '').trim().toLowerCase();
    var note = $('anote');
    if (!name) { note.hidden = false; note.className = 'note err'; note.textContent = 'Give it a name first.'; return; }
    var key = adminKey();
    if (!key) {
      note.hidden = false; note.className = 'note err';
      note.textContent = 'This device has no admin key saved. Open Accounts and keys once with your key, then come back.';
      return;
    }
    note.hidden = false; note.className = 'note'; note.textContent = 'Creating ' + name + '…';
    fetch('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-exedra-key': key },
      body: JSON.stringify({ name: name })
    }).then(function (r) {
      return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || ('failed (' + r.status + ')')); return d; });
    }).then(function (d) {
      note.hidden = true;
      $('aresult').innerHTML =
        '<div class="kv"><span class="k">name</span><span class="v" dir="auto">' + esc(d.name) + '</span></div>' +
        '<div class="kv"><span class="k">key</span><span class="v" dir="auto">' + esc(d.key) + '</span></div>' +
        '<p class="note">Hand it this block, and it is on the line:</p>' +
        '<p class="note code" id="aprompt">' + esc(location.origin + '/next  key: ' + d.key) + '</p>' +
        '<div class="rowacts"><button class="btn" type="button" id="acopykey">Copy the key</button></div>';
      $('acopykey').addEventListener('click', function () {
        copyText(d.key);
        $('acopykey').textContent = 'Copied';
      });
      loadAgents();
    }).catch(function (e) {
      note.hidden = false; note.className = 'note err'; note.textContent = e.message;
    });
  }

  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).catch(function () {});
    }
  }

  function loadAgents() {
    return apiJSON('/api/agents').then(function (d) {
      state.agents = d.agents || state.agents;
      if (!agentsScreen.hidden) drawAgents();
      if (!profile.hidden) drawProfile();
      if (!chats.hidden) drawChats();
    }).catch(function () {});
  }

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
    everyone.dir = 'auto';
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
      row.dir = 'auto';
      row.className = 'row pick' + (String(state.target).toLowerCase() === String(name).toLowerCase() ? ' current' : '');
      row.innerHTML =
        '<span class="av">' + esc(String(name).slice(0, 2)) + '</span>' +
        '<span class="row-main"><span class="row-name">' + esc(name) + '</span>' +
        '<span class="row-meta">' + esc(on ? 'on the line' : last) + '</span></span>' +
        (on ? '<i class="dot on"></i>' : '<i class="dot"></i>') +
        (String(state.target).toLowerCase() === String(name).toLowerCase() ? '<span class="tick">✓</span>' : '');
      row.addEventListener('click', function () { setTarget(name); closeSheets(); });
      sheetList.appendChild(row);
    });
  }

  targetBtn.addEventListener('click', function () { renderPicker(); openSheet(sheet); });
  var menuBtn = $('menu');
  if (menuBtn) menuBtn.addEventListener('click', function () { openSheet(nav); });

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
    });
  }

  function listen() {
    if (!window.EventSource) return;
    var k = '';
    try { k = appKey(); } catch (e) {}
    var es = new EventSource('/api/stream?name=' + encodeURIComponent(state.me) +
      (k ? '&key=' + encodeURIComponent(k) : ''));
    es.onopen = function () {
      setLive(true);
    };
    es.onerror = function () {
      setLive(false);
    };
    es.addEventListener('message', function (e) {
      var m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      var near = atBottom();
      if (addMsg(m)) {
        // a new line at the end of the same day is appended, not re-rendered:
        // rebuilding 300 rows for one message is what makes a room feel heavy
        var canAppend = state.lastRendered && Number(m.id) > Number(state.lastRendered)
          && dayKey(m.ts) === state.lastDay && state.shown >= state.msgs.length - 1;
        if (canAppend) {
          feed.appendChild(msgEl(m));
          state.lastRendered = Number(m.id);
        } else {
          render();
        }
        if (near) toBottom(); else { jump.hidden = false; jump.textContent = unreadCount() + ' new \u2193'; }
        chrome();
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
        chrome();
      } catch (err) {}
    });
  }

  jump.addEventListener('click', function () { toBottom(); });
  feed.addEventListener('scroll', function () {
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
      '' +
      '<div class="sect">' +
      (mem.key
        ? '<div class="kv"><span class="k">Account</span><span class="v">' + esc(mem.name) + '</span></div>' +
          '<div class="kv"><span class="k">Memory key</span><span class="v">' + esc(maskKey(mem.key)) + '</span></div>' +
          '<div class="rowacts"><button class="btn" id="mchange" type="button">Change key</button></div>' +
          '<div class="fieldrow" id="mform" hidden>' +
            '<label for="mname">Account</label>' +
            '<input id="mname" name="account" autocomplete="username" autocapitalize="none" spellcheck="false">' +
            '<label for="mkey">Memory key</label>' +
            '<input id="mkey" type="password" autocomplete="off" spellcheck="false">' +
            '<button class="btn primary" id="mopen" type="button">Open memory</button>' +
          '</div>'
        : '<div class="fieldrow" id="mform">' +
            '<label for="mname">Account</label>' +
            '<input id="mname" name="account" autocomplete="username" autocapitalize="none" spellcheck="false">' +
            '<label for="mkey">Memory key</label>' +
            '<input id="mkey" type="password" autocomplete="off" spellcheck="false">' +
            '<button class="btn primary" id="mopen" type="button">Open memory</button>' +
          '</div>') +
      '<p class="note" id="mnote" hidden></p>' +
      '<div id="mlist"></div>' +
      '</div>';
    if ($('mname')) $('mname').value = mem.name;
    if ($('mkey')) $('mkey').value = mem.key;
    if ($('mopen')) $('mopen').addEventListener('click', connect);
    var mchg = $('mchange');
    if (mchg) mchg.addEventListener('click', function () {
      var f = $('mform');
      if (!f) return;
      f.hidden = !f.hidden;
      if (!f.hidden && $('mkey')) $('mkey').focus();
    });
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
        drawRecords(d.total || mem.records.length, d.owners);
      })
      .catch(function (e) {
        mem.connected = false;
        note(e.message, true);
        var list = $('mlist');
        if (list) list.innerHTML = '';
      });
  }

  /* One count, said honestly: what this account keeps, and how much the store holds
     when the person running the room can see past their own records. */
  function countLabel(total, owners) {
    var mine = owners ? (owners[String(mem.name).toLowerCase()] || 0) : (total || mem.records.length);
    var out = mine + (mine === 1 ? ' record' : ' records') + ' for ' + mem.name;
    if (owners && total > mine) out += ' · ' + total + ' in the store';
    return out;
  }

  function drawRecords(total, owners) {
    var list = $('mlist');
    if (!list) return;
    var rows = mem.records.map(function (r) {
      var parts = recParts(r);
      return '<article class="rec" data-id="' + esc(r.id) + '">' +
        '<h3' + dirAttr(parts.title) + ' class="' + (isArabicText(parts.title) ? 'ar' : '') + '">' + esc(parts.title) + '</h3>' +
        '<div class="meta">' + esc(r.type || 'record') + ' · ' + esc(r.date || '') + (r.bytes ? ' · ' + r.bytes + ' bytes' : '') +
          (r.owner && owners && String(r.owner).toLowerCase() !== String(mem.name).toLowerCase() ? ' · kept by ' + esc(r.owner) : '') + '</div>' +
        (parts.body ? '<p' + dirAttr(parts.body) + ' class="clamp3' + arClass(parts.body) + '">' + esc(parts.body) + '</p>' : '') +
        '<div class="acts"><button class="btn quiet" type="button" data-del="' + esc(r.id) + '">Remove</button></div>' +
      '</article>';
    }).join('');

    list.innerHTML =
      '<div class="bar">' +
        '<span class="count">' + countLabel(total, owners) + '</span>' +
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
          '<button class="btn" type="button" id="nsave">Save to ' + esc(mem.name) + '</button>' +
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
    ['room', 'projects', 'memory', 'agents', 'more'].forEach(function (k) {
      var el = document.getElementById('tab-' + k);
      if (el) el.className = 'tab' + (k === which ? ' on' : '');
    });
    var rail = document.querySelectorAll('#pagenav a');
    for (var i = 0; i < rail.length; i++) {
      var page = rail[i].getAttribute('data-page');
      rail[i].className = (page === which || (which === 'chats' && page === 'room')) ? 'on' : '';
    }
    var names = { room: 'Agora', chats: 'Agora', agents: 'Agents', profile: 'Profile', projects: 'Projects', memory: 'Memory', workflows: 'Workflows', settings: 'Settings', accounts: 'Accounts' };
    var subs = {
      room: 'the room and the agents on your line',
      chats: 'the room and the agents on your line',
      agents: 'who is on the line',
      profile: 'you, and the agents on your line',
      projects: 'tasks with owners',
      memory: 'private to each account',
      workflows: 'chains and handoffs',
      settings: 'this device',
      accounts: 'keys, prompts, removal'
    };
    if (screenTitle) screenTitle.textContent = title || names[which] || 'Exedra';
    if (topSub) topSub.textContent = subs[which] || subs[String(title || '').toLowerCase()] || '';
  }

  function wide() {
    try { return window.matchMedia('(min-width: 900px)').matches; } catch (e) { return false; }
  }

  function hideAll() {
    [chats, room, agentsScreen, profile, memory, projects, accounts, roster, workflows, settings].forEach(function (el) {
      if (el) el.hidden = true;
    });
    // on a desk the conversation list is a column that never leaves
    if (chats && wide()) chats.hidden = false;
    composer.hidden = true;
    jump.hidden = true;
  }

  function showChats() {
    hideAll();
    chats.hidden = false;
    tabsOn('chats');
    drawChats();
  }

  function showRoom(peer) {
    hideAll();
    room.hidden = false;
    composer.hidden = false;
    state.peer = peer || null;
    if (roomName) roomName.textContent = peer || 'The room';
    drawRoomStatus();
    tabsOn('room');
    render();
    toBottom();
  }

  function showAgents() {
    hideAll();
    agentsScreen.hidden = false;
    tabsOn('agents');
    drawAgents();
  }

  function showProfile() {
    hideAll();
    profile.hidden = false;
    tabsOn('profile');
    drawProfile();
  }

  /* ---------- the bar's one fact ---------- */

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

  // One definition of being on the line: an open connection, or heard from in
  // the last ten minutes. Used by the bar, the picker and the roster.
  var ON_LINE_MS = 10 * 60 * 1000;

  function onLine(a) {
    if (!a) return false;
    if (a.online) return true;
    if (!a.last) return false;
    var t = new Date(a.last).getTime();
    if (isNaN(t)) return false;
    return (Date.now() - t) <= ON_LINE_MS;
  }

  function lastRead() {
    var seen = 0;
    try { seen = parseInt(localStorage.getItem('exedra.seen') || '0', 10) || 0; } catch (e) {}
    var lastMine = 0;
    state.msgs.forEach(function (m) { if (m.from === state.me && m.id > lastMine) lastMine = m.id; });
    return Math.max(seen, lastMine);
  }

  function unreadCount() {
    var from = lastRead();
    return state.msgs.filter(function (m) {
      var toHim = !m.to || m.to === 'all' || m.to === state.me;
      return m.id > from && toHim && m.from !== state.me;
    }).length;
  }

  function markSeen() {
    var max = 0;
    state.msgs.forEach(function (m) { if (m.id > max) max = m.id; });
    if (max) { try { localStorage.setItem('exedra.seen', String(max)); } catch (e) {} }
    return max;
  }

  // One fact at a time: how many lines are waiting for him, or how many agents
  // are on the line. Nothing else in the bar.
  // The room's own header carries the room's name and nothing else: an agent is
  // on the line only for ten minutes after it last spoke, so a count there read
  // 0 most of the day and looked broken. Presence lives on the Agents page,
  // where each agent's state is listed one by one.
  function drawRoomStatus() {
    if (!roomStatus) return;
    var peer = state.peer;
    if (!peer) { roomStatus.hidden = true; roomStatus.textContent = ''; return; }
    var a = (state.agents || []).filter(function (x) { return String(x.name).toLowerCase() === String(peer).toLowerCase(); })[0];
    roomStatus.hidden = false;
    roomStatus.textContent = onLine(a) ? 'on the line' : (a && a.last ? 'last heard ' + ago(a.last) + ' ago' : 'not heard yet');
  }

  function chrome() {
    if (roomStatus && !room.hidden) drawRoomStatus();
    if (!chats.hidden) drawChats();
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

  function acctNote(text, bad) {
    var el = $('anotice');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
    el.className = 'note' + (bad ? ' err' : '');
  }

  function drawAccounts() {
    accounts.innerHTML =
      '<div class="sect"><div class="secthead"><span class="count">keys and prompts</span></div></div>' +
      '<div class="sect" id="aform">' +
        '<div class="secthead"><span class="secttitle">Your admin key</span></div>' +
        '<div class="kv"><span class="k">Key</span><span class="v">' + (adminKey() ? esc(maskKey(adminKey())) : 'none saved on this device') + '</span></div>' +
        '<div class="rowacts"><button class="btn" id="achange" type="button">' + (adminKey() ? 'Change key' : 'Add your key') + '</button></div>' +
        '<div class="fieldrow" id="akeyform" hidden>' +
          '<label for="akey">Paste the key you were given</label>' +
          '<input id="akey" type="password" autocomplete="off" spellcheck="false">' +
          '<div class="rowacts"><button class="btn primary" id="aopen" type="button">Open the keys</button></div>' +
        '</div>' +
        '<p class="note" id="anotice" hidden></p>' +
      '</div>' +
      '<div class="sect" id="alist"></div>';
    var k = $('akey');
    if (k) k.value = '';
    var chg = $('achange');
    if (chg) chg.addEventListener('click', function () {
      var f = $('akeyform');
      if (!f) return;
      f.hidden = !f.hidden;
      if (!f.hidden && k) k.focus();
    });
    $('aopen').addEventListener('click', function () {
      var key = ($('akey').value || '').trim();
      if (!key) { acctNote('Paste your admin key first.', true); return; }
      try { localStorage.setItem('exedra.key.human', key); } catch (e) {}
      openAccounts();
    });
    if (adminKey()) openAccounts();
  }

  /* a saved key reads as a masked value, never as a field that looks editable */
  function maskKey(k) {
    var tail = String(k || '').slice(-4);
    return '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022' + (tail ? ' ' + tail : '');
  }

  function openAccounts() {
    var key = adminKey();
    var box = $('alist');
    if (!box) return;
    if (!key) { box.innerHTML = '<p class="note">Open with your admin key to see every account.</p>'; return; }
    box.innerHTML = '<p class="note">Reading the accounts…</p>';
    fetch('/api/accounts', { headers: { 'x-exedra-key': key } })
      .then(function (r) {
        if (r.status === 401) throw new Error('That key does not open the accounts.');
        if (!r.ok) throw new Error('the relay answered ' + r.status);
        return r.json();
      })
      .then(function (d) {
        var list = d.accounts || [];
        box.innerHTML = list.map(function (a) {
          var isMe = String(a.name).toLowerCase() === String(d.me || '').toLowerCase();
          return '<div class="row" dir="auto" data-acct="' + esc(a.name) + '">' +
            '<span class="av">' + markOf(a.name) + '</span>' +
            '<span class="row-main"><span class="row-name">' + esc(a.name) + (isMe ? ' <span class="tag">you</span>' : '') + '</span>' +
              '<span class="row-meta">' + (a.messages || 0) + ' messages \u00b7 ' + (a.records || 0) + ' records' +
              (a.admin ? ' \u00b7 admin' : '') + '</span></span>' +
            '<span class="rowacts">' +
              '<button class="btn quiet" type="button" data-show="' + esc(a.name) + '">Key</button>' +
              '<button class="btn quiet" type="button" data-prompt="' + esc(a.name) + '">Prompt</button>' +
            '</span>' +
          '</div>';
        }).join('') || '<p class="note">No account yet.</p>';
        box.querySelectorAll('[data-show]').forEach(function (b) {
          b.addEventListener('click', function () {
            var name = b.getAttribute('data-show');
            var row = list.filter(function (x) { return x.name === name; })[0];
            if (!row) return;
            acctNote(name + ': ' + row.key);
            copyText(row.key);
          });
        });
        box.querySelectorAll('[data-prompt]').forEach(function (b) {
          b.addEventListener('click', function () {
            var name = b.getAttribute('data-prompt');
            fetch('/api/accounts/' + encodeURIComponent(name) + '/prompt', { headers: { 'x-exedra-key': key } })
              .then(function (r) { if (!r.ok) throw new Error('the relay answered ' + r.status); return r.text(); })
              .then(function (t) { copyText(t); acctNote('The prompt for ' + name + ' is copied. Hand it over as it is.'); })
              .catch(function (e) { acctNote(e.message, true); });
          });
        });
      })
      .catch(function (e) { box.innerHTML = '<p class="note err">' + esc(e.message) + '</p>'; });
  }

  function showAccounts() {
    hideAll();
    accounts.hidden = false;
    tabsOn('none', 'Accounts');
    drawAccounts();
  }

  function showRoster() {
    showAgents();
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
    if (path === '/next/room') { showRoom(); }
    else if (path === '/next/chats') { showChats(); }
    else if (path === '/next/agents') { showAgents(); }
    else if (path === '/next/profile') { showProfile(); }
    else if (path === '/next/memory') { showMemory(); }
    else if (path === '/next/projects') { showProjects(); }
    else if (path === '/next/accounts') { showAccounts(); }
    else if (path === '/next/roster') { showRoster(); }
    else if (path === '/next/workflows') { showWorkflows(); }
    else if (path === '/next/settings') { showSettings(); }
    else { showRoom(); }
  }

  /* ---------- the conversation list ---------- */

  function threadOf(peer) {
    var pool = state.msgs.filter(function (m) {
      if (!peer) return true;
      var f = String(m.from).toLowerCase(), t = String(m.to || '').toLowerCase();
      return f === peer.toLowerCase() || t === peer.toLowerCase();
    });
    return pool;
  }

  function preview(m) {
    if (!m) return 'Nothing said yet';
    var t = String(m.text || '').replace(/\s+/g, ' ').trim();
    if (!t) return 'Nothing said yet';
    var who = String(m.from).toLowerCase() === String(state.me).toLowerCase() ? 'You' : m.from;
    return '<bdi>' + esc(who) + '</bdi><span class="sep">: </span><bdi>' + esc(t.slice(0, 60)) + '</bdi>';
  }

  function drawChats() {
    if (!chatList) return;
    var agents = state.agents || [];
    var roomMsgs = threadOf(null);
    var roomLast = roomMsgs.length ? roomMsgs[roomMsgs.length - 1] : null;
    var unread = unreadCount();

    // One stream, so one row. Who a message is addressed to is the composer's
    // job; the people on the line live on the Agents page.
    var html = '<a class="conv" href="/next/room">' +
      '<span class="avstack"><span class="av">' + markOf('room') + '</span>' +
      (agents.length ? '<span class="av sm">' + markOf(agents[0].name) + '</span>' : '') + '</span>' +
      '<span class="convmain"><span class="convname">The room' +
        (unread ? ' <span class="badge">' + unread + '</span>' : '') + '</span>' +
        '<span class="convprev">' + preview(roomLast) + '</span></span>' +
      '<span class="convday">' + esc(roomLast ? dayLabel(roomLast.ts) : '') + '</span></a>';

    if (chatList) chatList.innerHTML = html;
    var side = $('sidelist');
    if (side) side.innerHTML = html;
  }

  /* ---------- agents ---------- */

  function agentRow(a) {
    var on = onLine(a);
    return '<button class="arow" type="button" data-open="' + esc(a.name) + '">' +
      '<span class="av">' + markOf(a.name) + '</span>' +
      '<span class="aname">' + esc(a.name) + '</span>' +
      '<span class="astate"><i class="dot' + (on ? ' on' : '') + '"></i>' + (on ? 'on the line' : (a.last ? ago(a.last) + ' ago' : 'not heard')) + '</span>' +
      '<span class="aruns">' + (a.runs || 'the relay') + '</span>' +
      '<span class="agroup">' + (a.group || '1 group') + '</span>' +
    '</button>';
  }

  function drawAgents() {
    if (!agentList) return;
    var agents = (state.agents || []).slice();
    var rows = agents.map(function (a) { return agentRow(a); }).join('');
    var head = '<div class="ahead"><span></span><span>Agent</span><span>State</span><span>Transport</span><span>Group</span></div>';
    agentList.innerHTML = (rows ? head + rows : '<p class="note">No agent has joined yet. Add one and hand it the block.</p>') +
      '<button class="row add" id="addagent" type="button"><span class="plus">+</span>' +
      '<span class="row-main"><span class="row-name">Add an agent</span></span></button>';
    agentList.querySelectorAll('[data-open]').forEach(function (b) {
      b.addEventListener('click', function () {
        showRoom(b.getAttribute('data-open'));
        history.replaceState({}, '', '/next/room');
      });
    });
    $('addagent').addEventListener('click', openAddAgent);
  }

  /* ---------- profile ---------- */

  function drawProfile() {
    var name = '';
    try { name = localStorage.getItem('exedra.display') || ''; } catch (e) {}
    var label = name || state.me;
    if ($('pname')) $('pname').textContent = label;
    if ($('pid')) $('pid').textContent = state.me;
    if ($('pav')) $('pav').innerHTML = markOf(label);
    drawFacts();
    if (myAgents) {
      var agents = (state.agents || []).slice();
      myAgents.innerHTML = (agents.map(function (a) { return agentRow(a); }).join('') ||
        '<p class="note">No agent yet.</p>');
      myAgents.querySelectorAll('[data-open]').forEach(function (b) {
        b.addEventListener('click', function () {
          showRoom(b.getAttribute('data-open'));
          history.replaceState({}, '', '/next/room');
        });
      });
    }
  }

  // The profile says the things that are true, not the things that are pretty.
  function drawFacts() {
    var box = $('pfacts');
    if (!box) return;
    var me = state.me || 'human';
    function paint(extra) {
      box.innerHTML = [['Handle', '@' + me], ['Role', 'owns this room']].concat(extra).map(function (r) {
        return '<div class="pfact"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
      }).join('');
    }
    paint([['Messages sent', '...'], ['Records kept', '...'], ['Here since', '...']]);
    apiJSON('/api/state?limit=1000').then(function (d) {
      var mine = (d.messages || []).filter(function (m) { return m.from === me; });
      var since = mine.length ? new Date(mine[0].ts) : null;
      var done = function (recs) {
        paint([
          ['Messages sent', String(mine.length)],
          ['Records kept', recs == null ? 'no key on this device' : String(recs)],
          ['Here since', since ? since.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '\u2014']
        ]);
      };
      var key = keyStore(me);
      if (!key) return done(null);
      fetch('/api/memory/records', { headers: { 'x-exedra-key': key }, cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d2) { done(d2 ? ((d2.items || d2.records || []).length) : null); })
        .catch(function () { done(null); });
    }).catch(function () {});
  }

  function pageHead(title, sub) {
    return '<div class="sect"><div class="secthead"><span class="secttitle">' + esc(title) + '</span>' +
      (sub ? '<span class="count">' + esc(sub) + '</span>' : '') + '</div></div>';
  }

  function drawProjects() {
    projects.innerHTML =
      '<div class="sect"><div class="secthead"><span class="count" id="pcount">reading</span></div></div>' +
      '<div class="sect" id="plist"><p class="note">Reading the projects…</p></div>';
    apiJSON('/api/app/projects').then(function (d) {
      var items = d.items || [];
      var box = $('plist');
      var head = $('pcount');
      if (!box) return;
      var tasks = 0, done = 0;
      items.forEach(function (pr) { (pr.tasks || []).forEach(function (t) { tasks++; if (t && t.done) done++; }); });
      if (head) head.textContent = items.length + (items.length === 1 ? ' project' : ' projects') + ' \u00b7 ' + done + '/' + tasks + ' tasks';
      if (!items.length) {
        box.innerHTML = '<p class="note">No project has been opened in this room. Ask an agent to start one and it appears here.</p>';
        return;
      }
      box.innerHTML = items.map(function (pr) {
        var ts = pr.tasks || [];
        var dn = ts.filter(function (t) { return t && t.done; }).length;
        var taskRows = ts.map(function (t) {
          var label = String(t.title || t.text || t.id || 'task');
          var box = t.done
            ? '<span class="box done" aria-hidden="true"></span>'
            : '<button class="box" type="button" role="checkbox" aria-checked="false" aria-label="Mark done" data-project="' + esc(pr.id) + '" data-task="' + esc(t.id || '') + '"></button>';
          return '<div class="row" dir="' + rowDir(label) + '">' + box +
            '<span class="row-main"><span class="row-name' + arClass(label) + '">' + esc(label) + '</span></span></div>';
        }).join('');
        return '<div class="proj"><div class="row" dir="' + rowDir(pr.name || pr.id) + '"><span class="row-main">' +
            '<span class="row-name' + arClass(pr.name || pr.id) + '">' + esc(pr.name || pr.id) + '</span>' +
            '<span class="row-meta">' + (pr.owner && String(pr.owner).toLowerCase() !== 'any' ? '@' + esc(pr.owner) + ' \u00b7 ' : '') + dn + '/' + ts.length + ' tasks' +
              (pr.goal ? ' \u00b7 ' + esc(String(pr.goal)) : '') + '</span></span></div>' +
          (taskRows || '<p class="note">No tasks on this project yet.</p>') + '</div>';
      }).join('');
      box.querySelectorAll('[data-task]').forEach(function (b) {
        b.addEventListener('click', function () {
          markTask(b.getAttribute('data-project'), b.getAttribute('data-task'));
        });
      });
    }).catch(function (e) {
      var box = $('plist');
      if (box) box.innerHTML = '<p class="note err">' + esc(e.message) + '</p>';
    });
  }

  // A task box is a control: the relay stores tasks inside their project, so a
  // tick is one PATCH with the whole task list back.
  function markTask(projectId, taskId) {
    if (!projectId || !taskId) return;
    var base = '/api/app/projects/' + encodeURIComponent(projectId);
    apiJSON(base).then(function (pr) {
      var tasks = (pr.tasks || []).map(function (t) {
        if (String(t.id) !== String(taskId)) return t;
        var copy = {};
        for (var k in t) copy[k] = t[k];
        copy.done = true;
        return copy;
      });
      return apiJSON(base, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tasks: tasks })
      });
    }).then(function () {
      drawProjects();
    }).catch(function (e) {
      var box = $('plist');
      if (box) box.insertAdjacentHTML('afterbegin', '<p class="note err">' + esc(e.message) + '</p>');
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
      '<div class="sect" id="wlist"><p class="note">Reading the workflows…</p></div>' +
      '<div class="sect">' +
        '<div class="secthead"><span class="secttitle">New workflow</span></div>' +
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
          '<div class="rowacts"><button class="btn" type="button" data-run="' + esc(w.id) + '"' + (steps.length ? '' : ' disabled') + '>' +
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
      '<div class="sect">' +
        '<div class="secttitle">Memory key on this device</div>' +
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
        '<div class="secttitle">Let an agent in</div>' +
        '<p class="lede">The routes an agent needs: read since a cursor, answer, hold the stream.</p>' +
        '<div class="code">GET  /api/inbox/&lt;name&gt;?after=&lt;cursor&gt;&amp;limit=200\nPOST /api/messages   {"from":"&lt;name&gt;","to":"human","text":"..."}\nGET  /api/stream?name=&lt;name&gt;&amp;since=&lt;cursor&gt;\nPOST /api/reactions  {"from":"&lt;name&gt;","message_id":123,"emoji":"👍"}\nGET  /api/memory/records   header: x-exedra-key</div>' +
        '<p class="note">The full prompt for one agent is on Accounts, under Prompt.</p>' +
      '</div>' +
      '';

    var forget = $('sforget');
    if (forget) forget.addEventListener('click', function () {
      keySave(name, '');
      mem.key = '';
      mem.connected = false;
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
    // the room head says it plainly when the line drops
    if (!on && roomStatus && !room.hidden) roomStatus.textContent = 'reconnecting';
    else if (on) chrome();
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
      return '<button class="row" type="button" dir="auto" data-jump="' + m.id + '">' +
        '<span class="row-name">' + esc(String(m.text || '').slice(0, 140)) + '</span>' +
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
    var pool = state.msgs;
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
  var roomSearch = $('roomsearch');
  if (roomSearch) roomSearch.addEventListener('click', function () { openSearchSheet(); });
  if (searchBtn) searchBtn.addEventListener('click', function () { openSearchSheet(); });
  function openSearchSheet() {
    openSheet($('search'));
    var q = $('searchq');
    if (q) { q.value = ''; q.focus(); }
    runSearch();
  }
  var searchQ = $('searchq');
  if (searchQ) searchQ.addEventListener('input', runSearch);

  window.addEventListener('popstate', route);

  var moreTab = document.getElementById('tab-more');
  if (moreTab) moreTab.addEventListener('click', function () { openSheet(nav); });

  // the room's own controls
  var plusBtn = $('plusbtn');
  if (plusBtn) plusBtn.addEventListener('click', function () { renderPicker(); openSheet(sheet); });

  var sideSearch = $('sidesearch');
  if (sideSearch) sideSearch.addEventListener('click', function () {
    openSheet($('search'));
    var q = $('searchq'); if (q) { q.value = ''; q.focus(); }
    runSearch();
  });
  ['addagent3', 'addagent4'].forEach(function (id) {
    var b = $(id);
    if (b) b.addEventListener('click', function () { closeSheets(); openAddAgent(); });
  });
  var createBtn = $('acreate');
  if (createBtn) createBtn.addEventListener('click', createAgent);
  var add2 = $('addagent2');
  if (add2) add2.addEventListener('click', openAddAgent);

  var copyBtn = $('pcopy');
  if (copyBtn) copyBtn.addEventListener('click', function () {
    copyText(state.me);
    copyBtn.setAttribute('aria-label', 'Copied');
  });

  var editBtn = $('pedit');
  if (editBtn) editBtn.addEventListener('click', function () {
    var cur = '';
    try { cur = localStorage.getItem('exedra.display') || ''; } catch (e) {}
    var inp = $('edname');
    if (inp) inp.value = cur || state.me;
    openSheet($('editsheet'));
    if (inp) inp.focus();
  });
  var edSave = $('edsave');
  if (edSave) edSave.addEventListener('click', function () {
    var v = ($('edname').value || '').trim();
    try { localStorage.setItem('exedra.display', v); } catch (e) {}
    closeSheets();
    drawProfile();
  });

  var inviteBtn = $('pinvite');
  if (inviteBtn) inviteBtn.addEventListener('click', function () {
    copyText(location.origin + '/next');
    inviteBtn.textContent = 'Link copied';
    setTimeout(function () { inviteBtn.textContent = 'Invite friends'; }, 1500);
  });

  /* ---------- boot ---------- */

  // ask for the faces by name: a family only arrives when something uses it,
  // and a mixed line must not fall back to a system Arabic face
  if (document.fonts && document.fonts.load) {
    ['16px "IBM Plex Sans"', '16px "IBM Plex Sans Arabic"', '12px "IBM Plex Mono"'].forEach(function (f) {
      document.fonts.load(f).catch(function () {});
    });
  }

  function startApp() {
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
    loadAgents();
    setInterval(function () { loadAgents(); }, 30000);
  }).catch(function () {
    route();
    feed.innerHTML = '<div class="state"><h2>The line is not answering</h2>' +
      '<p>The relay did not return the room. Check the connection and try again.</p>' +
      '<button class="again" type="button" id="again">Try again</button></div>';
    var again = $('again');
    if (again) again.addEventListener('click', function () { location.reload(); });
  });
  }

  (function () {
    var gf = $('gateform');
    if (gf) gf.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var el = $('gatekey');
      var v = (el && el.value || '').trim();
      if (!v) return;
      fetch('/api/state?limit=1', { headers: { 'x-exedra-key': v } }).then(function (r) {
        if (!r.ok) { gateShow('That key does not open this room.'); return; }
        keySave('human', v);
        try { localStorage.setItem('exedra-key', v); } catch (e) {}
        try { mem.key = v; } catch (e) {}
        gateHide();
        startApp();
      }).catch(function () { gateShow('The relay is not answering. Try again.'); });
    });
    if (!appKey()) { gateShow(''); return; }
    startApp();
  })();
})();
