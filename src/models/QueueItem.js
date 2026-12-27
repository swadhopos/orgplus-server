const mongoose = require('mongoose');

const queueItemSchema = new mongoose.Schema({
  queueId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Queue',
    required: true,
    index: true
  },
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
    index: true
  },
  tokenNumber: {
    type: Number,
    required: true
  },
  tokenDisplay: {
    type: String,
    required: true
  },
  source: {
    type: String,
    enum: ['member', 'household', 'imported', 'walk_in'],
    default: 'member'
  },
  memberId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Member',
    default: null
  },
  householdId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Household',
    default: null
  },
  displayName: {
    type: String,
    required: [true, 'Display name is required'],
    trim: true,
    maxlength: [120, 'Name cannot exceed 120 characters']
  },
  phone: {
    type: String,
    trim: true,
    default: ''
  },
  notes: {
    type: String,
    trim: true,
    maxlength: [500, 'Notes cannot exceed 500 characters'],
    default: ''
  },
  priority: {
    type: String,
    enum: ['normal', 'priority', 'vip'],
    default: 'normal'
  },
  status: {
    type: String,
    enum: ['waiting', 'calling', 'serving', 'completed', 'skipped', 'cancelled'],
    default: 'waiting',
    index: true
  },
  recallCount: {
    type: Number,
    default: 0
  },
  counter: {
    type: String,
    default: null
  },
  calledAt: {
    type: Date,
    default: null
  },
  servedAt: {
    type: Date,
    default: null
  },
  completedAt: {
    type: Date,
    default: null
  },
  skippedAt: {
    type: Date,
    default: null
  },
  tokensPassedSinceSkip: {
    type: Number,
    default: 0
  },
  createdAt: {
    type: Date,
    default: Date.now,
    immutable: true
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

// Indexes for fast lookup
queueItemSchema.index({ queueId: 1, tokenNumber: 1 }, { unique: true });
queueItemSchema.index({ queueId: 1, status: 1 });
queueItemSchema.index({ queueId: 1, phone: 1 });

queueItemSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

module.exports = mongoose.model('QueueItem', queueItemSchema);
