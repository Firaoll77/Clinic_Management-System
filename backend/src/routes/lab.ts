import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, authorize } from '../middleware/auth';
import { LabService } from '../lib/labService';
import { FeeService } from '../lib/feeService';
import {
  isLabResultEntered,
  recalculateLabCompletion,
  resolveLabResultTarget,
  syncLabOrderStatus,
} from '../lib/labCompletion';

const router = Router();

/**
 * POST /api/lab/tests
 * Create lab test (Admin only)
 */
router.post('/tests', authenticate, authorize('ADMIN'), async (req: Request, res: Response) => {
  try {
    const { name, code, department, description, sampleType, referenceRange, unit, price } = req.body;

    if (!name || !code || !department || !sampleType || !price) {
      return res.status(400).json({
        error: 'Missing required fields',
        message: 'name, code, department, sampleType, and price are required',
      });
    }

    const labTest = await LabService.createLabTest({
      name,
      code,
      department,
      description,
      sampleType,
      referenceRange,
      unit,
      price
    });

    res.status(201).json({
      message: 'Lab test created successfully',
      labTest,
    });
  } catch (error) {
    console.error('Create lab test error:', error);
    res.status(500).json({
      error: 'Failed to create lab test',
      message: 'An error occurred while creating lab test',
    });
  }
});

/**
 * GET /api/lab/tests
 * Get all lab tests
 */
router.get('/tests', authenticate, async (req: Request, res: Response) => {
  try {
    const { department } = req.query;

    const labTests = await LabService.getLabTests(department as string);

    res.json({
      labTests,
      total: labTests.length,
    });
  } catch (error) {
    console.error('Get lab tests error:', error);
    res.status(500).json({
      error: 'Failed to fetch lab tests',
      message: 'An error occurred while fetching lab tests',
    });
  }
});

/**
 * PATCH /api/lab/tests/:id
 * Update lab test (Admin only)
 */
router.patch('/tests/:id', authenticate, authorize('ADMIN'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const labTestId = Array.isArray(id) ? id[0] : id;

    const labTest = await LabService.updateLabTest(labTestId, req.body);

    res.json({
      message: 'Lab test updated successfully',
      labTest,
    });
  } catch (error) {
    console.error('Update lab test error:', error);
    res.status(500).json({
      error: 'Failed to update lab test',
      message: 'An error occurred while updating lab test',
    });
  }
});

/**
 * DELETE /api/lab/tests/:id
 * Delete lab test (Admin only)
 */
router.delete('/tests/:id', authenticate, authorize('ADMIN'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const labTestId = Array.isArray(id) ? id[0] : id;

    await LabService.deleteLabTest(labTestId);

    res.json({
      message: 'Lab test deleted successfully',
    });
  } catch (error) {
    console.error('Delete lab test error:', error);
    res.status(500).json({
      error: 'Failed to delete lab test',
      message: 'An error occurred while deleting lab test',
    });
  }
});

/**
 * POST /api/lab/orders
 * Create lab order
 */
