# Campaign workspaces

Each campaign Kyron runs or supports gets its own corner of the TOJ admin: a **workspace**. The people on it sign in with their own account and see **only that workspace**. Kyron (staff, on `ADMIN_EMAILS`) sees and manages every one.

- Page: `/admin/workspace.html` (and `/admin/join.html` for invite links)
- API: `routes/workspaces.js`, rules in `utils/workspaces.js`, the kit agent in `utils/workspace-kit.js`
- Database: migration `052_workspaces.sql`

## What a workspace has

| Tab | What it shows | Who can act |
|---|---|---|
| Home | What's waiting, the intake and kit status, agent runs left today | — |
| Queue | The Action Queue items Kyron shared with this workspace | lead, member |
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

## Setting one up

1. Migration `052_workspaces.sql` in Supabase (safe to run twice).
2. Kyron opens `/admin/workspace.html` → *＋ New workspace…* (or the Clients room → Campaign workspaces), names it, and picks its feeds on Team & settings.
3. Team & settings → *Invite someone* → email, name, role → *Make the link*. Kyron sends the link himself.
4. Share the items that are theirs from the Action Queue page.
5. They fill in the intake and build their kit; Kyron reads it, checks what the server flagged, and approves it.
