# Action Queue

What needs Kyron, from every agent, at `/admin/action-queue.html` (staff sign-in). It replaces the queue the agents kept in a Claude artifact. Migration 047 holds the tables; `routes/action-queue.js` is the page's API; the rules are in `utils/action-queue.js`.

## Who writes what

| Who | Writes |
|---|---|
| Agents (through the Supabase connector, `execute_sql`) | New items, results (`done`, `held`, `failed`), the log, the brief, the agent's last run |
| The page (staff only) | Approve, decline, undo a decision; the autonomy switches and the money limit |

The page can't create items or set results, and the agents never set `approved` or `declined`: only Kyron decides.

## For agents

Put untrusted text (from emails, pages, files) in dollar quotes with the tag `$aq$`. If the text itself contains `$aq$`, pick another tag, such as `$aq2$`. Never build a statement by pasting text inside single quotes.

Add an item. Its name is `ASK-` and its id:

```sql
insert into public.action_queue (title, detail, action, area, kind, mode, chat_yes, undoable, money, minor, due, source, draft, created_by)
values ($aq$Send the crew brief for Tampa$aq$, $aq$Under 60 words: what changes if he says yes, the cost, why, and whether it can be undone.$aq$,
        $aq$Reply 'yes ASK-N' to send the draft as it stands.$aq$, 'Pylon / GFS', 'Email', 'always', true, false, null, false, '2026-12-19',
        'https://claude.ai/artifact/…', null, 'Pylon stops agent')
returning id;
```

Before adding one, look for an open item on the same subject and update it instead:

```sql
select id, title, status from public.action_queue where status in ('waiting', 'held', 'approved') and area = 'Pylon / GFS' order by created_at desc limit 50;
```

Read what Kyron approved since your last run, and record the result:

```sql
select * from public.action_queue where status = 'approved' and result_at is null order by decided_at;
update public.action_queue set status = 'done', result = $aq$Sent Dec 12, 9:10 AM.$aq$, result_at = now() where id = 26 and status = 'approved';
```

Add a note without deciding (park, nudge, "Autopilot suggests dropping this"):

```sql
update public.action_queue set note = $aq$Parked until Jan 5.$aq$, status = 'held' where id = 10 and status in ('waiting', 'held');
```

Log what you did without asking, and write the brief:

```sql
insert into public.action_log (day, area, what, created_by)
values ((now() at time zone 'America/New_York')::date, 'Company', $aq$Autopilot: nothing new.$aq$, 'Skill autopilot');

insert into public.action_briefs (run, headline, lines)
values ('morning', $aq$Tampa still has 0 of 2 crew.$aq$, $aq$[{"area":"Pylon / GFS","text":"Tampa Dec 19: 0 of 2 crew (ASK-25).","tone":"action"}]$aq$::jsonb);
```

Read the switches, and record the last run:

```sql
select value from public.action_settings where key = 'autonomy';
insert into public.action_settings (key, value) values ('agent', jsonb_build_object('lastRun', now(), 'lastRunKind', 'morning'))
on conflict (key) do update set value = excluded.value;
```

Fields: `mode` is `always` for anything that sends, posts, moves money, involves someone under 18, deletes, or changes a setting or a live site; otherwise `ask`. `chat_yes` means Kyron also says yes in the Chief of Staff chat. `undoable` is `true`, `false` or null when unknown (only `true` can be approved in a batch). `tone` in a brief line is `clear`, `action`, `blocked` or `info`.

## What never goes in

- A password, a key or a token.
- A player's name, age, school or contact details.
- Pylon's CRM records: no club, coach or contact from Pylon's Pipedrive. Write "1 handoff ready: see the Pipedrive task" instead.

## Moving from the artifact

1. Merge, and let Render and Vercel deploy.
2. Run migration 047 on the TOJ Supabase project.
3. Export the artifact's `queue`, `log`, `brief/latest` and `settings/autonomy`, then `node scripts/import-action-queue.js export.json > import.sql` and run `import.sql` once. Keep the export and the SQL out of this repository. Items from the Pylon Pipedrive agent stay behind.
4. Switch each agent's queue steps to the SQL above, the same day, so nothing lands in the old queue.
5. Leave the artifact as it is for a week to compare, then retire it.
