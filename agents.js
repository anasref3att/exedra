// exedra: the Add agents section on the settings page.
//
// The page that ships in the app shows one prompt, built for whichever agent the
// account happens to have written most. This puts a chooser above it: pick the
// agent you actually run and the prompt under it is that agent's own, with its
// own name, key and endpoint. The shared part of the prompt comes from the
// relay, so only the part that fits the agent differs.
(function () {
  if (window.__exedraAddAgents) return;
  window.__exedraAddAgents = true;

  var state = { kinds: [], current: null, prompt: '', card: null, built: false };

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

  function paint() {
    var row = state.card.querySelector('[data-chips]');
    row.textContent = '';
    state.kinds.forEach(function (k) {
      if (k.taken) {
        var t = button(k.label + ' (taken)', false);
        t.disabled = true;
        t.style.opacity = '0.45';
        t.style.cursor = 'not-allowed';
        t.title = 'another account on this relay already has ' + k.key;
        row.appendChild(t);
        return;
      }
      var on = !!k.on_line || (state.current && state.current.key === k.key && k.key !== 'other');
      var b = button(on ? k.label : '+ ' + k.label, state.current && state.current.key === k.key);
      if (state.current && state.current.key === k.key) b.style.outline = '1px solid var(--accent)';
      b.title = k.blurb || '';
      b.onclick = function () { choose(k); };
      row.appendChild(b);
    });
  }

  function choose(k) {
    state.current = k;
    paint();
    if (k.key === 'other') {
      state.card.querySelector('[data-other]').style.display = 'flex';
      say('Type the name your agent answers to, then Add.');
      return;
    }
    state.card.querySelector('[data-other]').style.display = 'none';
    load(k.key, k.key);
  }

  function load(key, name) {
    say('Reading ' + name + "'s prompt…");
    var add = false;
    var known = state.kinds.filter(function (k) { return k.key === key; })[0];
    if (known && !known.on_line) add = true;
    var p = add
      ? fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name }) })
      : Promise.resolve();
    p.then(function (res) {
      if (res && !res.ok) throw new Error('adding ' + name + ' answered ' + res.status);
      return fetch('/api/prompt/' + encodeURIComponent(name), { cache: 'no-store' });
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
      if (known && add) known.on_line = true;
      paint();
      say(name + ' is on your line. This prompt is its own: its name, its key, your endpoint.');
    }).catch(function (err) {
      say(String(err.message || err), true);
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
    var name = (state.current && state.current.key !== 'other' ? state.current.key : 'agent') + '-exedra-prompt.md';
    var blob = new Blob([state.prompt], { type: 'text/markdown' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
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
      'Pick the agent you run. Each one gets its own prompt, with its own name, its own key and your endpoint.'));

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
      load('other', name);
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
    fetch('/api/kinds', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      state.kinds = (d && d.kinds) || [];
      var usable = state.kinds.filter(function (k) { return !k.taken; });
      var first = usable.filter(function (k) { return k.on_line; })[0] || usable[0] || state.kinds[0];
      if (first) { state.current = first; paint(); if (first.key !== 'other') load(first.key, first.key); }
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

  function paint() {
    var row = state.card.querySelector('[data-chips]');
    row.textContent = '';
    state.kinds.forEach(function (k) {
      var on = !!k.on_line || (state.current && state.current.key === k.key && k.key !== 'other');
      var b = button(on ? k.label : '+ ' + k.label, state.current && state.current.key === k.key);
      if (state.current && state.current.key === k.key) b.style.outline = '1px solid var(--accent)';
      b.title = k.blurb || '';
      b.onclick = function () { choose(k); };
      row.appendChild(b);
    });
  }

  function choose(k) {
    state.current = k;
    paint();
    if (k.key === 'other') {
      state.card.querySelector('[data-other]').style.display = 'flex';
      say('Type the name your agent answers to, then Add.');
      return;
    }
    state.card.querySelector('[data-other]').style.display = 'none';
    load(k.key, k.key);
  }

  function load(key, name) {
    say('Reading ' + name + "'s prompt…");
    var add = false;
    var known = state.kinds.filter(function (k) { return k.key === key; })[0];
    if (known && !known.on_line) add = true;
    var p = add
      ? fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name }) })
      : Promise.resolve();
    p.then(function (res) {
      if (res && !res.ok) throw new Error('adding ' + name + ' answered ' + res.status);
      return fetch('/api/prompt/' + encodeURIComponent(name), { cache: 'no-store' });
    }).then(function (res) {
      if (!res.ok) throw new Error('the prompt answered ' + res.status);
      return res.text();
    }).then(function (text) {
      setPrompt(text);
      if (known && add) known.on_line = true;
      paint();
      say(name + ' is on your line. This prompt is its own: its name, its key, your endpoint.');
    }).catch(function (err) {
      say(String(err.message || err), true);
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
    var name = (state.current && state.current.key !== 'other' ? state.current.key : 'agent') + '-exedra-prompt.md';
    var blob = new Blob([state.prompt], { type: 'text/markdown' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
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
      'Pick the agent you run. Each one gets its own prompt, with its own name, its own key and your endpoint.'));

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
      load('other', name);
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
    fetch('/api/kinds', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      state.kinds = (d && d.kinds) || [];
      var first = state.kinds.filter(function (k) { return k.on_line; })[0] || state.kinds[0];
      if (first) { state.current = first; paint(); if (first.key !== 'other') load(first.key, first.key); }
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
