# Deploy Electric Eden

The application runs with `npm start` and exposes `/health` for health checks.

## Existing Render deployment

- Keep the production service connected to the main branch. Test changes on a development branch first.
- Use `npm ci` to install dependencies and `npm start` to launch the server.
- Keep `NODE_ENV=production`, `ADMIN_PASSWORD`, `SESSION_SECRET` and `DATA_DIR` configured in the service environment.
- Confirm that `DATA_DIR` points to the existing persistent disk. Do not replace or delete the live SQLite database or uploads directory.
- Back up the database and uploads before deploying. Use a SQLite-consistent backup or stop writes before copying database files.
- Run one application instance with the persistent SQLite database. Use HTTPS for webmaster login and API writes.
- After deployment, check the homepage, webmaster login, uploads, moderation and persisted data.

The included railway.toml is legacy Railway configuration and is not used by Render. If deploying on Railway instead, mount a persistent volume, set DATA_DIR to its mount path and configure the same environment variables.

## Secrets and files

Do not commit .env, node_modules, data or logs. Generate a private session secret with:

```sh
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

The application checks basic image signatures and upload sizes; this is not a professionally audited production platform. Add more robust image processing and abuse controls if traffic grows.
