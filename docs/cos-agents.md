# The Agents room

Step 2 of the TOJ OS blueprint. One list of every agent that works for Kyron: what it's for, its schedule, what it does alone, what it asks him first, what it never does, and how its last run went. Agents that failed or missed a run come first.

- **App:** Rooms → Agents → All agents (`#agents`, one agent at `#agent/<id>`). Staff only, like the Action Queue.
- **Admin site:** the rooms bar → Agents → All agents.
- **API:** `GET /api/cos-agents` and `GET /api/cos-agents/:id` (`routes/cos-agents.js`), read only.
- **Rules:** `utils/cos-agents.js`. A scheduled agent *needs a look* (two runs in a row failed, or one did and it doesn't run again within eight days), *failed once, runs again* (nobody is asked yet), *late* (on, and already more than 2 hours overdue when the sync last looked), *hasn't run yet*, *running fine*, *paused* or *deleted*. The list is *stale* when the sync hasn't written in 36 hours.
- **Table:** `cos_agents`, migration `051_cos_agents.sql`. Migration `062_studio_picks.sql` adds `fails`, the failed runs in a row, counted by the table itself: the sync doesn't write it. Service role only. Rows are never deleted.

## Two kinds of agent

| Kind | Rows written by | Example |
| --- | --- | --- |
| `scheduled` | the **Agents room sync** scheduled task, three times a day | Night shift, Slate run A, Footage librarian |
| `console` | migration 051 (seeded); the sync never touches them | TOJ Agents, Hooks Agents, Studio Kits |

## The sync's contract

The **Agents room sync** is a Claude scheduled task that runs at 2:47 AM, 10:47 AM and 4:47 PM Eastern. The night run does everything below; the two daytime runs only refresh each task's schedule, state and last run. Each run:

1. Lists every scheduled task on Kyron's account (`list_triggers`, following `next_cursor` until it ends).
2. For each one, upserts a `cos_agents` row with `id` set to the task's id (`trig_…`) and `kind` set to `scheduled`, plus:
   - `name`;
   - `schedule`: the cron in plain words, in Eastern time ("Weekdays 7:35 AM");
   - `area`: the business it works for, from its instructions;
   - `state`: `on` or `paused`;
   - `notifies`: true when push is on;
   - `last_run_at`, `last_status` (`ok`, `failed` or `running`), `next_run_at` and `synced_at`;
   - `job`, `alone`, `asks` and `never`: one plain line each, under 300 characters, read from the task's instructions.
3. Sets `state = 'gone'` on every `scheduled` row whose task no longer exists.
4. Writes one line to the Action Queue log: how many agents, how many failed or late.
5. Adds an Action Queue item only when two different runs of an agent failed in a row, or it is late. Four or more new failures at once share one item, because they have one cause. It never fixes, pauses or edits a task.

The sync writes no instructions, links, document ids, keys, or names of people (athletes, families, clients) into the table. It writes only `cos_agents`: no other table, and no deletes. Kyron approves that write separately; until he does, the sync only logs.

## Go-live order

1. Merge the PR.
2. Apply migration 051 (Kyron's yes). The room shows the five consoles at once.
3. Create the Agents room sync task and let it run once. The room fills with the scheduled agents.
