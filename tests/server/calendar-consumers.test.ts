import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { smsEvents, smsMessages } from '@shared/schema';
import { setCalendarProvider, syncCalendarEvents, type CalendarApi, type GCalEvent } from '../../server/autosms/calendar';
import { ensureSeeded, getSettings, resetAutosmsSeed, updateSettings } from '../../server/autosms/core';
import { setSchedulerClock } from '../../server/autosms/scheduler';
import { runJob } from '../../server/platform/jobs';
import { findClientInfoInCalendar } from '../../server/projects/googleCalendar';
import { getTodayEvents } from '../../server/timeclock/google-calendar';
import * as calendar from '../../server/integrations/calendar';
import { db, resetDb } from './helpers';

const now = new Date('2026-12-10T15:00:00Z');
const appointment: GCalEvent = {
  id: 'event', summary: 'Appointment - Test User', description: 'Consultation 215-555-0101',
  start: { dateTime: '2026-12-11T15:00:00Z' },
};
const selected = [{ id: 'work', summary: 'Work', primary: true }];

afterEach(() => {
  setCalendarProvider(null);
  setSchedulerClock(null);
  vi.restoreAllMocks();
});

describe('A calendar reminder needs a complete read in the same scheduler run', () => {
  let api: CalendarApi;
  beforeEach(async () => {
    await resetDb();
    resetAutosmsSeed();
    setSchedulerClock(() => now);
    await ensureSeeded(db);
    await updateSettings(db, { calendarSyncEnabled: true, calendarIds: ['work'], calendarFilters: [], sendMode: 'dry_run' });
    api = { listCalendars: async () => selected, listEvents: async () => ({ items: [appointment] }) };
    setCalendarProvider(async () => api);
    expect((await syncCalendarEvents(db)).created).toBe(1);
  });

  it('does not substitute other calendars when a local selection goes stale', async () => {
    api.listCalendars = async () => [{ ...selected[0]!, id: 'private' }];
    const list = vi.spyOn(api, 'listEvents');
    expect((await runJob(db, 'autosms-scheduler')).detail).toContain('1 held');
    expect(list).not.toHaveBeenCalled();
    expect(await db.select().from(smsEvents)).toHaveLength(1);
    expect(await db.select().from(smsMessages)).toHaveLength(0);
  });

  it('holds reminders on a failed later page, then resumes after a complete refresh', async () => {
    const last = (await getSettings(db))!.lastSyncAt;
    api.listEvents = async ({ pageToken }) => {
      if (pageToken) throw new Error('page unavailable');
      return { items: [appointment], nextPageToken: 'next' };
    };
    expect((await runJob(db, 'autosms-scheduler')).detail).toContain('1 held');
    expect((await getSettings(db))!.lastSyncAt).toEqual(last);
    expect(await db.select().from(smsMessages)).toHaveLength(0);
    api.listEvents = async () => ({ items: [appointment] });
    expect((await runJob(db, 'autosms-scheduler')).detail).toContain('0 accepted, 1 simulated');
    expect(await db.select().from(smsMessages)).toMatchObject([{ status: 'dry_run' }]);
  });

  it('treats a repeated page token as incomplete and stops requesting pages', async () => {
    const list = vi.fn(async () => ({ items: [appointment], nextPageToken: 'loop' }));
    api.listEvents = list;
    expect((await runJob(db, 'autosms-scheduler')).detail).toContain('1 held');
    expect(list).toHaveBeenCalledTimes(2);
    expect(await db.select().from(smsMessages)).toHaveLength(0);
  });

  it('does not send previously cached rows after filtering, disconnect or disabling sync', async () => {
    await updateSettings(db, { calendarFilters: ['installation'] });
    expect((await runJob(db, 'autosms-scheduler')).detail).toContain('1 held');
    await updateSettings(db, { calendarFilters: [], calendarSyncEnabled: false });
    expect((await runJob(db, 'autosms-scheduler')).detail).toContain('1 held');
    await updateSettings(db, { calendarSyncEnabled: true });
    setCalendarProvider(async () => null);
    expect((await runJob(db, 'autosms-scheduler')).detail).toContain('1 held');
    expect(await db.select().from(smsMessages)).toHaveLength(0);
  });

  it.each([
    { status: 'cancelled', summary: null, start: null },
    { organizer: { displayName: 'HBA' } },
    { conferenceData: { conferenceId: 'virtual' } },
  ])('blocks cancelled, HBA and virtual copies on another selected calendar (%j)', async extra => {
    await updateSettings(db, { calendarIds: [] });
    api.listCalendars = async () => [...selected, { ...selected[0]!, id: 'second' }];
    api.listEvents = async ({ calendarId }) => ({ items: [calendarId === 'work' ? appointment : { ...appointment, ...extra }] });
    await runJob(db, 'autosms-scheduler');
    expect(await db.select().from(smsEvents)).toMatchObject([{ status: 'skipped' }]);
    expect(await db.select().from(smsMessages)).toHaveLength(0);
  });

  it('keeps message history when a queued appointment disappears', async () => {
    await updateSettings(db, { sendMode: 'manual_approval', globalSendEnabled: true });
    await runJob(db, 'autosms-scheduler');
    api.listEvents = async () => ({ items: [] });
    await runJob(db, 'autosms-scheduler');
    expect(await db.select().from(smsEvents)).toMatchObject([{ status: 'skipped' }]);
    expect(await db.select().from(smsMessages)).toMatchObject([{ status: 'queued' }]);
  });
});

it('Timeclock does not put unrelated selected calendars into the staff digest', async () => {
  vi.spyOn(calendar, 'listCalendars').mockResolvedValue(selected);
  const list = vi.spyOn(calendar, 'listEvents').mockResolvedValue([]);
  expect(await getTodayEvents(['ProTech', 'Vital'], now)).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  await getTodayEvents(undefined, now);
  expect(list).toHaveBeenCalledWith(expect.anything(), expect.anything(), ['work']);
});

it('Projects ignores cancelled meetings and does not treat a partial read as no match', async () => {
  const event = calendar.toCalendarEvent({ ...appointment, status: 'cancelled' }, 'work', 'Work')!;
  const list = vi.spyOn(calendar, 'listEvents').mockResolvedValue([event]);
  expect(await findClientInfoInCalendar('Test User')).toBeNull();
  list.mockRejectedValue(new Error('calendar unavailable'));
  await expect(findClientInfoInCalendar('Test User')).rejects.toThrow('calendar unavailable');
});
