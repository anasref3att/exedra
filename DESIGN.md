# Exedra design

Agreed with Halteeta before any screen is built. Nothing gets built that this
file does not cover. If a screen needs something this file does not allow, this
file changes first.

Exedra is an operations tool. It is not a landing page. The person opens it to
find out what changed, who needs him, and what happens next, in seconds.

## 1. Colour

The base is neutral. Grey carries the whole interface; colour is information.

| Token | Value | Use |
| --- | --- | --- |
| `--bg` | `#0b0c0e` | the page |
| `--surface` | `#111214` | a panel that holds content |
| `--surface-2` | `#17181b` | a field, a pressed row |
| `--line` | `#26282c` | every border, one value only |
| `--ink` | `#f2f3f5` | primary text |
| `--dim` | `#b9bcc2` | secondary text, 4.5:1 on `--bg` |
| `--faint` | `#8b8f96` | labels only, never body text |

One accent, used only for the primary action of a screen or a row and for the
selected tab. Nothing else is ever accent coloured.

| Token | Value | Use |
| --- | --- | --- |
| `--accent` | `#4c8dff` | the one primary button on a screen, the active tab |
| `--accent-ink` | `#08111f` | text on the accent |

States carry meaning, so they get their own colour and nothing else uses it:

| Token | Value | Means |
| --- | --- | --- |
| `--ok` | `#3fb950` | connected, done, answered |
| `--warn` | `#d29922` | waiting, degraded, needs a look |
| `--bad` | `#f85149` | failed, refused, gone |

Rules:
- A colour appears only when it carries state or priority. No colour for decoration.
- No gradients. Not purple, not blue, not anywhere.
- No glassmorphism, no blur, no translucent panels.
- No rows of identical cards. If three things look the same, they are one list, not three cards.
- No decorative pill labels. A pill is a state, or it is not there.

## 2. Type

One scale, five steps. Nothing in between.

| Step | Size / line | Weight | Use |
| --- | --- | --- | --- |
| `--t1` | 22 / 28 | 600 | screen title |
| `--t2` | 16 / 22 | 600 | section title, message name |
| `--t3` | 14 / 21 | 400 | body, message text |
| `--t4` | 12.5 / 18 | 400 | secondary text, meta |
| `--t5` | 11 / 16 | 500 | label, uppercase, 0.06em tracking |

- One family: system UI (`-apple-system`, `Segoe UI`, `Roboto`). No display face.
- Numbers that can change use `font-variant-numeric: tabular-nums`.
- No text below 11px. No uppercase body text.

## 3. Spacing

A 4/8 scale, and only this: `4, 8, 12, 16, 24, 32, 48`.

- Screen padding: 16.
- Gap between sections: 24. Inside a section: 12.
- Radius: 10 for controls, 12 for panels. Nothing else.
- Tap targets: 44 minimum, always.

## 4. Contrast

- Body and secondary text: 4.5:1 minimum against what sits behind it.
- Labels and disabled text: 3:1 minimum, and never used for anything a person has to read to act.
- Focus is visible: a 2px `--ink` ring, never removed. The accent is never used for focus.

## 5. The first screen

It answers three questions without a scroll and without a tap:

1. What changed since I last looked.
2. Who needs me now.
3. What is next.

Everything else is behind one tap. A number that does not change a decision is
not on the first screen. A chart that does not answer one of those three is not
on any screen.

## 6. Components and their states

Every component is built with all five states before it is called done:

| State | Rule |
| --- | --- |
| empty | says what would be here and the one action that fills it, no illustration |
| loading | a single skeleton line in `--surface-2`, no spinner in the middle of a page |
| error | the reason in plain words plus the one action that retries it |
| disabled | the reason it is disabled is visible, not only the grey |
| ready | the normal state |

Realtime:
- One connection status in the header: connected, reconnecting, offline, with the colour from section 1.
- A last-updated time next to it, in `--t4`.
- When the connection drops, the screen says so and keeps the last data visible. It never goes blank and never shows a fake green dot.

## 7. What this file does not allow

- A control that looks like it does something and does nothing. If it has no behaviour, it is not drawn.
- A status that changes nothing. If a badge cannot change a decision, it is text at most.
- A timer that stands in for work. If a run has not produced a real result, it is not shown as running.
- Copy that promises. Buttons say what happens: "Send", "Create account", "Run 3 steps".
