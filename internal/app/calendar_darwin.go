//go:build darwin

package app

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Foundation -framework EventKit
#include <stdlib.h>
#include <string.h>

// One JSON object in, one JSON object out; the caller frees the result.
// status is 0 when the system's calendar access is usable, else the
// EKAuthorizationStatus value it reported.
char *qiaoCalendarCall(char *request, int *status);

// ── EventKit bridge ──────────────────────────────────────────────────────
// Every call runs inside the goroutine calendar_darwin.go starts, never on the
// UI thread: the system's permission prompt blocks until the user answers.

#import <Foundation/Foundation.h>
#import <EventKit/EventKit.h>

// EKAuthorizationStatus (EKTypes.h): 0 not determined, 1 restricted, 2 denied,
// 3 full access (macOS 14+), 4 write-only (macOS 14+).
#define QIAO_CAL_NOT_DETERMINED 0
#define QIAO_CAL_RESTRICTED 1
#define QIAO_CAL_DENIED 2
#define QIAO_CAL_FULL 3
#define QIAO_CAL_WRITE_ONLY 4

static const NSInteger kQiaoCalendarMaxOccurrences = 100;

static char *qiaoCalReply(id object) {
	NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:NULL];
	if (data == nil) return strdup("{\"ok\":false,\"error\":{\"code\":\"calendar_failed\",\"message\":\"\\u65e5\\u5386\\u8fd4\\u56de\\u4e0d\\u4e86\\u7ed3\\u679c\\u3002\"}}");
	NSString *text = [[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] autorelease];
	return strdup([text UTF8String]);
}

static id qiaoCalOK(id value) {
	return @{ @"ok": @YES, @"value": value == nil ? [NSNull null] : value };
}

static id qiaoCalFail(NSString *code, NSString *message) {
	return @{ @"ok": @NO, @"error": @{ @"code": code, @"message": message } };
}

static NSDictionary *qiaoCalTexts(void) {
	static NSDictionary *texts;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		texts = @{
			@"permission_denied": @"Qiao \u8fd8\u6ca1\u6709\u65e5\u5386\u6743\u9650\u3002\u8bf7\u5728 \u7cfb\u7edf\u8bbe\u7f6e \u2192 \u9690\u79c1\u4e0e\u5b89\u5168\u6027 \u2192 \u65e5\u5386 \u91cc\u6253\u5f00 Qiao\uff0c\u7136\u540e\u91cd\u8bd5\u3002",
			@"permission_restricted": @"\u8fd9\u53f0\u7535\u8111\u7684\u65e5\u5386\u8bbf\u95ee\u88ab\u7cfb\u7edf\u9650\u5236\uff08\u5bb6\u957f\u63a7\u5236\u6216\u63cf\u8ff0\u6587\u4ef6\uff09\uff0cQiao \u7528\u4e0d\u4e86\u3002",
			@"calendar_not_found": @"\u7cfb\u7edf\u91cc\u6ca1\u6709\u53ef\u5199\u7684\u65e5\u5386\uff0c\u8bf7\u5728\u7cfb\u7edf\u65e5\u5386\u91cc\u81f3\u5c11\u4fdd\u7559\u4e00\u4e2a\u53ef\u5199\u65e5\u5386\u3002",
			@"calendar_failed": @"\u65e5\u5386\u64cd\u4f5c\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5\u3002",
			@"invalid_argument": @"\u53c2\u6570\u4e0d\u5bf9\uff1a\u8bf7\u68c0\u67e5\u65f6\u95f4\u683c\u5f0f\u548c\u5fc5\u586b\u5b57\u6bb5\u3002",
			// "The event is gone (changed or deleted); list the calendar again."
			@"event_not_found": @"\u8fd9\u6761\u65e5\u7a0b\u5df2\u7ecf\u4e0d\u5728\u4e86\uff08\u53ef\u80fd\u88ab\u6539\u8fc7\u6216\u5220\u6389\uff09\uff0c\u8bf7\u91cd\u65b0\u5217\u4e00\u6b21\u65e5\u5386\u3002",
		};
	});
	return texts;
}

static id qiaoCalFailCode(NSString *code) {
	return qiaoCalFail(code, qiaoCalTexts()[code] ?: qiaoCalTexts()[@"calendar_failed"]);
}

