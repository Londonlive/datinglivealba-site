# DATING LIVE: ALBA website

Static site (HTML, CSS, JS). Deployed on Vercel from this repository.

- `index.html` home: events, matchmaking games, coaching, courses, tours, booking
- `matchinggames.html` + `api/game.js` Match Up, a live question game for 2, 4 or 6 players (real time)
- `blog.html`, `about.html`, `profile.html`
- `site.css` themes and shared styles, `site.js` themes, cart and forms

Set `FORM_ENDPOINT` (Formspree) and optionally `CHECKOUT_URL` at the top of `site.js`.

## Match Up game: server database (optional, recommended)

Without the database the game still works: it runs peer-to-peer, with the host's phone running the game (the host keeps the page open) and the other phones connecting to it through a free public live relay (MQTT over secure WebSockets, no account needed). With the database connected the game runs on the server instead.


The game keeps rooms in a free Upstash Redis database.
In Vercel: Project → Storage → Create / Connect → "Upstash for Redis" (free plan) → connect it to this project, then redeploy.
Vercel adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`) automatically. Rooms expire after 8 hours.
