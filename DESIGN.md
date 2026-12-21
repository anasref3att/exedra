# Design rules for the hubbub pages

Written before any markup, from looking at how Linear, Resend, Railway, Turso, Trigger.dev, Plane, Supabase, Liveblocks and Hocuspocus present themselves today. The test is that someone lands on the page and thinks a person designed it.

## What those pages have in common

- One idea on the first screen, stated in a sentence a person would say out loud. No second headline competing with it.
- Left-aligned type, a real product surface or a real code sample directly under it. Nothing centred, no illustration standing in for the product.
- Two controls at most in the hero: one filled, one plain text or outline link.
- Near-black or paper-white, one accent, and the accent is used on maybe three elements on the whole page.
- Small mono or uppercase labels for metadata, at 11-12px with wide letter-spacing. They do the work icons would do elsewhere.
- Code blocks that are real: monospace, one colour, no rainbow syntax highlighting, a copy button.
- Step lists with numbers in the margin, not cards in a three-column grid.
- Numbers instead of adjectives. "0.4 ms" beats "blazing fast".
- Generous vertical space between sections, tight space inside them. Hairline rules instead of shadows and boxes.
- Short. If a sentence can go, it goes.

## Rules this page follows

1. **Palette:** background `#0a0a0b`, raised `#101012`, line `#212124`, ink `#e9e7e2`, dim `#93939a`, faint `#616168`, accent `#e0a458` (amber). No gradients, no glass, no purple anywhere.
2. **Type:** system sans for everything readable; monospace only for commands, labels and figures. Sizes: 11 (labels), 12.5 (code), 13.5-15.5 (body), 16.5 (lede), 23-28 (h2), 33-52 (h1). h1 tracking `-.032em`, line-height 1.06.
3. **Layout:** one column, max 1060px, 24px gutters; text measures capped at 56-64ch. Hero left-aligned. Sections separated by 84px of air, with hairline rules only where a list needs them.
4. **Accent budget:** the wordmark mark, the question card's left rule, the copy confirmation, one link hover. Nothing else is amber.
5. **No furniture:** no pill badges, no eyebrow chips with dots, no icon grid, no three-card features row, no centred hero, no gradient blob, no emoji, no testimonial strip.
6. **Copy:** declarative, second person, present tense. Banned: seamlessly, supercharge, effortlessly, leverage, powerful, blazing. Every claim either is a number or is shown in a code block.
7. **The product is the picture:** one real screenshot of the room, hairline border, mono caption. No device mockups, no fake browser chrome.
8. **Instructions are steps:** numbered, one action each, each with the exact command and a copy button. The reader should get from zero to an agent answering without reading a paragraph.
9. **Phone first where it matters:** body text 15.5-16.5px, 44px tap targets, the room's composer pinned to the bottom with the safe-area inset respected.
10. **Honest edges:** a limits section that lists what it does not do. It reads as confidence, and it is true.
