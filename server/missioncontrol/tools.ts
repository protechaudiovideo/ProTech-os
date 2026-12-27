// The bot-readable task board is separate from the people-only question feed.
// None of these tools answer questions, trigger a sync or replace the entire board.
import { z } from 'zod';
import { tasksPushBody } from '@shared/missioncontrol/api';
import { audit } from '../core/audit';
import { badRequest, HttpError } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { listVersionedTasks, scheduleTask } from './store';

// Match the route's MC-010 rule. DB exceptions can contain private data.
async function privateResult<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(500, 'Mission Control task request failed.');
  }
}

const fields = tasksPushBody.shape.tasks.element.shape;

registerTool({
  name: 'missioncontrol_list_tasks', module: 'missioncontrol', access: 'read', strictInput: true,
  description: 'Find Mission Control top tasks by exact taskId or title/client substring, sorted by priority, due date and board order. Returns each active task’s opaque version for scheduling or an explicit version-checked completion by the authenticated feed producer. Excludes private questions, answers and Inbox decisions.',
  input: {
    taskId: fields.id.optional(), q: z.string().trim().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(100).optional(), offset: z.number().int().min(0).max(500).optional(),
  },
  handler: ({ taskId, q, limit = 25, offset = 0 }, { db }) => privateResult(async () => {
    const feed = await listVersionedTasks(db);
    const needle = q?.toLowerCase();
    const rows = feed.tasks.filter(t => (!taskId || t.id === taskId) &&
      (!needle || t.title.toLowerCase().includes(needle) || t.client?.toLowerCase().includes(needle)));
    return {
      tasks: rows.slice(offset, offset + limit), total: rows.length, nextOffset: offset + limit < rows.length ? offset + limit : null,
      last_tasks_push_at: feed.last_tasks_push_at,
    };
  }),
});

registerTool({
  name: 'missioncontrol_update_task', module: 'missioncontrol', access: 'write', strictInput: true, tokenOnly: true,
  description: 'Change one existing board task’s priority (1 highest to 99) or due date (ISO date or timestamp with offset, null clears). Use taskId and expectedVersion from missioncontrol_list_tasks. Read back on conflict. Partial feed pushes retain this edit. Only a newer version-checked edit or explicit completion can change it.',
  input: {
    taskId: fields.id, expectedVersion: z.string().regex(/^[a-f0-9]{64}$/),
    priority: fields.priority.optional(), due: fields.due,
  },
  handler: ({ taskId, expectedVersion, ...change }, { db, req }) => privateResult(async () => {
    if (change.priority === undefined && change.due === undefined) throw badRequest('Specify priority or due.');
    return db.transaction(async tx => {
      const { before, task, changed } = await scheduleTask(tx, taskId, expectedVersion, change);
      if (changed) await audit(tx, req, {
        module: 'missioncontrol', action: 'task.scheduled', entity: 'task', entityId: taskId,
        before: { priority: before.priority, due: before.due }, after: { priority: task.priority, due: task.due },
      });
      return { changed, task };
    });
  }),
});
