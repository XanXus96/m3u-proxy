# m3u-proxy

## Deploy to Render

The repository includes a Render Blueprint in [`render.yaml`](./render.yaml).
Push the repository to GitHub, create a new **Blueprint** in the Render
dashboard, and connect the repository. Render will use `npm ci` to install
dependencies and `npm start` to launch the Node.js server.

The free web service may spin down after inactivity, so its first request after
sleeping can take longer. Streaming proxy traffic can also consume bandwidth;
check Render's current free-plan limits before using it heavily.

## Run as a Cloudflare Worker

Install dependencies and authenticate with Cloudflare:

```sh
npm install
npx wrangler login
```

Start the local Worker:

```sh
npm run worker:dev
```

Deploy it:

```sh
npm run worker:deploy
```

To follow deployed logs, run `npm run worker:tail`. Wrangler reads the Worker
entry point and default `ALLOWED_ORIGIN` and `REQUEST_TIMEOUT_MS` values from
[`wrangler.jsonc`](./wrangler.jsonc). Override these values with Cloudflare
Worker variables/secrets as appropriate for your deployment.

The existing Node.js server remains available with `npm start`.