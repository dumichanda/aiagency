/**
 * The API for the three apps + dashboard. Route groups live in src/routes/
 * (auth, girl, client, owner); this file only assembles them.
 */
import { Router } from 'express';
import { authRoutes } from './routes/auth.js';
import { girlRoutes } from './routes/girl.js';
import { clientRoutes } from './routes/client.js';
import { ownerRoutes } from './routes/owner.js';

export { verifyInitData } from './routes/shared.js';

export function apiRouter() {
  const r = Router();
  authRoutes(r);
  girlRoutes(r);
  clientRoutes(r);
  ownerRoutes(r);
  return r;
}
