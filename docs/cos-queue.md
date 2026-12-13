# Kyron's Action Queue in the TOJ app

Kyron's Chief of Staff agents keep one queue of things only he can decide or do: the TOJ Action Queue, a Claude page (https://claude.ai/artifact/MiSVBmxCy7U7CRPpk3a2Le). This brings it into the TOJ app, on Today and its own screen, with buttons to answer from his phone, and into the admin site at `/admin/action-queue.html`, a desktop view that reads and answers through the same API, so the two always agree. The Claude page stays the source of truth; the app holds a copy and his answers.

Owner only. The queue holds money, legal and consent items, so no team role opens it, and the API answers only accounts on `ADMIN_EMAILS` (`requireStaff`). Of those, only Kyron's answers count: `COS_DECIDERS` (comma-separated emails) names who may answer; unset, the owner account does (`users.role` `admin`, the account made before staff roles). Anyone else on `ADMIN_EMAILS` sees the queue without the buttons, and the API refuses their answers (`403 decider_only`).

## How it works

1. **The copy.** The Chief of Staff runs write every item into `cos_queue` (migration 047): its title, why it matters, what happens on a yes, area, kind, sort (fire, decision, Friday batch, keys, FYI), rank, status, due date and the rest, and since migration 049 Claude's pick, who is on an approved item and by when, and when it reached its status. The runs: the night shift (3:13 AM every day), and on weekdays the morning brief (7:35 AM), the answer runs (12:23 PM and 3:23 PM, which only carry answers over and copy), the evening run (5:37 PM) and the Friday review (2:35 PM Friday). Items carry fixed words and counts only, as in the Action Queue: no names, emails or phone numbers of bookers, families, athletes or applicants. A closed item keeps its row with its last status; nothing is deleted.
2. **The screen.** Today → Action Queue (`#queue`): fires first, then the top 5 decisions, the keys hour, the Friday batch, parked items and FYI. Each row says who is on an approved item and by when, and flags what's late: past due, approved a week or more and not done, nobody on it. Today's Needs you shows one Action Queue card, and its count joins the app's badge. When the copy is more than a day old, the screen says so, and after a tap it says which run will carry the answer over and when.
3. **Answers.** On an item (`#queue-item/ASK-n`): **Go with this** when Claude made a pick, **Yes**, **No**, **Park** until a date (a week out unless he picks one, at most 90 days), **Back in the queue** for a parked item, **Done** for a keys item he did himself, or **Send the change** with his words. The Friday batch can be approved or parked in one tap (two, to be sure). Each answer is a row in `cos_decisions`. One open answer per item: a new one replaces the one no run has taken yet, and **Take it back** withdraws it. The item's history (added, each change of status, owner or date, each answer and what the run did with it) is on the item.
4. **Carrying answers over.** The next Chief of Staff run reads the open answers, applies each to the Action Queue as it would a decision made on the Claude page, then marks the answer taken with what happened.
5. **The hard rules hold.** An answer records Kyron's decision. It never sends, posts, spends, merges, deploys, deletes or touches consent by itself. An item with `chat_yes` (anything under the SOP's hard rules 1 to 6) still needs "yes ASK-n" in chat. Once he says yes, the item shows **Say yes in Claude**: it copies "yes ASK-n" and opens a new Claude chat with it filled in, and he presses send himself, so the chat yes stays his.
6. **Fire notifications.** Every 5 minutes the server sends a phone notification for a fire that no agent's message has named yet (`alerted_at`) and that it hasn't sent (`notified_at`), once. In quiet hours, 11 PM to 6 AM Eastern, only a Consent item goes (a takedown, or a safety note about a minor); anything else waits for 6 AM. The notification says the item's number and area, never its title. `COS_QUEUE_WORKER=off` turns this off.
7. **The runs, watched.** Each run reports itself at its end (`cos_runs`, migration 049). The admin page shows every run due in the last day and how it went. The same 5-minute pass sends Kyron (whoever may answer) one notification for a run that reported a problem, and one for a run due more than two hours ago that neither reported nor copied the queue since; it notes that one in `cos_runs` as missed. Quiet hours hold these. The schedule the server expects is `RUNS` in `utils/cos-queue.js`: keep it in step with the scheduled tasks.

