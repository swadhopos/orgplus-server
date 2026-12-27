const queueService = require('../queueService');

describe('queueService - Unit Tests', () => {
  describe('formatTokenDisplay', () => {
    it('should format pure number correctly', () => {
      const config = { styleType: 'number', startNumber: 1 };
      expect(queueService.formatTokenDisplay(1, config)).toBe('1');
      expect(queueService.formatTokenDisplay(42, config)).toBe('42');
      expect(queueService.formatTokenDisplay(1005, config)).toBe('1005');
    });

    it('should format padded numbers correctly', () => {
      const config = { styleType: 'padded', paddingDigits: 3, startNumber: 1 };
      expect(queueService.formatTokenDisplay(1, config)).toBe('#001');
      expect(queueService.formatTokenDisplay(42, config)).toBe('#042');
      expect(queueService.formatTokenDisplay(1005, config)).toBe('#1005');
    });

    it('should format prefix tokens with padding correctly', () => {
      const config = { styleType: 'prefix', prefix: 'VIP', paddingDigits: 3, startNumber: 1 };
      expect(queueService.formatTokenDisplay(1, config)).toBe('VIP-001');
      expect(queueService.formatTokenDisplay(25, config)).toBe('VIP-025');

      const config2 = { styleType: 'prefix', prefix: 'A', paddingDigits: 2, startNumber: 1 };
      expect(queueService.formatTokenDisplay(7, config2)).toBe('A-07');
    });

    it('should format daily tokens correctly', () => {
      const config = { styleType: 'daily', paddingDigits: 3, startNumber: 1 };
      const day = String(new Date().getDate()).padStart(2, '0');
      expect(queueService.formatTokenDisplay(5, config)).toBe(`${day}-005`);
    });
  });

  describe('maskName', () => {
    it('should mask multi-part names properly protecting PII', () => {
      const masked = queueService.maskName('Mohamed Aslam');
      expect(masked).not.toBe('Mohamed Aslam');
      expect(masked.startsWith('M')).toBe(true);
      expect(masked.includes('*')).toBe(true);
    });

    it('should handle single short names', () => {
      expect(queueService.maskName('Bob')).toBe('B*b');
      expect(queueService.maskName('A')).toBe('A');
    });

    it('should handle null or empty names', () => {
      expect(queueService.maskName('')).toBe('Guest');
      expect(queueService.maskName(null)).toBe('Guest');
    });
  });

  describe('maskPhone', () => {
    it('should retain only the last 4 digits', () => {
      expect(queueService.maskPhone('+91 9876543210')).toBe('******3210');
      expect(queueService.maskPhone('9876543210')).toBe('******3210');
    });

    it('should handle short or missing phones gracefully', () => {
      expect(queueService.maskPhone('123')).toBe('***');
      expect(queueService.maskPhone('')).toBe('');
      expect(queueService.maskPhone(null)).toBe('');
    });
  });

  describe('calculateWaitTime', () => {
    it('should return 0 if position is 0', () => {
      const res = queueService.calculateWaitTime(0, 5);
      expect(res.minutes).toBe(0);
      expect(res.text).toBe('Now Serving');
    });

    it('should calculate estimated minutes and text based on position', () => {
      const res = queueService.calculateWaitTime(3, 5);
      expect(res.minutes).toBe(15);
      expect(res.text).toBe('~15 mins');

      const res2 = queueService.calculateWaitTime(15, 5);
      expect(res2.minutes).toBe(75);
      expect(res2.text).toBe('~1 hr 15 mins');
    });
  });

  describe('sanitizePublicQueueData', () => {
    it('should strip private database IDs, notes, and mask attendee details', () => {
      const rawQueue = {
        _id: 'q123',
        title: 'Aid Distribution Camp',
        status: 'active',
        currentTokenNumber: 2,
        totalTokens: 10,
        counters: ['Counter 1'],
        schedule: { scheduledDate: null },
        queueSettings: { estimatedMinutesPerPerson: 5 },
        publicAccess: {
          isEnabled: true,
          maskNames: true,
          maskPhones: true,
          allowSelfLookup: true
        }
      };

      const rawItems = [
        {
          _id: 'i1',
          tokenNumber: 2,
          tokenDisplay: 'T-002',
          displayName: 'Johnathan Doe',
          phone: '9876543210',
          notes: 'Sensitive financial notes',
          status: 'serving',
          counter: 'Counter 1'
        },
        {
          _id: 'i2',
          tokenNumber: 3,
          tokenDisplay: 'T-003',
          displayName: 'Sarah Connor',
          phone: '9876541122',
          notes: 'Priority health condition',
          status: 'waiting'
        }
      ];

      const sanitized = queueService.sanitizePublicQueueData(rawQueue, rawItems);

      expect(sanitized.title).toBe('Aid Distribution Camp');
      expect(sanitized.currentTokenDisplay).toBe('T-002');
      expect(sanitized.items.length).toBe(2);

      // Verify PII is masked
      expect(sanitized.items[0].displayName).not.toBe('Johnathan Doe');
      expect(sanitized.items[0].displayName.includes('*')).toBe(true);
      expect(sanitized.items[0].phone).toBe('******3210');

      // Verify sensitive internals are not present
      expect(sanitized.items[0].notes).toBeUndefined();
      expect(sanitized.items[0]._id).toBeUndefined();
      expect(sanitized.items[1].notes).toBeUndefined();
    });
  });

});