static NSISO8601DateFormatter *qiaoCalFormatter(void) {
	static NSISO8601DateFormatter *formatter;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		formatter = [[NSISO8601DateFormatter alloc] init];
		formatter.formatOptions = NSISO8601DateFormatWithInternetDateTime | NSISO8601DateFormatWithFractionalSeconds;
		// Write wall time in this Mac's zone (+08:00), not UTC: the plugin turns
		// these strings into wall-clock text as written.
		formatter.timeZone = [NSTimeZone localTimeZone];
	});
	return formatter;
}

static NSDate *qiaoCalDate(id value) {
	if (![value isKindOfClass:[NSString class]]) return nil;
	NSISO8601DateFormatter *formatter = qiaoCalFormatter();
	NSDate *date = [formatter dateFromString:value];
	if (date != nil) return date;
	// The plain form (no fractional seconds) is what most callers send.
	NSISO8601DateFormatter *plain = [[[NSISO8601DateFormatter alloc] init] autorelease];
	plain.formatOptions = NSISO8601DateFormatWithInternetDateTime;
	date = [plain dateFromString:value];
	if (date != nil) return date;
	// All-day events may be given as a bare date (2026-11-05): local midnight.
	NSISO8601DateFormatter *day = [[[NSISO8601DateFormatter alloc] init] autorelease];
	day.formatOptions = NSISO8601DateFormatWithFullDate;
	day.timeZone = [NSTimeZone localTimeZone];
	return [day dateFromString:value];
}

static NSString *qiaoCalDateString(NSDate *date) {
	if (date == nil) return nil;
	return [qiaoCalFormatter() stringFromDate:date];
}

static EKEventStore *qiaoCalStore(void) {
	return [[[EKEventStore alloc] init] autorelease];
}

// Ensure the process may read the user's calendars, asking once if the system
// has not been asked before. Returns the EKAuthorizationStatus in force.
static NSInteger qiaoCalEnsureAccess(EKEventStore *store) {
	NSInteger status = (NSInteger)[EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
	if (status == QIAO_CAL_FULL) return status;
	if (status == QIAO_CAL_DENIED || status == QIAO_CAL_RESTRICTED) return status;
	dispatch_semaphore_t answered = dispatch_semaphore_create(0);
	if (@available(macOS 14.0, *)) {
		[store requestFullAccessToEventsWithCompletion:^(BOOL granted, NSError *error) {
			dispatch_semaphore_signal(answered);
		}];
	} else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
		[store requestAccessToEntityType:EKEntityTypeEvent completion:^(BOOL granted, NSError *error) {
			dispatch_semaphore_signal(answered);
		}];
#pragma clang diagnostic pop
	}
	dispatch_semaphore_wait(answered, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(90 * NSEC_PER_SEC)));
	return (NSInteger)[EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
}

static NSString *qiaoCalPermissionCode(NSInteger status) {
	if (status == QIAO_CAL_RESTRICTED) return @"permission_restricted";
	if (status == QIAO_CAL_DENIED) return @"permission_denied";
	return @"permission_denied";
}

static NSDictionary *qiaoCalCalendar(EKCalendar *calendar) {
	return @{
		@"id": calendar.calendarIdentifier ?: @"",
		@"title": calendar.title ?: @"",
		@"source": calendar.source.title ?: @"",
		@"writable": @(calendar.allowsContentModifications),
	};
}

// A calendar the caller named by id or title, else the default one for new
// events. Subscribed and shared read-only calendars are reported as such.
static EKCalendar *qiaoCalTarget(EKEventStore *store, NSString *wanted, id *failure) {
	NSArray<EKCalendar *> *calendars = [store calendarsForEntityType:EKEntityTypeEvent];
	if ([wanted isKindOfClass:[NSString class]] && wanted.length > 0) {
		for (EKCalendar *calendar in calendars) {
			if ([(calendar.calendarIdentifier ?: @"") isEqualToString:wanted] || [(calendar.title ?: @"") isEqualToString:wanted]) {
				if (!calendar.allowsContentModifications) { if (failure != NULL) *failure = @YES; return nil; }
				return calendar;
			}
		}
		return nil;
	}
	EKCalendar *fallback = store.defaultCalendarForNewEvents;
	if (fallback == nil || !fallback.allowsContentModifications) return nil;
	return fallback;
}

