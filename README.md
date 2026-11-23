# Holiday Headquarters

The shop's Christmas site, behind a simple username and password login. The homepage counts down to Christmas
and links to each section:

| Address | What's there | File |
| --- | --- | --- |
| `/` | Christmas homepage with the countdown | `public/index.html` |
| `/secret-santa` | Secret Santa assignments and wishlists | `public/secret-santa/` |
| `/12-days` | 12 Days of Christmas | `public/12-days/index.html` |
| `/brewonce` | Brewoncé's updates | `public/brewonce/index.html` |
| `/announcements` | Workplace announcements | `public/announcements/index.html` |
| `/gallery` | Christmas pictures and memories | `public/gallery/index.html` |
| `/legal/` | Privacy, terms, cookie, data retention and data deletion policies | `public/legal/` |

Every page, the login page included, shares one cozy Christmas coffee-shop theme in `public/style.css`. The colors
live at the top of that file. The countdown is `public/countdown.js` (it counts to midnight on December 25 in each
viewer's own time zone).
The site's security headers (`public/_headers`) block inline `<script>` and `<style>`, so put scripts and styles in their own files.

**Only Secret Santa needs a sign-in.** The homepage and the other section pages are public to anyone with the link (search
engines are asked not to list them), so never put anything private outside `public/secret-santa/`. Opening Secret Santa
while signed out goes to the login page and then straight back. Someone signing in with a temporary password is asked to
choose their own first.

## Secret Santa

- **Everyone** gets a username and password from the organizer, and picks their own password at first sign-in.
- **Each partner edits only their own wishlist.** No one else can change it, the organizer included.
- **After the draw**, each partner sees exactly one other person: who they are buying for, and that person's
  wishlist (read-only). It is hidden behind a "Reveal" button so nobody sees it over your shoulder.
- **Gift budget:** the organizer can set one (like "$25") and everyone sees it on their page.
- **"Don't match these two" rules:** the organizer can keep two people from drawing each other (couples, or people who
  already swap gifts). Partners never see the rules.
- **Nobody can see who drew whom** through the site, not even the organizer. The organizer is a participant too.

Built on the same stack as `Wishlist-Birthday` (Cloudflare Worker + D1 database). No Cloudflare Access needed:
the Worker handles logins itself.

## How it works

- Passwords are stored only as salted PBKDF2-SHA256 hashes (never the password itself).
- A login sets a random session cookie (`HttpOnly`, `SameSite=Strict`, `Secure` on https, 7 days). Only a hash of it is stored.
- Five wrong passwords for a username locks that username for 15 minutes (so it also stops guessing, but means someone
  who keeps typing the wrong password can lock out a partner for a while; resetting their password clears it).
- Only Secret Santa (`/secret-santa/`) and the API require a session. Every API call checks who you are.
- Once a day (09:17 UTC) the Worker deletes expired sessions and failed-login records older than 15 minutes, which hold
  IP addresses and typed usernames. Removing a partner deletes their account, wishlist, sessions, rules and failed-login records at once.
- The draw picks a random match for everyone. Nobody draws themselves or someone on their "don't match" list, and it avoids
  two-person swaps (A buys for B and B buys for A) whenever the rules allow. If your rules make a draw impossible
  (for example, one person ruled out against everyone), it tells you instead of drawing.

**Honest limit:** the matches live in the database. Whoever owns the Cloudflare account can read the `assignments` table
in the D1 console. The website never shows it to anyone.

## Run it locally

```sh
npm install
npm run db:migrate:local
printf 'ADMIN_USERNAME=organizer\nADMIN_PASSWORD=pick-something-here\n' > .dev.vars   # never committed
npm run dev                          # http://localhost:8787 (Secret Santa is at /secret-santa)
npm test                             # 42 checks: permissions, login, the draw, budget, rules, policies, cleanup, and the pages in a real browser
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

3. **Deploy**: `npm run deploy` (or connect the repo under Workers & Pages). You get the address
   `holiday-hq.<your-subdomain>.workers.dev` (the Worker's `name` in `wrangler.jsonc`), or add a custom domain in the dashboard.

### Renaming the Worker

The Worker used to be called `sbux-secsanta`. The name is part of the web address, so it is now `holiday-hq`. On a
Cloudflare account that still has the old Worker, do this once:

1. In the Cloudflare dashboard, open **Workers & Pages**, then the `sbux-secsanta` Worker, then **Settings**, and change
   its name to `holiday-hq`. It stays the same Worker, with the same database connection and secrets. The address
   changes to `holiday-hq.<your-subdomain>.workers.dev`. Open the old address afterwards to check it no longer works.
2. Then deploy this version (merge it, or run `npm run deploy`).

If you deploy with `npm run deploy` before renaming, Cloudflare creates a **second** Worker called `holiday-hq`.
The old `sbux-secsanta` Worker keeps running at the old address and reads the same database. Delete it with
`npx wrangler delete --name sbux-secsanta`.

Also check **Your subdomain** on the Workers & Pages overview page. It is the middle part of every `workers.dev` address, so
make sure it doesn't name the company either.

## Running the Secret Santa

1. Sign in as the organizer and **add every partner** (name + username). Each gets a temporary password,
   shown once. Send it to them privately. They choose their own at first sign-in.
2. Everyone adds gifts to their wishlist.
3. When everyone is added, press **Draw names** (needs at least 3 people).
5. Partners sign in, press **Reveal my match**, and shop.

## Policies

`public/legal/` holds the Privacy Policy, Terms of Service, Cookie Policy, Data Retention Policy and Data Deletion Policy,
plus an index page at `/legal/`. Anyone can read them without signing in. Every page's footer links to them, and the login
page says that signing in means you are 16 or older and agree to the Terms.

The site is for the holiday events among coworkers at the store, and is run by one employee on their own, not by the
company. The policies and every page's footer say so ("Unofficial and employee-run. Not affiliated with or endorsed by
our employer."). Keep it that way: no company logos or branding, no company or customer information, and no official
work announcements (schedules, pay, policies) on the site.

They describe what the code does today, so **keep them in step with it**. If a change collects something new, adds a
cookie, a provider or an outside script, or changes how long anything is kept, update the policy pages and their
"last updated" date in the same change.

The policies make promises the organizer has to keep by hand:

- **Requests.** People ask the organizer to see, fix or delete their data. Answer within 45 days (the policies say
  deletions usually happen within 7). Remove someone with **Remove** in the organizer panel.
- **Photos.** Only post photos of people who are OK with it, and take one down when asked.
- **End of season: delete everything by January 31.** Run this, and remove any photos and posts from `public/` and redeploy:
  ```sh
  npx wrangler d1 execute DB --remote --command "DELETE FROM assignments; DELETE FROM exclusions; DELETE FROM items; DELETE FROM sessions; DELETE FROM login_failures; DELETE FROM settings; DELETE FROM users;"
  ```
  That deletes the organizer's account too. To use the site again next year, set `ADMIN_USERNAME` and `ADMIN_PASSWORD`
  again (see Deploy) and sign in with them. Cloudflare's automatic database history (Time Travel) keeps deleted data
  for up to 30 days, which the policies already say.

## Updating a live site

When a change adds a file to `migrations/` (the budget and rules did), apply it **before** deploying:

```sh
npx wrangler d1 migrations apply DB --remote
npm run deploy
```

Migrations only add things, so the old version keeps working until the new one is deployed.

Things that come up:

| Situation | What to do |
| --- | --- |
| Someone forgot their password | **Reset password** next to their name. Give them the new temporary one. |
| A rule added after the draw | It does not change the current draw. It applies the next time you draw. |
| Someone joins after the draw | The table shows they have no match. Press **Draw again** (everyone gets a new match). |
| Someone leaves after the draw | **Remove** them. This cancels the draw, so draw again. |
| Draw again | Everyone gets a *new* match, so tell people to check again. |
| Locked out after wrong passwords | Wait 15 minutes, or have the organizer reset their password. |
| You forgot your own organizer password | Re-set the `ADMIN_*` secrets, delete your row in the D1 console (`DELETE FROM users WHERE is_admin = 1`), and sign in again. |
