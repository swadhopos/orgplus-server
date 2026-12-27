const mongoose = require('mongoose');
const crypto = require('crypto');

const queueSchema = new mongoose.Schema({
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
    index: true
  },
  title: {
    type: String,
    required: [true, 'Queue title is required'],
    trim: true,
    maxlength: [150, 'Title cannot exceed 150 characters']
  },
  description: {
    type: String,
    trim: true,
    maxlength: [1000, 'Description cannot exceed 1000 characters']
  },
  serviceCategory: {
    type: String,
    trim: true,
    default: 'General'
  },
  status: {
    type: String,
    enum: ['draft', 'scheduled', 'active', 'paused', 'completed', 'cancelled'],
    default: 'draft',
    index: true
  },
  schedule: {
    scheduledDate: {
      type: Date,
      default: null
    },
    scheduledStartTime: {
      type: String,
      default: null // format: 'HH:mm'
    }
  },
  tokenStyling: {
    styleType: {
      type: String,
      enum: ['number', 'padded', 'prefix', 'daily'],
      default: 'prefix'
    },
    prefix: {
      type: String,
      trim: true,
      default: 'T',
      maxlength: [10, 'Prefix cannot exceed 10 characters']
    },
    paddingDigits: {
      type: Number,
      default: 3,
      min: 1,
      max: 6
    },
    startNumber: {
      type: Number,
      default: 1,
      min: 1
    }
  },
  recallSettings: {
    recallMode: {
      type: String,
      enum: ['manual', 'auto_after_interval'],
      default: 'manual'
    },
    autoRecallAfterTokens: {
      type: Number,
      default: 3,
      min: 1,
      max: 50
    },
    maxRecallsAllowed: {
      type: Number,
      default: 2,
      min: 0,
      max: 10
    }
  },
  queueSettings: {
    estimatedMinutesPerPerson: {
      type: Number,
      default: 5,
      min: 1,
      max: 240
    },
    allowWalkIns: {
      type: Boolean,
      default: true
    },
    preventDuplicates: {
      type: Boolean,
      default: true
    },
    soundAlertOnCall: {
      type: Boolean,
      default: true
    }
  },
  publicAccess: {
    isEnabled: {
      type: Boolean,
      default: true
    },
    shareSlug: {
      type: String,
      unique: true,
      index: true,
      default: () => crypto.randomUUID()
    },
    maskNames: {
      type: Boolean,
      default: true
    },
    maskPhones: {
      type: Boolean,
      default: true
    },
    allowSelfLookup: {
      type: Boolean,
      default: true
    }
  },
  currentTokenNumber: {
    type: Number,
    default: 0
  },
  totalTokens: {
    type: Number,
    default: 0
  },
  counters: {
    type: [String],
    default: ['Counter 1']
  },
  startedAt: {
    type: Date,
    default: null
  },
  endedAt: {
    type: Date,
    default: null
  },
  createdByUserId: {
    type: String,
    required: true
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

// Compound indexes
queueSchema.index({ organizationId: 1, status: 1 });
queueSchema.index({ organizationId: 1, createdAt: -1 });

// Middleware to update updatedAt
queueSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

module.exports = mongoose.model('Queue', queueSchema);