static id qiaoCalList(EKEventStore *store, NSDictionary *args) {
	NSDate *from = qiaoCalDate(args[@"from"]);
	NSDate *to = qiaoCalDate(args[@"to"]);
	if (from == nil) from = [[NSCalendar currentCalendar] startOfDayForDate:[NSDate date]];
	if (to == nil) to = [from dateByAddingTimeInterval:7 * 24 * 60 * 60];
	if ([to compare:from] == NSOrderedAscending) return qiaoCalFailCode(@"invalid_argument");

	int limit = args[@"limit"] == nil ? 50 : [args[@"limit"] intValue];
	if (limit <= 0) limit = 50;
	if (limit > 200) limit = 200;

	NSArray<EKCalendar *> *all = [store calendarsForEntityType:EKEntityTypeEvent];
	NSMutableArray *calendarList = [NSMutableArray arrayWithCapacity:all.count];
	NSMutableArray<EKCalendar *> *searched = [NSMutableArray array];
	NSString *wanted = [args[@"calendar"] isKindOfClass:[NSString class]] ? args[@"calendar"] : nil;
	for (EKCalendar *calendar in all) {
		[calendarList addObject:qiaoCalCalendar(calendar)];
		if (wanted.length > 0 && ![(calendar.calendarIdentifier ?: @"") isEqualToString:wanted]
			&& ![(calendar.title ?: @"") isEqualToString:wanted]) continue;
		[searched addObject:calendar];
	}
	if (searched.count == 0) {
		return qiaoCalOK(@{ @"calendars": calendarList, @"events": @[], @"truncated": @NO });
	}
	NSPredicate *predicate = [store predicateForEventsWithStartDate:from endDate:to calendars:searched];
	NSArray<EKEvent *> *matched = [store eventsMatchingPredicate:predicate] ?: @[];
	NSArray<EKEvent *> *sorted = [matched sortedArrayUsingComparator:^NSComparisonResult(EKEvent *a, EKEvent *b) {
		return [a.startDate compare:b.startDate];
	}];
	NSMutableArray *events = [NSMutableArray array];
	BOOL truncated = sorted.count > (NSUInteger)limit;
	for (NSUInteger index = 0; index < sorted.count && index < (NSUInteger)limit; index++) {
		EKEvent *event = sorted[index];
		[events addObject:@{
			@"id": event.eventIdentifier ?: @"",
			@"title": event.title ?: @"",
			@"start": qiaoCalDateString(event.startDate) ?: @"",
			@"end": qiaoCalDateString(event.endDate) ?: @"",
			@"allDay": @(event.isAllDay),
			@"location": event.location ?: @"",
			@"calendar": event.calendar.title ?: @"",
			@"recurring": @(event.hasRecurrenceRules),
		}];
	}
	return qiaoCalOK(@{ @"calendars": calendarList, @"events": events, @"truncated": @(truncated) });
}

static EKRecurrenceRule *qiaoCalRule(NSDictionary *spec, id *failure) {
	if (![spec isKindOfClass:[NSDictionary class]]) return nil;
	NSString *frequency = spec[@"frequency"];
	EKRecurrenceFrequency value;
	if ([frequency isEqualToString:@"daily"]) value = EKRecurrenceFrequencyDaily;
	else if ([frequency isEqualToString:@"weekly"]) value = EKRecurrenceFrequencyWeekly;
	else if ([frequency isEqualToString:@"monthly"]) value = EKRecurrenceFrequencyMonthly;
	else if ([frequency isEqualToString:@"yearly"]) value = EKRecurrenceFrequencyYearly;
	else return nil;
	int interval = spec[@"interval"] == nil ? 1 : [spec[@"interval"] intValue];
	if (interval < 1) interval = 1;
	NSDate *until = qiaoCalDate(spec[@"until"]);
	EKRecurrenceEnd *end = until != nil
		? [EKRecurrenceEnd recurrenceEndWithEndDate:until]
		: [EKRecurrenceEnd recurrenceEndWithOccurrenceCount:(NSInteger)kQiaoCalendarMaxOccurrences];
	return [[[EKRecurrenceRule alloc] initRecurrenceWithFrequency:value interval:interval end:end] autorelease];
}

