jest.mock('../../models/Organization', () => ({
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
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

const mockFindOneLean = (doc) => {
    Organization.findOne.mockReturnValue({
        select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(doc),
        }),
    });
};

describe('calendarController public calendar settings', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('getPublicCalendarSettings', () => {
                test('returns existing publicCalendar settings without writing to DB', async () => {
                mockFindOneLean({
                    _id: 'org-1',
                    publicCalendar: { isEnabled: false, shareSlug: 'my-org-slug' },
            });

        const req = { params: { orgId: 'org-1' } };
        const res = createMockRes();
        const next = jest.fn();

        await calendarController.getPublicCalendarSettings(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(Organization.findOneAndUpdate).not.toHaveBeenCalled();
        expect(publicCalendarController._clearCache).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith({
            success: true,
            data: { isEnabled: false, shareSlug: 'my-org-slug' },
        });
    });

        test('auto-generates and persists shareSlug via findOneAndUpdate for legacy org without publicCalendar', async () => {
            mockFindOneLean({ _id: 'org-2' });
            Organization.findOneAndUpdate.mockResolvedValue({ _id: 'org-2' });

            const req = { params: { orgId: 'org-2' } };
            const res = createMockRes();
            const next = jest.fn();

            await calendarController.getPublicCalendarSettings(req, res, next);

            expect(next).not.toHaveBeenCalled();
            expect(Organization.findOneAndUpdate).toHaveBeenCalledTimes(1);
            const [filter, update] = Organization.findOneAndUpdate.mock.calls[0];
            expect(filter).toEqual({ _id: 'org-2', isDeleted: false });
            expect(update.$set['publicCalendar.isEnabled']).toBe(true);
            expect(typeof update.$set['publicCalendar.shareSlug']).toBe('string');
            expect(update.$set['publicCalendar.shareSlug'].length).toBeGreaterThan(10);
            expect(publicCalendarController._clearCache).toHaveBeenCalledTimes(1);
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith({
                success: true,
                data: {
                    isEnabled: true,
                    shareSlug: update.$set['publicCalendar.shareSlug'],
                },
            });
        });

        test('passes 404 AppError when organization not found', async () => {
            mockFindOneLean(null);

            const req = { params: { orgId: 'missing' } };
            const res = createMockRes();
            const next = jest.fn();

            await calendarController.getPublicCalendarSettings(req, res, next);

            expect(next).toHaveBeenCalledTimes(1);
            expect(next.mock.calls[0][0].statusCode).toBe(404);
        });
    });

    describe('updatePublicCalendarSettings', () => {
                test('toggles isEnabled and clears cache while keeping existing shareSlug', async () => {
                mockFindOneLean({
                    _id: 'org-1',
                    publicCalendar: { isEnabled: true, shareSlug: 'existing-slug' },
            });
        Organization.findOneAndUpdate.mockResolvedValue({ _id: 'org-1' });

        const req = {
            params: { orgId: 'org-1' },
            body: { isEnabled: false },
        };
        const res = createMockRes();
        const next = jest.fn();

        await calendarController.updatePublicCalendarSettings(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(Organization.findOneAndUpdate).toHaveBeenCalledWith(
            { _id: 'org-1', isDeleted: false },
            {
                $set: {
                    'publicCalendar.isEnabled': false,
                    'publicCalendar.shareSlug': 'existing-slug',
                },
            },
            { new: true }
        );
        expect(publicCalendarController._clearCache).toHaveBeenCalledTimes(1);
        expect(res.json).toHaveBeenCalledWith({
            success: true,
            data: { isEnabled: false, shareSlug: 'existing-slug' },
        });
    });

    test('regenerates shareSlug when regenerateSlug is true', async () => {
            mockFindOneLean({
                _id: 'org-1',
                publicCalendar: { isEnabled: true, shareSlug: 'old-slug' },
    });
    Organization.findOneAndUpdate.mockResolvedValue({ _id: 'org-1' });

    const req = {
        params: { orgId: 'org-1' },
        body: { regenerateSlug: true },
    };
    const res = createMockRes();
    const next = jest.fn();

    await calendarController.updatePublicCalendarSettings(req, res, next);

    expect(next).not.toHaveBeenCalled();
    const [, update] = Organization.findOneAndUpdate.mock.calls[0];
    expect(update.$set['publicCalendar.shareSlug']).not.toBe('old-slug');
    expect(Organization.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(publicCalendarController._clearCache).toHaveBeenCalledTimes(1);
});
    });
});
