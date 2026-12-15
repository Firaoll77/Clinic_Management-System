import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, authorize } from '../middleware/auth';
import { FeeService } from '../lib/feeService';

const router = Router();

/**
 * POST /api/prescription
 * Create prescription (Doctor only)
 */
router.post('/', authenticate, authorize('DOCTOR'), async (req: Request, res: Response) => {
  try {
    const { encounterId, medications, instructions } = req.body;
    const userId = req.user!.userId;

    if (!encounterId || !medications) {
      return res.status(400).json({
        error: 'Missing required fields',
        message: 'encounterId and medications are required',
      });
    }

    // Check if encounter exists and belongs to doctor
    const encounter = await prisma.encounter.findUnique({
      where: { id: encounterId },
      include: { patient: true }
    });

    if (!encounter) {
      return res.status(404).json({
        error: 'Encounter not found',
        message: 'The specified encounter does not exist',
      });
    }

    if (encounter.visitStatus === 'COMPLETED') {
      return res.status(409).json({
        error: 'Encounter already completed',
        message: 'A prescription cannot be added to a completed visit',
      });
    }

    // A doctor may only prescribe on their own encounter. Encounters store
    // either the user id or the staffProfile id depending on where they were
    // created, so accept both forms.
    const staff = await prisma.staffProfile.findUnique({ where: { userId } });
    const ownedDoctorIds = [userId, staff?.id].filter(Boolean) as string[];

    if (encounter.doctorId && !ownedDoctorIds.includes(encounter.doctorId)) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'This encounter belongs to another doctor',
      });
    }

    // Create or update prescription
    const prescription = await prisma.prescription.upsert({
      where: { encounterId },
      create: {
        encounterId,
        doctorId: userId,
        medications,
        instructions
      },
      update: {
        medications,
        instructions
      }
    });

    // Log the prescription fee once per encounter, and let FeeService
    // recalculate the patient total instead of incrementing it twice.
    try {
      await FeeService.logEncounterFeeOnce(
        encounterId,
        'PRESCRIPTION',
        userId
      );
    } catch (feeError) {
      console.warn('Could not log prescription fee:', feeError);
    }

    res.status(201).json({
      message: 'Prescription created successfully',
      prescription
    });
  } catch (error) {
    console.error('Create prescription error:', error);
    res.status(500).json({
      error: 'Failed to create prescription',
      message: 'An error occurred while creating prescription',
    });
  }
});

/**
 * GET /api/prescription/:encounterId
 * Get prescription by encounter ID
 */
router.get('/:encounterId', authenticate, async (req: Request, res: Response) => {
  try {
    const { encounterId } = req.params;
    const id = Array.isArray(encounterId) ? encounterId[0] : encounterId;

    const prescription = await prisma.prescription.findUnique({
      where: { encounterId: id },
      include: {
        encounter: {
          include: {
            patient: true
          }
        }
      }
    });

    if (!prescription) {
      return res.status(404).json({
        error: 'Prescription not found',
        message: 'No prescription found for this encounter',
      });
    }

    res.json({ prescription });
  } catch (error) {
    console.error('Get prescription error:', error);
    res.status(500).json({
      error: 'Failed to get prescription',
      message: 'An error occurred while fetching prescription',
    });
  }
});

/**
 * POST /api/prescription/:encounterId/print
 * Mark prescription as printed (Receptionist only)
 */
router.post('/:encounterId/print', authenticate, authorize('RECEPTIONIST'), async (req: Request, res: Response) => {
  try {
    const { encounterId } = req.params;
    const id = Array.isArray(encounterId) ? encounterId[0] : encounterId;
    const userId = req.user!.userId;

    const prescription = await prisma.prescription.update({
      where: { encounterId: id },
      data: {
        printedAt: new Date(),
        printedBy: userId
      }
    });

    res.json({
      message: 'Prescription marked as printed',
      prescription
    });
  } catch (error) {
    console.error('Print prescription error:', error);
    res.status(500).json({
      error: 'Failed to mark prescription as printed',
      message: 'An error occurred while marking prescription as printed',
    });
  }
});

/**
 * PATCH /api/prescription/:id
 * Update prescription (for marking as printed)
 */
router.patch('/:id', authenticate, authorize('RECEPTIONIST'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const prescriptionId = Array.isArray(id) ? id[0] : id;
    const { printedAt } = req.body;

    const prescription = await prisma.prescription.update({
      where: { id: prescriptionId },
      data: {
        printedAt: printedAt ? new Date(Array.isArray(printedAt) ? printedAt[0] : printedAt) : new Date(),
        // Do not trust the client to name the user who printed it.
        printedBy: req.user!.userId
      }
    });

    res.json({
      message: 'Prescription updated successfully',
      prescription
    });
  } catch (error) {
    console.error('Update prescription error:', error);
    res.status(500).json({
      error: 'Failed to update prescription',
      message: 'An error occurred while updating prescription',
    });
  }
});

export default router;