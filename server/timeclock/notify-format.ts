// The app's Slack message wording (server/slack.ts), kept word for word. In ProTech OS these messages become
// ProTech OS notifications (D-10, D-16): ./notifications.ts turns each one into a notification with the same
// text, and nothing is sent to Slack.
export interface SlackMessage {
  text: string;
  blocks?: any[];
}

export function formatClockInNotification(
  userName: string,
  locationType: string,
  clockTime: Date,
  projectName?: string,
  address?: string
): SlackMessage {
  const locationLabels: Record<string, string> = {
    warehouse: "Warehouse",
    remote: "Remote",
    "on-site": "On-Site",
    "service-call": "Service Call",
    consultation: "Consultation",
    drive: "Drive Time",
  };

  const locationEmoji: Record<string, string> = {
    warehouse: ":classical_building:",
    remote: ":house:",
    "on-site": ":construction:",
    "service-call": ":wrench:",
    consultation: ":busts_in_silhouette:",
    drive: ":car:",
  };

  const location = locationLabels[locationType] || locationType;
  const emoji = locationEmoji[locationType] || ":clock9:";
  
  const timeStr = clockTime.toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

  let text = `${emoji} *${userName}* clocked in at ${timeStr} - ${location}`;
  if (projectName) {
    text += ` (${projectName})`;
  }

  const blocks: any[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: text,
      },
    },
  ];

  if (address) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `:round_pushpin: ${address}`,
        },
      ],
    });
  }

  return { text, blocks };
}

export function formatClockOutNotification(
  userName: string,
  clockTime: Date,
  hoursWorked: string,
  breakMinutes?: number
): SlackMessage {
  const timeStr = clockTime.toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  
  let text = `:clock5: *${userName}* clocked out at ${timeStr} - ${hoursWorked} worked`;
  
  if (breakMinutes && breakMinutes > 0) {
    const breakHours = Math.floor(breakMinutes / 60);
    const breakMins = breakMinutes % 60;
    const breakStr = breakHours > 0 
      ? `${breakHours}h ${breakMins}m` 
      : `${breakMins}m`;
    text += ` (${breakStr} break)`;
  }

  return { text };
}

export interface CalendarEventForSlack {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
}

export function formatDailyCalendarDigest(
  events: CalendarEventForSlack[],
  adminName: string
): SlackMessage {
  const today = new Date();
  const dateStr = today.toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  const headerText = `Ben's Schedule & Availability - ${dateStr}`;

  if (events.length === 0) {
    return {
      text: headerText,
      blocks: [
        {
          type: "header",
          text: {
            type: "plain_text",
            text: headerText,
            emoji: false,
          },
        },
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `No events scheduled for today.`,
          },
        },
      ],
    };
  }

  const eventBlocks = events.map((event) => {
    let timeStr: string;
    if (event.allDay) {
      timeStr = "All Day";
    } else {
      const startTime = new Date(event.start).toLocaleTimeString("en-US", {
        timeZone: "America/New_York",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      });
      const endTime = new Date(event.end).toLocaleTimeString("en-US", {
        timeZone: "America/New_York",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      });
      timeStr = `${startTime} - ${endTime}`;
    }

    let eventText = `*${event.title}*\n${timeStr}`;
    if (event.location) {
      eventText += `\n${event.location}`;
    }

    return {
      type: "section",
      text: {
        type: "mrkdwn",
        text: eventText,
      },
    };
  });

  return {
    text: headerText,
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: headerText,
          emoji: false,
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${events.length} event${events.length > 1 ? "s" : ""} scheduled for today:*`,
        },
      },
      { type: "divider" },
      ...eventBlocks,
      { type: "divider" },
    ],
  };
}

export function formatClockInRequestNotification(
  userName: string,
  requestedTime: Date,
  locationType: string,
  projectName?: string,
  address?: string,
  appUrl?: string,
  autoApproved?: boolean
): SlackMessage {
  const locationLabels: Record<string, string> = {
    warehouse: "Warehouse",
    remote: "Remote",
    "on-site": "On-Site",
    "service-call": "Service Call",
    consultation: "Consultation",
    drive: "Drive Time",
  };

  const timeStr = requestedTime.toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  const dateStr = requestedTime.toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "short",
    day: "numeric",
  });

  const location = locationLabels[locationType] || locationType;
  
  const headerText = autoApproved
    ? `:clock1: *${userName}* clocked in late (auto-applied)`
    : `:raised_hand: *${userName}* is requesting approval for a late clock-in`;

  let text = headerText;

  const blocks: any[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: headerText,
      },
    },
    {
      type: "section",
      fields: [
        {
          type: "mrkdwn",
          text: `*Requested Time:*\n${timeStr} on ${dateStr}`,
        },
        {
          type: "mrkdwn",
          text: `*Location:*\n${location}${projectName ? ` (${projectName})` : ""}`,
        },
      ],
    },
  ];

  if (address) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `:round_pushpin: ${address}`,
        },
      ],
    });
  }

  if (appUrl) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `<${appUrl}/admin/requests|Review and approve in TimeTrack Pro>`,
      },
    });
  }

  return { text, blocks };
}

export function formatFollowUpClockInReminder(
  userName: string,
  snoozeUrl?: string,
  dayOffUrl?: string,
): SlackMessage {
  const now = new Date();
  const timeStr = now.toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

  const text = `:alarm_clock: *Reminder:* ${userName} has still not clocked in as of ${timeStr}. Please clock in or contact your manager.`;

  const blocks: any[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text,
      },
    },
  ];

  if (snoozeUrl || dayOffUrl) {
    const elements: any[] = [];
    if (snoozeUrl) {
      elements.push({
        type: "button",
        text: {
          type: "plain_text",
          text: "Snooze for 1 Hour",
        },
        url: snoozeUrl,
        style: "primary",
      });
    }
    if (dayOffUrl) {
      elements.push({
        type: "button",
        text: {
          type: "plain_text",
          text: "Day Off",
        },
        url: dayOffUrl,
      });
    }
    blocks.push({
      type: "actions",
      elements,
    });
  }

  return { text, blocks };
}

export function formatFollowUpClockOutReminder(
  userName: string,
  snoozeUrl?: string,
  dayOffUrl?: string,
): SlackMessage {
  const now = new Date();
  const timeStr = now.toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

  const text = `:alarm_clock: *Reminder:* ${userName} is still clocked in as of ${timeStr}. Please clock out before leaving for the day.`;

  const blocks: any[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text,
      },
    },
  ];

  if (snoozeUrl || dayOffUrl) {
    const elements: any[] = [];
    if (snoozeUrl) {
      elements.push({
        type: "button",
        text: {
          type: "plain_text",
          text: "Snooze for 1 Hour",
        },
        url: snoozeUrl,
        style: "primary",
      });
    }
    if (dayOffUrl) {
      elements.push({
        type: "button",
        text: {
          type: "plain_text",
          text: "Day Off",
        },
        url: dayOffUrl,
      });
    }
    blocks.push({
      type: "actions",
      elements,
    });
  }

  return { text, blocks };
}

export function formatDailyClockInReminder(timeLabel?: string): SlackMessage {
  const displayTime = timeLabel || "9:00 AM";
  const text = `:sunny: *Good morning!* It's ${displayTime} — please remember to clock in for the day.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text,
        },
      },
    ],
  };
}

