# The TOJ Studio

One address for the whole creative side: `/admin/agents.html`. It holds what waits on Kyron, the Slate, the client rooms, and every agent. It opens for staff only.

Code: `public/admin/studio.js` (the page), `studio-bar.js` (the bar on top), `slate.js` (the Slate's part), `routes/studio-home.js` and `utils/studio-day.js` (the day), `utils/studio-pick.js` and `utils/studio-line.js` (the day's picks and the line, see `studio-picks.md`). Tests: `tests/studio-home.test.js`, `tests/social-slate.test.js`, `tests/studio-pick.test.js`.

## The views

| Address | What it holds |
|---|---|
| `#now` | Kyron's part of the day: today's picks, one at a time or on one contact sheet, then one folder of footage to mark. Beside it, rooms with something waiting and agents that need a look. Below it, the line, or today's runs as a timeline. |
| `#rate`, `#posting`, `#held`, `#consent`, `#settings` | The Slate. See `studio-slate.md`. |
| `#rooms` | Every client room, the ones waiting on Kyron first. |
| `#agents` | Every agent and how its last run went, and a form to run one by hand. |

Ctrl or ⌘ and K opens Find: rooms, agents, lanes and pieces.

Old links keep working. `/admin/slate.html` sends you to the same lane and tab here, and `?client=` still fills in the client on the run form.

## The day

The timeline reads each agent's schedule in plain words ("Weekdays 12:23 PM and 3:23 PM Eastern") and draws today's runs in Eastern time. A run says only what is known:

| State | Meaning |
|---|---|
| To come | Its time is later today. |
| Ran | It ran, and the report says fine. |
| Report due | Its time has passed, and the list hasn't been checked since. The list is checked at 2:47 AM, 10:47 AM and 4:47 PM Eastern. |
| Needs a look | It failed, or the list was checked after its time and it hadn't run. |

If one part can't be read, it comes back empty and is named in `unread`; the rest still loads.

## The look

`studio.css` holds the colours, the type and the bar. Every page of the Studio, every client room (`room.css`), and the agent desks, Command Center and Intake CRM (`desk.css`) use them, so change a colour there and it changes everywhere.

To bring another admin page over: load `studio.css` first and `desk.css` last, add the class `desk` to the body, and put `<header id="bar"></header>`, `studio-bar.js` and `desk.js` at the top of it.

- Surfaces are neutral grey, so a warm grade on a film reads true beside them.
- A colour means one thing. Gold: now, or waiting on you. Green: yes, or fine. Orange: a change, or needs a look. Blue: an agent's work.
- One typeface, Archivo, served from this site. Wide for names, narrow for times and counts. Its licence is in `public/admin/fonts/OFL.txt`.
- Sentence case. No pill labels, no glow, no gradient.

## Clients never see the bar

A client room draws the bar only after the server says the person is the owner. `workspace.html` and `join.html` must not load `rooms.js`; a test checks that.