router.post('/orders', authenticate, async (req: Request, res: Response) => {
  try {
    const allowedRoles = ['DOCTOR', 'NURSE', 'ADMIN'];
    if (!allowedRoles.includes(req.user?.role || '')) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'You do not have permission to create lab orders',
      });
    }

    const { encounterId, patientId, doctorId, priority, notes, testIds, labTestId, testType } = req.body;
    const resolvedDoctorId = doctorId || req.user?.userId;

    if (!encounterId || !patientId || !resolvedDoctorId) {
      return res.status(400).json({
        error: 'Missing required fields',
        message: 'encounterId, patientId, and doctorId are required',
      });
    }

    const encounter = await prisma.encounter.findUnique({
      where: { id: encounterId },
    });

    if (!encounter) {
      return res.status(404).json({
        error: 'Encounter not found',
        message: 'The requested encounter does not exist',
      });
    }

    if (encounter.patientId !== patientId) {
      return res.status(400).json({
        error: 'Patient does not match encounter',
        message: 'The patient does not belong to this encounter',
      });
    }

    if (['BILLING', 'COMPLETED'].includes(encounter.visitStatus)) {
      return res.status(409).json({
        error: 'Encounter is closed for lab orders',
        message: `A visit in ${encounter.visitStatus} cannot receive new lab orders`,
      });
    }

    // Resolve which catalogue tests were ordered. New clients send testIds;
    // older clients send a single labTestId or a free-text testType.
    let resolvedTestIds: string[] = Array.isArray(testIds) ? testIds.filter(Boolean) : [];
    if (resolvedTestIds.length === 0 && labTestId) {
      resolvedTestIds = [labTestId];
    }

    if (resolvedTestIds.length === 0 && testType) {
      const raw = String(testType).trim();
      const normalized = raw.replace(/^lab[-_\s]*/i, '').trim();

      if (normalized) {
        const activeTests = await prisma.labTest.findMany({
          where: { isActive: true },
          select: { id: true, name: true, code: true },
        });

        const exact = activeTests.filter(
          (test) =>
            test.name.toLowerCase() === raw.toLowerCase() ||
            test.code.toLowerCase() === raw.toLowerCase()
        );

        // Fall back to a forgiving match so shorthand like "CBC" or
        // "blood count" still resolves to the catalogue test.
        const matches =
          exact.length > 0
            ? exact
            : activeTests.filter(
                (test) =>
                  test.name.toLowerCase().includes(normalized.toLowerCase()) ||
                  test.code.toLowerCase().includes(normalized.toLowerCase())
              );

        if (matches.length === 1) {
          resolvedTestIds = [matches[0].id];
        } else if (matches.length > 1) {
          return res.status(400).json({
            error: 'Ambiguous lab test',
            message: `"${raw}" matches several tests: ${matches
              .map((test) => `${test.name} (${test.code})`)
              .join(', ')}. Choose one from the catalogue.`,
          });
        }
      }
    }

    resolvedTestIds = Array.from(new Set(resolvedTestIds)).filter(Boolean);

    if (resolvedTestIds.length === 0) {
      const available = await prisma.labTest.findMany({
        where: { isActive: true },
        select: { name: true, code: true },
        orderBy: { name: 'asc' },
      });

      return res.status(400).json({
        error: 'No valid lab test selected',
        message:
          available.length > 0
            ? `Choose a test from the lab catalogue: ${available
                .map((test) => `${test.name} (${test.code})`)
                .join(', ')}`
            : 'No lab tests are configured yet. Ask an administrator to add tests to the lab catalogue.',
      });
    }

    // Reject unknown/inactive test ids up front instead of failing on a
    // foreign-key error while creating result rows.
    const validTests = await prisma.labTest.findMany({
      where: { id: { in: resolvedTestIds }, isActive: true },
      select: { id: true },
    });

    if (validTests.length !== resolvedTestIds.length) {
      return res.status(400).json({
        error: 'Invalid lab test',
        message: 'One or more selected tests are unknown or inactive',
      });
    }

    const labOrder = await LabService.createLabOrder({
      encounterId,
      patientId,
      doctorId: resolvedDoctorId,
      priority: priority || 'ROUTINE',
      notes,
      testIds: resolvedTestIds,
      // Fees are logged below so this route remains the single billing owner.
      skipBilling: true,
    });

    // Auto-add lab fees to encounter, once per ordered test.
    if (resolvedTestIds.length > 0) {
      for (const testId of resolvedTestIds) {
        const labTest = await prisma.labTest.findUnique({
          where: { id: testId }
        });
        if (!labTest) continue;

        const description = `Lab Test: ${labTest.name}`;
        const existingFee = await prisma.encounterFee.findFirst({
          where: { encounterId, feeType: 'LAB_TEST', description },
        });

        if (!existingFee) {
          await prisma.encounterFee.create({
            data: {
              encounterId,
              feeType: 'LAB_TEST',
              description,
              amount: labTest.price,
              loggedBy: req.user!.userId
            }
          });
        }
      }
    } else {
      // Default lab fee if no specific test could be resolved.
      const description = 'Laboratory Services';
      const existingFee = await prisma.encounterFee.findFirst({
        where: { encounterId, feeType: 'LAB_TEST', description },
      });

      if (!existingFee) {
        await prisma.encounterFee.create({
          data: {
            encounterId,
            feeType: 'LAB_TEST',
            description,
            amount: 500, // Default lab fee
            loggedBy: req.user!.userId
          }
        });
      }
    }

    // Keep the reception dashboard total in sync with the fees just logged.
    await FeeService.syncPatientExpectedTotal(encounterId);

    // Update encounter status to LAB_PENDING
    await prisma.encounter.update({
      where: { id: encounterId },
      data: { visitStatus: 'LAB_PENDING' }
    });

    res.status(201).json({
      message: 'Lab order created successfully',
      labOrder,
    });
  } catch (error) {
    console.error('Create lab order error:', error);
    res.status(500).json({
      error: 'Failed to create lab order',
      message: 'An error occurred while creating lab order',
    });
  }
});

