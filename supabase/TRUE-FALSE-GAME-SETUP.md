# True or False session game

## Activate

1. In the existing Supabase project's SQL Editor, select the **postgres** role.
2. Run the **entire** `migration_true_false_game.sql` file, after the existing attendance migrations. It can be rerun without clearing games or votes.
3. Deploy the updated frontend normally. No new environment variables, dependencies, Edge Functions, Vercel functions, or Realtime publication changes are needed.

## Host a game

1. Open **Absence**, then an attendance session.
2. Click **True or False**. The host page is `/sessions/<session-id>/true-or-false` and requires an authenticated admin with the existing **Absence** permission. Direct links use the existing admin sign-in flow.
3. Select a person from the session roster, or click **Choose randomly**, then **Start round**. Random selection skips people already picked in this game. Manual selection allows someone to play again.
4. Copy the **Public voting link** and share it with the room. It has the form `https://www.roboticsai-ests.com/games/true-or-false/<random-token>`. Everyone uses this same link for subsequent rounds.
5. The selected person tells a story aloud. Guests choose **TRUE** or **FALSE**, and can change their choice until voting closes.
6. Click **Close voting**, then reveal **True** or **False**. Confirm the answer before it is shown publicly. Select another person to start the next round.
7. **End game** stops voting. History remains saved and the host can start another round later. **Back to session** returns to attendance without ending a game.

## Data and access

- Supabase is the source of truth. Games, rounds and votes persist across page refreshes.
- Three new tables (`true_false_games`, `true_false_rounds`, `true_false_votes`) have RLS enabled and no direct anonymous or authenticated table access. Only the scoped RPC functions access them.
- Host RPCs check the existing Absence permission, including rejecting a null permission result. Public RPCs require an unguessable game token and do not disclose the full roster, contact information, attendance notes, voter IDs, or any unrevealed answer.
- Public vote counts are hidden until voting closes. The host sees live counts. Pages refresh game state every four seconds while visible, with one read request in flight per page. A late polling response cannot overwrite a successful local action.
- Votes are anonymous, with a random browser ID stored locally. A database primary key guarantees one saved vote per **browser ID per round**; retrying or changing a choice updates that vote. This is a casual club activity, not verified one-person-one-vote: another browser or cleared storage creates a different identity. Anyone with the shared link can vote.
- Host commands and votes lock the same game row. Votes for an old/closed round are rejected; stale host commands cannot close or overwrite a newer round. Answers cannot be changed after reveal.
- Games never change attendance marks, registration status, warnings, or emails. Deleting an attendance session also removes its game, rounds and votes through foreign keys.
- Existing team and applicant data is reused from the session roster. No fake members or duplicate applicant records are created.

## Local verification

`node --test src/lib/trueFalseGame.test.js` checks route handling, anonymous identity, random selection, RPC parameters, vote acknowledgements, and errors. `npm run build` and `npm run lint` validate the frontend.

The optional `scripts/trueFalseGameDatabase.test.js` runs the migration and full lifecycle in an isolated local PostgreSQL instance using PGlite. Install `@electric-sql/pglite` in a temporary tools directory, set `RAI_GAME_PGLITE_MODULE` to that package's absolute `dist/index.js` path, and run `node --test scripts/trueFalseGameDatabase.test.js`. This is a verification tool only, not an application dependency. It covers SQL execution/idempotence, actual role grants, null/denied permissions, vote deduplication, privacy, stale rounds, revealing False, ending/restarting, and cascade deletion, without touching Supabase.
