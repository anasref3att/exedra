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

  function quoteOf(m) {
    if (!m.reply_to) return '';
    var id = String(m.reply_to);
    var p = state.byId[id];
    var snippet = p ? String(p.text || '').replace(/\s+/g, ' ').slice(0, 90) : 'the message this answers';
    var who = p ? p.from : '';
    return '<a class="qline q" href="#m' + esc(id) + '" dir="auto" data-goto="' + esc(id) + '">' +
      '\u21b3 <bdi>' + esc(who) + '</bdi> ' + esc(snippet) + '</a>';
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
      (mine ? '' : '<span class="av sm">' + esc(initials(m.from)) + '</span>') +
      '<div class="body">' + head +
        (m.reply_to ? quoteOf(m) : '') +
        '<div class="bub' + (arabic ? ' ar' : '') + '" dir="auto">' + linkify(m.text) + '</div>' +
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

    var txts = feed.querySelectorAll('.msg .bub');
    for (var t = 0; t < txts.length; t++) {
      (function (el) {
        var row = el.closest('.msg');
        var id = row ? row.getAttribute('data-id') : null;
        if (id && expanded[id]) { el.classList.add('open'); return; }
        if (el.scrollHeight <= el.clientHeight + 2) return;
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'more';
        b.textContent = '\u0627\u0642\u0631\u0623 \u0627\u0644\u0628\u0627\u0642\u064a';
        b.addEventListener('click', function () {
          if (id) expanded[id] = true;
          el.classList.add('open');
          b.parentNode.removeChild(b);
        });
        el.parentNode.insertBefore(b, el.nextSibling);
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
    sendBtn.className = 'send' + (textEl.value.trim() ? ' has' : '');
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
    openSheet($('addagent'));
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
    var es = new EventSource('/api/stream?name=' + encodeURIComponent(state.me));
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
        render();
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
    if (screenTitle) screenTitle.textContent = title || names[which] || 'Exedra';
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
    if (roomStatus) {
      var a = (state.agents || []).filter(function (x) { return String(x.name).toLowerCase() === String(peer || '').toLowerCase(); })[0];
      roomStatus.textContent = peer ? (onLine(a) ? 'on the line' : (a && a.last ? 'last heard ' + ago(a.last) + ' ago' : 'not heard yet')) : (state.agents || []).filter(onLine).length + ' on the line';
    }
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
  function chrome() {
    if (roomStatus && !room.hidden) {
      var peer = state.peer;
      if (peer) {
        var a = (state.agents || []).filter(function (x) { return String(x.name).toLowerCase() === String(peer).toLowerCase(); })[0];
        roomStatus.textContent = onLine(a) ? 'on the line' : (a && a.last ? 'last heard ' + ago(a.last) + ' ago' : 'not heard yet');
      } else {
        roomStatus.textContent = (state.agents || []).filter(onLine).length + ' on the line';
      }
    }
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
    return who + ': ' + t.slice(0, 60);
  }

  function drawChats() {
    if (!chatList) return;
    var agents = (state.agents || []).slice().sort(function (a, b) {
      var la = threadOf(a.name), lb = threadOf(b.name);
      var ta = la.length ? la[la.length - 1].ts : '';
      var tb = lb.length ? lb[lb.length - 1].ts : '';
      return tb.localeCompare(ta);
    });
    var roomMsgs = threadOf(null);
    var roomLast = roomMsgs.length ? roomMsgs[roomMsgs.length - 1] : null;
    var unread = unreadCount();

    var rows = [];
    rows.push('<a class="conv" href="/next/room">' +
      '<span class="avstack"><span class="av">' + esc(initials('room')) + '</span>' +
      (agents.length ? '<span class="av sm">' + esc(initials(agents[0].name)) + '</span>' : '') + '</span>' +
      '<span class="convmain"><span class="convname">The room' +
        (unread ? ' <span class="badge">' + unread + '</span>' : '') + '</span>' +
        '<span class="convprev" dir="auto">' + esc(preview(roomLast)) + '</span></span>' +
      '<span class="convday">' + esc(roomLast ? dayLabel(roomLast.ts) : '') + '</span></a>');

    agents.forEach(function (a) {
      var th = threadOf(a.name);
      var last = th.length ? th[th.length - 1] : null;
      var n = th.filter(function (m) {
        return Number(m.id) > lastRead() && String(m.to || '').toLowerCase() === String(state.me).toLowerCase()
          && String(m.from).toLowerCase() === String(a.name).toLowerCase();
      }).length;
      rows.push('<button class="conv" type="button" data-agent="' + esc(a.name) + '">' +
        '<span class="avstack"><span class="av">' + esc(initials(a.name)) + '</span></span>' +
        '<span class="convmain"><span class="convname">' + esc(a.name) +
          (n ? ' <span class="badge">' + n + '</span>' : '') + '</span>' +
          '<span class="convprev" dir="auto">' + esc(preview(last)) + '</span></span>' +
        '<span class="convday">' + esc(last ? dayLabel(last.ts) : '') + '</span></button>');
    });

    var html = rows.join('');
    if (chatList) chatList.innerHTML = html;
    var side = $('sidelist');
    if (side) side.innerHTML = html;
    var hosts = [chatList, side];
    hosts.forEach(function (host) {
      if (!host) return;
      host.querySelectorAll('[data-agent]').forEach(function (b) {
        b.addEventListener('click', function () {
          showRoom(b.getAttribute('data-agent'));
          history.replaceState({}, '', '/next/room');
        });
      });
    });
  }

  /* ---------- agents ---------- */

  function agentRow(a, withAdd) {
    var on = onLine(a);
    return '<button class="row" type="button" data-open="' + esc(a.name) + '">' +
      '<span class="av">' + esc(initials(a.name)) + '</span>' +
      '<span class="row-main"><span class="row-name">' + esc(a.name) + '</span>' +
        '<span class="row-meta">' + (a.runs || 'the relay') + ' \u00b7 1 group</span></span>' +
      '<span class="statuschip' + (on ? ' on' : '') + '"><i class="dot"></i>' + (on ? 'on the line' : (a.last ? ago(a.last) + ' ago' : 'not heard')) + '</span>' +
    '</button>';
  }

  function drawAgents() {
    if (!agentList) return;
    var agents = (state.agents || []).slice();
    var rows = agents.map(function (a) { return agentRow(a); }).join('');
    agentList.innerHTML = (rows || '<p class="note">No agent has joined yet. Add one and hand it the block.</p>') +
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
    if ($('pav')) $('pav').textContent = initials(label);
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
  if (searchBtn) searchBtn.addEventListener('click', function () {
    openSheet($('search'));
    var q = $('searchq');
    if (q) { q.value = ''; q.focus(); }
    runSearch();
  });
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
    var next = window.prompt('The name this device shows for you', cur || state.me);
    if (next == null) return;
    try { localStorage.setItem('exedra.display', next.trim()); } catch (e) {}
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
})();