/**
 * POST /api/lab/results
 * Create lab result entry
 */
router.post('/results', authenticate, async (req: Request, res: Response) => {
  try {
    const allowedRoles = ['LAB_TECH', 'LABORATORIST', 'ADMIN', 'DOCTOR'];
    if (!allowedRoles.includes(req.user?.role || '')) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'You do not have permission to enter lab results',
      });
    }

    const { labOrderId, labTestId, value, unit, referenceRange, flag } = req.body;

    if (!labOrderId || !isLabResultEntered(value)) {
      return res.status(400).json({
        error: 'Missing required fields',
        message: 'labOrderId and a non-empty value are required',
      });
    }

    // Attach the result to the test that was actually ordered. When the client
    // does not send a test id, fill the next pending test on the order.
    const target = await resolveLabResultTarget(labOrderId, labTestId);

    if (!target.order) {
      return res.status(404).json({
        error: 'Lab order not found',
        message: 'The requested lab order does not exist',
      });
    }

    if (!target.labTestId) {
      return res.status(400).json({
        error: target.invalidTest ? 'Test is not part of this order' : 'All tests already have results',
        message: target.invalidTest
          ? 'The selected test was not ordered on this lab order'
          : 'Every test on this order already has a result. Update the existing result instead.',
      });
    }

    const labResult = target.existingResultId
      ? await prisma.labResult.update({
          where: { id: target.existingResultId },
          data: {
            value: String(value),
            unit: unit || null,
            referenceRange: referenceRange || null,
            flag: flag || 'N',
            enteredBy: req.user!.userId,
            enteredAt: new Date(),
          },
          include: {
            labTest: true
          }
        })
      : await prisma.labResult.create({
          data: {
            labOrderId,
            labTestId: target.labTestId,
            value: String(value),
            unit: unit || null,
            referenceRange: referenceRange || null,
            flag: flag || 'N',
            enteredBy: req.user!.userId
          },
          include: {
            labTest: true
          }
        });

    // Order is COMPLETED only when every test has a result.
    const labOrder = await syncLabOrderStatus(labOrderId);

    // Visit advances to LAB_RESULTS_READY only when every order is finished.
    await recalculateLabCompletion(target.order.encounterId, req.user!.userId);

    res.status(201).json({
      message: 'Lab result entered successfully',
      labResult,
      labOrder,
    });
  } catch (error) {
    console.error('Enter lab result error:', error);
    res.status(500).json({
      error: 'Failed to enter lab result',
      message: 'An error occurred while entering lab result',
    });
  }
});

/**
 * POST /api/lab/orders/:id/results
 * Enter lab results (order-specific alias)
 */
