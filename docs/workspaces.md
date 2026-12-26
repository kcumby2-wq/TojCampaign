# Campaign workspaces

Each campaign Kyron runs or supports gets its own corner of the TOJ admin: a **workspace**. The people on it sign in with their own account and see **only that workspace**. Kyron (staff, on `ADMIN_EMAILS`) sees and manages every one.

- Page: `/admin/workspace.html` (and `/admin/join.html` for invite links)
- API: `routes/workspaces.js`, rules in `utils/workspaces.js`, the kit agent in `utils/workspace-kit.js`, the Studio tabs in `routes/workspace-studio.js` and `utils/workspace-studio.js`
- Database: migrations `052_workspaces.sql`, `053_workspace_rooms.sql` (the room: plan board, requests, updates, agents switch) `054_workspace_theme.sql` (the room's look) `059_workspace_studio.sql` and `060_review_timeline.sql` (the Studio tabs)

## What a workspace has

| Tab | What it shows | Who can act |
|---|---|---|
| Home | What's waiting, the plan and requests, the intake and kit status, agent runs left today | — |
| Review | Finished videos to watch and answer (059, once the Studio is on) | lead, member answer first; Kyron says yes last, adds videos and takes them down |
| Footage drop | Shoots the room sent, and where each one is (059) | lead, member send; Kyron moves them along |
| Creative board | Briefs, shots, references and ideas (059) | lead, member |
| Learn | What happens to the footage, and six lessons (059) | lead, member |
| Plan | The tasks both sides work from (053) | lead, member; dropping is for Kyron or whoever added it |
| Requests | What the room asks Kyron for (053) | lead, member raise and reply; Kyron answers |
| Queue | The Action Queue items Kyron shared with this workspace | lead, member |
| Updates | The room's history: notes, comments and what changed (053) | lead, member post |
| Intake | The campaign intake: 14 questions, 4 needed | lead, member |
| Kit | The campaign kit the kit agent built from the intake | lead, member build and redo sections; Kyron approves |
| Events | This workspace's own data from the TOJ app (counts and plain facts) | — |
| Agents | Each run of the kit agent here | — |
| Team | Who's on it. For Kyron: invites, roles, settings | Kyron |

Roles: **lead** and **member** answer shared items, fill in the intake and run the kit agent; **viewer** reads only. Kyron is the owner of every workspace.

## The rules it keeps

1. **One workspace, one campaign.** Every API call checks the signed-in person is an active member of that workspace. Anyone else, even another workspace's lead, gets the same `404` a missing workspace gets. A paused workspace closes for its members; Kyron still sees it.
2. **Nothing is shared by default.** An Action Queue item reaches a workspace only when Kyron shares it (Action Queue page → the item → *Share with…*), stored in `cos_shares`. The agents may suggest a workspace (`cos_queue.share_with`); that only shows as "suggested" next to *Share with…*. Sharing an item shares its title, why it matters, what happens on a yes, its note and Claude's pick, not Kyron's chat link or source links.
3. **A member's answer is that workspace's decision on its item.** It's recorded in `cos_decisions` with their email, and the Chief of Staff runs carry it over as "*Name* workspace (TOJ app)" (`docs/cos-queue.md`). A member can't replace Kyron's open answer (`409 kyron_answered`); Kyron can replace theirs. Anything that sends, spends, merges, deletes or touches consent still waits for Kyron's own "yes ASK-n" in chat.
4. **Accounts by invite link only.** Kyron makes a one-time link (good for 7 days) on the Team tab and sends it himself; only its hash is stored. Whoever opens it sets a password of their own and joins. Signing up with someone's email gets nobody in: the link is the proof, and if an account already exists for that email, joining needs its password. New accounts are `creator` accounts, never staff.
5. **No minors' names, no contact details.** The workspace feeds are database functions (`workspace_feed_*`) that return counts and plain facts only: the retreats show registered, paid and checked-in counts, never an athlete. Emails and phone numbers are removed from intake answers when they're saved and before the kit agent sees them. Members see each other's names and roles, not each other's emails.

## Feeds

A workspace shows the feeds on its list (Team & settings):

| Feed | Function | Shows |
|---|---|---|
| `pylon_events` | `workspace_feed_pylon()` | Pylon stops from 30 days back to 120 ahead: date, city, status, crew target, deliverables in |
| `stl_retreats` | `workspace_feed_stl()` | Sky's the Limit retreats: date, city, cap, registered, paid, checked in; athletes and live posts as counts |
| `sm_bookings` | `workspace_feed_bookings()` | Subject Medias bookings by stage, and how many in the next 60 days |

## The kit agent

`utils/workspace-kit.js`. It reads the submitted intake and the workspace's feed counts and writes a kit: the plan (summary, goal, audience, offer), the message, channels, a 4-to-6-week calendar with ready drafts, a checklist, what to gather, the numbers to watch, what TOJ agents could take on, watch-outs and open questions.

- Runs in the background (`202`), one at a time per workspace, at most 12 a day. The Agents tab shows each run; a run still "running" after 15 minutes counts as cut off.
- Its rules: only facts from the intake and counts; no promises of offers, scholarships, rankings, exposure or results; no minor named; no contact details; public drafts carry only the campaign's own name (never TOJ, Trail of Joy, Subject Medias, Subject Report or another partner unless the intake says so); no invented money splits; TOJ's banned words.
- What comes back is cut to size and checked; banned words, promises and removed contacts are listed on the kit for Kyron.
- Every kit is a **draft** until Kyron approves it on the Kit tab. Redoing one section makes a new draft; an approved kit stays current until Kyron approves a newer one. The agent never sends or posts anything.
- `ANTHROPIC_API_KEY` is needed; `KIT_MODEL` (or `OS_MODEL`) picks the model.

## The room (migration 053)

What turns a workspace from a page Kyron shares into a place both sides work.

- **A partner sees only the campaign's name.** Partner pages and the invite page say "Campaign workspace" and the room's name, never "TOJ Admin". Kyron's view keeps the TOJ name. The address is still the TOJ app's own.
- **Plan** (`workspace_tasks`). Every task has a side (the partner's, or Kyron's: `partner` / `toj`), who on that side as a role or first name, a due date, and open, done or dropped. Either side adds tasks and marks them done or reopens them; only Kyron or whoever added a task drops it. Nothing is deleted. **Approving a kit** puts its checklist and its week-by-week posts on the plan, once per line (`kit_id`, `kit_ref`): a step in week *n* is due at the end of week *n* from the day of approval, a step for Kyron, TOJ or an agent goes on Kyron's side, and everything else on the partner's, because the partner's people post. Approving a newer kit drops the older kit's open tasks ("Replaced by kit vN"); finished tasks and tasks added by hand stay.
- **Requests** (`workspace_requests`). The room asks Kyron for something instead of texting him. A new request sends Kyron's phone a notification that carries a count and a link, never its words or the room's name, and it shows under *From your rooms* on the Action Queue page (`GET /api/workspaces/requests`). Kyron's reply marks it answered; a reply from the room puts it back with him; either side closes or reopens it. Requests are not Action Queue items: those numbers come from the Claude page, and no agent answers a request.
- **Updates** (`workspace_updates`). Notes to the room, comments on a task or a request, and events the app writes (a task added, done, reopened or dropped; a request raised, closed or reopened; a kit approved; the agents switched on or off). People appear by name, "You" or "Kyron", never by email.
- **The agents switch** (`workspaces.agents_on`). Off for every room until Kyron turns it on in Team & settings, with a reason only he sees. While it's off, building or redoing a kit answers `409 agents_off` and nothing reaches a model. Turn it on only once the partner has agreed to AI, in writing where their contract asks for it (Pylon's does).
- Every text in the room is trimmed, capped and has emails and phone numbers removed before it's saved. No athlete names.
- Before 053 is applied, the room still opens: the new tabs stay hidden and the agents run as they did.

