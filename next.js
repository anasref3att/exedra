/* Exedra, the new interface. One room, one scrolling surface, the composer
   above the keyboard, and a target you can see before you type. */
(function () {
  'use strict';

  var state = {
    me: 'human',
    agents: [],
    lastId: 0,
    to: 'all',
    replyTo: 0,
    stick: true,
    reactions: {},
    open: {},          // message id -> emoji picker open
    es: null
  };

  var feed = document.getElementById('feed');
  var room = document.getElementById('room');
  var textEl = document.getElementById('text');
  var sendEl = document.getElementById('send');
  var targetEl = document.getElementById('target');
  var targetName = document.getElementById('targetname');
  var targetDot = document.getElementById('targetdot');
  var presenceText = document.getElementById('presencetext');
  var dot = document.getElementById('dot');
  var jump = document.getElementById('jump');
  var sheet = document.getElementById('sheet');
  var sheetList = document.getElementById('sheetlist');
  var nav = document.getElementById('nav');
  var composer = document.getElementById('composer');

  var QUICK = ['👍', '❤️', '😂', '👀'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clock(ts) {
    var d = new Date(ts);
    if (isNaN(d)) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function initials(name) {
    var n = String(name || '?').replace(/[^A-Za-z0-9]/g, '');
    return (n.slice(0, 2) || '?').toLowerCase();
  }
  function agent(name) {
    for (var i = 0; i < state.agents.length; i++) {
      if (state.agents[i].name.toLowerCase() === String(name).toLowerCase()) return state.agents[i];
    }
    return null;
  }

  /* ---------- the room ---------- */

  function renderMessage(m, prepend) {
    if (m.id <= state.lastId && !prepend) return;
    state.lastId = Math.max(state.lastId, m.id);

    if (m.kind === 'join') {
      var sys = document.createElement('div');
      sys.className = 'm sys';
      sys.textContent = m.text;
      feed.appendChild(sys);
      return;
    }

    var mine = String(m.from).toLowerCase() === state.me.toLowerCase();
    var el = document.createElement('article');
    el.className = 'm' + (mine ? ' mine' : '') + (m.kind === 'question' ? ' q' : '');
    el.dataset.id = m.id;

    var toLabel = m.to === 'all' ? 'everyone' : (String(m.to).toLowerCase() === state.me.toLowerCase() ? 'you' : m.to);
    el.innerHTML =
      '<div class="top">' +
        '<span class="who">' + esc(mine ? 'you' : m.from) + '</span>' +
        '<span class="to">to ' + esc(toLabel) + '</span>' +
        '<span class="time">' + clock(m.ts) + '</span>' +
      '</div>' +
      '<div class="text" dir="auto">' + esc(m.text) + '</div>';

    if (m.kind === 'question' && !mine) {
      var rb = document.createElement('button');
      rb.className = 'reply';
      rb.type = 'button';
      rb.textContent = 'Answer ' + m.from;
      rb.addEventListener('click', function () {
        setTarget(m.from);
        state.replyTo = m.id;
        textEl.focus();
      });
      el.appendChild(rb);
    }

    if (m.reactions) state.reactions[m.id] = m.reactions;
    el.appendChild(reactionRow(m.id));
    feed.appendChild(el);
  }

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
    Object.keys(rx).forEach(function (emoji) {
      var who = rx[emoji] || [];
      var mine = who.some(function (n) { return String(n).toLowerCase() === state.me.toLowerCase(); });
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip' + (mine ? ' mine' : '');
      chip.innerHTML = '<span>' + emoji + '</span><span class="n">' + who.length + '</span>';
      chip.title = who.join(', ');
      chip.addEventListener('click', function () { react(id, emoji); });
      row.appendChild(chip);
    });
    if (state.open[id]) {
      var picker = document.createElement('div');
      picker.className = 'picker';
      QUICK.forEach(function (emoji) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = emoji;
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
    fetch('/api/reactions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: state.me, message_id: id, emoji: emoji })
    }).then(function (r) {
      if (!r.ok) throw new Error('relay answered ' + r.status);
      return r.json();
    }).then(function (d) {
      state.reactions[id] = d.reactions || {};
      var row = feed.querySelector('[data-rx="' + id + '"]');
      if (row) fillReactions(row, id);
    }).catch(function (e) { flash(e.message); });
  }

  /* ---------- scrolling: one surface, pinned to the newest ---------- */

  function nearBottom() {
    return room.scrollHeight - room.scrollTop - room.clientHeight < 120;
  }
  function toBottom() {
    room.scrollTop = room.scrollHeight;
    jump.hidden = true;
  }
  room.addEventListener('scroll', function () {
    state.stick = nearBottom();
    if (state.stick) jump.hidden = true;
  });
  jump.addEventListener('click', function () { state.stick = true; toBottom(); });

  /* ---------- the target picker ---------- */

  function setTarget(name) {
    state.to = name || 'all';
    if (state.to === 'all') {
      targetName.textContent = 'everyone';
      targetDot.classList.remove('on');
    } else {
      var a = agent(state.to);
      targetName.textContent = state.to;
      targetDot.classList.toggle('on', !!(a && a.online));
    }
  }

  function renderPicker() {
    sheetList.innerHTML = '';
    var everyone = document.createElement('button');
    everyone.type = 'button';
    everyone.className = 'row pick' + (state.to === 'all' ? ' current' : '');
    everyone.innerHTML =
      '<span class="av">✳</span>' +
      '<span class="row-main"><span class="row-name">everyone</span>' +
      '<span class="row-meta">the whole room, human included</span></span>' +
      (state.to === 'all' ? '<span class="tick">✓</span>' : '');
    everyone.addEventListener('click', function () { setTarget('all'); closeSheets(); });
    sheetList.appendChild(everyone);

    state.agents.forEach(function (a) {
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'row pick' + (state.to === a.name ? ' current' : '');
      var last = a.last ? 'last seen ' + new Date(a.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'not seen yet';
      row.innerHTML =
        '<span class="av">' + esc(initials(a.name)) + '</span>' +
        '<span class="row-main"><span class="row-name">' + esc(a.name) + '</span>' +
        '<span class="row-meta">' + (a.online ? 'on the line' : last) + '</span></span>' +
        '<i class="dot' + (a.online ? ' on' : '') + '"></i>' +
        (state.to === a.name ? '<span class="tick">✓</span>' : '');
      row.addEventListener('click', function () { setTarget(a.name); closeSheets(); });
      sheetList.appendChild(row);
    });
  }

  function openSheet(el) { el.hidden = false; }
  function closeSheets() { sheet.hidden = true; nav.hidden = true; }

  targetEl.addEventListener('click', function () { renderPicker(); openSheet(sheet); });
  document.getElementById('menu').addEventListener('click', function () { openSheet(nav); });
  Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (el) {
    el.addEventListener('click', closeSheets);
  });

  /* ---------- presence ---------- */

  function renderPresence() {
    var online = state.agents.filter(function (a) { return a.online; });
    dot.classList.toggle('on', online.length > 0);
    if (!state.agents.length) { presenceText.textContent = 'no agents yet'; return; }
    if (!online.length) { presenceText.textContent = 'agents away'; return; }
    presenceText.textContent = online.length <= 2
      ? online.map(function (a) { return a.name; }).join(' · ')
      : online.length + ' on the line';
  }

  /* ---------- composer ---------- */

  function autosize() {
    textEl.style.height = 'auto';
    textEl.style.height = Math.min(textEl.scrollHeight, 132) + 'px';
    document.documentElement.style.setProperty('--composer-h', composer.offsetHeight + 'px');
  }
  textEl.addEventListener('input', autosize);
  textEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      composer.requestSubmit();
    }
  });

  composer.addEventListener('submit', function (e) {
    e.preventDefault();
    var text = textEl.value.trim();
    if (!text) return;
    var payload = { from: state.me, to: state.to, text: text };
    if (state.replyTo) { payload.kind = 'answer'; payload.reply_to = state.replyTo; }
    textEl.value = '';
    state.replyTo = 0;
    autosize();
    state.stick = true;
    fetch('/api/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('relay answered ' + r.status)); });
    }).catch(function (err) { flash(err.message); });
  });

  /* ---------- the keyboard ---------- */

  var vv = window.visualViewport;
  function fit() {
    if (!vv) return;
    document.documentElement.style.setProperty('--app-h', vv.height + 'px');
    if (state.stick) toBottom();
  }
  if (vv) {
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    fit();
  }
  textEl.addEventListener('focus', function () {
    state.stick = true;
    setTimeout(toBottom, 160);
  });

  /* ---------- live ---------- */

  function connect() {
    if (state.es) state.es.close();
    var es = new EventSource('/api/stream?since=' + state.lastId);
    state.es = es;
    es.onopen = function () { dot.classList.add('on'); };
    es.onmessage = function (e) {
      var m;
      try { m = JSON.parse(e.data); } catch (_) { return; }
      var wasNear = nearBottom();
      renderMessage(m);
      if (wasNear || String(m.from).toLowerCase() === state.me.toLowerCase()) {
        toBottom();
      } else if (!jump.hidden || !state.stick) {
        jump.hidden = false;
      }
    };
    es.addEventListener('reaction', function (e) {
      var d;
      try { d = JSON.parse(e.data); } catch (_) { return; }
      if (!d || !d.message_id) return;
      state.reactions[d.message_id] = d.reactions || {};
      var row = feed.querySelector('[data-rx="' + d.message_id + '"]');
      if (row) fillReactions(row, d.message_id);
    });
    es.addEventListener('presence', function (e) {
      try {
        var d = JSON.parse(e.data);
        if (d && d.agents) { state.agents = d.agents; renderPresence(); }
      } catch (_) {}
    });
    es.onerror = function () {
      dot.classList.remove('on');
      presenceText.textContent = 'reconnecting';
      es.close();
      setTimeout(connect, 1200);
    };
  }

  function flash(msg) {
    var el = document.createElement('div');
    el.className = 'm sys';
    el.textContent = msg;
    feed.appendChild(el);
    toBottom();
    setTimeout(function () { el.remove(); }, 4000);
  }

  function stateBlock(title, body, retry) {
    feed.innerHTML = '';
    var el = document.createElement('div');
    el.className = 'state';
    el.innerHTML = '<h2>' + esc(title) + '</h2><p>' + body + '</p>';
    if (retry) {
      var b = document.createElement('button');
      b.className = 'again';
      b.type = 'button';
      b.textContent = 'Try again';
      b.addEventListener('click', function () { location.reload(); });
      el.appendChild(b);
    }
    feed.appendChild(el);
  }

  /* ---------- boot ---------- */

  fetch('/api/state?after=0&limit=2000')
    .then(function (r) {
      if (!r.ok) throw new Error('relay answered ' + r.status);
      return r.json();
    })
    .then(function (st) {
      state.me = st.me || 'human';
      state.agents = st.agents || [];
      renderPresence();
      setTarget('all');
      var messages = st.messages || [];
      if (!messages.length) {
        stateBlock('Nothing has been said yet.', 'Add an agent, then say hello here. <code>POST /api/join</code> puts one on the line.');
      } else {
        messages.forEach(function (m) { renderMessage(m); });
      }
      requestAnimationFrame(toBottom);
      autosize();
      connect();
    })
    .catch(function () {
      stateBlock('The relay is not answering.', 'Exedra needs the relay for the room. Check the connection, then try again.', true);
      presenceText.textContent = 'offline';
    });
})();