router.post('/orders/:id/results', authenticate, async (req: Request, res: Response) => {
  try {
    const allowedRoles = ['LAB_TECH', 'LABORATORIST', 'ADMIN', 'DOCTOR'];
    if (!allowedRoles.includes(req.user?.role || '')) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'You do not have permission to enter lab results',
      });
    }

    const { id } = req.params;
    const labOrderId = Array.isArray(id) ? id[0] : id;

    const { labTestId, value, result, unit, referenceRange, flag, isAbnormal } = req.body;
    const resultValue = value ?? result;

    if (!isLabResultEntered(resultValue)) {
      return res.status(400).json({
        error: 'Missing required fields',
        message: 'a non-empty value/result is required',
      });
    }

    const target = await resolveLabResultTarget(labOrderId, labTestId);

    if (!target.order) {
      return res.status(404).json({
        error: 'Lab order not found',
        message: 'The requested lab order does not exist',
      });
    }

    if (!target.labTestId) {
      return res.status(400).json({
        error: target.invalidTest ? 'Test is not part of this order' : 'All tests already have results',
        message: target.invalidTest
          ? 'The selected test was not ordered on this lab order'
          : 'Every test on this order already has a result. Update the existing result instead.',
      });
    }

    const labResult = target.existingResultId
      ? await prisma.labResult.update({
          where: { id: target.existingResultId },
          data: {
            value: String(resultValue),
            unit: unit || null,
            referenceRange: referenceRange || null,
            flag: flag || (isAbnormal ? 'H' : 'N'),
            enteredBy: req.user!.userId,
            enteredAt: new Date(),
          },
          include: {
            labTest: true
          }
        })
      : await prisma.labResult.create({
          data: {
            labOrderId,
            labTestId: target.labTestId,
            value: String(resultValue),
            unit: unit || null,
            referenceRange: referenceRange || null,
            flag: flag || (isAbnormal ? 'H' : 'N'),
            enteredBy: req.user!.userId
          },
          include: {
            labTest: true
          }
        });

    const labOrder = await syncLabOrderStatus(labOrderId);
    await recalculateLabCompletion(target.order.encounterId, req.user!.userId);

    res.status(201).json({
      message: 'Lab result entered successfully',
      labResult,
      labOrder,
    });
  } catch (error) {
    console.error('Enter lab result error:', error);
    res.status(500).json({
      error: 'Failed to enter lab result',
      message: 'An error occurred while entering lab result',
    });
  }
});

/**
 * GET /api/lab/results/:labOrderId
 * Get results for a lab order
 */
router.get('/results/:labOrderId', authenticate, async (req: Request, res: Response) => {
  try {
    const { labOrderId } = req.params;
    const labOrderIdValue = Array.isArray(labOrderId) ? labOrderId[0] : labOrderId;

    const results = await prisma.labResult.findMany({
      where: { labOrderId: labOrderIdValue },
      include: {
        labTest: true
      },
      orderBy: {
        enteredAt: 'desc'
      }
    });

    res.json({ results });
  } catch (error) {
    console.error('Get lab results error:', error);
    res.status(500).json({
      error: 'Failed to fetch lab results',
      message: 'An error occurred while fetching lab results',
    });
  }
});

/**
 * PUT /api/lab/results/:id
 * Update lab result
 */
router.put(
  '/results/:id',
  authenticate,
  authorize('LAB_TECH', 'ADMIN', 'DOCTOR'),
  async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const resultId = Array.isArray(id) ? id[0] : id;
    const { value, unit, referenceRange, flag } = req.body;

    if (value !== undefined && !isLabResultEntered(value)) {
      return res.status(400).json({
        error: 'Invalid result value',
        message: 'A result cannot be cleared to an empty value',
      });
    }

    const labResult = await prisma.labResult.update({
      where: { id: resultId },
      data: {
        ...(value !== undefined && { value: String(value) }),
        ...(unit !== undefined && { unit }),
        ...(referenceRange !== undefined && { referenceRange }),
        ...(flag !== undefined && { flag })
      },
      include: {
        labTest: true
      }
    });

    // Re-evaluate the order and the encounter after a correction.
    const labOrder = await syncLabOrderStatus(labResult.labOrderId);
    if (labOrder) {
      await recalculateLabCompletion(labOrder.encounterId, req.user?.userId);
    }

    res.json({
      message: 'Lab result updated successfully',
      labResult,
      labOrder,
    });
  } catch (error) {
    console.error('Update lab result error:', error);
    res.status(500).json({
      error: 'Failed to update lab result',
      message: 'An error occurred while updating lab result',
    });
  }
  }
);

