// One Google Calendar for all of ProTech OS (D-44). See service.ts (read-only access), connection.ts (the
// admin OAuth connection) and service-account.ts (local development only).
export {
  CALENDAR_SETTINGS_PATH, CalendarWriteBlocked, NOT_CONNECTED_MESSAGE,
  calendarConnected, calendarIntegrationStatus, calendarSource, createEvent, freeBusy, listCalendars, listEvents, listEventsPage,
  toCalendarEvent, updateEvent, writeBlockedReason,
  type CalendarEvent, type CalendarInfo, type CalendarSource, type EventBody, type EventRange, type EventsPageQuery, type GoogleEvent,
} from './service';
export {
  ADMIN_PAGE, connectionStatus, disconnectCalendar, finishCalendarConnect, getConnection, oauthMissing, refreshCalendarList,
  saveCalendarChoice, startCalendarConnect, takeCalendarState,
} from './connection';
export { CALENDAR_SCOPES, GoogleCalendarError, setCalendarFetch, type FetchLike } from './http';
