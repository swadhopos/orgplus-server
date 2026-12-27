const express = require('express');
const router = express.Router({ mergeParams: true });
const queueController = require('../controllers/queueController');
const { requireRole } = require('../middleware/authorize');
const { requirePermission } = require('../middleware/permission');
const { applyTenantFilter } = require('../middleware/tenantFilter');

// All queue management routes require admin or staff role
router.use(requireRole('systemAdmin', 'admin', 'staff'));

// Apply multi-tenant filtering
router.use(applyTenantFilter);

// Enforce staff permission: canManageQueues (Admins bypass automatically)
router.use(requirePermission('canManageQueues'));

// List and create queues
router.get('/', queueController.listQueues);
router.post('/', queueController.createQueue);

// Specific queue operations
router.get('/:id', queueController.getQueue);
router.put('/:id', queueController.updateQueue);
router.delete('/:id', queueController.deleteQueue);

// Participants management
router.post('/:id/items', queueController.addItems);

// Lifecycle operations
router.post('/:id/start', queueController.startQueue);
router.post('/:id/call-next', queueController.callNext);
router.post('/:id/items/:itemId/skip', queueController.skipItem);
router.post('/:id/items/:itemId/recall', queueController.recallItem);
router.post('/:id/items/:itemId/complete', queueController.completeItem);
router.post('/:id/end', queueController.endQueue);

// Public link security
router.post('/:id/regenerate-link', queueController.regenerateShareSlug);

module.exports = router;