static id qiaoCalCreate(EKEventStore *store, NSDictionary *args) {
	NSString *title = [args[@"title"] isKindOfClass:[NSString class]] ? args[@"title"] : nil;
	NSDate *start = qiaoCalDate(args[@"start"]);
	if (title.length == 0 || start == nil) return qiaoCalFailCode(@"invalid_argument");
	NSDate *end = qiaoCalDate(args[@"end"]);
	if (end == nil) end = [start dateByAddingTimeInterval:30 * 60];
	if ([end compare:start] == NSOrderedAscending) return qiaoCalFailCode(@"invalid_argument");

	NSString *wanted = [args[@"calendar"] isKindOfClass:[NSString class]] ? args[@"calendar"] : nil;
	id refusal = nil;
	EKCalendar *calendar = qiaoCalTarget(store, wanted, &refusal);
	if (calendar == nil) {
		if (wanted.length > 0 && refusal != nil) {
			return qiaoCalFail(@"calendar_read_only", [NSString stringWithFormat:@"\u300c%@\u300d\u662f\u53ea\u8bfb\u65e5\u5386\uff08\u8ba2\u9605\u6216\u5171\u4eab\uff09\uff0c\u4e0d\u80fd\u5f80\u91cc\u5efa\u65e5\u7a0b\u3002", wanted]);
		}
		return qiaoCalFailCode(@"calendar_not_found");
	}

	EKEvent *event = [EKEvent eventWithEventStore:store];
	event.calendar = calendar;
	event.title = title;
	event.startDate = start;
	event.endDate = end;
	event.allDay = [args[@"allDay"] boolValue];
	if ([args[@"location"] isKindOfClass:[NSString class]]) event.location = args[@"location"];
	if ([args[@"notes"] isKindOfClass:[NSString class]]) event.notes = args[@"notes"];
	NSString *timeZoneName = [args[@"timezone"] isKindOfClass:[NSString class]] ? args[@"timezone"] : nil;
	NSTimeZone *zone = timeZoneName.length > 0 ? [NSTimeZone timeZoneWithName:timeZoneName] : [NSTimeZone localTimeZone];
	// A name the system does not know must not silently become the local zone:
	// the event would be written where the caller did not ask for.
	if (zone == nil) return qiaoCalFailCode(@"invalid_argument");
	event.timeZone = zone;
	if (args[@"recurrence"] != nil) {
		EKRecurrenceRule *rule = qiaoCalRule(args[@"recurrence"], nil);
		if (rule == nil) return qiaoCalFailCode(@"invalid_argument");
		event.recurrenceRules = @[ rule ];
	}
	if (args[@"alarmMinutesBefore"] != nil) {
		double minutes = [args[@"alarmMinutesBefore"] doubleValue];
		event.alarms = @[ [EKAlarm alarmWithRelativeOffset:-minutes * 60.0] ];
	}
	NSError *error = nil;
	if (![store saveEvent:event span:EKSpanThisEvent commit:YES error:&error]) {
		return qiaoCalFail(@"calendar_failed", error.localizedDescription ?: qiaoCalTexts()[@"calendar_failed"]);
	}
	return qiaoCalOK(@{
		@"created": @YES,
		@"calendar": qiaoCalCalendar(calendar),
		@"start": qiaoCalDateString(event.startDate) ?: @"",
		@"end": qiaoCalDateString(event.endDate) ?: @"",
		@"allDay": @(event.isAllDay),
		@"eventId": event.eventIdentifier ?: @"",
		@"capped": @(event.hasRecurrenceRules && args[@"recurrence"] != nil && args[@"recurrence"][@"until"] == nil),
	});
}

// ── one existing event: get / update / delete ─────────────────────────────

static NSString *qiaoCalText(id value) {
	return [value isKindOfClass:[NSString class]] ? value : nil;
}

static NSDictionary *qiaoCalEventCalendar(EKCalendar *calendar) {
	if (calendar == nil) return @{ @"id": @"", @"title": @"", @"source": @"", @"writable": @NO };
	return qiaoCalCalendar(calendar);
}

// The event the plugin named, or nil (gone, or never an event id).
static EKEvent *qiaoCalFind(EKEventStore *store, NSDictionary *args) {
	NSString *eventId = qiaoCalText(args[@"eventId"]);
	if (eventId.length == 0) return nil;
	return [store eventWithIdentifier:eventId];
}

// A repeating event is changed and removed through its series: the earliest
// non-detached item with the same external identifier in the same calendar.
// Anything else is changed on its own.
static EKEvent *qiaoCalSeriesMaster(EKEventStore *store, EKEvent *event) {
	if (!event.hasRecurrenceRules) return event;
	NSString *external = event.calendarItemExternalIdentifier;
	if (external.length == 0) return event;
	NSString *calendarId = event.calendar.calendarIdentifier ?: @"";
	EKEvent *master = nil;
	for (EKCalendarItem *item in [store calendarItemsWithExternalIdentifier:external] ?: @[]) {
		if (![item isKindOfClass:[EKEvent class]]) continue;
		EKEvent *candidate = (EKEvent *)item;
		if (candidate.isDetached) continue;
		if (![(candidate.calendar.calendarIdentifier ?: @"") isEqualToString:calendarId]) continue;
		if (master == nil || [candidate.startDate compare:master.startDate] == NSOrderedAscending) master = candidate;
	}
	return master ?: event;
}

