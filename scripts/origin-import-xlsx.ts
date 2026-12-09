// Replaces the Origin catalog with Origin's master spreadsheet (the app's `pnpm import-xlsx`):
//   DATABASE_URL=... npx tsx scripts/origin-import-xlsx.ts "Origin_Speaker_Calculator_Updated_(6).xlsx"
import { readFile } from 'node:fs/promises';
import { closeDb, getDb } from '../server/db';
import { importOriginXlsx } from '../server/origin/xlsx-import';

const file = process.argv[2];
if (!file) throw new Error('Usage: npx tsx scripts/origin-import-xlsx.ts <spreadsheet.xlsx>');
console.log('Reading spreadsheet:', file);
const result = await importOriginXlsx(getDb(), await readFile(file), (line) => console.log(line));
await closeDb();
console.log(`Database now has ${result.speakers} speakers and ${result.amplifiers} amplifiers.`);