const Queue = require('../../models/Queue');
const QueueItem = require('../../models/QueueItem');
const { ValidationError } = require('../../utils/errors');

describe('queueService - Regression & Security Tests', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  describe('escapeRegex', () => {
    it('should escape regex metacharacters to prevent ReDoS and injection', () => {
      expect(queueService.escapeRegex('.*+?^${}()|[]\\')).toBe('\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\');
      expect(queueService.escapeRegex('^(a+)+$')).toBe('\\^\\(a\\+\\)\\+\\$');
      expect(queueService.escapeRegex('T-001')).toBe('T-001');
      expect(queueService.escapeRegex(null)).toBe('');
    });
  });

  describe('sanitizePublicQueueData wait time regression', () => {
    it('should compute waiting positions independently of completed/serving items', () => {
      const queue = {
        title: 'Test Queue',
        status: 'active',
        currentTokenNumber: 2,
        totalTokens: 5,
        counters: ['Counter 1'],
        queueSettings: { estimatedMinutesPerPerson: 5 },
        publicAccess: { isEnabled: true, maskNames: true, maskPhones: true }
      };

      const items = [
        { tokenNumber: 1, tokenDisplay: 'T-001', displayName: 'Alice', phone: '9876540001', status: 'completed' },
        { tokenNumber: 2, tokenDisplay: 'T-002', displayName: 'Bob', phone: '9876540002', status: 'serving' },
        { tokenNumber: 3, tokenDisplay: 'T-003', displayName: 'Charlie', phone: '9876540003', status: 'waiting' },
        { tokenNumber: 4, tokenDisplay: 'T-004', displayName: 'Diana', phone: '9876540004', status: 'waiting' }
      ];

      const result = queueService.sanitizePublicQueueData(queue, items);
      expect(result.items[0].waitTimeText).toBe('Served');
      expect(result.items[1].waitTimeText).toBe('Now Serving');
      expect(result.items[2].waitTimeText).toBe('~5 mins');
      expect(result.items[3].waitTimeText).toBe('~10 mins');
    });
  });

  describe('addParticipants atomic token reservation', () => {
    it('should atomically reserve token range via findOneAndUpdate', async () => {
      jest.spyOn(Queue, 'findOne').mockResolvedValue({
        _id: 'q1',
        organizationId: 'org1',
        status: 'draft',
        tokenStyling: { styleType: 'prefix', prefix: 'T', paddingDigits: 3, startNumber: 1 },
        queueSettings: { preventDuplicates: false },
        totalTokens: 5
      });
      const findOneAndUpdateSpy = jest.spyOn(Queue, 'findOneAndUpdate').mockResolvedValue({
        _id: 'q1',
        totalTokens: 7
      });
      const insertManySpy = jest.spyOn(QueueItem, 'insertMany').mockImplementation(async (docs) => docs);

      const res = await queueService.addParticipants('q1', 'org1', [
        { displayName: 'First' },
        { displayName: 'Second' }
      ]);

      expect(findOneAndUpdateSpy).toHaveBeenCalledWith(
        { _id: 'q1', organizationId: 'org1' },
        { $inc: { totalTokens: 2 } },
        { new: true }
      );
      expect(res.items[0].tokenNumber).toBe(6);
      expect(res.items[0].tokenDisplay).toBe('T-006');
      expect(res.items[1].tokenNumber).toBe(7);
      expect(res.items[1].tokenDisplay).toBe('T-007');
      expect(insertManySpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('skipItem & recallItem business logic regressions', () => {
    it('skipItem should NOT increment recallCount', async () => {
      jest.spyOn(Queue, 'findOne').mockResolvedValue({ _id: 'q1', organizationId: 'org1' });
      const item = {
        _id: 'i1',
        queueId: 'q1',
        status: 'serving',
        recallCount: 0,
        tokensPassedSinceSkip: 2,
        save: jest.fn().mockResolvedValue(true)
      };
      jest.spyOn(QueueItem, 'findOne').mockResolvedValue(item);

      await queueService.skipItem('q1', 'org1', 'i1');

      expect(item.status).toBe('skipped');
      expect(item.recallCount).toBe(0);
      expect(item.tokensPassedSinceSkip).toBe(0);
      expect(item.save).toHaveBeenCalled();
    });

    it('recallItem should reject items that are not skipped', async () => {
      jest.spyOn(Queue, 'findOne').mockResolvedValue({ _id: 'q1', organizationId: 'org1', counters: ['Counter 1'] });
      jest.spyOn(QueueItem, 'findOne').mockResolvedValue({ _id: 'i1', queueId: 'q1', status: 'waiting' });

      await expect(queueService.recallItem('q1', 'org1', 'i1', 'Counter 1')).rejects.toThrow(ValidationError);
    });

    it('recallItem should complete active counter item and increment recallCount', async () => {
      const queue = {
        _id: 'q1',
        organizationId: 'org1',
        counters: ['Counter 1'],
        currentTokenNumber: 1,
        save: jest.fn().mockResolvedValue(true)
      };
      const item = {
        _id: 'i1',
        queueId: 'q1',
        tokenNumber: 3,
        status: 'skipped',
        recallCount: 0,
        tokensPassedSinceSkip: 4,
        save: jest.fn().mockResolvedValue(true)
      };
      jest.spyOn(Queue, 'findOne').mockResolvedValue(queue);
      jest.spyOn(QueueItem, 'findOne').mockResolvedValue(item);
      const updateManySpy = jest.spyOn(QueueItem, 'updateMany').mockResolvedValue({});

      await queueService.recallItem('q1', 'org1', 'i1', 'Counter 1');

      expect(updateManySpy).toHaveBeenCalled();
      expect(item.status).toBe('calling');
      expect(item.recallCount).toBe(1);
      expect(queue.currentTokenNumber).toBe(3);
    });
  });

  describe('completeItem cross-queue IDOR regression', () => {
    it('should include queueId in QueueItem lookup filter', async () => {
      const findOneSpy = jest.spyOn(QueueItem, 'findOne').mockResolvedValue({
        _id: 'i1',
        queueId: 'q1',
        organizationId: 'org1',
        status: 'serving',
        save: jest.fn().mockResolvedValue(true)
      });

      await queueService.completeItem('q1', 'org1', 'i1');

      expect(findOneSpy).toHaveBeenCalledWith({ _id: 'i1', queueId: 'q1', organizationId: 'org1' });
    });
  });

  describe('getPublicLive integration', () => {
    it('should include the latest completed item for Previous card', async () => {
      jest.spyOn(Queue, 'findOne').mockResolvedValue({
        _id: 'q1',
        title: 'Live Camp',
        status: 'active',
        currentTokenNumber: 2,
        totalTokens: 5,
        counters: ['Counter 1'],
        queueSettings: { estimatedMinutesPerPerson: 5 },
        publicAccess: { isEnabled: true, maskNames: true, maskPhones: true }
      });
      jest.spyOn(QueueItem, 'findOne').mockReturnValue({
        sort: jest.fn().mockResolvedValue({
          tokenNumber: 1,
          tokenDisplay: 'T-001',
          displayName: 'Prev User',
          phone: '9876541111',
          status: 'completed'
        })
      });
      jest.spyOn(QueueItem, 'find').mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue([
            { tokenNumber: 2, tokenDisplay: 'T-002', displayName: 'Curr User', phone: '9876542222', status: 'serving' }
          ])
        })
      });

      const res = await queueService.getPublicLive('slug-1');
      expect(res.items.some(i => i.status === 'completed' && i.tokenDisplay === 'T-001')).toBe(true);
      expect(res.currentTokenDisplay).toBe('T-002');
    });
  });

  describe('lookupPublicTicket security regressions', () => {
    it('should block lookup when allowSelfLookup is false', async () => {
      jest.spyOn(Queue, 'findOne').mockResolvedValue({
        _id: 'q1',
        publicAccess: { isEnabled: true, allowSelfLookup: false }
      });

      await expect(queueService.lookupPublicTicket('slug-1', 'T-001')).rejects.toThrow(ValidationError);
    });

    it('should escape regex metacharacters and block single-digit phone enumeration', async () => {
      jest.spyOn(Queue, 'findOne').mockResolvedValue({
        _id: 'q1',
        status: 'active',
        queueSettings: { estimatedMinutesPerPerson: 5 },
        publicAccess: { isEnabled: true, allowSelfLookup: true }
      });
      const findOneSpy = jest.spyOn(QueueItem, 'findOne').mockResolvedValue(null);

      // Regex injection attempt ".*" should be escaped as literal \.\*
      await queueService.lookupPublicTicket('slug-1', '.*');
      const regexQuery = findOneSpy.mock.calls[0][0];
      expect(regexQuery.$or[0].tokenDisplay.$regex.source).toBe('^\\.\\*$');
      expect(regexQuery.$or.some(c => c.phone)).toBe(false);

      // Single digit "1" should match tokenNumber 1 only, NOT phone suffix
      findOneSpy.mockClear();
      await queueService.lookupPublicTicket('slug-1', '1');
      const digitQuery = findOneSpy.mock.calls[0][0];
      expect(digitQuery.$or.some(c => c.tokenNumber === 1)).toBe(true);
      expect(digitQuery.$or.some(c => c.phone)).toBe(false);

      // Valid 4-digit phone suffix "3210" IS allowed
      findOneSpy.mockClear();
      await queueService.lookupPublicTicket('slug-1', '3210');
      const phoneQuery = findOneSpy.mock.calls[0][0];
      expect(phoneQuery.$or.some(c => c.phone)).toBe(true);
    });
  });
});
