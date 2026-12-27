const Joi = require('joi');
const Organization = require('../models/Organization');
const Event = require('../models/Event');
const Meeting = require('../models/Meeting');
const CalendarBooking = require('../models/CalendarBooking');
const logger = require('../utils/logger');

const MAX_RANGE_DAYS = 45;
const MAX_YEAR_OFFSET = 2;
const MAX_ITEMS_PER_COLLECTION = 200;
const MAX_DESCRIPTION_LENGTH = 500;
const CACHE_TTL_MS = 60 * 1000; // 60 seconds
const MAX_CACHE_ENTRIES = 500;

const responseCache = new Map();

const querySchema = Joi.object({
    slug: Joi.string()
        .trim()
        .min(2)
        .max(64)
        .pattern(/^[a-zA-Z0-9-]+$/)
        .required(),
    startDate: Joi.date().iso().required(),
    endDate: Joi.date().iso().required()
});

/**
 * Truncate description for safe, lightweight public payloads.
 */
function truncateDescription(text) {
    if (!text) return null;
    if (text.length <= MAX_DESCRIPTION_LENGTH) return text;
    return `${text.slice(0, MAX_DESCRIPTION_LENGTH - 3)}...`;
}

/**
 * Derive effective booking status in memory so public GET requests never write to MongoDB.
 */
function resolveBookingStatus(booking, now) {
    if (booking.status !== 'scheduled' || booking.autoCompleteWhenExpired === false) {
        return booking.status;
    }

    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const bookingDate = new Date(booking.date);
    const bookingDay = new Date(bookingDate.getFullYear(), bookingDate.getMonth(), bookingDate.getDate());

    if (bookingDay < startOfToday) {
        return 'completed';
    }

    if (bookingDay.getTime() === startOfToday.getTime() && booking.endTime) {
        const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        if (booking.endTime < currentTime) {
            return 'completed';
        }
    }

    return booking.status;
}

/**
 * Bounded TTL cache helper to prevent repeated MongoDB hits and unbounded memory growth.
 */
function getCached(key) {
    const entry = responseCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        responseCache.delete(key);
        return null;
    }
    return entry.payload;
}

function setCached(key, payload) {
    if (responseCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = responseCache.keys().next().value;
        responseCache.delete(oldestKey);
    }
    responseCache.set(key, {
        payload,
        expiresAt: Date.now() + CACHE_TTL_MS
    });
}

function _clearCache() {
    responseCache.clear();
}

/**
 * @desc    Get public calendar items (visibility: 'public' only) for an organization by shareSlug
 * @route   GET /api/public/calendar/:slug?startDate=...&endDate=...
 * @access  Public (Rate-limited, read-only, cached)
 */
