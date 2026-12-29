import express from 'express';
import path from 'node:path';
import { createApp } from './app';
import { config } from './config';
import { catchUp } from './services/calendar';

const app = createApp();
if (config.isProduction) {
  // In production the same server also sends the web pages.
  const pages = path.resolve('dist/client');
  app.use(express.static(pages));
  app.use((_req, res) => res.sendFile(path.join(pages, 'index.html')));
}
// Finish any missed days now, then check every 10 minutes if a new day has started.
const dailyWork = () => catchUp().catch((error) => console.error('Daily work failed', error));
await dailyWork();
setInterval(dailyWork, 10 * 60_000);

app.listen(config.port, () => console.log(`Bank API is running on http://localhost:${config.port}`));
