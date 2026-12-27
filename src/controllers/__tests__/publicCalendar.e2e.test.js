const request = require('supertest');

// Mock ESM-only uuid v13 and DB models before loading the full Express app
jest.mock('uuid', () => ({ v4: () => '00000000-0000-0000-0000-000000000000' }));
jest.mock('../../models/Organization');
jest.mock('../../models/Event');
jest.mock('../../models/Meeting');
jest.mock('../../models/CalendarBooking');

const Organization = require('../../models/Organization');
const Event = require('../../models/Event');
const Meeting = require('../../models/Meeting');
const CalendarBooking = require('../../models/CalendarBooking');
const { _clearCache } = require('../publicCalendarController');

const app = require('../../app');

function chain(result) {
    return {
        select: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(result)
    };
}

describe('Public Calendar — Full Express App E2E Tests', () => {
    const start = new Date();
    start.setDate(1);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 35);

    const startDate = start.toISOString();
    const endDate = end.toISOString();

    beforeEach(() => {
        jest.clearAllMocks();
        _clearCache();
    });

    test('E2E: unauthenticated visitor loads standalone calendar via shareSlug and receives only public items', async () => {
        Organization.findOne.mockReturnValue({
            select: jest.fn().mockReturnThis(),
            lean: jest.fn().mockResolvedValue({
                _id: 'org-e2e-1',
                name: 'Kerala Community Center',
                logoUrl: null,
                primaryColor: '#0d9488',
                secondaryColor: '#0f766e',
                city: 'Ernakulam',
                publicCalendar: { isEnabled: true, shareSlug: 'kerala-center' }
            })
        });

        Event.find.mockReturnValue(chain([
            {
                _id: 'e-public',
                name: 'Onam Celebration',
                type: 'cultural',
                startDate: new Date(start.getTime() + 5 * 86400000),
                endDate: new Date(start.getTime() + 5 * 86400000),
                startTime: '10:00',
                endTime: '17:00',
                location: 'Main Grounds',
                status: 'upcoming',
                description: 'Open to all families'
            }
        ]));
        Meeting.find.mockReturnValue(chain([]));
        CalendarBooking.find.mockReturnValue(chain([]));

        // Full middleware stack (helmet, cors, trust proxy, express.json, logger, rateLimit, controller)
        const res = await request(app)
            .get('/api/public/calendar/kerala-center')
            .query({ startDate, endDate })
            .set('X-Forwarded-For', '203.0.113.10');

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data.organization.shareSlug).toBe('kerala-center');
        expect(res.body.data.items).toHaveLength(1);
        expect(res.body.data.items[0].title).toBe('Onam Celebration');
        expect(res.headers['ratelimit-limit']).toBeDefined();
        expect(res.headers['cache-control']).toContain('public, max-age=60');
        expect(app.get('trust proxy')).toBe(1);

        // Confirm internal events are excluded at query level
        expect(Event.find).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'public' }));
        expect(Meeting.find).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'public' }));
        expect(CalendarBooking.find).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'public' }));
    });

    test('E2E: protected admin calendar route still rejects unauthenticated requests with 401', async () => {
        const res = await request(app)
            .get('/api/organizations/507f1f77bcf86cd799439011/calendar')
            .query({ startDate, endDate });

        expect(res.status).toBe(401);
    });
});
