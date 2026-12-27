const crypto = require('crypto');
const Queue = require('../models/Queue');
const QueueItem = require('../models/QueueItem');
const queueService = require('../services/queueService');
const logger = require('../utils/logger');

/**
 * List all queues for an organization
 */
exports.listQueues = async (req, res) => {
  try {
    const { orgId } = req.params;
    const { status, search, page = 1, limit = 20 } = req.query;

    const filter = { organizationId: orgId };
    if (status && status !== 'all') {
      filter.status = status;
    }
    if (search && typeof search === 'string') {
      filter.title = { $regex: queueService.escapeRegex(search.trim()), $options: 'i' };
    }

    const safePage = Math.max(parseInt(page, 10) || 1, 1);
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const skip = (safePage - 1) * safeLimit;

    const [queues, total] = await Promise.all([
      Queue.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .lean(),
      Queue.countDocuments(filter)
    ]);

    // Enhance each queue with live counts
    const enhancedQueues = await Promise.all(
      queues.map(async q => {
        const [waitingCount, servedCount] = await Promise.all([
          QueueItem.countDocuments({ queueId: q._id, status: 'waiting' }),
          QueueItem.countDocuments({ queueId: q._id, status: 'completed' })
        ]);
        return {
          ...q,
          waitingCount,
          servedCount
        };
      })
    );

    res.json({
      success: true,
      data: enhancedQueues,
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        totalPages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (err) {
    logger.error('[QueueController] listQueues error:', err);
    res.status(500).json({ success: false, error: { message: 'Failed to fetch queues' } });
  }
};

/**
 * Create a new queue
 */
exports.createQueue = async (req, res) => {
  try {
    const { orgId } = req.params;
    const {
      title,
      description,
      serviceCategory,
      schedule,
      tokenStyling,
      recallSettings,
      queueSettings,
      counters,
      initialParticipants = []
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ success: false, error: { message: 'Queue title is required' } });
    }

    // Default status to 'scheduled' if a future date is provided, otherwise 'draft'
    let initialStatus = 'draft';
    if (schedule && schedule.scheduledDate) {
      initialStatus = 'scheduled';
    }

    const queue = new Queue({
      organizationId: orgId,
      title: title.trim(),
      description: description ? description.trim() : '',
      serviceCategory: serviceCategory || 'General',
      status: initialStatus,
      schedule: schedule || {},
      tokenStyling: tokenStyling || {},
      recallSettings: recallSettings || {},
      queueSettings: queueSettings || {},
      counters: counters && counters.length > 0 ? counters : ['Counter 1'],
      createdByUserId: req.user?.uid || 'system'
    });

    await queue.save();

    // If initial participants were passed in
    let addedResult = { addedCount: 0 };
    if (Array.isArray(initialParticipants) && initialParticipants.length > 0) {
      addedResult = await queueService.addParticipants(queue._id, orgId, initialParticipants);
    }

    res.status(201).json({
      success: true,
      data: queue,
      participantsAdded: addedResult.addedCount
    });
  } catch (err) {
    logger.error('[QueueController] createQueue error:', err);
    res.status(500).json({ success: false, error: { message: err.message || 'Failed to create queue' } });
  }
};

/**
 * Get single queue details with items and live statistics
 */
exports.getQueue = async (req, res) => {
  try {
    const { orgId, id } = req.params;
    const queue = await Queue.findOne({ _id: id, organizationId: orgId }).lean();
    if (!queue) {
      return res.status(404).json({ success: false, error: { message: 'Queue not found' } });
    }

    const [items, stats] = await Promise.all([
      QueueItem.find({ queueId: id }).sort({ tokenNumber: 1 }).lean(),
      Promise.all([
        QueueItem.countDocuments({ queueId: id, status: 'waiting' }),
        QueueItem.countDocuments({ queueId: id, status: 'serving' }),
        QueueItem.countDocuments({ queueId: id, status: 'completed' }),
        QueueItem.countDocuments({ queueId: id, status: 'skipped' })
      ])
    ]);

    res.json({
      success: true,
      data: {
        ...queue,
        items,
        counts: {
          waiting: stats[0],
          serving: stats[1],
          completed: stats[2],
          skipped: stats[3]
        }
      }
    });
  } catch (err) {
    logger.error('[QueueController] getQueue error:', err);
    res.status(500).json({ success: false, error: { message: 'Failed to fetch queue' } });
  }
};

/**
 * Update queue configuration or schedule
 */
exports.updateQueue = async (req, res) => {
  try {
    const { orgId, id } = req.params;
    const allowedUpdates = [
      'title',
      'description',
      'serviceCategory',
      'schedule',
      'tokenStyling',
      'recallSettings',
      'queueSettings',
      'counters'
    ];

    const updates = {};
    for (const key of allowedUpdates) {
      if (req.body[key] !== undefined) {
        updates[key] = req.body[key];
      }
    }

    // Only allow safe publicAccess flags (never allow overwriting shareSlug directly)
    if (req.body.publicAccess && typeof req.body.publicAccess === 'object') {
      const allowedPublicFields = ['isEnabled', 'maskNames', 'maskPhones', 'allowSelfLookup'];
      for (const field of allowedPublicFields) {
        if (typeof req.body.publicAccess[field] === 'boolean') {
          updates[`publicAccess.${field}`] = req.body.publicAccess[field];
        }
      }
    }

    const queue = await Queue.findOneAndUpdate(
      { _id: id, organizationId: orgId },
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!queue) {
      return res.status(404).json({ success: false, error: { message: 'Queue not found' } });
    }

    res.json({ success: true, data: queue });
  } catch (err) {
    logger.error('[QueueController] updateQueue error:', err);
    res.status(500).json({ success: false, error: { message: err.message || 'Failed to update queue' } });
  }
};

/**
 * Batch add participants or single walk-in
 */
exports.addItems = async (req, res) => {
  try {
    const { orgId, id } = req.params;
    const { participants, options } = req.body;

    if (!participants || !Array.isArray(participants) || participants.length === 0) {
      return res.status(400).json({ success: false, error: { message: 'Participants array is required' } });
    }

    const result = await queueService.addParticipants(id, orgId, participants, options);
    res.json({ success: true, data: result });
  } catch (err) {
    logger.error('[QueueController] addItems error:', err);
    res.status(err.statusCode || 500).json({ success: false, error: { message: err.message } });
  }
};

/**
 * Start the queue
 */
exports.startQueue = async (req, res) => {
  try {
    const { orgId, id } = req.params;
    const queue = await queueService.startQueue(id, orgId);
    res.json({ success: true, data: queue });
  } catch (err) {
    logger.error('[QueueController] startQueue error:', err);
    res.status(err.statusCode || 500).json({ success: false, error: { message: err.message } });
  }
};

/**
 * Call next participant
 */
exports.callNext = async (req, res) => {
  try {
    const { orgId, id } = req.params;
    const { counter } = req.body;
    const result = await queueService.callNext(id, orgId, counter);
    res.json({ success: true, data: result });
  } catch (err) {
    logger.error('[QueueController] callNext error:', err);
    res.status(err.statusCode || 500).json({ success: false, error: { message: err.message } });
  }
};

/**
 * Skip participant
 */
exports.skipItem = async (req, res) => {
  try {
    const { orgId, id, itemId } = req.params;
    const item = await queueService.skipItem(id, orgId, itemId);
    res.json({ success: true, data: item });
  } catch (err) {
    logger.error('[QueueController] skipItem error:', err);
    res.status(err.statusCode || 500).json({ success: false, error: { message: err.message } });
  }
};

/**
 * Recall participant
 */
exports.recallItem = async (req, res) => {
  try {
    const { orgId, id, itemId } = req.params;
    const { counter } = req.body;
    const item = await queueService.recallItem(id, orgId, itemId, counter);
    res.json({ success: true, data: item });
  } catch (err) {
    logger.error('[QueueController] recallItem error:', err);
    res.status(err.statusCode || 500).json({ success: false, error: { message: err.message } });
  }
};

/**
 * Complete participant turn
 */
exports.completeItem = async (req, res) => {
  try {
    const { orgId, id, itemId } = req.params;
    const item = await queueService.completeItem(id, orgId, itemId);
    res.json({ success: true, data: item });
  } catch (err) {
    logger.error('[QueueController] completeItem error:', err);
    res.status(err.statusCode || 500).json({ success: false, error: { message: err.message } });
  }
};

/**
 * End the queue
 */
exports.endQueue = async (req, res) => {
  try {
    const { orgId, id } = req.params;
    const result = await queueService.endQueue(id, orgId);
    res.json({ success: true, data: result });
  } catch (err) {
    logger.error('[QueueController] endQueue error:', err);
    res.status(err.statusCode || 500).json({ success: false, error: { message: err.message } });
  }
};

/**
 * Regenerate public share slug
 */
exports.regenerateShareSlug = async (req, res) => {
  try {
    const { orgId, id } = req.params;
    const newSlug = crypto.randomUUID();

    const queue = await Queue.findOneAndUpdate(
      { _id: id, organizationId: orgId },
      { $set: { 'publicAccess.shareSlug': newSlug } },
      { new: true }
    );

    if (!queue) {
      return res.status(404).json({ success: false, error: { message: 'Queue not found' } });
    }

    res.json({ success: true, data: { shareSlug: newSlug } });
  } catch (err) {
    logger.error('[QueueController] regenerateShareSlug error:', err);
    res.status(500).json({ success: false, error: { message: 'Failed to regenerate share slug' } });
  }
};

/**
 * Delete a queue
 */
exports.deleteQueue = async (req, res) => {
  try {
    const { orgId, id } = req.params;
    const queue = await Queue.findOneAndDelete({ _id: id, organizationId: orgId });
    if (!queue) {
      return res.status(404).json({ success: false, error: { message: 'Queue not found' } });
    }

    await QueueItem.deleteMany({ queueId: id });
    res.json({ success: true, data: { message: 'Queue deleted successfully' } });
  } catch (err) {
    logger.error('[QueueController] deleteQueue error:', err);
    res.status(500).json({ success: false, error: { message: 'Failed to delete queue' } });
  }
};
