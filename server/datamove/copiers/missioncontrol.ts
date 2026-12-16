// Mission Control → missioncontrol schema (docs/features/mission-control.md, "ProTech OS status"). Same table
// and column names (the app's lib/db/src/schema). Every answered question id is copied: `answered` is permanent
// and is what keeps a question Ben already answered hidden when Grok pushes it again.
// Not copied: the app's own `sessions` and `users` (ProTech OS login replaces them, D-30a). ProTech OS's own
// tables (state, sending, device_links) have no source.
import { mcAnswerAttempts, mcAnswered, mcQuestions, mcTasks } from '@shared/schema';
import { pick, type Copier } from '../types';

const QUESTION_COLUMNS = ['id', 'question_id', 'section', 'client', 'name', 'q', 'opts', 'sort_order', 'created_at'];
const ATTEMPT_COLUMNS = ['id', 'question_id', 'client', 'name', 'answer', 'text', 'attempt_no', 'status', 'http_status', 'error', 'created_at'];
const TASK_COLUMNS = ['id', 'title', 'client', 'priority', 'due', 'note', 'sort_order', 'created_at'];

export const missioncontrolCopier: Copier = {
  key: 'missioncontrol',
  label: 'Mission Control',
  envVar: 'SRC_MISSIONCONTROL_DATABASE_URL',
  ignoredTables: {
    sessions: 'Login sessions: ProTech OS login and device links replace them (D-30a, D-30b).',
    users: 'Replit login profiles, written at login and read nowhere else (A-MC-11).',
  },
  steps: [
    {
      key: 'answered',
      label: 'Answered questions',
      source: { table: 'answered', key: 'question_id', columns: ['question_id', 'answer', 'answered_at'] },
      target: mcAnswered,
      targetKey: 'question_id',
      transform: (row) => pick(row, ['question_id', 'answer', 'answered_at']),
    },
    {
      key: 'questions',
      label: 'Questions from Grok (latest push)',
      source: { table: 'questions', key: 'id', columns: QUESTION_COLUMNS },
      target: mcQuestions,
      transform: (row) => pick(row, QUESTION_COLUMNS),
    },
    {
      key: 'answer_attempts',
      label: 'Answer delivery attempts',
      source: { table: 'answer_attempts', key: 'id', columns: ATTEMPT_COLUMNS },
      target: mcAnswerAttempts,
      transform: (row) => pick(row, ATTEMPT_COLUMNS),
    },
    {
      key: 'tasks',
      label: 'Top tasks (latest push)',
      source: { table: 'tasks', key: 'id', columns: TASK_COLUMNS },
      target: mcTasks,
      transform: (row) => pick(row, TASK_COLUMNS),
    },
  ],
};