// Which occurrence the caller means. calendar_list gives every repeat the same
// eventId, so the plugin also passes the start it saw (occurrenceStart); the
// occurrence sitting there, in this event's calendar and series, is the base
// the new times are measured against. Without occurrenceStart, or when nothing
// sits there any more, the base is the series' master. Returns NO only when
// occurrenceStart is given but is not a time.
static BOOL qiaoCalLocate(EKEventStore *store, EKEvent *event, NSDictionary *args, EKEvent **base, EKEvent **master, BOOL *located) {
	*master = qiaoCalSeriesMaster(store, event);
	*base = *master;
	*located = NO;
	id raw = args[@"occurrenceStart"];
	if (raw == nil) return YES;
	NSDate *at = qiaoCalDate(raw);
	if (at == nil) return NO;
	NSString *eventId = qiaoCalText(args[@"eventId"]) ?: @"";
	NSString *external = event.calendarItemExternalIdentifier ?: @"";
	NSArray<EKCalendar *> *calendars = event.calendar != nil ? @[ event.calendar ] : nil;
	NSPredicate *predicate = [store predicateForEventsWithStartDate:[at dateByAddingTimeInterval:-1] endDate:[at dateByAddingTimeInterval:1] calendars:calendars];
	EKEvent *best = nil;
	NSTimeInterval bestGap = 0;
	for (EKEvent *candidate in [store eventsMatchingPredicate:predicate] ?: @[]) {
		BOOL same = [(candidate.eventIdentifier ?: @"") isEqualToString:eventId]
			|| (external.length > 0 && [(candidate.calendarItemExternalIdentifier ?: @"") isEqualToString:external]);
		if (!same) continue;
		NSTimeInterval gap = [candidate.startDate timeIntervalSinceDate:at];
		if (gap < 0) gap = -gap;
		if (best == nil || gap < bestGap) {
			best = candidate;
			bestGap = gap;
		}
	}
	if (best != nil) {
		*base = best;
		*located = YES;
	}
	return YES;
}

// A repeating event addressed without its occurrence is shown by where the
// series starts, so the plugin can say so.
static void qiaoCalSeriesFields(NSMutableDictionary *value, EKEvent *master, BOOL recurring, BOOL located) {
	if (!recurring || located) return;
	value[@"seriesStart"] = qiaoCalDateString(master.startDate) ?: @"";
	value[@"seriesEnd"] = qiaoCalDateString(master.endDate) ?: @"";
}

static id qiaoCalReadOnly(EKCalendar *calendar, NSString *tail) {
	NSString *message = [NSString stringWithFormat:@"\u300c%@%@", calendar.title ?: @"", tail];
	return qiaoCalFail(@"calendar_read_only", message);
}

static id qiaoCalGet(EKEventStore *store, NSDictionary *args) {
	if (qiaoCalText(args[@"eventId"]).length == 0) return qiaoCalFailCode(@"invalid_argument");
	EKEvent *event = qiaoCalFind(store, args);
	if (event == nil) return qiaoCalFailCode(@"event_not_found");
	EKEvent *base = nil, *master = nil;
	BOOL located = NO;
	if (!qiaoCalLocate(store, event, args, &base, &master, &located)) return qiaoCalFailCode(@"invalid_argument");
	NSMutableDictionary *value = [NSMutableDictionary dictionaryWithDictionary:@{
		@"eventId": event.eventIdentifier ?: @"",
		@"title": base.title ?: @"",
		@"start": qiaoCalDateString(base.startDate) ?: @"",
		@"end": qiaoCalDateString(base.endDate) ?: @"",
		@"allDay": @(base.isAllDay),
		@"location": base.location ?: @"",
		@"notes": base.notes ?: @"",
		@"calendar": qiaoCalEventCalendar(event.calendar),
		@"recurring": @(event.hasRecurrenceRules),
		@"seriesId": event.calendarItemExternalIdentifier ?: @"",
		// Floating events have no zone; the plugin only compares it.
		@"timezone": base.timeZone.name ?: @"",
	}];
	qiaoCalSeriesFields(value, master, event.hasRecurrenceRules, located);
	return qiaoCalOK(value);
}

static void qiaoCalChange(NSMutableArray *changes, NSString *field, NSString *from, NSString *to) {
	[changes addObject:@{ @"field": field, @"from": from ?: @"", @"to": to ?: @"" }];
}

