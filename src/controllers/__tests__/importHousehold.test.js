jest.mock('uuid', () => ({ v4: () => 'mock-uuid-123' }));
jest.mock('../../models/Household');
jest.mock('../../models/Organization');
jest.mock('../../models/Member');
jest.mock('../../services/subscriptionService', () => ({
  autoAssignPlansToNewTarget: jest.fn().mockResolvedValue({})
}));
jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn()
}));

const householdController = require('../householdController');
const Household = require('../../models/Household');
const Organization = require('../../models/Organization');
const Member = require('../../models/Member');
const { ValidationError, NotFoundError } = require('../../utils/errors');

describe('Household Controller - importHouseholds Logic Tests', () => {
  let req, res, next;

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      params: { orgId: '60d5ecb8b5c9c62b3c7c8b45' },
      user: { uid: 'admin-user-123' },
      body: {}
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };

    next = jest.fn();
  });

  it('should throw ValidationError if items array is empty or missing', async () => {
    req.body = { items: [] };

    await householdController.importHouseholds(req, res, next);

    expect(next).toHaveBeenCalledWith(expect.any(ValidationError));
  });

  it('should throw NotFoundError if organization is not found', async () => {
    req.body = { items: [{ houseName: 'Alpha' }] };
    Organization.findOne.mockResolvedValue(null);

    await householdController.importHouseholds(req, res, next);

    expect(next).toHaveBeenCalledWith(expect.any(NotFoundError));
  });

  it('should successfully import valid households and create head members', async () => {
    const mockOrg = {
      _id: '60d5ecb8b5c9c62b3c7c8b45',
      orgNumber: 'ORG1',
      houseCounter: 5
    };

    Organization.findOne.mockResolvedValue(mockOrg);
    Organization.findOneAndUpdate.mockImplementation(() => {
      mockOrg.houseCounter += 1;
      return Promise.resolve(mockOrg);
    });

    const mockSavedHousehold = {
      _id: 'hh-1',
      houseNumber: 'ORG1-6',
      memberCounter: 0,
      save: jest.fn().mockResolvedValue(true)
    };
    Household.mockImplementation(() => mockSavedHousehold);

    const mockSavedMember = {
      _id: 'mem-1',
      save: jest.fn().mockResolvedValue(true)
    };
    Member.mockImplementation(() => mockSavedMember);

    req.body = {
      items: [
        {
          houseName: 'Peace Villa',
          panchayatMunicipality: 'Calicut',
          ward: 'Ward 4',
          financialStatus: 'APL',
          headFullName: 'John Doe',
          headGender: 'male',
          headMaritalStatus: 'married',
          primaryMobile: '9847000000'
        },
        {
          houseName: 'Ocean View',
          headFullName: 'Jane Smith',
          headGender: 'female',
          headMaritalStatus: 'single'
        }
      ]
    };

    await householdController.importHouseholds(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: expect.objectContaining({
          total: 2,
          importedCount: 2,
          failedCount: 0,
          errors: []
        })
      })
    );
  });

  it('should handle rows with missing house name gracefully without failing the entire batch', async () => {
    const mockOrg = {
      _id: '60d5ecb8b5c9c62b3c7c8b45',
      orgNumber: 'ORG1',
      houseCounter: 10
    };

    Organization.findOne.mockResolvedValue(mockOrg);
    Organization.findOneAndUpdate.mockResolvedValue(mockOrg);

    const mockSavedHousehold = {
      _id: 'hh-2',
      houseNumber: 'ORG1-11',
      memberCounter: 0,
      save: jest.fn().mockResolvedValue(true)
    };
    Household.mockImplementation(() => mockSavedHousehold);
    Member.mockImplementation(() => ({ save: jest.fn().mockResolvedValue(true) }));

    req.body = {
      items: [
        {
          houseName: '', // Invalid row
          headFullName: 'No House Head'
        },
        {
          houseName: 'Valid House',
          headFullName: 'Valid Head'
        }
      ]
    };

    await householdController.importHouseholds(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: expect.objectContaining({
          total: 2,
          importedCount: 1,
          failedCount: 1,
          errors: expect.arrayContaining([
            expect.objectContaining({
              row: 1,
              error: 'House / Group name is required'
            })
          ])
        })
      })
    );
  });

  it('should reject batches exceeding 500 records', async () => {
    req.body = { items: Array.from({ length: 501 }, (_, i) => ({ houseName: `H${i}` })) };

    await householdController.importHouseholds(req, res, next);

    expect(next).toHaveBeenCalledWith(expect.any(ValidationError));
  });

  it('should not increment houseCounter when custom houseNumber is provided', async () => {
    const mockOrg = { _id: '60d5ecb8b5c9c62b3c7c8b45', orgNumber: 'ORG1', houseCounter: 10 };
    Organization.findOne.mockResolvedValue(mockOrg);
    const incSpy = Organization.findOneAndUpdate.mockResolvedValue(mockOrg);
    Household.mockImplementation(() => ({
      _id: 'hh-custom',
      houseNumber: 'CUSTOM-99',
      memberCounter: 0,
      save: jest.fn().mockResolvedValue(true)
    }));

    req.body = { items: [{ houseName: 'Custom Villa', houseNumber: 'CUSTOM-99' }] };

    await householdController.importHouseholds(req, res, next);

    expect(incSpy).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('should rollback household when head member save fails', async () => {
    const mockOrg = { _id: '60d5ecb8b5c9c62b3c7c8b45', orgNumber: 'ORG1', houseCounter: 10 };
    Organization.findOne.mockResolvedValue(mockOrg);
    Organization.findOneAndUpdate.mockResolvedValue(mockOrg);
    Household.mockImplementation(() => ({
      _id: 'hh-rollback',
      houseNumber: 'ORG1-10',
      memberCounter: 0,
      save: jest.fn().mockResolvedValue(true)
    }));
    Household.deleteOne = jest.fn().mockResolvedValue({ deletedCount: 1 });
    Member.mockImplementation(() => ({
      save: jest.fn().mockRejectedValue(new Error('Member validation failed'))
    }));

    req.body = {
      items: [{ houseName: 'Rollback House', headFullName: 'Bad Head' }]
    };

    await householdController.importHouseholds(req, res, next);

    expect(Household.deleteOne).toHaveBeenCalledWith({ _id: 'hh-rollback' });
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ importedCount: 0, failedCount: 1 })
      })
    );
  });

  it('should default unrecognized headGender to other instead of male', async () => {
    const mockOrg = { _id: '60d5ecb8b5c9c62b3c7c8b45', orgNumber: 'ORG1', houseCounter: 1 };
    Organization.findOne.mockResolvedValue(mockOrg);
    Organization.findOneAndUpdate.mockResolvedValue(mockOrg);
    Household.mockImplementation(() => ({
      _id: 'hh-g',
      houseNumber: 'ORG1-1',
      memberCounter: 0,
      save: jest.fn().mockResolvedValue(true)
    }));
    let capturedMemberData;
    Member.mockImplementation((data) => {
      capturedMemberData = data;
      return { _id: 'm-g', save: jest.fn().mockResolvedValue(true) };
    });

    req.body = {
      items: [{ houseName: 'Neutral House', headFullName: 'Alex', headGender: 'unknown' }]
    };

    await householdController.importHouseholds(req, res, next);

    expect(capturedMemberData.gender).toBe('other');
  });
});
