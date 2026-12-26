# The day's picks and the line

The Studio is built so the agents do the work and Kyron does the two things only he can: say yes, and mark consent. This page covers how his part is kept small, and how the page shows where work is stuck.

Code: `utils/studio-pick.js` (the picks), `utils/studio-line.js` (the line), migration `062_studio_picks.sql`. Tests: `tests/studio-pick.test.js`.

## His part

Each morning the agents make new pieces. Out of everything waiting, the Studio picks a few (six, unless he changes it). Those, plus one folder of footage to mark, are his whole part. The strip at the top of `#now` has one frame for each, and it fills in as he answers.

- **One at a time:** the piece, why it was picked, and Yes, Change it or No.
- **Contact sheet:** every pick with every slide in view, a tick box for each, and one yes for the ticked ones. Nothing is ticked for him. A piece with a fix note can't be on it, and each yes is saved on its own piece with his name and the time.

The set holds still all day. A piece that comes in after 7:30 AM Eastern waits for the next morning, unless the day is short.

## How a pick is made

Points, highest first:

| What | Points |
|---|---|
| The creative read: an agent's score for how well the piece fits his taste | up to 60; 30 while there's none |
| His own answers to pieces like it | up to about 25 either way |
| Real footage | 22 |
| A yes posts it by itself | 8 |
| How fresh it is | up to 6 |

Then variety. No more than a third of the day comes from one lane, and no more than two thirds would be left for him to post by hand. Two pieces that say the same thing never come together. When too little is waiting, the lane and by-hand limits loosen.

**Set aside** means it stays out of his picks: its check asks for a fix, its files haven't come in, the creative read put it under 40, it has waited longer than 21 days, or it says the same as another. Nothing is deleted, and each one says why.

A pick is only an order. It never answers for him, and nothing goes out without his yes.

## How it learns

Each answer counts: a yes is 1, a change is a half, a no is 0. The Studio compares his answers by lane and by kind (cuts of footage, carousels, single pictures) and leans toward what he says yes to. A few answers move the order a little; many move it a lot. Today's answers count from tomorrow.

## The line

Ten steps from footage to a post: Footage in, Consent, Find moments, Write, Make, Check, Pick, Your yes, Post, Learn. The bar over each step is blue where agents do it, gold where he does, and both where a lane still has no account to post from. The numbers cover the last seven days, except the ones that say otherwise.

One step at most is marked **Piling up here**: his yes, when more is made than answered; then posts waiting for his hands; then footage nobody has marked.

## Teaching it

To run this for another client: give them a lane, an account to post from, and a logo in their Brand folder. Mark their footage. Answer the picks every day for two weeks, with a line on why when it's a no. After about twenty answers the picks start to look like the person giving them.
