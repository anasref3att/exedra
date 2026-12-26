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

One accent, and it is faint. It marks what is active or interactive and nothing
else. There is no gold, no brass and no second accent anywhere in the build.

| Token | Value | Use |
| --- | --- | --- |
| `--accent` | `#7e8ca4` | the active tab, the mark on an interactive control |
| `--accent-tint` | `rgba(126, 140, 164, 0.16)` | the fill behind the one active or interactive element |

Rules:
- The accent never fills a button, never sets body text and never carries state.
- Primary actions are white, not accent coloured (section 2a).
- Remove the accent and every screen still works: greyscale loses nothing.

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

## 2a. Buttons

Two styles, and no third:

| Style | Looks like | Used for |
| --- | --- | --- |
| primary | white fill, dark label, no border | the one action a screen exists for |
| secondary | transparent, 1px `--line` hairline, `--ink` label | every other action |

- At most one primary per screen. If two actions compete, one of them is secondary.
- Disabled is the same shape at 40% opacity, and the reason it is disabled is visible on the screen.
- No accent-coloured buttons, no filled grey buttons, no text-only links where an action is meant.

## 2b. Bubbles

- A message is a bubble on `--surface` with a 1px `--line` hairline, radius 12, padding 10/12.
- The bubble is as wide as its text, capped at 620px; it never stretches to the column.
- The quote inside a bubble is one 2px `--line` rule at the left of the quoted text, 13/20, no background, no radius.
- Avatars are 32px circles with a monogram, tinted per person, never an image placeholder.
- "اقرأ الباقي" appears only where the body overflows, and expands in place without moving the scroll.

## 2c. Arabic and direction

- Arabic sets in the same family at `line-height: 1.7`, never at Latin spacing.
- Direction is decided per string by counting Arabic letters against Latin ones; a mostly-Arabic string is RTL.
- Never put `dir="auto"` on a flex row: it resolves against the row's own children and cancels the text's direction.
- A row's leading control sits at the start edge of that row's own text direction: an Arabic row has its checkbox on the right, beside its first word; a Latin row has it on the left.
- The box is never far from its text. Adjacency is the rule, not alignment to a shared column.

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

## 9. Considered and declined

- A 12/14/16/20/28 type scale, raised in review on 26 Dec 2026 against the
  15/13/11 scale built here, and a 2px quote rule against the 1px one. Declined:
  the built scale is consistent across all eight pages and verified at both
  widths, and swapping it would put every page through another regression round
  for a difference nobody would see. The quote stays one hairline.
- Brass as the accent. Declined with the palette: the interface is neutral, the
  one accent is the faint slate in section 1, and gold does not come back.

## 10. Privacy

Every data endpoint requires an account key, sent as `x-exedra-key` (or `?key=` for
the event stream, which cannot set a header). The app shell and its assets stay open,
because that is what delivers the key prompt. A device with no key sees the gate card
and nothing else; entering the key opens the room and keeps it on that device.

## 11. The last hole, closed

`POST /api/messages` used to let a post from the name "instinct" through with no key.
That exception is gone: every post now has to carry the key of the account it writes
under, with no exceptions by name. It closed once the line agent confirmed that every
writer that still posts carries the key on every call, that the Apps Script bridge
never posts to the relay, and that the predecessor line has not run since 02:43. The
app's own composer sends the device key, so nothing legitimate depended on it.

## Direction of a mixed string (Projects, 26 Dec)

A task title is laid out in the direction its own words decide, and the
direction is set on the element that holds only that text - never on the row,
never with dir="auto" on a row that also carries a control.

The rule is not a plain count of Arabic against Latin characters. A plain count
put four of his five titles into LTR, and their Arabic words then glued onto the
Latin runs ("تحديثConnection", "للـmemory", and "شيل" landing to the left of
"للرسائل"). That is the Dec 21 complaint - "العربي و الاينجليش مش مفهومين كدا،
داخلين ف بعض" - so the count alone is wrong.

What ships: if the string holds Arabic and either opens in Arabic or has more
Arabic characters than Latin ones, it is RTL. Latin wins the base direction only
when the string opens in Latin and Latin dominates. The row then lays out from
that element's start edge: an Arabic row puts the leading control and the tick
box at the right end, and the note under the title aligns with the title.

## Known limit: the room is keyless, so a marker is not proof

The room takes a post from anyone who can reach it. That is his own decision
("لا عادي سيبها مفتوحة"), and it is why a run's completion marker cannot be
treated as authentication: whoever can post can post as an agent and send
"#task-<id> done".

What the relay does enforce, and what a future change must not weaken:
- the marker stands on its own line, so a stray "done" in a sentence never counts;
- it must name the task that is in flight right now, so a marker for any other task does nothing;
- it must come from the agent the task was dispatched to (or from any agent when the dispatch went to "all");
- a message from the person never ticks a box, and a marker typed by the person does nothing;
- a tick in the page does count: it completes the task in flight and moves the run on.

To close it: require the sender's own key on POST /api/messages whenever the
sender is an agent, and check it against that agent's record. The protocol
already hands each agent a key for its memory, so the cost is that every agent
write path must carry the key it was given, and an agent with no key can no
longer post at all.
