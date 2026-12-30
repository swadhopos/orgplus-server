jest.mock('../../models/Organization', () => ({
    findOne: jest.fn(),
}));
jest.mock('../../models/CalendarBooking', () => ({}));
jest.mock('../../models/Event', () => ({}));
jest.mock('../../models/Meeting', () => ({}));
jest.mock('../publicCalendarController', () => ({
    _clearCache: jest.fn(),
}));

const Organization = require('../../models/Organization');
const publicCalendarController = require('../publicCalendarController');
const calendarController = require('../calendarController');

const createMockRes = () => {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
};

describe('calendarController public calendar settings', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('getPublicCalendarSettings', () => {
        test('returns existing publicCalendar settings without saving', async () => {
            const org = {
                _id: 'org-1',
                publicCalendar: { isEnabled: false, shareSlug: 'my-org-slug' },
                save: jest.fn(),
            };
            Organization.findOne.mockResolvedValue(org);

            const req = { params: { orgId: 'org-1' } };
            const res = createMockRes();
            const next = jest.fn();

            await calendarController.getPublicCalendarSettings(req, res, next);

            expect(next).not.toHaveBeenCalled();
            expect(org.save).not.toHaveBeenCalled();
            expect(publicCalendarController._clearCache).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith({
                success: true,
                data: { isEnabled: false, shareSlug: 'my-org-slug' },
            });
        });

        test('auto-generates shareSlug for legacy org without publicCalendar', async () => {
            const org = {
                _id: 'org-2',
                save: jest.fn().mockResolvedValue(true),
            };
            Organization.findOne.mockResolvedValue(org);

            const req = { params: { orgId: 'org-2' } };
            const res = createMockRes();
            const next = jest.fn();

            await calendarController.getPublicCalendarSettings(req, res, next);

            expect(next).not.toHaveBeenCalled();
            expect(org.save).toHaveBeenCalledTimes(1);
            expect(publicCalendarController._clearCache).toHaveBeenCalledTimes(1);
            expect(org.publicCalendar.isEnabled).toBe(true);
            expect(typeof org.publicCalendar.shareSlug).toBe('string');
            expect(org.publicCalendar.shareSlug.length).toBeGreaterThan(10);
            expect(res.status).toHaveBeenCalledWith(200);
        });

        test('passes 404 AppError when organization not found', async () => {
            Organization.findOne.mockResolvedValue(null);

            const req = { params: { orgId: 'missing' } };
            const res = createMockRes();
            const next = jest.fn();

            await calendarController.getPublicCalendarSettings(req, res, next);

            expect(next).toHaveBeenCalledTimes(1);
            expect(next.mock.calls[0][0].statusCode).toBe(404);
        });
    });

    describe('updatePublicCalendarSettings', () => {
        test('toggles isEnabled and clears cache', async () => {
            const org = {
                _id: 'org-1',
                publicCalendar: { isEnabled: true, shareSlug: 'existing-slug' },
                save: jest.fn().mockResolvedValue(true),
            };
            Organization.findOne.mockResolvedValue(org);

            const req = {
                params: { orgId: 'org-1' },
                body: { isEnabled: false },
            };
            const res = createMockRes();
            const next = jest.fn();

            await calendarController.updatePublicCalendarSettings(req, res, next);

            expect(next).not.toHaveBeenCalled();
            expect(org.publicCalendar.isEnabled).toBe(false);
            expect(org.publicCalendar.shareSlug).toBe('existing-slug');
            expect(org.save).toHaveBeenCalledTimes(1);
            expect(publicCalendarController._clearCache).toHaveBeenCalledTimes(1);
            expect(res.json).toHaveBeenCalledWith({
                success: true,
                data: { isEnabled: false, shareSlug: 'existing-slug' },
            });
        });

        test('regenerates shareSlug when regenerateSlug is true', async () => {
            const org = {
                _id: 'org-1',
                publicCalendar: { isEnabled: true, shareSlug: 'old-slug' },
                save: jest.fn().mockResolvedValue(true),
            };
            Organization.findOne.mockResolvedValue(org);

            const req = {
                params: { orgId: 'org-1' },
                body: { regenerateSlug: true },
            };
            const res = createMockRes();
            const next = jest.fn();

            await calendarController.updatePublicCalendarSettings(req, res, next);

            expect(next).not.toHaveBeenCalled();
            expect(org.publicCalendar.shareSlug).not.toBe('old-slug');
            expect(org.save).toHaveBeenCalledTimes(1);
            expect(publicCalendarController._clearCache).toHaveBeenCalledTimes(1);
        });
    });
});
