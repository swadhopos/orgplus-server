const express = require('express');
const rateLimit = require('express-rate-limit');
const { verifyCertificate } = require('../controllers/publicController');
const { getPublicLive, lookupMyTicket } = require('../controllers/publicQueueController');
const { getPublicCalendar } = require('../controllers/publicCalendarController');

const router = express.Router();

/**
 * Strict Rate Limiter for Verification Endpoint
 * Limits each IP to 5 requests per 15 minutes to prevent brute-force attacks.
 */
const verifyStrictLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 mins
    max: 5, // Limit each IP to 5 requests per windowMs
    message: {
        success: false,
        error: {
            code: 'TOO_MANY_REQUESTS',
            message: 'Too many verification attempts from this IP, please try again after 15 minutes'
        }
    },
    standardHeaders: true,
    legacyHeaders: false,
});

/**
 * Rate Limiter for Public Queue Live Board
 * Limits each IP to 60 requests per minute
 */
const queueLiveLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 60,
    message: {
        success: false,
        error: {
            code: 'TOO_MANY_REQUESTS',
            message: 'Too many live queue requests from this IP, please wait a moment'
        }
    },
    standardHeaders: true,
    legacyHeaders: false,
});

/**
 * Rate Limiter for Participant Ticket Lookup
 * Limits each IP to 30 requests per 15 minutes to prevent enumeration
 */
const queueLookupLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 mins
    max: 30,
    message: {
        success: false,
        error: {
            code: 'TOO_MANY_REQUESTS',
            message: 'Too many ticket lookup attempts, please try again later'
        }
    },
    standardHeaders: true,
    legacyHeaders: false,
});

/**
 * Normal Rate Limiter for Public Calendar
 * Limits each IP to 60 requests per minute
 */
const calendarPublicLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 60,
    message: {
        success: false,
        error: {
            code: 'TOO_MANY_REQUESTS',
            message: 'Too many calendar requests from this IP, please wait a moment'
        }
    },
    standardHeaders: true,
    legacyHeaders: false,
});

// @route   POST /api/public/verify-certificate
// @desc    Verify a certificate by ID and holder's Date of Birth
// @access  Public (Rate-limited)
router.post('/verify-certificate', verifyStrictLimiter, verifyCertificate);

// @route   GET /api/public/queues/:slug/live
// @desc    Get live sanitized queue status board
// @access  Public (Rate-limited)
router.get('/queues/:slug/live', queueLiveLimiter, getPublicLive);

// @route   POST /api/public/queues/:slug/lookup
// @desc    Participant lookup position in queue
// @access  Public (Rate-limited)
router.post('/queues/:slug/lookup', queueLookupLimiter, lookupMyTicket);

// @route   GET /api/public/calendar/:slug
// @desc    Get public calendar items (visibility: 'public' only) by shareSlug
// @access  Public (Rate-limited, read-only, cached)
router.get('/calendar/:slug', calendarPublicLimiter, getPublicCalendar);

module.exports = router;
