// GET /api/today (TOD-001): the signed-in person's Today cards, built by the providers they may see.
import { Router } from 'express';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { loadToday } from './registry';
import { proposalConversations, recordConversation } from './conversations';
import { qualityExamples, addExample } from './standards';
import { easternDate } from '@shared/today';
import './providers';
import './money-providers';
import './field-actions';
import { canOpenOperations, operationsReview } from './operations';
import './tools';
import { setEquipmentDeadlines } from './equipment-deadlines';

export function todayRoutes(db: Db) {
  const r = Router();
  // @mcp core_today
  r.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const p=currentPrincipal(req);
    const [view, owner] = await Promise.all([loadToday(db,p), canOpenOperations(db,p).catch(()=>false)]);
    res.json(owner ? {...view,canReviewOperations:true} : view);
  });
  // @mcp core_operations_review
  r.get('/operations', async (req,res) => {
    res.set('Cache-Control','private, no-store');
    res.json(await operationsReview(db,currentPrincipal(req),req.query));
  });
  // @mcp proposals_conversations
  r.get('/conversations', async (req, res) => {
    res.set('Cache-Control','private, no-store').json(await proposalConversations(db,currentPrincipal(req),easternDate()));
  });
  // @mcp proposals_record_conversation
  r.post('/conversations', async (req, res) => {
    res.json(await recordConversation(db,currentPrincipal(req),req,req.body));
  });
  // @mcp projects_quality_examples
  r.get('/quality', async (req, res) => {
    res.set('Cache-Control','private, no-store').json(await qualityExamples(db,currentPrincipal(req)));
  });
  // @mcp skip A signed-in project manager must personally attest to the example.
  r.post('/quality', async (req, res) => {
    res.json(await addExample(db,currentPrincipal(req),req,req.body));
  });
  // @mcp projects_set_equipment_deadlines
  r.post('/equipment-deadlines', async (req, res) => {
    res.json(await setEquipmentDeadlines(db, currentPrincipal(req), req, req.body));
  });
  return r;
}
