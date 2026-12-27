const Queue = require('../models/Queue');
const QueueItem = require('../models/QueueItem');
const { ValidationError, NotFoundError } = require('../utils/errors');
const logger = require('../utils/logger');

/**
 * Escape special regex metacharacters to prevent ReDoS and regex injection
 */
function escapeRegex(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Format token display string based on chosen styling configuration
 */
function formatTokenDisplay(sequenceNumber, styleConfig = {}) {
  const {
    styleType = 'prefix',
    prefix = 'T',
    paddingDigits = 3,
    startNumber = 1
  } = styleConfig;

  // Actual number is offset by startNumber - 1 if startNumber > 1
  const effectiveNumber = sequenceNumber + (startNumber > 1 ? startNumber - 1 : 0);

  switch (styleType) {
    case 'number':
      return String(effectiveNumber);

    case 'padded':
      return `#${String(effectiveNumber).padStart(paddingDigits, '0')}`;

    case 'daily': {
      const day = String(new Date().getDate()).padStart(2, '0');
      return `${day}-${String(effectiveNumber).padStart(paddingDigits, '0')}`;
    }

    case 'prefix':
    default: {
      const cleanPrefix = (prefix || 'T').trim();
      const paddedNum = String(effectiveNumber).padStart(paddingDigits, '0');
      return `${cleanPrefix}-${paddedNum}`;
    }
  }
}

/**
 * Mask attendee name to protect privacy/PII on public displays
 */
function maskName(fullName) {
  if (!fullName || typeof fullName !== 'string') return 'Guest';
  const trimmed = fullName.trim();
  if (trimmed.length === 0) return 'Guest';

  // Split by whitespace
  const parts = trimmed.split(/\s+/);
  const maskedParts = parts.map(part => {
    if (part.length <= 2) return part;
    const first = part[0];
    const last = part[part.length - 1];
    const stars = '*'.repeat(Math.max(part.length - 2, 1));
    return `${first}${stars}${last}`;
  });

  return maskedParts.join(' ');
}

/**
 * Mask phone number to show only the last 4 digits
 */
function maskPhone(phone) {
  if (!phone || typeof phone !== 'string') return '';
  const digitsOnly = phone.replace(/\D/g, '');
  if (digitsOnly.length <= 4) return '***';
  const last4 = digitsOnly.slice(-4);
  return `******${last4}`;
}

/**
 * Calculate estimated wait time
 */
function calculateWaitTime(positionInLine, estimatedMinutesPerPerson = 5) {
  if (positionInLine <= 0) {
    return { minutes: 0, text: 'Now Serving' };
  }

  const minutes = positionInLine * (estimatedMinutesPerPerson || 5);
  if (minutes < 60) {
    return { minutes, text: `~${minutes} mins` };
  }

  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return {
    minutes,
    text: mins > 0 ? `~${hrs} hr ${mins} mins` : `~${hrs} hr`
  };
}

/**
 * Check if a skipped item is eligible for automatic recall
 */
function isEligibleForAutoRecall(item, recallSettings = {}) {
  if (!item || item.status !== 'skipped') return false;

  const mode = recallSettings.recallMode || 'manual';
  if (mode !== 'auto_after_interval') return false;

  const maxRecalls = recallSettings.maxRecallsAllowed !== undefined ? recallSettings.maxRecallsAllowed : 2;
  if ((item.recallCount || 0) >= maxRecalls) return false;

  const threshold = recallSettings.autoRecallAfterTokens || 3;
  return (item.tokensPassedSinceSkip || 0) >= threshold;
}

/**
 * Sanitize queue data and items for public view (strips PII & internal DB fields)
 */
function sanitizePublicQueueData(queue, items = []) {
  const publicAccess = queue.publicAccess || {};
  const queueSettings = queue.queueSettings || {};
  const currentToken = items.find(i => i.status === 'serving' || i.status === 'calling');

  let waitingPosition = 0;
  const sanitizedItems = items.map((item) => {
    let name = item.displayName;
    let phone = item.phone;

    if (publicAccess.maskNames !== false) {
      name = maskName(name);
    }
    if (publicAccess.maskPhones !== false) {
      phone = maskPhone(phone);
    }

    let waitText = '';
    if (item.status === 'serving' || item.status === 'calling') {
      waitText = 'Now Serving';
    } else if (item.status === 'completed') {
      waitText = 'Served';
    } else if (item.status === 'waiting') {
      waitingPosition += 1;
      waitText = calculateWaitTime(waitingPosition, queueSettings.estimatedMinutesPerPerson).text;
    } else {
      waitText = item.status;
    }

    return {
      tokenNumber: item.tokenNumber,
      tokenDisplay: item.tokenDisplay,
      displayName: name,
      phone: phone,
      status: item.status,
      counter: item.counter || null,
      waitTimeText: waitText,
      calledAt: item.calledAt
    };
  });

  return {
    title: queue.title,
    serviceCategory: queue.serviceCategory,
    status: queue.status,
    schedule: queue.schedule || null,
    counters: queue.counters || ['Counter 1'],
    currentTokenDisplay: currentToken ? currentToken.tokenDisplay : (queue.currentTokenNumber ? String(queue.currentTokenNumber) : '---'),
    currentTokenNumber: queue.currentTokenNumber || 0,
    totalTokens: queue.totalTokens || 0,
    estimatedMinutesPerPerson: queueSettings.estimatedMinutesPerPerson || 5,
    items: sanitizedItems,
    startedAt: queue.startedAt,
    endedAt: queue.endedAt
  };
}

/**
 * Ingest / batch add participants into a queue
 */
async function addParticipants(queueId, organizationId, participants = [], options = {}) {
  const queue = await Queue.findOne({ _id: queueId, organizationId });
  if (!queue) {
    throw new NotFoundError('Queue not found');
  }

  if (queue.status === 'completed' || queue.status === 'cancelled') {
    throw new ValidationError(`Cannot add participants to a ${queue.status} queue`);
  }

  const preventDuplicates = options.preventDuplicates !== undefined
    ? options.preventDuplicates
    : queue.queueSettings?.preventDuplicates;

  // Retrieve existing items if duplicates check is required
  let existingKeys = new Set();
  if (preventDuplicates) {
    const existingItems = await QueueItem.find({ queueId }, 'memberId householdId phone displayName');
    for (const item of existingItems) {
      if (item.memberId) existingKeys.add(`member_${item.memberId.toString()}`);
      if (item.householdId) existingKeys.add(`household_${item.householdId.toString()}`);
      if (item.phone) existingKeys.add(`phone_${item.phone.replace(/\D/g, '')}`);
    }
  }

  const candidates = [];
  const skippedDuplicates = [];

  for (const p of participants) {
    // Check duplicates
    if (preventDuplicates) {
      if (p.memberId && existingKeys.has(`member_${p.memberId}`)) {
        skippedDuplicates.push(p.displayName || p.name);
        continue;
      }
      if (p.householdId && existingKeys.has(`household_${p.householdId}`)) {
        skippedDuplicates.push(p.displayName || p.name);
        continue;
      }
      if (p.phone && existingKeys.has(`phone_${p.phone.replace(/\D/g, '')}`)) {
        skippedDuplicates.push(p.displayName || p.name);
        continue;
      }
    }

    candidates.push(p);

    if (preventDuplicates) {
      if (p.memberId) existingKeys.add(`member_${p.memberId}`);
      if (p.householdId) existingKeys.add(`household_${p.householdId}`);
      if (p.phone) existingKeys.add(`phone_${p.phone.replace(/\D/g, '')}`);
    }
  }

  let inserted = [];
  if (candidates.length > 0) {
    // Atomically reserve a contiguous range of token numbers to prevent race conditions
    const updatedQueue = await Queue.findOneAndUpdate(
      { _id: queueId, organizationId },
      { $inc: { totalTokens: candidates.length } },
      { new: true }
    );
    const firstTokenNum = (updatedQueue.totalTokens || candidates.length) - candidates.length + 1;

    const itemsToInsert = candidates.map((p, idx) => {
      const tokenNumber = firstTokenNum + idx;
      return {
        queueId: queue._id,
        organizationId: queue.organizationId,
        tokenNumber,
        tokenDisplay: formatTokenDisplay(tokenNumber, queue.tokenStyling),
        source: p.source || 'member',
        memberId: p.memberId || null,
        householdId: p.householdId || null,
        displayName: p.displayName || p.name || `Guest ${tokenNumber}`,
        phone: p.phone || '',
        notes: p.notes || '',
        priority: p.priority || 'normal',
        status: 'waiting'
      };
    });

    inserted = await QueueItem.insertMany(itemsToInsert);
  }

  return {
    addedCount: inserted.length,
    skippedDuplicatesCount: skippedDuplicates.length,
    skippedDuplicates,
    items: inserted
  };
}

/**
 * Start a queue
 */
async function startQueue(queueId, organizationId) {
  const queue = await Queue.findOne({ _id: queueId, organizationId });
  if (!queue) throw new NotFoundError('Queue not found');

  queue.status = 'active';
  if (!queue.startedAt) {
    queue.startedAt = new Date();
  }
  await queue.save();
  return queue;
}

/**
 * Call next participant in line
 */
async function callNext(queueId, organizationId, counterName) {
  const queue = await Queue.findOne({ _id: queueId, organizationId });
  if (!queue) throw new NotFoundError('Queue not found');

  if (queue.status !== 'active') {
    queue.status = 'active';
    if (!queue.startedAt) queue.startedAt = new Date();
    await queue.save();
  }

  const assignedCounter = counterName || (queue.counters && queue.counters[0]) || 'Counter 1';

  // Mark any currently serving item on this counter as completed
  await QueueItem.updateMany(
    { queueId, counter: assignedCounter, status: { $in: ['calling', 'serving'] } },
    { status: 'completed', completedAt: new Date() }
  );

  // Check for auto-recall eligible items
  let nextItem = null;
  const recallSettings = queue.recallSettings || {};

  if (recallSettings.recallMode === 'auto_after_interval') {
    const skippedItems = await QueueItem.find({
      queueId,
      status: 'skipped'
    }).sort({ tokensPassedSinceSkip: -1, tokenNumber: 1 });

    for (const item of skippedItems) {
      if (isEligibleForAutoRecall(item, recallSettings)) {
        nextItem = item;
        nextItem.recallCount = (nextItem.recallCount || 0) + 1;
        break;
      }
    }
  }

  // If no auto-recall item, pick next waiting participant
  if (!nextItem) {
    const priorityOrder = { vip: 3, priority: 2, normal: 1 };
    const waitingItems = await QueueItem.find({
      queueId,
      status: 'waiting'
    }).sort({ tokenNumber: 1 });

    if (waitingItems.length > 0) {
      // Sort with priority consideration if any
      waitingItems.sort((a, b) => {
        const pA = priorityOrder[a.priority] || 1;
        const pB = priorityOrder[b.priority] || 1;
        if (pA !== pB) return pB - pA;
        return a.tokenNumber - b.tokenNumber;
      });
      nextItem = waitingItems[0];
    }
  }

  if (!nextItem) {
    return {
      hasNext: false,
      message: 'No more participants waiting in queue',
      queue
    };
  }

  // Increment tokensPassedSinceSkip for other skipped items
  await QueueItem.updateMany(
    { queueId, status: 'skipped', _id: { $ne: nextItem._id } },
    { $inc: { tokensPassedSinceSkip: 1 } }
  );

  nextItem.status = 'serving';
  nextItem.counter = assignedCounter;
  nextItem.calledAt = new Date();
  nextItem.servedAt = new Date();
  nextItem.tokensPassedSinceSkip = 0;
  await nextItem.save();

  queue.currentTokenNumber = nextItem.tokenNumber;
  await queue.save();

  return {
    hasNext: true,
    currentItem: nextItem,
    queue
  };
}

/**
 * Skip a participant
 */
async function skipItem(queueId, organizationId, itemId) {
  const queue = await Queue.findOne({ _id: queueId, organizationId });
  if (!queue) throw new NotFoundError('Queue not found');

  const item = await QueueItem.findOne({ _id: itemId, queueId });
  if (!item) throw new NotFoundError('Queue item not found');

  item.status = 'skipped';
  item.skippedAt = new Date();
  item.tokensPassedSinceSkip = 0;
  await item.save();

  return item;
}

/**
 * Recall a skipped participant
 */
async function recallItem(queueId, organizationId, itemId, counterName) {
  const queue = await Queue.findOne({ _id: queueId, organizationId });
  if (!queue) throw new NotFoundError('Queue not found');

  const item = await QueueItem.findOne({ _id: itemId, queueId });
  if (!item) throw new NotFoundError('Queue item not found');

  if (item.status !== 'skipped') {
    throw new ValidationError('Only skipped items can be recalled');
  }

  const assignedCounter = counterName || (queue.counters && queue.counters[0]) || 'Counter 1';

  // Complete any currently serving/calling item on this counter
  await QueueItem.updateMany(
    { queueId, counter: assignedCounter, status: { $in: ['calling', 'serving'] }, _id: { $ne: item._id } },
    { status: 'completed', completedAt: new Date() }
  );

  item.status = 'calling';
  item.counter = assignedCounter;
  item.calledAt = new Date();
  item.recallCount = (item.recallCount || 0) + 1;
  item.tokensPassedSinceSkip = 0;
  await item.save();

  queue.currentTokenNumber = item.tokenNumber;
  await queue.save();

  return item;
}

/**
 * Complete a participant's turn
 */
async function completeItem(queueId, organizationId, itemId) {
  const item = await QueueItem.findOne({ _id: itemId, queueId, organizationId });
  if (!item) throw new NotFoundError('Queue item not found');

  item.status = 'completed';
  item.completedAt = new Date();
  await item.save();

  return item;
}

/**
 * End a queue
 */
async function endQueue(queueId, organizationId) {
  const queue = await Queue.findOne({ _id: queueId, organizationId });
  if (!queue) throw new NotFoundError('Queue not found');

  queue.status = 'completed';
  queue.endedAt = new Date();
  await queue.save();

  // Aggregate stats
  const [totalWaiting, totalCompleted, totalSkipped] = await Promise.all([
    QueueItem.countDocuments({ queueId, status: 'waiting' }),
    QueueItem.countDocuments({ queueId, status: 'completed' }),
    QueueItem.countDocuments({ queueId, status: 'skipped' })
  ]);

  return {
    queue,
    metrics: {
      totalTokens: queue.totalTokens,
      completed: totalCompleted,
      waitingRemaining: totalWaiting,
      skipped: totalSkipped,
      durationMinutes: queue.startedAt
        ? Math.round((queue.endedAt - queue.startedAt) / (1000 * 60))
        : 0
    }
  };
}

/**
 * Get public live queue data
 */
async function getPublicLive(shareSlug) {
  const queue = await Queue.findOne({ 'publicAccess.shareSlug': shareSlug });
  if (!queue) throw new NotFoundError('Queue not found');

  if (queue.publicAccess && queue.publicAccess.isEnabled === false) {
    throw new ValidationError('Public access to this queue has been disabled by the administrator');
  }

  // Get latest completed item (for "Previous" card), active/serving items, and next waiting items
  const [lastCompleted, activeAndWaiting] = await Promise.all([
    QueueItem.findOne({ queueId: queue._id, status: 'completed' }).sort({ completedAt: -1 }),
    QueueItem.find({
      queueId: queue._id,
      status: { $in: ['serving', 'calling', 'waiting'] }
    })
      .sort({ status: 1, tokenNumber: 1 })
      .limit(20)
  ]);

  const items = lastCompleted ? [lastCompleted, ...activeAndWaiting] : activeAndWaiting;

  return sanitizePublicQueueData(queue, items);
}

/**
 * Lookup participant ticket by token number or last 4 digits of phone
 */
async function lookupPublicTicket(shareSlug, identifier) {
  if (!identifier || typeof identifier !== 'string') {
    throw new ValidationError('Please provide a valid ticket number or phone number');
  }

  const queue = await Queue.findOne({ 'publicAccess.shareSlug': shareSlug });
  if (!queue) throw new NotFoundError('Queue not found');

  if (queue.publicAccess && queue.publicAccess.isEnabled === false) {
    throw new ValidationError('Public access to this queue has been disabled');
  }

  if (queue.publicAccess && queue.publicAccess.allowSelfLookup === false) {
    throw new ValidationError('Self lookup has been disabled for this queue');
  }

  const cleanId = identifier.trim();
  if (!cleanId || cleanId.length > 50) {
    throw new ValidationError('Please provide a valid ticket number or phone number');
  }

  const escapedId = escapeRegex(cleanId);
  const digitsOnly = cleanId.replace(/\D/g, '');
  const isPhoneSuffix = /^\d{4,}$/.test(cleanId);

  // Search by exact escaped tokenDisplay, exact numeric tokenNumber, or >=4-digit phone suffix
  const orConditions = [
    { tokenDisplay: { $regex: new RegExp(`^${escapedId}$`, 'i') } }
  ];
  if (/^\d+$/.test(cleanId)) {
    orConditions.push({ tokenNumber: Number(cleanId) });
  }
  if (isPhoneSuffix) {
    orConditions.push({ phone: { $regex: new RegExp(`${escapeRegex(digitsOnly)}$`) } });
  }

  const query = {
    queueId: queue._id,
    $or: orConditions
  };

  const item = await QueueItem.findOne(query);
  if (!item) {
    return {
      found: false,
      message: 'No ticket found matching the provided details in this queue.'
    };
  }

  // Count position in line
  let position = 0;
  if (item.status === 'waiting') {
    position = await QueueItem.countDocuments({
      queueId: queue._id,
      status: 'waiting',
      tokenNumber: { $lt: item.tokenNumber }
    }) + 1;
  }

  const waitTime = calculateWaitTime(
    item.status === 'serving' || item.status === 'calling' ? 0 : position,
    queue.queueSettings?.estimatedMinutesPerPerson || 5
  );

  return {
    found: true,
    tokenNumber: item.tokenNumber,
    tokenDisplay: item.tokenDisplay,
    displayName: maskName(item.displayName),
    status: item.status,
    counter: item.counter || null,
    positionInLine: position,
    waitTimeText: waitTime.text,
    queueStatus: queue.status,
    calledAt: item.calledAt
  };
}

module.exports = {
  escapeRegex,
  formatTokenDisplay,
  maskName,
  maskPhone,
  calculateWaitTime,
  isEligibleForAutoRecall,
  sanitizePublicQueueData,
  addParticipants,
  startQueue,
  callNext,
  skipItem,
  recallItem,
  completeItem,
  endQueue,
  getPublicLive,
  lookupPublicTicket
};
