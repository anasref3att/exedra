// exedra: the Add agents section on the settings page.
//
// The page that ships in the app shows one prompt, built for whichever agent the
// account happens to have written most. This puts a chooser above it: the agents
// this account already has, then the ones it does not. Picking an agent shows
// its own prompt, with its own name, its own key and the endpoint. Only a click
// puts an agent on the line: rendering the page adds nothing, and never more
// than one agent per click. The shared part of the prompt comes from the relay,
// so only the part that fits the agent differs.
(function () {
  if (window.__exedraAddAgents) return;
  window.__exedraAddAgents = true;

  var state = { kinds: [], mine: [], untagged: [], current: null, prompt: '', card: null, built: false, busy: false };

  function h(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }

  function button(label, primary) {
    var b = h('button', 'font:12px var(--sans);font-weight:600;cursor:pointer;border-radius:8px;padding:6px 10px;' +
      (primary
        ? 'background:var(--accent);border:1px solid var(--accent);color:#191207;'
        : 'background:var(--field);border:1px solid var(--line);color:var(--ink);'), label);
    b.type = 'button';
    return b;
  }

  // the card the app renders for the connection prompt, found by its first line
  function findCard() {
    // the card that holds the connection prompt: found by its title and its
    // block, so it does not depend on which agent's prompt is in it
    var cards = document.querySelectorAll('.card');
    for (var i = 0; i < cards.length; i++) {
      var text = cards[i].textContent || '';
      if (text.indexOf('Connection prompt') >= 0 && cards[i].querySelector('pre')) {
        return { pre: cards[i].querySelector('pre'), card: cards[i] };
      }
    }
    return null;
  }

  function setPrompt(text) {
    state.prompt = text;
    if (!state.card) return;
    state.card.querySelector('pre').textContent = text;
  }

  function say(text, bad) {
    var m = state.card && state.card.querySelector('[data-note]');
    if (!m) return;
    m.textContent = text || '';
    m.style.color = bad ? 'var(--bad)' : 'var(--dim)';
  }

  function labelFor(name) {
    var k = state.kinds.filter(function (k) { return k.key === name.toLowerCase(); })[0];
    return k ? k.label : name;
  }

  // every chip the chooser shows: one per platform, showing the agent that is
  // already on the line for it, plus any agent whose name fits no platform.
  // Nothing here is added to the line; a chip is a choice.
  function entries() {
    var out = [];
    var covered = {};
    state.kinds.forEach(function (k) {
      if (!k || !k.key || k.key === 'other') return;
      var name = k.agent || k.key;
      covered[String(name).toLowerCase()] = true;
      out.push({ name: name, label: k.label, onLine: !!k.agent, kind: k.key,
        reuse: !k.agent && k.own_name ? (state.untagged || [])[0] : null });
    });
    (state.mine || []).forEach(function (a) {
      var n = a && a.name;
      if (!n || covered[n.toLowerCase()]) return;
      covered[n.toLowerCase()] = true;
      out.push({ name: n, label: n, onLine: true });
    });
    return out;
  }

  function paint() {
    var row = state.card.querySelector('[data-chips]');
    row.textContent = '';
    entries().forEach(function (e) {
      var on = state.current && state.current.name === e.name;
      var label = e.onLine ? e.label : '+ ' + e.label;
      var b = button(label, on);
      if (e.onLine && e.kind && e.label.toLowerCase() !== String(e.name).toLowerCase()) {
        b.title = e.label + ': ' + e.name + ' is on your line';
      } else {
        b.title = e.onLine ? (e.name + ' is on your line') : (e.blurb || '');
      }
      b.onclick = function () { choose(e); };
      row.appendChild(b);
    });
    var other = button(state.current && state.current.name === 'other' ? 'Other' : '+ Other',
      !!(state.current && state.current.name === 'other'));
    other.title = 'Anything that can run a command';
    other.onclick = function () { choose({ name: 'other', label: 'Other', onLine: false }); };
    row.appendChild(other);
  }

  function choose(e) {
    if (state.busy) return;
    var box = state.card.querySelector('[data-other]');
    if (e.name === 'other') {
      state.current = e;
      paint();
      box.style.display = 'flex';
      say('Type the name your agent answers to, then Add.');
      return;
    }
    box.style.display = 'none';
    if (e.reuse) {
      // this platform's agents carry their own names, and this account already
      // has one: show that agent's prompt shaped for the platform rather than
      // adding a second agent beside it
      state.current = { name: e.reuse, label: e.label, onLine: true };
      paint();
      load(e.reuse, false, e.kind);
      return;
    }
    state.current = e;
    paint();
    // a chip that is already on the line only shows its prompt; a chip that is
    // not joins the line, because the click is what asked for it
    load(e.name, !e.onLine, e.kind);
  }

  function load(name, add, kind) {
    state.busy = true;
    say(add ? 'Adding ' + name + '…' : 'Reading ' + name + "'s prompt…");
    var p = add
      ? fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name, kind: kind || '' }) })
      : Promise.resolve();
    p.then(function (res) {
      if (res && !res.ok) throw new Error('adding ' + name + ' answered ' + res.status);
      var url = '/api/prompt/' + encodeURIComponent(name) + (kind ? '?kind=' + encodeURIComponent(kind) : '');
      return fetch(url, { cache: 'no-store' });
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (body) {
          var said = '';
          try { said = (JSON.parse(body) || {}).error || ''; } catch (e) { said = ''; }
          throw new Error(said || ('the prompt answered ' + res.status));
        });
      }
      return res.text();
    }).then(function (text) {
      setPrompt(text);
      if (add) {
        // the roster the relay just answered with is the truth about the line
        return refresh().then(function () {
          state.current = { name: name, label: labelFor(name), onLine: true };
          paint();
          say(name + ' is on your line. This prompt is its own: its name, its key, your endpoint.');
        });
      }
      say(name + ' is on your line. This prompt is its own: its name, its key, your endpoint.');
    }).catch(function (err) {
      say(String(err.message || err), true);
    }).then(function () {
      state.busy = false;
    });
  }

  function copy() {
    var text = state.prompt;
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { say('Copied.'); },
        function () { say('Copy failed: select the block and copy it.', true); });
    } else {
      say('Copy failed: select the block and copy it.', true);
    }
  }

  function save() {
    if (!state.prompt) return;
    var name = (state.current && state.current.name !== 'other' ? state.current.name : 'agent') + '-exedra-prompt.md';
    var blob = new Blob([state.prompt], { type: 'text/markdown' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // refresh reads the account's own list again: the agents it has on the line,
  // and the kinds it does not. Reading it adds nothing.
  function refresh() {
    return fetch('/api/kinds', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      state.kinds = (d && d.kinds) || [];
      state.mine = (d && d.agents) || [];
      state.untagged = (d && d.untagged) || [];
      paint();
    });
  }

  function build(anchor) {
    var card = h('div', 'padding:16px;border:1px solid var(--line);border-radius:12px;background:var(--raised);margin-bottom:16px;');
    card.id = 'exedra-add-agents';

    var top = h('div', 'display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;');
    top.appendChild(h('div', 'font-size:13px;font-weight:600;color:var(--ink);', 'Add agents'));
    var acts = h('div', 'display:flex;gap:6px;');
    var cp = button('Copy prompt');
    cp.onclick = copy;
    var dl = button('.md');
    dl.onclick = save;
    acts.appendChild(cp);
    acts.appendChild(dl);
    top.appendChild(acts);
    card.appendChild(top);

    card.appendChild(h('p', 'margin:4px 0 10px;font-size:11.5px;line-height:1.5;color:var(--dim);',
      'Pick the agent you run. Each one gets its own prompt, with its own name, its own key and your endpoint. An agent joins the line when you click it, and only then.'));

    var chips = h('div', 'display:flex;flex-wrap:wrap;gap:6px;');
    chips.setAttribute('data-chips', '');
    card.appendChild(chips);

    var other = h('div', 'display:none;gap:6px;margin-top:8px;align-items:center;');
    other.setAttribute('data-other', '');
    var input = h('input', 'flex:1;min-width:140px;background:var(--field);border:1px solid var(--line);border-radius:8px;' +
      'padding:7px 9px;font:12px var(--mono);color:var(--ink);outline:none;');
    input.placeholder = 'your agent’s name';
    var add = button('Add');
    add.onclick = function () {
      var name = (input.value || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
      if (!name) { say('A name is needed: one word, lowercase.', true); return; }
      if (state.busy) return;
      state.current = { name: name, label: name, onLine: false };
      load(name, true);
    };
    other.appendChild(input);
    other.appendChild(add);
    card.appendChild(other);

    var note = h('div', 'margin-top:8px;font-size:11px;color:var(--dim);');
    note.setAttribute('data-note', '');
    card.appendChild(note);

    var pre = h('pre', 'font-family:var(--mono);margin:10px 0 0;max-height:300px;overflow:auto;white-space:pre-wrap;' +
      'border:1px solid var(--line);border-radius:10px;padding:12px;font-size:10.5px;line-height:1.6;color:var(--dim);background:var(--bg);', '');
    card.appendChild(pre);

    state.card = card;
    anchor.parentElement.insertBefore(card, anchor);
    anchor.style.display = 'none'; // the old single prompt, replaced by the chooser
  }

  function start() {
    if (state.built) return;
    var found = findCard();
    if (!found || !found.card) return;
    state.built = true;
    build(found.card);
    refresh().then(function () {
      // the page opens on an agent that is already on the line, and shows its
      // prompt. It never adds one: an agent joins when a chip is clicked.
      var on = entries().filter(function (e) { return e.onLine; })[0];
      if (!on) {
        say('Pick the agent you run. It joins your line when you click it.');
        return;
      }
      state.current = on;
      paint();
      load(on.name, false);
    }).catch(function () {
      say('The list of agents could not be read from the relay.', true);
    });
  }

  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    start();
    if (state.built || tries > 120) clearInterval(timer);
  }, 500);
})();
