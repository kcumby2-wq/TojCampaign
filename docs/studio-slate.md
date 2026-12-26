# The Slate in the Creative Studio

The day's social pieces for every lane, rated only by Kyron, inside the Studio: `/admin/agents.html#rate` (see `studio.md`). The old address, `/admin/slate.html`, sends you there. It replaces the review page of the TOJ Daily Slate. Finished films stay in their client room's Review tab; the Slate says how many wait there.

Code: `routes/studio-slate.js` (the API), `utils/studio-slate.js` (the rules), `public/admin/slate.js` and `slate.css` (its part of the Studio page), migrations `061_studio_slate.sql` and `062_studio_picks.sql`. Tests: `tests/social-slate.test.js`, `tests/social-slate-db.test.js`.

## What Kyron does there

| Tab | What it holds |
|---|---|
| To rate | Today's picks first, then the pool, best first (see `studio-picks.md`). What was set aside has its own filter. One piece at a time: Yes, Change it, No. The page says where a yes leads before he gives it. A piece with a fix note takes a second yes. Every answer can be undone. |
| Posting | What he posts himself, what's scheduled (with Pull it), what didn't post, what he sent back, and the last 30 days of posts. |
| Held back | Pieces that can't be made yet, grouped by why. |
| Consent | The footage index, one folder at a time: the folder with the most unmarked clips comes first, and a mark for a whole folder takes a second press. Only Kyron marks a clip, and agents cut only clips marked Consent on file or No athletes. |
| Settings | How many a day for each lane, how much of it comes to him, which account posts for which lane, and the posting times. |

## What a yes does

A yes changes the piece's status to `approved`. Nothing on this site posts. The slate's publisher picks the yes up at its next run and schedules the piece on the lane's account; a lane with no account stays his to post, and he marks it posted.

If the publisher has already read a yes, taking it back pulls the piece instead of quietly undoing it.

## How the agents get in

An agent makes a **slip**: 32 random bytes it keeps for the run. It stores only the slip's SHA-256 in `slate_slips` (through the database, which only Kyron's own connection can reach) and sends the slip itself in the `x-slate-slip` header. A slip lasts an hour, two at most.

With a slip an agent can:

- add a piece, or change one that's still waiting (`POST /api/slate/agent/pieces`, which answers with a place to put each file)
- score a waiting piece, the creative read (`POST /api/slate/agent/taste`), which only changes the order it comes to him in
- say how a post went, once Kyron has said yes
- keep the footage index current
- read Kyron's answers, consent marks and settings, and mark them read

It can't answer for him, change a piece he has answered, mark consent, or change his settings. The server refuses each of those, and the table refuses anything scheduled or posted without his yes.

## Between the Studio and the slate's record

The agents still work from the slate's own record (recipes, scripts, the footage index). A small script carries new pieces to the Studio and Kyron's answers back, three times a day. Each answer carries a stamp, so one he changes in between is read again.

## How a cut is made: look B

Every video cut from real footage comes out in look B, so a client's pieces match each other whoever or whatever made them.

1. **Cleared footage only.** Kyron marks the clip on the Consent page first.
2. **Real footage before slides.** A lane gets cuts until its unused moments run out, then slides.
3. **Pick a moment.** Seven seconds or so, starting 3.5 seconds before the peak.
4. **The cutter does the rest.** It takes the camera's flat log to a warm grade and matches the exposure from clip to clip. It follows the athlete with the crop, opens just before he moves, and ends before he leaves the picture. It replays the best second at half speed and ends on the lane's logo on black. The sound is the camera's own, at -14 LUFS with peaks under -1 dBTP. No words go on the picture, and footage that is already finished keeps its own colour.
5. **Look at it.** A sheet of stills: is he in the frame all the way through, does the colour look natural, can anything private be read, is the logo the right one?
6. **Save the recipe.** The cutter prints every choice it made. The same recipe gives the same film, byte for byte, which is how the publisher proves that what it posts is what Kyron approved.

A lane needs its logo as a .png in its Brand folder. Without one, its films end without a logo.
