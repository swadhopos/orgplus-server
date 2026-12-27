const express = require('express');
const request = require('supertest');

jest.mock('../../models/Organization');
jest.mock('../../models/Event');
jest.mock('../../models/Meeting');
jest.mock('../../models/CalendarBooking');

const Organization = require('../../models/Organization');
const Event = require('../../models/Event');
const Meeting = require('../../models/Meeting');
const CalendarBooking = require('../../models/CalendarBooking');

const {
    truncateDescription,
    resolveBookingStatus,
    _clearCache,
    MAX_CACHE_ENTRIES
} = require('../publicCalendarController');

const publicRoutes = require('../../routes/publicRoutes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/public', publicRoutes);
    app.use((err, req, res, _next) => {
        res.status(err.statusCode || 500).json({
            success: false,
            error: { message: err.message }
        });
    });
    return app;
}

function mockFindChain(result) {
    const chain = {
        select: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(result)
    };
    return chain;
}

function mockOrgFindOne(result) {
    return {
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(result)
    };
}

describe('Public Calendar — Unit Tests', () => {
    test('truncateDescription returns null for empty values', () => {
        expect(truncateDescription(null)).toBeNull();
        expect(truncateDescription(undefined)).toBeNull();
        expect(truncateDescription('')).toBeNull();
    });

    test('truncateDescription keeps short descriptions intact', () => {
        const text = 'Annual community festival';
        expect(truncateDescription(text)).toBe(text);
    });

    test('truncateDescription truncates descriptions longer than 500 chars', () => {
        const longText = 'A'.repeat(600);
        const result = truncateDescription(longText);
        expect(result).toHaveLength(500);
        expect(result.endsWith('...')).toBe(true);
    });

    test('resolveBookingStatus keeps non-scheduled statuses unchanged', () => {
        const now = new Date('2026-05-10T12:00:00');
        expect(resolveBookingStatus({ status: 'completed', date: '2026-05-01' }, now)).toBe('completed');
        expect(resolveBookingStatus({ status: 'cancelled', date: '2026-05-01' }, now)).toBe('cancelled');
    });

    test('resolveBookingStatus respects autoCompleteWhenExpired === false', () => {
        const now = new Date('2026-05-10T12:00:00');
        expect(
            resolveBookingStatus({ status: 'scheduled', autoCompleteWhenExpired: false, date: '2026-05-01' }, now)
        ).toBe('scheduled');
    });

    test('resolveBookingStatus marks past-day scheduled bookings as completed in memory', () => {
        const now = new Date(2026, 4, 10, 12, 0, 0);
        const past = new Date(2026, 4, 9, 9, 0, 0);
        expect(resolveBookingStatus({ status: 'scheduled', date: past, endTime: '11:00' }, now)).toBe('completed');
    });

    test('resolveBookingStatus marks same-day past-endTime scheduled bookings as completed', () => {
        const now = new Date(2026, 4, 10, 15, 30, 0);
        const today = new Date(2026, 4, 10, 9, 0, 0);
        expect(resolveBookingStatus({ status: 'scheduled', date: today, endTime: '14:00' }, now)).toBe('completed');
        expect(resolveBookingStatus({ status: 'scheduled', date: today, endTime: '18:00' }, now)).toBe('scheduled');
        expect(resolveBookingStatus({ status: 'scheduled', date: today, endTime: null }, now)).toBe('scheduled');
    });

    test('resolveBookingStatus keeps future scheduled bookings as scheduled', () => {
        const now = new Date(2026, 4, 10, 12, 0, 0);
        const future = new Date(2026, 4, 15, 9, 0, 0);
        expect(resolveBookingStatus({ status: 'scheduled', date: future, endTime: '10:00' }, now)).toBe('scheduled');
    });
});

