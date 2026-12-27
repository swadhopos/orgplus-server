const { requirePermission } = require('../../middleware/permission');
const queueController = require('../../controllers/queueController');
const publicQueueController = require('../../controllers/publicQueueController');
const queueService = require('../../services/queueService');
const Staff = require('../../models/Staff');
const Queue = require('../../models/Queue');
const QueueItem = require('../../models/QueueItem');

describe('Queue Routes & Permissions Integration', () => {
  let req, res, next;

  beforeEach(() => {
    jest.restoreAllMocks();
    req = {
      params: { orgId: 'org123', id: 'q123' },
      body: {},
      query: {},
      user: {
        uid: 'user123',
        email: 'test@example.com',
        role: 'admin',
        orgId: 'org123'
      }
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    next = jest.fn();
  });

  describe('Permission Check (canManageQueues)', () => {
    it('should allow admin users without checking staff record', async () => {
      req.user.role = 'admin';
      const findOneSpy = jest.spyOn(Staff, 'findOne').mockResolvedValue(null);
      const middleware = requirePermission('canManageQueues');
      await middleware(req, res, next);

      expect(next).toHaveBeenCalled();
      expect(findOneSpy).not.toHaveBeenCalled();
    });

    it('should deny staff user who lacks canManageQueues permission', async () => {
      req.user.role = 'staff';
      jest.spyOn(Staff, 'findOne').mockResolvedValue({
        userId: 'user123',
        orgId: 'org123',
        status: 'active',
        permissions: ['canManageMembers'] // lacks canManageQueues
      });

      const middleware = requirePermission('canManageQueues');
      await middleware(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 403,
          message: expect.stringContaining('canManageQueues')
        })
      );
    });

    it('should allow staff user who has canManageQueues permission', async () => {
      req.user.role = 'staff';
      jest.spyOn(Staff, 'findOne').mockResolvedValue({
        userId: 'user123',
        orgId: 'org123',
        status: 'active',
        permissions: ['canManageQueues']
      });

      const middleware = requirePermission('canManageQueues');
      await middleware(req, res, next);

      expect(next).toHaveBeenCalledWith();
    });
  });

  describe('Queue Controller Handlers', () => {
    it('createQueue should return 400 when title is missing', async () => {
      req.body = { title: '' };
      await queueController.createQueue(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: false })
      );
    });

    it('callNext should invoke queueService.callNext and return result', async () => {
      req.body = { counter: 'Counter 1' };
      jest.spyOn(queueService, 'callNext').mockResolvedValue({
        hasNext: true,
        currentItem: { tokenDisplay: 'T-001', displayName: 'John' },
        queue: { currentTokenNumber: 1 }
      });

      await queueController.callNext(req, res);

      expect(queueService.callNext).toHaveBeenCalledWith('q123', 'org123', 'Counter 1');
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: expect.objectContaining({ hasNext: true })
      });
    });

    it('endQueue should invoke queueService.endQueue', async () => {
      jest.spyOn(queueService, 'endQueue').mockResolvedValue({
        queue: { status: 'completed' },
        metrics: { completed: 10, waitingRemaining: 0 }
      });

      await queueController.endQueue(req, res);

      expect(queueService.endQueue).toHaveBeenCalledWith('q123', 'org123');
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: expect.objectContaining({ metrics: expect.any(Object) })
      });
    });

    it('listQueues should escape regex in search and clamp pagination limit', async () => {
      req.query = { search: 'camp(1).*', page: '1', limit: '9999' };
      const findMock = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([])
      };
      const findSpy = jest.spyOn(Queue, 'find').mockReturnValue(findMock);
      jest.spyOn(Queue, 'countDocuments').mockResolvedValue(0);
      jest.spyOn(QueueItem, 'countDocuments').mockResolvedValue(0);

      await queueController.listQueues(req, res);

      expect(findSpy).toHaveBeenCalledWith({
        organizationId: 'org123',
        title: { $regex: 'camp\\(1\\)\\.\\*', $options: 'i' }
      });
      expect(findMock.limit).toHaveBeenCalledWith(100);
    });

    it('updateQueue should strip shareSlug from publicAccess updates', async () => {
      req.body = {
        title: 'Updated Title',
        publicAccess: {
          isEnabled: false,
          allowSelfLookup: false,
          shareSlug: 'predictable-evil-slug'
        }
      };
      const updateSpy = jest.spyOn(Queue, 'findOneAndUpdate').mockResolvedValue({ _id: 'q123' });

      await queueController.updateQueue(req, res);

      const updateArg = updateSpy.mock.calls[0][1].$set;
      expect(updateArg.title).toBe('Updated Title');
      expect(updateArg['publicAccess.isEnabled']).toBe(false);
      expect(updateArg['publicAccess.allowSelfLookup']).toBe(false);
      expect(updateArg['publicAccess.shareSlug']).toBeUndefined();
      expect(updateArg.publicAccess).toBeUndefined();
    });
  });

  describe('Public Live & Lookup Handlers', () => {
    it('getPublicLive should fetch sanitized data from queueService', async () => {
      req.params = { slug: 'test-slug-123' };
      jest.spyOn(queueService, 'getPublicLive').mockResolvedValue({
        title: 'Public Medical Camp',
        status: 'active',
        currentTokenDisplay: 'T-005',
        items: []
      });

      await publicQueueController.getPublicLive(req, res);

      expect(queueService.getPublicLive).toHaveBeenCalledWith('test-slug-123');
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: expect.objectContaining({ title: 'Public Medical Camp' })
      });
    });

    it('lookupMyTicket should reject missing identifier', async () => {
      req.params = { slug: 'test-slug-123' };
      req.body = {};

      await publicQueueController.lookupMyTicket(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('lookupMyTicket should return position and wait time if found', async () => {
      req.params = { slug: 'test-slug-123' };
      req.body = { identifier: '3210' };
      jest.spyOn(queueService, 'lookupPublicTicket').mockResolvedValue({
        found: true,
        tokenDisplay: 'T-004',
        positionInLine: 2,
        waitTimeText: '~10 mins'
      });

      await publicQueueController.lookupMyTicket(req, res);

      expect(queueService.lookupPublicTicket).toHaveBeenCalledWith('test-slug-123', '3210');
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: expect.objectContaining({ found: true, waitTimeText: '~10 mins' })
      });
    });
  });
});