## The room's look (migration 054)

The room's Home is the client template: big type and results first, in the
spirit of a social content agency's site, built from the room's own data.

- **Top:** the campaign's name and week ("Week 2 of 6", counted from the day the kit was approved), a headline, how long until the next due date, and the client's latest cut beside it.
- **Four numbers:** tasks done out of all of them, open on your side, days to the next due date, and requests open. Every number comes from the room; nothing is typed in.
- **This week:** up to three open tasks due in the next seven days, each marked as your side or the other side.
- **The drops:** the approved kit's week-by-week posts, each Done, This week, Late or Up next, from its task on the plan.
- **Ask Kyron:** a bar that sends the room to Requests. The intake, kit, queue and agents sit under *The basics*.

Kyron sets each room's look in Team & settings → The room's look (`PATCH /api/workspaces/:ws/theme`), all optional:

| Setting | What it does | Rules |
|---|---|---|
| How the room is named | "The campaign's name only" (default) or "TOJ x the campaign" | A room that shows Pylon stops keeps the campaign's name only; the server refuses TOJ there |
| Accent color | The room's buttons, numbers and highlights | `#rrggbb`, light enough for dark text on it; TOJ gold when empty |
| Headline | The big line on Home | Up to 80 characters; contacts removed. Default: the name, then "One room. One plan." |
| Latest cut | The client's newest reel | An https link. An `.mp4`, `.webm` or `.mov` plays muted on a loop; any other link opens in a new tab. Adults only |

