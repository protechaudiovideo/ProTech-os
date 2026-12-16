// Files: the daily trash job (docs/features/files.md, FIL-044). Empties what has been in the trash for 30 days and
// uploads that never finished, with their stored files.
import { TRASH_DAYS } from '@shared/drive';
import { registerJob } from '../platform/jobs';
import { emptyTrash } from './service';

registerJob({
  name: 'drive-trash',
  schedule: '29 8 * * *',
  leaseSeconds: 300,
  async run({ db }) {
    const out = await emptyTrash(db, new Date(Date.now() - TRASH_DAYS * 86_400_000));
    return `Removed ${out.files} file(s) and ${out.folders} folder(s) from the Files trash.`;
  },
});