/**
 * POST /api/lab/orders/:id/complete
 * Mark lab order as completed
 */
router.post(
  '/orders/:id/complete',
  authenticate,
  authorize('LAB_TECH', 'ADMIN', 'DOCTOR'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const labOrderId = Array.isArray(id) ? id[0] : id;

      const order = await prisma.labOrder.findUnique({
        where: { id: labOrderId },
        include: {
          results: {
            include: { labTest: true },
          },
        },
      });

      if (!order) {
        return res.status(404).json({
          error: 'Lab order not found',
          message: 'The requested lab order does not exist',
        });
      }

      if (order.status === 'CANCELLED') {
        return res.status(409).json({
          error: 'Lab order is cancelled',
          message: 'A cancelled lab order cannot be completed',
        });
      }

      if (order.results.length === 0) {
        return res.status(400).json({
          error: 'No results recorded',
          message: 'Record at least one result before completing this lab order',
        });
      }

      const missing = order.results.filter((result) => !isLabResultEntered(result.value));
      if (missing.length > 0) {
        return res.status(400).json({
          error: 'Lab order is not ready to complete',
          message: `Results are still missing for: ${missing
            .map((result) => result.labTest?.name || 'Unknown test')
            .join(', ')}`,
          pendingResults: missing.map((result) => ({
            id: result.id,
            labTestId: result.labTestId,
            labTestName: result.labTest?.name,
          })),
        });
      }

      const labOrder = await syncLabOrderStatus(labOrderId);

      // LAB_RESULTS_READY is the single handoff state to the doctor.
      const routing = await recalculateLabCompletion(order.encounterId, req.user!.userId);

      res.json({
        message: 'Lab order completed successfully',
        labOrder,
        encounterStatus: routing.visitStatus,
      });
    } catch (error) {
      console.error('Complete lab order error:', error);
      res.status(500).json({
        error: 'Failed to complete lab order',
        message: 'An error occurred while completing lab order',
      });
    }
  }
);

/**
 * GET /api/lab/orders/pending
 * Get pending lab orders
 * Must be declared before /orders/:id or Express treats "pending" as an id.
 */
router.get('/orders/pending', authenticate, async (req: Request, res: Response) => {
  try {
    const labOrders = await LabService.getPendingLabOrders();

    res.json({
      labOrders,
      total: labOrders.length,
    });
  } catch (error) {
    console.error('Get pending lab orders error:', error);
    res.status(500).json({
      error: 'Failed to fetch pending lab orders',
      message: 'An error occurred while fetching pending lab orders',
    });
  }
});

/**
 * GET /api/lab/orders/:id
 * Get lab order with results
 */
router.get('/orders/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const labOrderId = Array.isArray(id) ? id[0] : id;

    const labOrder = await LabService.getLabOrder(labOrderId);

    if (!labOrder) {
      return res.status(404).json({
        error: 'Lab order not found',
        message: 'The requested lab order does not exist',
      });
    }

    res.json({ labOrder });
  } catch (error) {
    console.error('Get lab order error:', error);
    res.status(500).json({
      error: 'Failed to fetch lab order',
      message: 'An error occurred while fetching lab order',
    });
  }
});

/**
 * GET /api/lab/patient/:patientId
 * Get patient lab history
 */
router.get('/patient/:patientId', authenticate, async (req: Request, res: Response) => {
  try {
    const { patientId } = req.params;
    const patientIdValue = Array.isArray(patientId) ? patientId[0] : patientId;
    const { limit } = req.query;

    const labOrders = await LabService.getPatientLabHistory(
      patientIdValue,
      limit ? parseInt(limit as string) : 20
    );

    res.json({
      labOrders,
      total: labOrders.length,
    });
  } catch (error) {
    console.error('Get patient lab history error:', error);
    res.status(500).json({
      error: 'Failed to fetch patient lab history',
      message: 'An error occurred while fetching patient lab history',
    });
  }
});

export default router;