// Timed events that overlap [start, end) in any calendar, other than this one.
static NSArray *qiaoCalConflicts(EKEventStore *store, EKEvent *event, NSDate *start, NSDate *end) {
	NSPredicate *predicate = [store predicateForEventsWithStartDate:start endDate:end calendars:nil];
	NSMutableArray *conflicts = [NSMutableArray array];
	NSString *own = event.eventIdentifier ?: @"";
	NSArray<EKEvent *> *matched = [store eventsMatchingPredicate:predicate] ?: @[];
	NSArray<EKEvent *> *found = [matched sortedArrayUsingComparator:^NSComparisonResult(EKEvent *a, EKEvent *b) {
		return [a.startDate compare:b.startDate];
	}];
	for (EKEvent *other in found) {
		if ([(other.eventIdentifier ?: @"") isEqualToString:own]) continue;
		if (other.isAllDay) continue;
		if (!([other.startDate compare:end] == NSOrderedAscending && [other.endDate compare:start] == NSOrderedDescending)) continue;
		[conflicts addObject:@{
			@"title": other.title ?: @"",
			@"start": qiaoCalDateString(other.startDate) ?: @"",
			@"end": qiaoCalDateString(other.endDate) ?: @"",
		}];
		if (conflicts.count >= 10) break;
	}
	return conflicts;
}

// Changes only the fields the caller sent; nothing is read back and rewritten.
// A repeating event's new times are measured against the base occurrence
// (qiaoCalLocate) and the same shift is put on the master, so moving the third
// repeat from 14:00 to 16:00 moves every repeat by two hours, not to that day.
// A single event gets the times as given.
static id qiaoCalUpdate(EKEventStore *store, NSDictionary *args) {
	if (qiaoCalText(args[@"eventId"]).length == 0) return qiaoCalFailCode(@"invalid_argument");

	id titleArg = args[@"title"];
	NSString *title = qiaoCalText(titleArg);
	if (titleArg != nil && title.length == 0) return qiaoCalFailCode(@"invalid_argument");
	NSDate *newStart = nil, *newEnd = nil;
	if (args[@"start"] != nil && (newStart = qiaoCalDate(args[@"start"])) == nil) return qiaoCalFailCode(@"invalid_argument");
	if (args[@"end"] != nil && (newEnd = qiaoCalDate(args[@"end"])) == nil) return qiaoCalFailCode(@"invalid_argument");
	id allDayArg = args[@"allDay"];
	if (allDayArg != nil && ![allDayArg isKindOfClass:[NSNumber class]]) return qiaoCalFailCode(@"invalid_argument");
	id locationArg = args[@"location"];
	if (locationArg != nil && qiaoCalText(locationArg) == nil) return qiaoCalFailCode(@"invalid_argument");
	id notesArg = args[@"notes"];
	if (notesArg != nil && qiaoCalText(notesArg) == nil) return qiaoCalFailCode(@"invalid_argument");
	NSTimeZone *zone = nil;
	if (args[@"timezone"] != nil) {
		NSString *zoneName = qiaoCalText(args[@"timezone"]);
		zone = zoneName.length > 0 ? [NSTimeZone timeZoneWithName:zoneName] : nil;
		// An unknown name must not silently become some other zone.
		if (zone == nil) return qiaoCalFailCode(@"invalid_argument");
	}

	EKEvent *event = qiaoCalFind(store, args);
	if (event == nil) return qiaoCalFailCode(@"event_not_found");
	if (!event.calendar.allowsContentModifications) {
		// "...is a read-only calendar; its events can't be changed."
		return qiaoCalReadOnly(event.calendar, @"\u300d\u662f\u53ea\u8bfb\u65e5\u5386\uff08\u8ba2\u9605\u6216\u5171\u4eab\uff09\uff0c\u91cc\u9762\u7684\u65e5\u7a0b\u4e0d\u80fd\u4fee\u6539\u3002");
	}

	EKEvent *base = nil, *target = nil;
	BOOL located = NO;
	if (!qiaoCalLocate(store, event, args, &base, &target, &located)) return qiaoCalFailCode(@"invalid_argument");

	// Only start: keep the length. Only end: the start stays.
	NSDate *oldStart = base.startDate;
	NSDate *oldEnd = base.endDate;
	NSDate *start = newStart ?: oldStart;
	NSDate *end = newEnd ?: (newStart != nil ? [newStart dateByAddingTimeInterval:[oldEnd timeIntervalSinceDate:oldStart]] : oldEnd);
	if ([end compare:start] == NSOrderedAscending) return qiaoCalFailCode(@"invalid_argument");

	BOOL recurring = event.hasRecurrenceRules;
	NSMutableArray *changes = [NSMutableArray array];

	if (title != nil && ![title isEqualToString:base.title ?: @""]) {
		qiaoCalChange(changes, @"title", base.title, title);
		target.title = title;
	}
	if (allDayArg != nil && [allDayArg boolValue] != base.isAllDay) {
		qiaoCalChange(changes, @"allDay", base.isAllDay ? @"true" : @"false", [allDayArg boolValue] ? @"true" : @"false");
		target.allDay = [allDayArg boolValue];
	}
	NSTimeInterval startShift = [start timeIntervalSinceDate:oldStart];
	NSTimeInterval endShift = [end timeIntervalSinceDate:oldEnd];
	if (startShift != 0) {
		qiaoCalChange(changes, @"start", qiaoCalDateString(oldStart), qiaoCalDateString(start));
		target.startDate = recurring ? [target.startDate dateByAddingTimeInterval:startShift] : start;
	}
	if (endShift != 0) {
		qiaoCalChange(changes, @"end", qiaoCalDateString(oldEnd), qiaoCalDateString(end));
		target.endDate = recurring ? [target.endDate dateByAddingTimeInterval:endShift] : end;
	}
	if (locationArg != nil && ![(NSString *)locationArg isEqualToString:base.location ?: @""]) {
		qiaoCalChange(changes, @"location", base.location, locationArg);
		target.location = [(NSString *)locationArg length] > 0 ? locationArg : nil;
	}
	if (notesArg != nil && ![(NSString *)notesArg isEqualToString:base.notes ?: @""]) {
		qiaoCalChange(changes, @"notes", base.notes, notesArg);
		target.notes = [(NSString *)notesArg length] > 0 ? notesArg : nil;
	}
	if (zone != nil && ![zone.name isEqualToString:target.timeZone.name ?: @""]) {
		qiaoCalChange(changes, @"timezone", target.timeZone.name, zone.name);
		target.timeZone = zone;
	}
	if (changes.count == 0) {
		NSMutableDictionary *same = [NSMutableDictionary dictionaryWithDictionary:@{ @"updated": @NO, @"title": base.title ?: @"", @"calendar": qiaoCalEventCalendar(event.calendar), @"changes": @[] }];
		qiaoCalSeriesFields(same, target, recurring, located);
		return qiaoCalOK(same);
	}

	NSError *error = nil;
	if (![store saveEvent:target span:(recurring ? EKSpanFutureEvents : EKSpanThisEvent) commit:YES error:&error]) {
		return qiaoCalFail(@"calendar_failed", error.localizedDescription ?: qiaoCalTexts()[@"calendar_failed"]);
	}
	NSMutableDictionary *value = [NSMutableDictionary dictionaryWithDictionary:@{
		@"updated": @YES,
		@"title": target.title ?: @"",
		@"calendar": qiaoCalEventCalendar(target.calendar),
		@"changes": changes,
	}];
	qiaoCalSeriesFields(value, target, recurring, located);
	BOOL moved = startShift != 0 || endShift != 0 || allDayArg != nil;
	if (moved && !target.isAllDay) {
		NSArray *conflicts = qiaoCalConflicts(store, event, start, end);
		if (conflicts.count > 0) value[@"conflicts"] = conflicts;
	}
	return qiaoCalOK(value);
}

