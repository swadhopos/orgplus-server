const Household = require('../models/Household');
const Organization = require('../models/Organization');
const Member = require('../models/Member');
const { admin } = require('../config/firebase');
const { AppError, NotFoundError, ValidationError } = require('../utils/errors');
const logger = require('../utils/logger');
const { autoAssignPlansToNewTarget } = require('../services/subscriptionService');
const { escapeRegex } = require('../utils/stringUtils');

/**
 * Create a new household with optional user creation and automatic Head Member creation
 */
exports.createHousehold = async (req, res, next) => {
  try {
    const { orgId } = req.params;
    const {
      houseName,
      houseNumber,
      govHouseNumber,
      ward,
      panchayatMunicipality,
      addressLine1,
      addressLine2,
      postalCode,
      primaryMobile,
      financialStatus,
      status,
      email,
      password,
      // Member fields for the Head
      headFullName,
      headGender,
      headMaritalStatus
    } = req.body;

    // Validate required fields
    if (!houseName) {
      throw new ValidationError('Missing required fields: houseName');
    }

    // Verify organization exists and atomically increment houseCounter
    const organization = await Organization.findOneAndUpdate(
      { _id: orgId, isDeleted: false },
      { $inc: { houseCounter: 1 } },
      { new: true }
    );

    if (!organization) {
      throw new NotFoundError('Organization not found');
    }

    const generatedHouseNumber = `${organization.orgNumber}-${organization.houseCounter}`;

    let userId = null;
    let userInfo = null;

    // Create Firebase user if email and password provided
    if (email && password) {
      try {
        const userRecord = await admin.auth().createUser({
          email,
          password,
          emailVerified: false
        });

        userId = userRecord.uid;
        userInfo = { userId: userRecord.uid, email: userRecord.email };

        logger.info('Firebase user created for household', {
          userId: userRecord.uid,
          email: userRecord.email,
          organizationId: orgId
        });
      } catch (error) {
        if (error.code === 'auth/email-already-exists') {
          throw new ValidationError('Email already exists');
        }
        throw error;
      }
    }

    // 1. Create household (without headMemberId initially)
    const household = new Household({
      houseName,
      houseNumber: generatedHouseNumber,
      govHouseNumber,
      ward,
      panchayatMunicipality,
      memberCounter: 0,
      addressLine1,
      addressLine2,
      postalCode,
      primaryMobile,
      financialStatus: financialStatus || 'None',
      status: status || 'active',
      organizationId: orgId,
      createdByUserId: req.user.uid
    });

    await household.save();

    // Trigger auto-assignment for Household
    autoAssignPlansToNewTarget(orgId, household._id, 'HOUSEHOLD', req.user.uid).catch(err => 
        console.error('Failed auto-assigning plans to new household:', err)
    );

    // 2. Automatically create Head Member if details provided
    let headMember = null;
    if (headFullName && headGender && headMaritalStatus) {

      // Increment household member counter for the head
      household.memberCounter += 1;
      const headMemberNumber = `${generatedHouseNumber}-${household.memberCounter}`;

      headMember = new Member({
        memberSequence: household.memberCounter, // To keep the schema happy if it needs a number
        memberNumber: headMemberNumber,
        fullName: headFullName,
        gender: headGender,
        maritalStatus: headMaritalStatus,
        mobileNumber: primaryMobile,
        email: email,
        userId: userId,
        currentHouseholdId: household._id,
        status: 'active',
        verificationStatus: 'verified',
        organizationId: orgId,
        createdByUserId: req.user.uid
      });

      await headMember.save();

      // Update household with head member
      household.headMemberId = headMember._id;
      await household.save();
    }

    // 3. Set custom claims for the created user
    if (userId) {
      await admin.auth().setCustomUserClaims(userId, {
        role: 'orgMember',
        orgId: orgId,
        householdId: household._id.toString()
      });
    }

    logger.info('Household and Head Member created', {
      householdId: household._id,
      memberId: headMember ? headMember._id : null,
      organizationId: orgId,
      userId: userId,
      createdBy: req.user.uid
    });

    res.status(201).json({
      success: true,
      data: {
        household,
        headMember,
        user: userInfo
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Bulk create a household and multiple members (Survey Mode)
 */
exports.createHouseholdSurvey = async (req, res, next) => {
  try {
    const { orgId } = req.params;
    const { 
      household: householdData, 
      members: membersData,
      // For the head account
      email, 
      password 
    } = req.body;

    if (!householdData || !householdData.houseName) {
      throw new ValidationError('Household name is required');
    }

    if (!membersData || !Array.isArray(membersData) || membersData.length === 0) {
      throw new ValidationError('At least one member is required');
    }

    // 1. Verify organization and increment houseCounter
    const organization = await Organization.findOneAndUpdate(
      { _id: orgId, isDeleted: false },
      { $inc: { houseCounter: 1 } },
      { new: true }
    );

    if (!organization) {
      throw new NotFoundError('Organization not found');
    }

    const generatedHouseNumber = `${organization.orgNumber}-${organization.houseCounter}`;

    // 2. Create the Household
    const household = new Household({
      ...householdData,
      houseNumber: generatedHouseNumber,
      memberCounter: 0,
      organizationId: orgId,
      createdByUserId: req.user.uid,
      status: householdData.status || 'active'
    });

    await household.save();

    // Trigger auto-assignment for Household
    autoAssignPlansToNewTarget(orgId, household._id, 'HOUSEHOLD', req.user.uid).catch(err => 
      console.error('Failed auto-assigning plans to new household:', err)
    );

    const createdMembers = [];
    let headMember = null;
    let userId = null;

    // 3. Create Firebase user for the head if credentials provided
    if (email && password) {
      try {
        const userRecord = await admin.auth().createUser({
          email,
          password,
          emailVerified: false
        });
        userId = userRecord.uid;
      } catch (error) {
        if (error.code === 'auth/email-already-exists') {
          throw new ValidationError('Email already exists');
        }
        throw error;
      }
    }

    // 4. Create all members
    for (let i = 0; i < membersData.length; i++) {
      const mData = membersData[i];
      household.memberCounter += 1;
      const memberNumber = `${generatedHouseNumber}-${household.memberCounter}`;

      const member = new Member({
        ...mData,
        memberSequence: household.memberCounter,
        memberNumber,
        currentHouseholdId: household._id,
        organizationId: orgId,
        createdByUserId: req.user.uid,
        status: mData.status || 'active',
        verificationStatus: 'verified' // Survey members are added by admins/staff, so verified
      });

      // Link head member userId if this is the head
      if (mData.isHead && userId) {
        member.userId = userId;
        member.email = email;
      }

      await member.save();
      createdMembers.push(member);

      if (mData.isHead) {
        headMember = member;
      }

      // Trigger auto-assignment for Member
      autoAssignPlansToNewTarget(orgId, member._id, 'MEMBER', req.user.uid).catch(err => 
        console.error('Failed auto-assigning plans up to new member:', err)
      );
    }

    // 4.5 Link internal family relationships
    for (let i = 0; i < membersData.length; i++) {
      const mData = membersData[i];
      const member = createdMembers[i];
      let hasUpdates = false;

      if (mData.fatherIndex !== undefined && createdMembers[mData.fatherIndex]) {
        member.fatherId = createdMembers[mData.fatherIndex]._id;
        member.isRelationshipVerified = true;
        hasUpdates = true;
      }
      if (mData.motherIndex !== undefined && createdMembers[mData.motherIndex]) {
        member.motherId = createdMembers[mData.motherIndex]._id;
        member.isRelationshipVerified = true;
        hasUpdates = true;
      }
      if (mData.spouseIndex !== undefined && createdMembers[mData.spouseIndex]) {
        member.spouseId = createdMembers[mData.spouseIndex]._id;
        member.isRelationshipVerified = true;
        hasUpdates = true;
        
        // Bidirectional spouse link
        const spouse = createdMembers[mData.spouseIndex];
        if (spouse && !spouse.spouseId) {
          spouse.spouseId = member._id;
          spouse.isRelationshipVerified = true;
          await spouse.save();
        }
      }

      if (hasUpdates) {
        await member.save();
      }
    }

    // 5. Update household with headMemberId and save memberCounter
    if (headMember) {
      household.headMemberId = headMember._id;
    }
    await household.save();

    // 6. Set custom claims for the created user
    if (userId && headMember) {
      await admin.auth().setCustomUserClaims(userId, {
        role: 'orgMember',
        orgId: orgId,
        householdId: household._id.toString(),
        memberId: headMember._id.toString()
      });
    }

    logger.info('Household Survey created successfully', {
      householdId: household._id,
      memberCount: createdMembers.length,
      organizationId: orgId,
      createdBy: req.user.uid
    });

    res.status(201).json({
      success: true,
      data: {
        household,
        members: createdMembers,
        userId: userId
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * List households (with tenant filtering)
 */
exports.listHouseholds = async (req, res, next) => {
  try {
    const { orgId } = req.params;
    const { page = 1, limit = 10, search, status } = req.query;
    const skip = (page - 1) * limit;

    // Apply tenant filter
    const filter = { organizationId: orgId, isDeleted: false, ...req.tenantFilter };

    // Search filter
    if (search) {
      const safeSearch = escapeRegex(search);
      filter.$or = [
        { houseName: { $regex: safeSearch, $options: 'i' } },
        { houseNumber: { $regex: safeSearch, $options: 'i' } }
      ];
    }

    if (status && status !== 'all') {
      filter.status = status;
    }

    // Convert tenant filter householdId mapping to _id for Household queries
    if (filter.householdId) {
      filter._id = filter.householdId;
      delete filter.householdId;
    }

    const households = await Household.find(filter)
      .populate('headMemberId', 'fullName')
      .skip(skip)
      .limit(parseInt(limit))
      .sort({ createdAt: -1 });

    const total = await Household.countDocuments(filter);

    res.json({
      success: true,
      data: households,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get household by ID
 */
exports.getHousehold = async (req, res, next) => {
  try {
    const { orgId, id } = req.params;

    // Apply tenant filter
    const filter = { _id: id, organizationId: orgId, isDeleted: false, ...req.tenantFilter };

    // Remove householdId from filter if present to avoid schema strictQuery warnings,
    // since we already filter by _id = id
    delete filter.householdId;

    const household = await Household.findOne(filter).populate('headMemberId', 'fullName');

    if (!household) {
      throw new NotFoundError('Household not found');
    }

    res.json({
      success: true,
      data: household
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Update household
 */
exports.updateHousehold = async (req, res, next) => {
  try {
    const { orgId, id } = req.params;
    const {
      houseName,
      houseNumber,
      govHouseNumber,
      ward,
      panchayatMunicipality,
      addressLine1,
      addressLine2,
      postalCode,
      primaryMobile,
      financialStatus,
      status
    } = req.body;

    // Apply tenant filter
    const filter = { _id: id, organizationId: orgId, isDeleted: false, ...req.tenantFilter };

    delete filter.householdId;

    const household = await Household.findOne(filter);

    if (!household) {
      throw new NotFoundError('Household not found');
    }

    // Update fields
    if (houseName) household.houseName = houseName;
    if (houseNumber !== undefined) household.houseNumber = houseNumber;
    if (govHouseNumber !== undefined) household.govHouseNumber = govHouseNumber;
    if (ward !== undefined) household.ward = ward;
    if (panchayatMunicipality !== undefined) household.panchayatMunicipality = panchayatMunicipality;
    if (addressLine1 !== undefined) household.addressLine1 = addressLine1;
    if (addressLine2 !== undefined) household.addressLine2 = addressLine2;
    if (postalCode !== undefined) household.postalCode = postalCode;
    if (primaryMobile !== undefined) household.primaryMobile = primaryMobile;
    if (financialStatus !== undefined) household.financialStatus = financialStatus;
    if (status) household.status = status;
    if (req.body.capacityOverrides !== undefined) household.capacityOverrides = req.body.capacityOverrides;

    await household.save();

    logger.info('Household updated', {
      householdId: household._id,
      organizationId: orgId,
      updatedBy: req.user.uid
    });

    res.json({
      success: true,
      data: household
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Soft delete household
 */
exports.deleteHousehold = async (req, res, next) => {
  try {
    const { orgId, id } = req.params;

    // Apply tenant filter
    const filter = { _id: id, organizationId: orgId, isDeleted: false, ...req.tenantFilter };

    delete filter.householdId;

    const household = await Household.findOne(filter);

    if (!household) {
      throw new NotFoundError('Household not found');
    }

    // Soft delete
    household.isDeleted = true;
    household.deletedAt = new Date();
    household.deletedByUserId = req.user.uid;

    await household.save();

    logger.info('Household deleted', {
      householdId: household._id,
      organizationId: orgId,
      deletedBy: req.user.uid
    });

    res.status(204).send();
  } catch (error) {
    next(error);
  }
};

/**
 * Relocate household (Transition to 'relocated' status)
 */
exports.relocateHousehold = async (req, res, next) => {
  try {
    const { orgId, id } = req.params;
    const { relocationReason, relocationNotes } = req.body;

    if (!relocationReason) {
      throw new ValidationError('Relocation reason is required');
    }

    // Apply tenant filter
    const filter = { _id: id, organizationId: orgId, isDeleted: false, ...req.tenantFilter };
    delete filter.householdId;

    const household = await Household.findOne(filter);

    if (!household) {
      throw new NotFoundError('Household not found');
    }

    // Update status and relocation details
    household.status = 'relocated';
    household.relocatedAt = new Date();
    household.relocationReason = relocationReason;
    household.relocationNotes = relocationNotes;

    await household.save();

    // Synchronize status to all members of this household
    await Member.updateMany(
      { currentHouseholdId: household._id, organizationId: orgId, isDeleted: false },
      { 
        $set: { 
          status: 'relocated',
          relocatedAt: household.relocatedAt,
          relocationReason: relocationReason
        } 
      }
    );

    logger.info('Household and members relocated', {
      householdId: household._id,
      organizationId: orgId,
      relocatedBy: req.user.uid,
      reason: relocationReason
    });


    res.json({
      success: true,
      data: household
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Bulk import households with head member details
 */
exports.importHouseholds = async (req, res, next) => {
  try {
    const { orgId } = req.params;
    const { items } = req.body;

    const MAX_IMPORT_BATCH_SIZE = 500;
    if (!items || !Array.isArray(items) || items.length === 0) {
      throw new ValidationError('At least one group/household record is required for import');
    }
    if (items.length > MAX_IMPORT_BATCH_SIZE) {
      throw new ValidationError(`Batch import cannot exceed ${MAX_IMPORT_BATCH_SIZE} records per request`);
    }

    const organization = await Organization.findOne({ _id: orgId, isDeleted: false });
    if (!organization) {
      throw new NotFoundError('Organization not found');
    }

    const results = {
      total: items.length,
      importedCount: 0,
      failedCount: 0,
      errors: []
    };

    const validGenders = ['male', 'female', 'other'];
    const validMarital = ['single', 'married', 'divorced', 'widowed', 'separated'];
    const validFinancial = ['APL', 'BPL', 'None'];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const rowIndex = i + 1;

      try {
        if (!item.houseName || !item.houseName.toString().trim()) {
          throw new Error('House / Group name is required');
        }

        let houseNumber = item.houseNumber ? item.houseNumber.toString().trim() : '';
        if (!houseNumber) {
          // Only increment organization house counter when auto-generating house number
          const updatedOrg = await Organization.findOneAndUpdate(
            { _id: orgId, isDeleted: false },
            { $inc: { houseCounter: 1 } },
            { new: true }
          );
          houseNumber = `${updatedOrg.orgNumber}-${updatedOrg.houseCounter}`;
        }

        let financialStatus = item.financialStatus;
        if (!validFinancial.includes(financialStatus)) {
          financialStatus = 'None';
        }

        const household = new Household({
          houseName: item.houseName.toString().trim(),
          houseNumber,
          govHouseNumber: item.govHouseNumber ? item.govHouseNumber.toString().trim() : undefined,
          ward: item.ward ? item.ward.toString().trim() : undefined,
          panchayatMunicipality: item.panchayatMunicipality ? item.panchayatMunicipality.toString().trim() : undefined,
          memberCounter: 0,
          addressLine1: item.addressLine1 ? item.addressLine1.toString().trim() : undefined,
          addressLine2: item.addressLine2 ? item.addressLine2.toString().trim() : undefined,
          postalCode: item.postalCode ? item.postalCode.toString().trim() : undefined,
          primaryMobile: item.primaryMobile ? item.primaryMobile.toString().trim() : undefined,
          financialStatus,
          status: item.status && ['active', 'relocated', 'inactive', 'archived'].includes(item.status) ? item.status : 'active',
          organizationId: orgId,
          createdByUserId: req.user.uid
        });

        await household.save();

        // If head details are provided, create the Head Member (rollback household on failure)
        if (item.headFullName && item.headFullName.toString().trim()) {
          household.memberCounter = 1;
          const memberNumber = `${household.houseNumber}-1`;

          let gender = (item.headGender || '').toString().toLowerCase().trim();
          if (!validGenders.includes(gender)) {
            gender = 'other'; // neutral fallback instead of assuming male
          }

          let maritalStatus = (item.headMaritalStatus || '').toString().toLowerCase().trim();
          if (!validMarital.includes(maritalStatus)) {
            maritalStatus = 'married';
          }

          let parsedDob = undefined;
          if (item.headDateOfBirth) {
            const d = new Date(item.headDateOfBirth);
            if (!isNaN(d.getTime())) {
              parsedDob = d;
            }
          }

          const headMember = new Member({
            memberSequence: 1,
            memberNumber,
            fullName: item.headFullName.toString().trim(),
            gender,
            maritalStatus,
            dateOfBirth: parsedDob,
            mobileNumber: item.headMobile ? item.headMobile.toString().trim() : (item.primaryMobile ? item.primaryMobile.toString().trim() : undefined),
            email: item.headEmail ? item.headEmail.toString().trim() : undefined,
            occupation: item.headOccupation ? item.headOccupation.toString().trim() : undefined,
            medicalInfo: item.headBloodGroup ? { bloodGroup: item.headBloodGroup.toString().trim() } : undefined,
            currentHouseholdId: household._id,
            status: 'active',
            verificationStatus: 'verified',
            organizationId: orgId,
            createdByUserId: req.user.uid
          });

          try {
            await headMember.save();
            household.headMemberId = headMember._id;
            await household.save();
          } catch (memberErr) {
            if (typeof Household.deleteOne === 'function') {
              await Household.deleteOne({ _id: household._id }).catch(() => {});
            }
            throw memberErr;
          }
        }

        // Trigger auto-assign plans only after full row succeeds
        autoAssignPlansToNewTarget(orgId, household._id, 'HOUSEHOLD', req.user.uid).catch(err =>
          console.error('Failed auto-assigning plans to imported household:', err)
        );

        results.importedCount++;
      } catch (err) {
        results.failedCount++;
        results.errors.push({
          row: rowIndex,
          houseName: item.houseName || 'Unknown',
          error: err.message || 'Failed to import row'
        });
      }
    }

    logger.info('Household batch import completed', {
      orgId,
      total: results.total,
      importedCount: results.importedCount,
      failedCount: results.failedCount,
      userId: req.user.uid
    });

    res.status(200).json({
      success: true,
      data: results
    });
  } catch (error) {
    next(error);
  }
};

