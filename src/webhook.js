import express from 'express';
import path from 'node:path';
import { config, ROOT } from './config.js';
import { apiRouter } from './api.js';

export function createApp(onEvolutionEvent) {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/health', (_req, res) =>
    res.json({ ok: true, service: 'agency-agent', time: new Date().toISOString() }),
  );

  // Evolution API v2 webhook (secret in the path)
  app.post(`/evolution/${config.webhookSecret}`, (req, res) => {
    res.status(200).json({ received: true });
    setImmediate(() => {
      Promise.resolve(onEvolutionEvent(req.body)).catch((err) =>
        console.error('[webhook] handler error:', err),
      );
    });
  });

  // Dashboard API + static apps
  app.use('/api', apiRouter());
  app.use('/app', express.static(path.join(ROOT, 'public'), { index: 'app.html' }));
  app.get('/girl', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'girl.html')));
  app.get('/client', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'client.html')));
  app.get('/', (_req, res) => res.redirect('/app'));
  // brand assets: icons + PWA manifests
  app.use(express.static(path.join(ROOT, 'public')));

  app.use((err, _req, res, _next) => {
    console.error('[http] error:', err.message);
    res.status(400).json({ error: err.message });
  });

  return app;
}
