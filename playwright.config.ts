import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 5179); // parallel work can use its own port and E2E_DATABASE_URL
export const E2E_DB = process.env.E2E_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/protech_os_e2e';

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `npx tsx tests/e2e/prepare-db.ts && npx vite build --logLevel warn && SERVE_BUILT=1 PORT=${PORT} npx tsx server/index.ts`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      NODE_ENV: 'test',
      ...(process.env.CONNECT_TEST_PROVIDERS === '1' ? {
        CONNECT_ENABLED: 'true', CONNECT_ALLOWED_EMAILS: 'admin@e2e.test,pm@e2e.test',
        CONNECT_HOST_EMAILS: 'admin@e2e.test', CONNECT_TEST_PROVIDERS: '1',
        CONNECT_PRIVATE_ROUTING: 'true', CONNECT_RETENTION_DAYS: '30',
        FIREFLIES_WEBHOOK_SECRET: 'connect-e2e-local-only-key', OUTBOUND_ENABLED: 'false',
      } : {}),
      DATABASE_URL: E2E_DB,
      SETUP_TOKEN: 'e2e-setup-token-0123456789abcdef',
      LOCAL_FILES_DIR: '.tmp/e2e-files',
      // A fixed test-only key; real keys live in Vercel.
      DATA_ENCRYPTION_KEY: 'ZTJlLXRlc3Qta2V5LW5vdC1zZWNyZXQtMDEyMzQ1Njc=',
      // Mission Control needs a webhook address to accept answers; OUTBOUND_ENABLED stays off, so nothing is sent
      // and answers are held (an .invalid host could never be reached anyway).
      GROK_WEBHOOK_URL: 'https://grok.invalid/mission-control',
      GROK_WEBHOOK_KEY: 'e2e-placeholder-not-a-key',
      // Account Balances reads the local fake distributor sites this server serves (tests/fake-portals), with
      // made-up logins; real sites are never reached. Paying stays off (OUTBOUND_ENABLED is not set).
      BALANCES_FAKE_PORTALS: '1',
      BALANCES_TEST_PORTALS_URL: `http://127.0.0.1:${PORT}/__fake-portals`,
      BALANCES_TEST_TIME_SCALE: '0.05',
      SNAPAV_USERNAME: 'dealer@protech.test', SNAPAV_PASSWORD: 'fake-portal-pass-1',
      SNAPONE_USERNAME: 'dealer@protech.test', SNAPONE_PASSWORD: 'fake-portal-pass-1',
      ORIGIN_USERNAME: 'dealer@protech.test', ORIGIN_PASSWORD: 'fake-portal-pass-1',
      // Integrations page: a placeholder Slack token so Slack can show "Connected". OUTBOUND_ENABLED is off, so a
      // test message is held and Slack is never called.
      SLACK_BOT_TOKEN: 'xoxb-e2e-placeholder-not-a-token',
      // Payments (docs/features/payments.md): a fake Stripe inside the server, so the pay page works with no network
      // and no money; real Stripe keys from the shell are ignored.
      PAYMENTS_FAKE_STRIPE: '1',
      STRIPE_SECRET_KEY: '', STRIPE_PUBLISHABLE_KEY: '', STRIPE_TEST_SECRET_KEY: '', STRIPE_TEST_PUBLISHABLE_KEY: '',
      // Consultations: never reach Claude or Deepgram from e2e, even if the shell has keys.
      ANTHROPIC_API_KEY: '',
      DEEPGRAM_API_KEY: '',
      // CompanyCam move: an in-process fake CompanyCam (server/datamove/companycam/fake.ts); the real one is never called.
      COMPANYCAM_FAKE: '1',
      COMPANYCAM_ACCESS_TOKEN: '',
      // Parking tickets: a fixed fake reads ticket photos (server/parking/reader.ts); Claude is never called.
      PARKING_TICKETS_FAKE_READER: '1',
    },
  },
});