Before 054 is applied, every room shows the default look.

## Reaching people, and the campaign's numbers (migration 055)

**The campaign's numbers.** Home opens with up to four numbers for the
campaign itself, above the plan's numbers:

- numbers the room types in (registrations, sales, sign-ups), with an
  optional goal: Home → *Update the numbers*. Same name updates the number;
  every update stays in its history (`GET /api/workspaces/:ws/numbers`) and
  goes on Updates. *Take it off* hides one and keeps its history. A room keeps
  eight at most. Counts and a short name only, never a person.
- then what the app already counts for the room's feeds: the next retreat's
  registrations against its cap and posts live; stops in the next 120 days
  and the last stop's deliveries; bookings in the next 60 days.

**Emails.** Three short notes, each a count and a link, never a task's or a
request's words:

| Note | Who | When |
|---|---|---|
| What's waiting this week | Each lead and member whose emails are on | Monday 8 to 11 AM Eastern, once a week, only when something waits on their side: open tasks (and how many are overdue), requests Kyron answered, decisions shared with them |
| Kyron answered your request | Whoever raised it | When Kyron replies, one an hour at most |
| Your sign-in link | Anyone in a room who asks on the sign-in page | Works once, for 15 minutes; three an hour at most. Never for Kyron or staff accounts, and the page answers the same whether or not the address is in a room |

Nothing goes unless all of these hold: `WORKSPACE_EMAILS=on` on Render, the
app can send email (SMTP or Gmail settings, `utils/mailer.js`), and, for the
first two notes, the room's switch (Team & settings → Emails from this room,
off by default) and the person's own (Team → Your emails). Links point at
`ROOMS_URL` (`https://toj-rooms.vercel.app` unless set).
`WORKSPACE_MAIL_WORKER=off` stops the Monday pass on a server.

**The demo room.** `toj-rooms.vercel.app/demo` (or `/room?demo=1` anywhere)
opens a made-up club's room as its lead sees it, for showing prospects. It
reads `public/admin/demo-room.json`, built by `node scripts/build-demo-room.js`
through the real API on made-up data; its dates move to the day it's opened.
Nothing is saved and nothing reaches the server. Rebuild it after changing
what a room shows; the tests check it holds only made-up names.

Before 055 is applied, Home shows only the app's counts, the email switches
answer "needs the database update", and sign-in links send nothing.

## The Studio's front page

`public/creative-studio.html` says what a room is and leads to the demo and the sign-in, both on the rooms address. It's at `www.tojcampaign.com/creative-studio`, and `toj-creative-studio.vercel.app` forwards to it (`vercel.json`; the address is added to the same Vercel project as the rooms). The clip on it is drawn, never footage, and it saves nothing. No partner is named there.

## The Studio in a room (migration 059)

Four tabs where a client and Kyron make video work together: **Review**, **Footage drop**, **Creative board** and **Learn**. It is the client's side of the work. The film Studio in the TOJ app (`docs/studio-films.md`) keeps clearance cards, speaker reviews and takedown requests; nothing moves between the two on its own.

