# Partner Secret Santa

A Secret Santa for the shop, behind a simple username and password login.

- **Everyone** gets a username and password from the organizer, and picks their own password at first sign-in.
- **Each partner edits only their own wishlist.** No one else can change it, the organizer included.
- **After the draw**, each partner sees exactly one other person: who they are buying for, and that person's
  wishlist (read-only). It is hidden behind a "Reveal" button so nobody sees it over your shoulder.
- **Nobody can see who drew whom** through the site, not even the organizer. The organizer is a participant too.

Built on the same stack as `Wishlist-Birthday` (Cloudflare Worker + D1 database). No Cloudflare Access needed:
the Worker handles logins itself.

## How it works

- Passwords are stored only as salted PBKDF2-SHA256 hashes (never the password itself).
- A login sets a random session cookie (`HttpOnly`, `SameSite=Strict`, `Secure` on https, 7 days). Only a hash of it is stored.
- Five wrong passwords for a username locks that username for 15 minutes (so it also stops guessing, but means someone
  who keeps typing the wrong password can lock out a partner for a while; resetting their password clears it).
- Every page except the login page requires a session. Every API call checks who you are.
- The draw shuffles everyone into one circle, and each person buys for the next one. Nobody draws themselves, and nobody
  gets stuck in a two-person swap.

**Honest limit:** the matches live in the database. Whoever owns the Cloudflare account can read the `assignments` table
in the D1 console. The website never shows it to anyone.

## Run it locally

```sh
npm install
npm run db:migrate:local
printf 'ADMIN_USERNAME=organizer\nADMIN_PASSWORD=pick-something-here\n' > .dev.vars   # never committed
npm run dev                          # http://localhost:8787
npm test                             # 25 checks: permissions, login, the draw, and the pages in a real browser
```

## Deploy

1. **Database**
   ```sh
   npx wrangler d1 create sbux-secsanta
   ```
   Paste the printed `database_id` into `wrangler.jsonc`, then create the tables:
   ```sh
   npx wrangler d1 migrations apply DB --remote
   ```

2. **Your organizer login** (stored as secrets, not in the repo):
   ```sh
   npx wrangler secret put ADMIN_USERNAME     # e.g. your first name
   npx wrangler secret put ADMIN_PASSWORD     # a temporary password
   ```
   The first time you sign in with these, the site creates your account and makes you choose a real password.
   After that the secrets are no longer used (you can delete them).

3. **Deploy**: `npm run deploy` (or connect the repo under Workers & Pages). You get a `*.workers.dev` address,
   or add a custom domain in the dashboard.

## Running the Secret Santa

1. Sign in as the organizer and **add every partner** (name + username). Each gets a temporary password,
   shown once. Send it to them privately. They choose their own at first sign-in.
2. Everyone adds gifts to their wishlist.
3. When everyone is added, press **Draw names** (needs at least 3 people).
4. Partners sign in, press **Reveal my match**, and shop.

Things that come up:

| Situation | What to do |
| --- | --- |
| Someone forgot their password | **Reset password** next to their name. Give them the new temporary one. |
| Someone joins after the draw | The table shows they have no match. Press **Draw again** (everyone gets a new match). |
| Someone leaves after the draw | **Remove** them. This cancels the draw, so draw again. |
| Draw again | Everyone gets a *new* match, so tell people to check again. |
| Locked out after wrong passwords | Wait 15 minutes, or have the organizer reset their password. |
| You forgot your own organizer password | Re-set the `ADMIN_*` secrets, delete your row in the D1 console (`DELETE FROM users WHERE is_admin = 1`), and sign in again. |