static id qiaoCalDelete(EKEventStore *store, NSDictionary *args) {
	if (qiaoCalText(args[@"eventId"]).length == 0) return qiaoCalFailCode(@"invalid_argument");
	EKEvent *event = qiaoCalFind(store, args);
	if (event == nil) return qiaoCalFailCode(@"event_not_found");
	if (!event.calendar.allowsContentModifications) {
		// "...is a read-only calendar; its events can't be deleted."
		return qiaoCalReadOnly(event.calendar, @"\u300d\u662f\u53ea\u8bfb\u65e5\u5386\uff08\u8ba2\u9605\u6216\u5171\u4eab\uff09\uff0c\u91cc\u9762\u7684\u65e5\u7a0b\u4e0d\u80fd\u5220\u9664\u3002");
	}
	EKEvent *base = nil, *target = nil;
	BOOL located = NO;
	if (!qiaoCalLocate(store, event, args, &base, &target, &located)) return qiaoCalFailCode(@"invalid_argument");
	BOOL recurring = event.hasRecurrenceRules;
	// Read what the user saw before it goes away.
	NSMutableDictionary *gone = [NSMutableDictionary dictionaryWithDictionary:@{
		@"deleted": @YES,
		@"title": base.title ?: @"",
		@"start": qiaoCalDateString(base.startDate) ?: @"",
		@"end": qiaoCalDateString(base.endDate) ?: @"",
		@"allDay": @(base.isAllDay),
		@"calendar": qiaoCalEventCalendar(event.calendar),
	}];
	qiaoCalSeriesFields(gone, target, recurring, located);
	NSError *error = nil;
	if (![store removeEvent:target span:(recurring ? EKSpanFutureEvents : EKSpanThisEvent) commit:YES error:&error]) {
		return qiaoCalFail(@"calendar_failed", error.localizedDescription ?: qiaoCalTexts()[@"calendar_failed"]);
	}
	return qiaoCalOK(gone);
}