export function formatDailyClockOutReminder(timeLabel?: string): SlackMessage {
  const displayTime = timeLabel || "5:00 PM";
  const text = `:wave: *End of day reminder!* It's ${displayTime} — if you're done for the day, please remember to clock out.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text,
        },
      },
    ],
  };
}

export function formatDriveTimeAlert(
  userName: string,
  driveMinutes: number,
  clockOutUrl?: string,
): SlackMessage {
  const hours = Math.floor(driveMinutes / 60);
  const mins = Math.round(driveMinutes % 60);
  const durationStr = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;

  const text = `:rotating_light: *Drive Time Alert:* ${userName} has been clocked in as "Drive" for ${durationStr} today, exceeding the 3-hour limit. Please clock out or switch to a different location type.`;

  const blocks: any[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text,
      },
    },
  ];

  if (clockOutUrl) {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          text: {
            type: "plain_text",
            text: "Clock Out Now",
          },
          url: clockOutUrl,
          style: "danger",
        },
      ],
    });
  }

  return { text, blocks };
}

export function formatOvertimeWarning(
  userName: string,
  billableMinutes: number,
): SlackMessage {
  const hours = Math.floor(billableMinutes / 60);
  const minutes = Math.round(billableMinutes % 60);
  const worked = minutes > 0 ? `${hours}h ${minutes}m` : `${hours} hours`;
  const remainingMinutes = Math.max(0, 40 * 60 - billableMinutes);
  const remainingHours = Math.floor(remainingMinutes / 60);
  const remainingRemainder = Math.round(remainingMinutes % 60);
  const remaining = remainingRemainder > 0
    ? `${remainingHours}h ${remainingRemainder}m`
    : `${remainingHours} hours`;
  const status = remainingMinutes > 0
    ? `Only ${remaining} remain before reaching 40 hours.`
    : `They have reached or exceeded 40 hours.`;
  const text = `:warning: *Overtime Watch:* ${userName} has worked ${worked} in billable time this week. ${status} Please be mindful of overtime.`;

  return {
    text,
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: "Overtime Watch",
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text,
        },
      },
    ],
  };
}

export function formatClockOutRequestNotification(
  userName: string,
  requestedTime: Date,
  originalTime: Date | null,
  appUrl?: string,
  autoApproved?: boolean
): SlackMessage {
  const requestedTimeStr = requestedTime.toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  const dateStr = requestedTime.toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "short",
    day: "numeric",
  });

  const headerText = autoApproved
    ? `:clock1: *${userName}* changed their clock-out time (auto-applied)`
    : `:raised_hand: *${userName}* is requesting approval for a clock-out time change`;

  let text = headerText;

  const blocks: any[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: headerText,
      },
    },
    {
      type: "section",
      fields: [
        {
          type: "mrkdwn",
          text: `*Requested Time:*\n${requestedTimeStr} on ${dateStr}`,
        },
      ],
    },
  ];

  if (originalTime) {
    const originalTimeStr = originalTime.toLocaleTimeString("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
    blocks[1].fields.push({
      type: "mrkdwn",
      text: `*Original Time:*\n${originalTimeStr}`,
    });
  }

  if (appUrl) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `<${appUrl}/admin/requests|Review and approve in TimeTrack Pro>`,
      },
    });
  }

  return { text, blocks };
}
