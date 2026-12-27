const queueService = require('../services/queueService');
const logger = require('../utils/logger');

/**
 * Public endpoint to fetch live sanitized queue status
 */
exports.getPublicLive = async (req, res) => {
  try {
    const { slug } = req.params;
    const data = await queueService.getPublicLive(slug);
    res.json({ success: true, data });
  } catch (err) {
    logger.warn('[PublicQueueController] getPublicLive warning:', { message: err.message, slug: req.params.slug });
    res.status(err.statusCode || 404).json({
      success: false,
      error: { message: err.message || 'Queue not found or unavailable' }
    });
  }
};

/**
 * Public endpoint for participant to look up personal position in queue
 */
exports.lookupMyTicket = async (req, res) => {
  try {
    const { slug } = req.params;
    const { identifier } = req.body;

    if (!identifier) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please provide your token number or last 4 digits of phone' }
      });
    }

    const data = await queueService.lookupPublicTicket(slug, identifier);
    res.json({ success: true, data });
  } catch (err) {
    logger.warn('[PublicQueueController] lookupMyTicket warning:', { message: err.message });
    res.status(err.statusCode || 400).json({
      success: false,
      error: { message: err.message }
    });
  }
};
