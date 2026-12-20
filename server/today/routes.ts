// GET /api/today (TOD-001): the signed-in person's Today cards, built by the providers they may see.
import { Router } from 'express';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { loadToday } from './registry';
import './providers';
import './money-providers';
import './tools';

export function todayRoutes(db: Db) {
  const r = Router();
  // @mcp core_today
  r.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await loadToday(db, currentPrincipal(req)));
  });
  return r;
}