char *qiaoCalendarCall(char *request, int *status) {
	@autoreleasepool {
		if (status != NULL) *status = 0;
		NSData *data = [NSData dataWithBytes:request length:strlen(request)];
		NSDictionary *payload = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
		if (![payload isKindOfClass:[NSDictionary class]]) return qiaoCalReply(qiaoCalFailCode(@"invalid_argument"));
		NSString *op = payload[@"op"];
		NSDictionary *args = [payload[@"args"] isKindOfClass:[NSDictionary class]] ? payload[@"args"] : @{};

		EKEventStore *store = qiaoCalStore();
		NSInteger authorization = qiaoCalEnsureAccess(store);
		if (status != NULL) *status = (int)authorization;
		if (authorization != QIAO_CAL_FULL) {
			return qiaoCalReply(qiaoCalFailCode(qiaoCalPermissionCode(authorization)));
		}
		if ([op isEqualToString:@"list"]) return qiaoCalReply(qiaoCalList(store, args));
		if ([op isEqualToString:@"create"]) return qiaoCalReply(qiaoCalCreate(store, args));
		if ([op isEqualToString:@"get"]) return qiaoCalReply(qiaoCalGet(store, args));
		if ([op isEqualToString:@"update"]) return qiaoCalReply(qiaoCalUpdate(store, args));
		if ([op isEqualToString:@"delete"]) return qiaoCalReply(qiaoCalDelete(store, args));
		return qiaoCalReply(qiaoCalFailCode(@"invalid_argument"));
	}
}
*/
import "C"

import (
	"context"
	"encoding/json"
	"fmt"
	"unsafe"
)

func init() {
	calendarNative = calendarDarwin{}
}

// calendarDarwin runs the EventKit calls on their own goroutine: the ObjC side
// blocks while the system asks the user, and it must never run on the UI
// thread.
type calendarDarwin struct{}

func (calendarDarwin) Handle(ctx context.Context, op string, args json.RawMessage) (any, error) {
	request, err := json.Marshal(map[string]json.RawMessage{
		"op":   json.RawMessage(fmt.Sprintf("%q", op)),
		"args": args,
	})
	if err != nil {
		return nil, calendarError{Code: "invalid_argument", Message: err.Error()}
	}
	type answer struct {
		value any
		err   error
	}
	done := make(chan answer, 1)
	go func() {
		value, err := calendarCall(request)
		done <- answer{value: value, err: err}
	}()
	select {
	case <-ctx.Done():
		return nil, calendarError{Code: "timeout", Message: "系统日历没有响应，请稍后重试。"}
	case got := <-done:
		return got.value, got.err
	}
}

// calendarCall hands one request to EventKit and reads the JSON reply.
func calendarCall(request []byte) (any, error) {
	in := C.CString(string(request))
	defer C.free(unsafe.Pointer(in))
	var status C.int
	out := C.qiaoCalendarCall(in, &status)
	if out == nil {
		return nil, calendarError{Code: "calendar_failed", Message: "系统日历没有返回结果。"}
	}
	defer C.free(unsafe.Pointer(out))
	var reply struct {
		OK    bool            `json:"ok"`
		Value json.RawMessage `json:"value"`
		Error *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal([]byte(C.GoString(out)), &reply); err != nil {
		return nil, fmt.Errorf("calendar: decode reply: %w", err)
	}
	if !reply.OK {
		if reply.Error != nil {
			return nil, calendarError{Code: reply.Error.Code, Message: reply.Error.Message}
		}
		return nil, calendarError{Code: "calendar_failed", Message: "系统日历没有返回结果。"}
	}
	var value any
	if len(reply.Value) > 0 {
		if err := json.Unmarshal(reply.Value, &value); err != nil {
			return nil, fmt.Errorf("calendar: decode value: %w", err)
		}
	}
	return value, nil
}
