# Kyron's Action Queue in the TOJ app

Kyron's Chief of Staff agents keep one queue of things only he can decide or do: the TOJ Action Queue, a Claude page (https://claude.ai/artifact/MiSVBmxCy7U7CRPpk3a2Le). This brings it into the TOJ app, on Today and its own screen, with buttons to answer from his phone, and into the admin site at `/admin/action-queue.html`, a desktop view that reads and answers through the same API, so the two always agree. The Claude page stays the source of truth; the app holds a copy and his answers.

Owner only. The queue holds money, legal and consent items, so no team role opens it, and the API answers only accounts on `ADMIN_EMAILS` (`requireStaff`).

## How it works

1. **The copy.** The Chief of Staff runs (night shift 3:13 AM, morning brief 7:35 AM, evening run 5:37 PM, Friday review) write every open item into `cos_queue` (migration 047): its title, why it matters, what happens on a yes, area, kind, sort (fire, decision, Friday batch, keys, FYI), rank, status, due date and the rest. Items carry fixed words and counts only, as in the Action Queue: no names, emails or phone numbers of bookers, families, athletes or applicants. A closed item keeps its row with its last status; nothing is deleted.
2. **The screen.** Today → Action Queue (`#queue`): fires first, then the top 5 decisions, the keys hour, the Friday batch, parked items and FYI. Today's Needs you shows one Action Queue card, and its count joins the app's badge. When the copy is more than a day old, the screen says so.
3. **Answers.** On an item (`#queue-item/ASK-n`): **Yes**, **No**, **Park** until a date (a week out unless he picks one, at most 90 days), **Back in the queue** for a parked item, **Done** for a keys item he did himself, or **Send the change** with his words. Each answer is a row in `cos_decisions`. One open answer per item: a new one replaces the one no run has taken yet, and **Take it back** withdraws it.
4. **Carrying answers over.** The next Chief of Staff run reads the open answers, applies each to the Action Queue as it would a decision made on the Claude page, then marks the answer taken with what happened.
5. **The hard rules hold.** An answer records Kyron's decision. It never sends, posts, spends, merges, deploys, deletes or touches consent by itself. An item with `chat_yes` (anything under the SOP's hard rules 1 to 6) still needs "yes ASK-n" in chat; the app says so on the item and when he taps Yes.
6. **Fire notifications.** Every 5 minutes the server sends a phone notification for a fire that no agent's message has named yet (`alerted_at`) and that it hasn't sent (`notified_at`), once. In quiet hours, 11 PM to 6 AM Eastern, only a Consent item goes (a takedown, or a safety note about a minor); anything else waits for 6 AM. The notification says the item's number and area, never its title. `COS_QUEUE_WORKER=off` turns this off.

## The API (`routes/cos-queue.js`)

| Call | What it does |
|---|---|
| `GET /api/cos-queue` | The open items in the screen's sections, the counts, when the copy was made and by which run. `set_up: false` before migration 047. |
| `GET /api/cos-queue/:ask` | One item, its open answer and its last answers. |
| `POST /api/cos-queue/:ask/decision` | `{ decision, note?, until? }`. `decision` is `yes`, `no`, `park`, `back`, `done` or `change` (which needs `note`). 409 on a closed item. |
| `POST /api/cos-queue/:ask/withdraw` | Takes back the open answer, if no run has taken it. |

## The agents' side

The Chief of Staff runs use the Supabase connector's `execute_sql` on project `ckaocyldpvypegwbyahh`. Today their rules make that project read only; this needs Kyron's yes to one exception: **insert and update on `cos_queue`, and update of `taken_at`, `taken_by` and `taken_result` on `cos_decisions`. Nothing else, and never a delete.**

**1. Carry answers over first** (morning brief, evening run, night shift, Friday review):

```sql
select id, ask, decision, note, until, decided_at from public.cos_decisions
where taken_at is null and withdrawn_at is null order by decided_at;
```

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
insert into public.cos_queue (ask, title, detail, action, area, kind, sort, rank, status, mode, chat_yes, undoable, money, minor, due, source_url, note, held_until, item_created_at, synced_at, synced_by, alerted_at)
values ($$ASK-25$$, $$Tampa stop: 0 of 2 crew$$, $$…$$, $$…$$, 'Pylon / GFS', 'Decision', 'fire', 1, 'waiting', 'ask', false, true, null, false, '2026-12-19', null, $$Sort: Fire$$, null, '2026-12-03T14:00:00Z', now(), 'morning', null)
on conflict (ask) do update set
  title = excluded.title, detail = excluded.detail, action = excluded.action, area = excluded.area, kind = excluded.kind,
  sort = excluded.sort, rank = excluded.rank, status = excluded.status, mode = excluded.mode, chat_yes = excluded.chat_yes,
  undoable = excluded.undoable, money = excluded.money, minor = excluded.minor, due = excluded.due, source_url = excluded.source_url,
  note = excluded.note, held_until = excluded.held_until, item_created_at = excluded.item_created_at,
  synced_at = now(), synced_by = excluded.synced_by,
  alerted_at = coalesce(public.cos_queue.alerted_at, excluded.alerted_at);
```

- `sort` comes from the item's "Sort: …" note (SOP v1.2): Fire → `fire`, Decision → `decision`, Friday batch → `batch`, Keys → `keys`, FYI → `fyi`. No sort yet: `decision`.
- `rank` is the night shift's ranking from `brief/night` (1 first), or null.
- `source_url` only when it's an `https://` link with no sign-in details in it; otherwise null.
- `alerted_at`: now, when this run's own message to Kyron named the item (the night shift's overnight alert, the fire check, the brief's Needs you). The app then won't notify about it again.
- `area` is one of the app's seven: TOJ Campaign, Subject Medias, Pylon / GFS, Digital Scouts, Creator Club, GoHighLevel, Company. An item filed under another area goes in as the nearest: "Pylon" or anything Pylon-related → `Pylon / GFS`, anything else → `Company`.
- Fit the app's limits: `title` at most 160 characters, `detail`, `action` and `note` at most 800, `kind` at most 40, `money` at most 40. Cut longer text at a word and end it with "…"; the full text stays in the Action Queue.
- Batch many items into one statement where the run can. One bad row fails the whole statement, so if a batch fails, copy those items one at a time and skip only the ones that still fail, naming them in the log.

The night shift (3:13 AM, every day) carries answers over and copies the queue too, so the copy stays fresh on weekends, when the morning brief and evening run don't run.

The fire check (6:07 AM) only reads `brief/night`; it doesn't touch these tables.

## Going live in order

1. **Fix Render billing** (ASK-22). The app's API runs on Render; until the service is back, nothing here loads.
2. **Migration 047** in Supabase (SQL editor). Safe to run twice. Before it, the screen says the queue isn't set up, and Today shows nothing for it.
3. **This app** (merge, then Render deploys). `COS_QUEUE_WORKER` needs no setting; `off` turns the notifications off.
4. **Kyron's yes to the agents' one exception** (above), then the Chief of Staff prompts gain the two steps. Until then the screen stays empty and says the copy is old.
5. **Notifications on** for Kyron's phone in the app (Team → Notifications), if they aren't already.
