import { existsSync } from 'node:fs';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/protech_os_test';
process.env.SETUP_TOKEN = 'test-setup-token-0123456789abcdef';
process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 42).toString('base64');
process.env.CRON_SECRET = 'test-cron-secret-0123456789';
process.env.LOCAL_FILES_DIR = '.tmp/test-files';
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
// Sign's Word → PDF tests need Chromium: this machine keeps it at a fixed path; CI uses Playwright's own.
if (!process.env.PW_CHROMIUM_PATH && existsSync('/opt/pw-browsers/chromium')) process.env.PW_CHROMIUM_PATH = '/opt/pw-browsers/chromium';