- **The switch** (`workspaces.studio_on`). Off for every room until Kyron turns it on in Team & settings. While it's off only he sees the tabs, members get `409 studio_off`, and what he sets up says nothing in the room's history.
- **Two yeses.** A video is `review` until the room answers. The room's yes makes it `approved`, Kyron's makes it `cleared`, and only then can it be marked posted. Kyron can say yes first: the video stays `review` with his yes on it (`cleared_at`), still waiting on the room, and the room's yes clears it. The database never lets one through on a single yes. A change or a no takes both back. A yes is for that version, and either side can take it back until it's posted. Kyron can record a yes given another way, with a note saying how it came. Nothing here posts anything.
- **The desk** (`public/admin/review-desk.js` and `.css`). Every film in a row, what waits on you first, and one film at a time on its timeline: its frames, clips, generated light, sound and the lines said on camera, with notes pinned to the second. The answers are always Yes, Change it and No. A colour means one thing there, whatever the room's accent: gold is right now and waiting for you, green is yes, orange is a change, blue is real footage, paper is generated light.
- **The timeline** (`workspace_reviews.timeline`, migration 060). `PUT /reviews/:id/timeline`, Kyron only: `seconds`, and any of `clips` and `light` (`{a, b}` in seconds, clips with a `name`), `lines` (`{a, b, text}`), `wave` (up to 600 numbers, 0 to 100), `lufs`, `peak`, `footage` (the share that is real footage). A video added on the page is measured in the browser as it uploads; one without measurements shows a Measure it button to Kyron. Clip names never name an athlete.
- **Consent.** Whoever adds a video says everyone on screen has consent on file; without that it's refused and its file is deleted. A shoot can't be marked *Being cut* or *Delivered* before its consent is checked, and "not sure" is a fine answer when it's sent.
- **The files.** Videos sit in the private bucket `room-videos` (MP4) and play through links that last an hour. The limit is `ROOM_VIDEO_MAX_MB` (50 if unset, 200 at most); Supabase's own upload limit for the project applies too. Review copies are enough: the master stays in Dropbox, and its folder is written on the card. Footage never comes through the app: a shoot is a Dropbox or Google Drive link.
- **Taking one down** deletes the file of that video and of every earlier version, for good. The rows and their history stay. The master and anything already posted have to be taken down where they are. If Storage doesn't confirm the delete, nothing is marked removed.
- **Words.** No athlete's name goes in a title, caption or note. Emails and phone numbers are removed, and a caption with a banned word is refused with the word named.
- **Learn.** The lessons are in `utils/workspace-studio.js`, in plain words that name no partner. A "do" lesson is done when that person has done it in the room (sent a shoot, left a note at a second in a video). A "write" lesson keeps their own answer, which they and Kyron can read.
- **Kyron's phone** gets a count and a link when a room sends footage or answers a video, never the room's name.

An upload that's abandoned halfway can leave a file in the bucket with no video on it. Nobody gets a link to it; clear those out in Supabase → Storage.

Before 059 is applied, the room opens as it did, without these tabs.

## Setting one up

0. The rooms address: `toj-rooms.vercel.app` opens the room page (`/` forwards to `/room`) and the invite page (`/join`) on the same Vercel project as www, and tells search engines not to list it. Sign in there to make invite links: they come out as `https://toj-rooms.vercel.app/join#…`. It is a Vercel address, so there is no DNS to set.
1. Migrations `052_workspaces.sql`, `053_workspace_rooms.sql`, `054_workspace_theme.sql`, `055_workspace_reach.sql`, `059_workspace_studio.sql`, then `060_review_timeline.sql`, in Supabase (each safe to run twice).
2. Kyron opens `/admin/workspace.html` → *＋ New workspace…* (or the Clients room → Campaign workspaces), names it, and picks its feeds on Team & settings.
3. Team & settings → *Invite someone* → email, name, role → *Make the link*. Kyron sends the link himself.
4. Share the items that are theirs from the Action Queue page.
5. When the partner has agreed to AI, turn the room's agents on (Team & settings → Agents in this room) and write why.
6. They fill in the intake and build their kit; Kyron reads it, checks what the server flagged, and approves it. The kit's checklist and posts go on the plan.
7. To send the room's emails: email settings on Render, `WORKSPACE_EMAILS=on`, then the room's switch.
8. To make video together: open Review, add the first videos, start the Creative board, then turn the Studio on (Team & settings → The Studio in this room).