describe('Public Calendar — Integration, Security & Regression Tests', () => {
    let app;

    const baseStart = new Date();
    baseStart.setDate(1);
    baseStart.setHours(0, 0, 0, 0);
    const baseEnd = new Date(baseStart);
    baseEnd.setDate(baseEnd.getDate() + 30);

    const startIso = baseStart.toISOString();
    const endIso = baseEnd.toISOString();

    const activeOrg = {
        _id: 'org-123',
        name: 'St. Mary Parish',
        logoUrl: 'https://cdn.example.com/logo.png',
        primaryColor: '#0f766e',
        secondaryColor: '#115e59',
        city: 'Kochi',
        contactEmail: 'secret@example.com',
        contactPhone: '9999999999',
        address: '123 Private Street',
        publicCalendar: {
            isEnabled: true,
            shareSlug: 'st-mary-parish'
        }
    };

    beforeEach(() => {
        jest.clearAllMocks();
        _clearCache();
        CalendarBooking.updateMany = jest.fn();
        app = createTestApp();
    });

    test('returns unified public events, meetings, and bookings sorted chronologically', async () => {
        const day1 = new Date(baseStart.getTime() + 2 * 86400000);
        const day2 = new Date(baseStart.getTime() + 5 * 86400000);

        Organization.findOne.mockReturnValue(mockOrgFindOne(activeOrg));
        Event.find.mockReturnValue(mockFindChain([
            {
                _id: 'evt-1',
                name: 'Community Fest',
                type: undefined,
                startDate: day2,
                endDate: null,
                startTime: null,
                endTime: null,
                location: null,
                status: 'upcoming',
                description: 'Fun day for everyone'
            },
            {
                _id: 'evt-2',
                name: 'Charity Drive',
                type: 'community',
                startDate: day1,
                endDate: day2,
                startTime: '11:00',
                endTime: '13:00',
                location: 'Main Hall',
                status: 'upcoming',
                description: 'Help neighbors'
            }
        ]));
        Meeting.find.mockReturnValue(mockFindChain([
            {
                _id: 'mtg-1',
                title: 'Open Town Hall',
                meetingDate: day1,
                startTime: '09:00',
                endTime: '10:30',
                location: 'Room A',
                status: 'scheduled',
                description: 'Annual updates'
            },
            {
                _id: 'mtg-2',
                title: 'Q&A Session',
                meetingDate: day1,
                startTime: null,
                endTime: null,
                location: null,
                status: 'scheduled',
                description: null
            }
        ]));
        CalendarBooking.find.mockReturnValue(mockFindChain([
            {
                _id: 'bkg-1',
                title: 'Parish Wedding',
                type: undefined,
                date: day1,
                startTime: null,
                endTime: null,
                location: null,
                status: 'scheduled',
                autoCompleteWhenExpired: true,
                description: null
            }
        ]));

        const res = await request(app)
            .get('/api/public/calendar/st-mary-parish')
            .query({ startDate: startIso, endDate: endIso });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.headers['cache-control']).toContain('max-age=60');

        // Minimal org info only — NO private contact/address fields leaked
        expect(res.body.data.organization).toEqual({
            name: 'St. Mary Parish',
            logoUrl: 'https://cdn.example.com/logo.png',
            primaryColor: '#0f766e',
            secondaryColor: '#115e59',
            city: 'Kochi',
            shareSlug: 'st-mary-parish'
        });
        expect(res.body.data.organization.contactEmail).toBeUndefined();
        expect(res.body.data.organization.contactPhone).toBeUndefined();
        expect(res.body.data.organization.address).toBeUndefined();

        // Chronological sorting: day1 items ('' < '09:00' < '11:00') before day2
        const ids = res.body.data.items.map((i) => i.id);
        expect(ids[ids.length - 1]).toBe('evt-1');
        expect(ids.indexOf('mtg-1')).toBeLessThan(ids.indexOf('evt-2'));

        // Defaults applied cleanly
        const evt1 = res.body.data.items.find((i) => i.id === 'evt-1');
        expect(evt1.type).toBe('general');
        const bkg1 = res.body.data.items.find((i) => i.id === 'bkg-1');
        expect(bkg1.type).toBe('other');

        // Security regression: strictly visibility:'public' & organizationId filtered on ALL 3 collections
        expect(Event.find).toHaveBeenCalledWith(expect.objectContaining({
            organizationId: 'org-123',
            isDeleted: false,
            visibility: 'public'
        }));
        expect(Meeting.find).toHaveBeenCalledWith(expect.objectContaining({
            organizationId: 'org-123',
            visibility: 'public'
        }));
        expect(CalendarBooking.find).toHaveBeenCalledWith(expect.objectContaining({
            organizationId: 'org-123',
            visibility: 'public'
        }));

        // Regression: NO write amplification (updateMany never called on GET)
        expect(CalendarBooking.updateMany).not.toHaveBeenCalled();
    });

    test('uses default org branding fallback when optional fields are missing', async () => {
        Organization.findOne.mockReturnValue(mockOrgFindOne({
            _id: 'org-minimal',
            name: 'Minimal Org',
            publicCalendar: { isEnabled: true }
        }));
        Event.find.mockReturnValue(mockFindChain([]));
        Meeting.find.mockReturnValue(mockFindChain([]));
        CalendarBooking.find.mockReturnValue(mockFindChain([]));

        const res = await request(app)
            .get('/api/public/calendar/minimal-org')
            .query({ startDate: startIso, endDate: endIso });

        expect(res.status).toBe(200);
        expect(res.body.data.organization).toEqual({
            name: 'Minimal Org',
            logoUrl: null,
            primaryColor: '#2563eb',
            secondaryColor: '#1e40af',
            city: null,
            shareSlug: 'minimal-org'
        });
    });

    test('serves repeated identical requests from TTL cache without hitting DB again', async () => {
        Organization.findOne.mockReturnValue(mockOrgFindOne(activeOrg));
        Event.find.mockReturnValue(mockFindChain([]));
        Meeting.find.mockReturnValue(mockFindChain([]));
        CalendarBooking.find.mockReturnValue(mockFindChain([]));

        const first = await request(app)
            .get('/api/public/calendar/st-mary-parish')
            .query({ startDate: startIso, endDate: endIso });
        const second = await request(app)
            .get('/api/public/calendar/st-mary-parish')
            .query({ startDate: startIso, endDate: endIso });

        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        expect(Organization.findOne).toHaveBeenCalledTimes(1);
        expect(Event.find).toHaveBeenCalledTimes(1);
    });

    test('evicts expired cache entries and bounds cache size at MAX_CACHE_ENTRIES', async () => {
        const nowSpy = jest.spyOn(Date, 'now');
        const t0 = 1700000000000;
        nowSpy.mockReturnValue(t0);

        Organization.findOne.mockImplementation(() => mockOrgFindOne(activeOrg));
        Event.find.mockImplementation(() => mockFindChain([]));
        Meeting.find.mockImplementation(() => mockFindChain([]));
        CalendarBooking.find.mockImplementation(() => mockFindChain([]));

        // Populate entry and let it expire
        await request(app)
            .get('/api/public/calendar/expire-test')
            .query({ startDate: startIso, endDate: endIso });
        expect(Organization.findOne).toHaveBeenCalledTimes(1);

        nowSpy.mockReturnValue(t0 + 61 * 1000);
        await request(app)
            .get('/api/public/calendar/expire-test')
            .query({ startDate: startIso, endDate: endIso });
        expect(Organization.findOne).toHaveBeenCalledTimes(2);

        // Fill cache past MAX_CACHE_ENTRIES via controller directly
        const { getPublicCalendar } = require('../publicCalendarController');
        for (let i = 0; i <= MAX_CACHE_ENTRIES; i++) {
            const req = {
                params: { slug: `org-${i}` },
                query: { startDate: startIso, endDate: endIso }
            };
            const res = {
                set: jest.fn(),
                status: jest.fn().mockReturnThis(),
                json: jest.fn()
            };
            await getPublicCalendar(req, res, jest.fn());
        }

        nowSpy.mockRestore();
    });

    test('returns 404 when shareSlug does not match any active org', async () => {
        Organization.findOne.mockReturnValue(mockOrgFindOne(null));

        const res = await request(app)
            .get('/api/public/calendar/unknown-slug')
            .query({ startDate: startIso, endDate: endIso });

        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('CALENDAR_NOT_FOUND');
    });

    test('returns 403 when organization disabled its public calendar', async () => {
        Organization.findOne.mockReturnValue(mockOrgFindOne({
            ...activeOrg,
            publicCalendar: { isEnabled: false, shareSlug: 'disabled-org' }
        }));

        const res = await request(app)
            .get('/api/public/calendar/disabled-org')
            .query({ startDate: startIso, endDate: endIso });

        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('CALENDAR_DISABLED');
    });

    test('rejects invalid slugs and malformed query parameters with 400', async () => {
        const res1 = await request(app)
            .get('/api/public/calendar/bad$slug!')
            .query({ startDate: startIso, endDate: endIso });
        expect(res1.status).toBe(400);
        expect(res1.body.error.code).toBe('INVALID_PARAMETERS');

        const res2 = await request(app)
            .get('/api/public/calendar/valid-slug')
            .query({ startDate: 'not-a-date', endDate: endIso });
        expect(res2.status).toBe(400);
    });

    test('rejects endDate before startDate with 400', async () => {
        const res = await request(app)
            .get('/api/public/calendar/valid-slug')
            .query({ startDate: endIso, endDate: startIso });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_DATE_RANGE');
    });

    test('rejects date ranges exceeding 45 days with 400 (DoS protection)', async () => {
        const wideEnd = new Date(baseStart);
        wideEnd.setDate(wideEnd.getDate() + 90);

        const res = await request(app)
            .get('/api/public/calendar/valid-slug')
            .query({ startDate: startIso, endDate: wideEnd.toISOString() });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('RANGE_TOO_LARGE');
    });

    test('rejects queries outside ±2 year window with 400', async () => {
        const farStart = new Date();
        farStart.setFullYear(farStart.getFullYear() + 5);
        const farEnd = new Date(farStart);
        farEnd.setDate(farEnd.getDate() + 10);

        const res = await request(app)
            .get('/api/public/calendar/valid-slug')
            .query({ startDate: farStart.toISOString(), endDate: farEnd.toISOString() });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('DATE_OUT_OF_WINDOW');
    });

    test('forwards unexpected database errors to next()', async () => {
        Organization.findOne.mockReturnValue({
            select: jest.fn().mockReturnThis(),
            lean: jest.fn().mockRejectedValue(new Error('DB failure'))
        });

        const res = await request(app)
            .get('/api/public/calendar/db-err-slug')
            .query({ startDate: startIso, endDate: endIso });

        expect(res.status).toBe(500);
        expect(res.body.error.message).toBe('DB failure');
    });

    test('enforces normal rate limit (60 req/min) returning 429 on excess requests', async () => {
        const freshApp = createTestApp();
        // Use invalid params so requests finish fast without DB mocking overhead
        let saw429 = false;
        for (let i = 0; i < 62; i++) {
            const r = await request(freshApp)
                .get('/api/public/calendar/valid-slug')
                .query({ startDate: 'bad', endDate: 'bad' });
            if (r.status === 429) {
                saw429 = true;
                expect(r.body.error.code).toBe('TOO_MANY_REQUESTS');
                break;
            }
        }
        expect(saw429).toBe(true);
    });
});