## The API (`routes/cos-queue.js`)

| Call | What it does |
|---|---|
| `GET /api/cos-queue` | The open items in the screen's sections with their flags, the counts (with `stuck`, `overdue`, `no_owner`, `no_date`), when the copy was made and by which run, `can_decide`, and the next run. `set_up: false` before migration 047. |
| `GET /api/cos-queue/items` | Every item, open or closed (up to 500), for the admin page's search and filters. |
| `GET /api/cos-queue/health` | Each run due in the last 26 hours and its state (`ok`, `failed`, `missed`, `late`, `running`, or `copied` before the runs report), the last reports, the next run, and answers still waiting. |
| `GET /api/cos-queue/:ask` | One item, its open answer, its last answers and its history. |
| `POST /api/cos-queue/batch` | `{ asks, decision, until? }`: up to 50 items answered `yes`, `no` or `park` at once, each checked as its own answer. |
| `POST /api/cos-queue/:ask/decision` | `{ decision, note?, until? }`. `decision` is `yes`, `no`, `park`, `back`, `done` or `change` (which needs `note`). Or `{ pick: true }`: Claude's pick as the answer. 409 on a closed item, 403 for anyone but Kyron. |
| `POST /api/cos-queue/:ask/withdraw` | Takes back the open answer, if no run has taken it. |

## The agents' side

The Chief of Staff runs use the Supabase connector's `execute_sql` on project `ckaocyldpvypegwbyahh`, one statement per call. Their rules make that project read only, with the one exception Kyron approved on Dec 11, 2026: **insert and update on `cos_queue`, insert on `cos_runs`, and update of `taken_at`, `taken_by` and `taken_result` on `cos_decisions`. Nothing else, and never a delete.**

Each run uses its own name in `synced_by`, `taken_by` and `run`: `night`, `morning`, `answers`, `evening` or `friday` (`chat` for a chat with Kyron).

**1. Carry answers over first** (every run):

```sql
select id, ask, decision, note, until, decided_by, decided_at from public.cos_decisions
where taken_at is null and withdrawn_at is null order by decided_at;
```

`decided_by` says who answered. Kyron's sign-in emails are on the staff list; his answers are his decisions. **Any other address answered from a campaign workspace** (migration 052, `docs/workspaces.md`), on an item Kyron shared with it: carry it the same way, as that workspace's decision, with `decidedBy` "WORKSPACE NAME workspace (TOJ app)" and the workspace's name in the note, never the person's email. Find the workspace with `select w.name from public.cos_shares s join public.workspaces w on w.slug = s.workspace join public.workspace_members m on m.workspace = s.workspace where s.ask = 'ASK-N' and m.email = 'DECIDED_BY' and m.status = 'active';`. If that finds nothing (the item was unshared, or the person removed), don't apply it: mark it taken with "Not applied: no longer shared with them". A workspace's yes on anything under hard rules 1 to 6 is never enough: it waits for Kyron's own "yes ASK-n" in chat, as his app yes does.

For each answer, in order, change the Action Queue item (`queue/ask-N`):

| Answer | In the Action Queue |
|---|---|
| `yes` | Like approved on the page: status `approved`, `decidedBy` "Kyron (TOJ app)". Outside hard rules 1 to 6, do it and set done with the result. Inside them (`chatYes`), get it ready, keep it approved with result "Ready. Reply 'yes ASK-n' in chat". |
| `no` | Status `declined`, result "Not done". |
| `park` | Status `held`, note "Parked until DATE: Kyron in the TOJ app". |
| `back` | Status `waiting`. |
| `done` | As "done ASK-n" in chat: check it if you can, then status `done` with "Kyron did it DATE; checked: …" or "couldn't check because …". |
| `change` | As "change ASK-n: …": rewrite the item and its action from his words, status `waiting`. |

Then mark it taken (one statement per answer):

```sql
update public.cos_decisions set taken_at = now(), taken_by = 'morning', taken_result = $$Approved in the Action Queue$$
where id = 'ANSWER_ID' and taken_at is null and withdrawn_at is null;
```