const getPublicCalendar = async (req, res, next) => {
    try {
        const { error, value } = querySchema.validate({
            slug: req.params.slug,
            startDate: req.query.startDate,
            endDate: req.query.endDate
        });

        if (error) {
            logger.warn('[PublicCalendar] Validation rejected', { reason: error.message });
            return res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_PARAMETERS',
                    message: 'Please provide a valid calendar slug, startDate, and endDate.'
                }
            });
        }

        const slug = value.slug.toLowerCase();
        const start = new Date(value.startDate);
        const end = new Date(value.endDate);

        if (end < start) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_DATE_RANGE',
                    message: 'endDate must be on or after startDate.'
                }
            });
        }

        const diffDays = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
        if (diffDays > MAX_RANGE_DAYS) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'RANGE_TOO_LARGE',
                    message: `Date range cannot exceed ${MAX_RANGE_DAYS} days.`
                }
            });
        }

        const now = new Date();
        const minAllowed = new Date(now.getFullYear() - MAX_YEAR_OFFSET, now.getMonth(), 1);
        const maxAllowed = new Date(now.getFullYear() + MAX_YEAR_OFFSET, now.getMonth() + 1, 0, 23, 59, 59, 999);

        if (start < minAllowed || end > maxAllowed) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'DATE_OUT_OF_WINDOW',
                    message: `Calendar queries are limited to within ${MAX_YEAR_OFFSET} years of today.`
                }
            });
        }

        const cacheKey = `${slug}:${start.toISOString()}:${end.toISOString()}`;
        const cachedPayload = getCached(cacheKey);
        if (cachedPayload) {
            res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
            return res.status(200).json(cachedPayload);
        }

        // Resolve organization strictly by shareSlug
        const org = await Organization.findOne({
            'publicCalendar.shareSlug': slug,
            isDeleted: false,
            status: 'active'
        })
            .select('_id name logoUrl primaryColor secondaryColor city publicCalendar')
            .lean();

        if (!org) {
            return res.status(404).json({
                success: false,
                error: {
                    code: 'CALENDAR_NOT_FOUND',
                    message: 'Public calendar not found.'
                }
            });
        }

        if (org.publicCalendar && org.publicCalendar.isEnabled === false) {
            return res.status(403).json({
                success: false,
                error: {
                    code: 'CALENDAR_DISABLED',
                    message: 'This organization has disabled its public calendar.'
                }
            });
        }

        const orgId = org._id;

        // Strictly read-only, strictly public visibility only
        const [events, meetings, bookings] = await Promise.all([
            Event.find({
                organizationId: orgId,
                isDeleted: false,
                visibility: 'public',
                $or: [
                    { startDate: { $gte: start, $lte: end } },
                    { startDate: { $lt: start }, endDate: { $gte: start } }
                ]
            })
                .select('_id name type startDate endDate startTime endTime location status description')
                .limit(MAX_ITEMS_PER_COLLECTION)
                .lean(),

            Meeting.find({
                organizationId: orgId,
                meetingDate: { $gte: start, $lte: end },
                status: { $in: ['scheduled', 'completed'] },
                visibility: 'public'
            })
                .select('_id title meetingDate startTime endTime location status description')
                .limit(MAX_ITEMS_PER_COLLECTION)
                .lean(),

            CalendarBooking.find({
                organizationId: orgId,
                date: { $gte: start, $lte: end },
                visibility: 'public'
            })
                .select('_id title type date startTime endTime location status autoCompleteWhenExpired description')
                .limit(MAX_ITEMS_PER_COLLECTION)
                .lean()
        ]);

        const items = [
            ...events.map((e) => ({
                id: String(e._id),
                source: 'event',
                title: e.name,
                type: e.type || 'general',
                date: e.startDate,
                endDate: e.endDate || e.startDate,
                startTime: e.startTime || null,
                endTime: e.endTime || null,
                location: e.location || null,
                status: e.status,
                description: truncateDescription(e.description)
            })),
            ...meetings.map((m) => ({
                id: String(m._id),
                source: 'meeting',
                title: m.title,
                type: 'committee_meeting',
                date: m.meetingDate,
                endDate: m.meetingDate,
                startTime: m.startTime || null,
                endTime: m.endTime || null,
                location: m.location || null,
                status: m.status,
                description: truncateDescription(m.description)
            })),
            ...bookings.map((b) => ({
                id: String(b._id),
                source: 'booking',
                title: b.title,
                type: b.type || 'other',
                date: b.date,
                endDate: b.date,
                startTime: b.startTime || null,
                endTime: b.endTime || null,
                location: b.location || null,
                status: resolveBookingStatus(b, now),
                description: truncateDescription(b.description)
            }))
        ].sort((a, b) => {
            const dateDiff = new Date(a.date).getTime() - new Date(b.date).getTime();
            if (dateDiff !== 0) return dateDiff;
            return (a.startTime || '').localeCompare(b.startTime || '');
        });

        const payload = {
            success: true,
            data: {
                organization: {
                    name: org.name,
                    logoUrl: org.logoUrl || null,
                    primaryColor: org.primaryColor || '#2563eb',
                    secondaryColor: org.secondaryColor || '#1e40af',
                    city: org.city || null,
                    shareSlug: org.publicCalendar?.shareSlug || slug
                },
                range: {
                    startDate: start.toISOString(),
                    endDate: end.toISOString()
                },
                items
            }
        };

        setCached(cacheKey, payload);
        res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        return res.status(200).json(payload);
    } catch (err) {
        return next(err);
    }
};

module.exports = {
    getPublicCalendar,
    truncateDescription,
    resolveBookingStatus,
    _clearCache,
    MAX_RANGE_DAYS,
    MAX_YEAR_OFFSET,
    MAX_CACHE_ENTRIES
};

