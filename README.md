# m3u-proxy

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