**2. Then copy the queue** (every item, open or closed, after the run's own changes):

```sql
insert into public.cos_queue (ask, title, detail, action, area, kind, sort, rank, status, mode, chat_yes, undoable, money, minor, due, source_url, note, held_until, item_created_at, pick, pick_answer, owner, eta, status_at, share_with, synced_at, synced_by, alerted_at)
values ($$ASK-25$$, $$Tampa stop: 0 of 2 crew$$, $$…$$, $$…$$, 'Pylon / GFS', 'Decision', 'fire', 1, 'waiting', 'ask', false, true, null, false, '2026-12-19', null, $$Sort: Fire$$, null, '2026-12-03T14:00:00Z',
        $$Yes: ask the two vetted crew from the Dallas stop first$$, 'yes', null, null, null, null, now(), 'morning', null)
on conflict (ask) do update set
  title = excluded.title, detail = excluded.detail, action = excluded.action, area = excluded.area, kind = excluded.kind,
  sort = excluded.sort, rank = excluded.rank, status = excluded.status, mode = excluded.mode, chat_yes = excluded.chat_yes,
  undoable = excluded.undoable, money = excluded.money, minor = excluded.minor, due = excluded.due, source_url = excluded.source_url,
  note = excluded.note, held_until = excluded.held_until, item_created_at = excluded.item_created_at,
  -- A run that has no pick or owner of its own keeps the last one; a pick
  -- goes when the item stops waiting, an owner when it stops being approved.
  pick = case when excluded.status = 'waiting' then coalesce(excluded.pick, public.cos_queue.pick) end,
  pick_answer = case when excluded.status = 'waiting' then (case when excluded.pick is not null then excluded.pick_answer else public.cos_queue.pick_answer end) end,
  owner = case when excluded.status = 'approved' then coalesce(excluded.owner, public.cos_queue.owner) end,
  eta = case when excluded.status = 'approved' then (case when excluded.owner is not null then excluded.eta else coalesce(excluded.eta, public.cos_queue.eta) end) end,
  status_at = excluded.status_at,
  share_with = coalesce(excluded.share_with, public.cos_queue.share_with),
  synced_at = now(), synced_by = excluded.synced_by,
  alerted_at = coalesce(public.cos_queue.alerted_at, excluded.alerted_at);
```

Before migration 052 there is no `share_with` column, and before migration 049 no `pick`, `pick_answer`, `owner`, `eta` or `status_at`: if the database says a column doesn't exist, copy without it.

- `sort` comes from the item's "Sort: …" note (SOP v1.2): Fire → `fire`, Decision → `decision`, Friday batch → `batch`, Keys → `keys`, FYI → `fyi`. No sort yet: `decision`.
- `rank` is the night shift's ranking from `brief/night` (1 first), or null.
- `source_url` only when it's an `https://` link with no sign-in details in it; otherwise null.
- `alerted_at`: now, when this run's own message to Kyron named the item (the night shift's overnight alert, the fire check, the brief's Needs you). The app then won't notify about it again.
- `area` is one of the app's eight: TOJ Campaign, Subject Medias, Pylon / GFS, Digital Scouts, Creator Club, GoHighLevel, Sky's the Limit, Company. An item filed under another area goes in as the nearest: "Pylon" or anything Pylon-related → `Pylon / GFS`, anything else → `Company`.
- Fit the app's limits: `title` at most 160 characters, `detail`, `action` and `note` at most 800, `kind` at most 40, `money` at most 40, `pick` at most 300, `owner` at most 60. Cut longer text at a word and end it with "…"; the full text stays in the Action Queue.
- `pick` and `pick_answer` (049): the morning brief, the night shift and the evening run make them; the answer runs and the Friday review may leave them null, and the upsert keeps the last pick. For each waiting decision or fire where you have a recommendation, one plain line that starts with the answer ("Yes: …", "No: …", or the change to make) and gives the reason, and `pick_answer` `yes`, `no` or `change`. Take it from the night shift's `brief/night` top list when it ranked the item; otherwise make your own. No recommendation, or the item isn't waiting: both null. A pick is a recommendation; **Go with this** records it as Kyron's answer, and the hard rules still hold for it.
- `owner` and `eta` (049): for every approved item not yet done, who does the next step and the date it will be done: one of night shift, morning brief, answer run, evening run, Friday review, Pylon agent, another agent by its name, Kyron (for a keys item, or anything waiting on his chat yes), or a partner by role ("Pylon's CRM admin"), never a private person's name. Done, declined, waiting or parked: both null (the upsert clears them anyway). A run that doesn't know may leave them null, and the upsert keeps the last ones. An approved item no agent can move gets owner Kyron and a note saying what he has to do.
- `status_at` (049): when the item reached its status, from the Action Queue's `decidedAt` (approved, declined, done, parked); null for a waiting item. Left null, the database keeps the last one and stamps a new status with the time of the copy.
- `share_with` (052): when an item clearly belongs to one campaign workspace (`select slug, name from public.workspaces where status = 'active'`), its slug. It's only a suggestion on Kyron's Action Queue page; **nothing is shared until Kyron shares it**, and a run never writes `cos_shares`. Never suggest sharing an item about money owed to Kyron, his contracts or commission, another partner's business, or anything under 18.
- Requests from the campaign rooms (053, `workspace_requests`) are not Action Queue items and never get an ASK number. The runs don't answer, copy or change them. A brief may count the open ones (`select count(*) from public.workspace_requests where status = 'open'`) and point Kyron to *From your rooms* on the Action Queue page, never quoting a request's words.
- Every open item should have a date: a waiting decision or keys item with no due date gets one in the Action Queue itself (7 days after it was added, or sooner if something real is due), so the app doesn't flag it "No date". FYI and parked items need none.
- Batch many items into one statement where the run can. One bad row fails the whole statement, so if a batch fails, copy those items one at a time and skip only the ones that still fail, naming them in the log.

The night shift (3:13 AM, every day) carries answers over and copies the queue too, so the copy stays fresh on weekends, when the morning brief and evening run don't run. The answer runs (12:23 PM and 3:23 PM on weekdays) do steps 1, 2 and 3 and nothing else, so an answer tapped in the morning is acted on within about three hours.

**3. Last, report the run** (every run, even one that stopped early or found its work switched off):

```sql
insert into public.cos_runs (run, started_at, ok, carried, copied, skipped, note)
values ('morning', 'RUN_START_TIME', true, 2, 29, 0, null);
```

- `started_at` is when the run began; `finished_at` defaults to now.
- `ok` is false when any step failed twice or was skipped for an error (the tables missing, a statement refused). `carried` is the answers marked taken, `copied` the items copied, `skipped` the items that wouldn't copy.
- `note` (at most 300 characters) says what went wrong in fixed words and counts: "1 item skipped: ASK-40", "Copy skipped: statement refused twice", "Night shift off". No names, no item titles.
- If the insert itself fails, say so in the log and go on: the server will flag the run as missed only if the queue wasn't copied either.

The fire check (6:07 AM) only reads `brief/night`; it doesn't touch these tables. Run alerts come from the app, so no run needs to message Kyron about another run.

## One list, later

The Claude page is the source of truth and the app holds a copy, so an answer waits for a run and the copy can lag. Once the app has been in daily use for about two weeks, the plan is to make `cos_queue` the master list: the agents write items there first, the Claude page becomes a mirror, and Kyron's answers change an item's status directly. What has to change then, in order:

1. The Chief of Staff skill and every agent that files items write to `cos_queue` (they already may insert and update it), then mirror to the Claude page.
2. Answers in the app set the item's status at once for `park`, `back`, `no` and `done`; `yes` sets `approved` and the next run does the work, as now.
3. The Claude page's own buttons write `cos_decisions`, so both screens feed one list.
4. The copy step in the runs goes the other way (app → page), and the missed-run alert keeps watching it.

Nothing here changes until Kyron says to switch.

## Going live in order

1. **Migrations 047, 049 and 050** in Supabase, in that order. Each is safe to run twice. 048 is the old admin queue's tables, kept for the record; 050 drops them. The app works before 049 (it reads the old columns), without picks, owners, history or run reports.
2. **This app** (merge, then Render deploys). `COS_QUEUE_WORKER` needs no setting; `off` turns the notifications off. `COS_DECIDERS` is optional: set it to Kyron's sign-in email to name him outright.
3. **The Chief of Staff prompts**: every run follows this doc; their Supabase exception includes `cos_runs`; the answer runs exist at 12:23 and 3:23 on weekdays.
4. **Notifications on** for Kyron's phone in the app (Team → Notifications), if they aren't already.
