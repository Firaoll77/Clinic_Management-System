import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, authorize } from '../middleware/auth';
import { FeeService } from '../lib/feeService';
import { FeeType } from '../lib/feeService';
import { BillingAutomationService } from '../lib/billingAutomation';
import {
  isLabOrderFinished,
  isLabResultEntered,
  recalculateLabCompletion,
  syncLabOrderStatus,
} from '../lib/labCompletion';

const router = Router();

/**
 * GET /api/medical/encounters/recent
 * Get recent encounters for medical records viewing
 * Roles: DOCTOR, ADMIN
 */
router.get('/encounters/recent', authenticate, authorize('DOCTOR', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const encounters = await prisma.encounter.findMany({
      where: {
        visitStatus: { in: ['DOCTOR_CONSULT', 'DOCTOR_REVIEW', 'COMPLETED', 'BILLING'] }
      },
      include: {
        patient: {
          select: {
            id: true,
            mrn: true,
            firstName: true,
            lastName: true,
            dob: true,
            gender: true,
            bloodGroup: true,
          }
        },
        vitals: {
          orderBy: { recordedAt: 'desc' },
          take: 1
        },
        labOrders: {
          include: {
            results: {
              include: {
                labTest: true
              }
            }
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      take: 50
    });

    res.json({ encounters });
  } catch (error) {
    console.error('Get recent encounters error:', error);
    res.status(500).json({
      error: 'Failed to fetch recent encounters',
      message: 'An error occurred while fetching recent encounters'
    });
  }
});

/**
 * GET /api/medical/patients/:patientId/encounters
 * Get all encounters for a specific patient
 * Roles: DOCTOR, ADMIN
 */
router.get('/patients/:patientId/encounters', authenticate, authorize('DOCTOR', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const { patientId } = req.params;
    const patientIdValue = Array.isArray(patientId) ? patientId[0] : patientId;

    const encounters = await prisma.encounter.findMany({
      where: { patientId: patientIdValue },
      include: {
        patient: {
          include: {
            allergies: true,
          },
        },
        vitals: {
          orderBy: { recordedAt: 'desc' }
        },
        labOrders: {
          include: {
            results: {
              include: {
                labTest: true
              }
            }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    res.json({ encounters });
  } catch (error) {
    console.error('Get patient encounters error:', error);
    res.status(500).json({
      error: 'Failed to fetch patient encounters',
      message: 'An error occurred while fetching patient encounters'
    });
  }
});

/**
 * GET /api/medical/prescription/:encounterId
 * Generate prescription for printing
 */
router.get('/prescription/:encounterId', authenticate, async (req: Request, res: Response) => {
  try {
    const { encounterId } = req.params;
    const id = Array.isArray(encounterId) ? encounterId[0] : encounterId;

    const encounter = await prisma.encounter.findUnique({
      where: { id },
      include: {
        patient: true,
      },
    });

    if (!encounter) {
      return res.status(404).json({
        error: 'Encounter not found',
        message: 'No encounter exists with the provided ID',
      });
    }

    // Generate HTML prescription template
    const prescriptionHtml = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Prescription</title>
  <style>
    body {
      font-family: Arial, sans-serif;
      max-width: 800px;
      margin: 0 auto;
      padding: 20px;
      background: white;
    }
    .header {
      text-align: center;
      border-bottom: 2px solid #333;
      padding-bottom: 20px;
      margin-bottom: 20px;
    }
    .header h1 {
      margin: 0;
      font-size: 24px;
      color: #333;
    }
    .header p {
      margin: 5px 0;
      color: #666;
    }
    .patient-info {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-bottom: 20px;
      padding: 15px;
      background: #f5f5f5;
      border-radius: 5px;
    }
    .patient-info div {
      margin: 5px 0;
    }
    .patient-info strong {
      color: #333;
    }
    .prescription-content {
      margin: 20px 0;
    }
    .prescription-content h3 {
      color: #333;
      border-bottom: 1px solid #ddd;
      padding-bottom: 10px;
    }
    .prescription-content p {
      margin: 10px 0;
      line-height: 1.6;
      white-space: pre-wrap;
    }
    .footer {
      margin-top: 40px;
      padding-top: 20px;
      border-top: 1px solid #ddd;
      display: flex;
      justify-content: space-between;
    }
    .signature {
      text-align: center;
    }
    .signature-line {
      border-top: 1px solid #333;
      width: 200px;
      margin-top: 60px;
    }
    @media print {
      body {
        margin: 0;
        padding: 10px;
      }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>CLINIC MANAGEMENT SYSTEM</h1>
    <p>Medical Prescription</p>
    <p>Date: ${new Date().toLocaleDateString()}</p>
  </div>

  <div class="patient-info">
    <div><strong>Patient Name:</strong> ${encounter.patient?.firstName} ${encounter.patient?.lastName}</div>
    <div><strong>MRN:</strong> ${encounter.patient?.mrn}</div>
    <div><strong>Date of Birth:</strong> ${encounter.patient?.dob ? new Date(encounter.patient.dob).toLocaleDateString() : 'N/A'}</div>
    <div><strong>Gender:</strong> ${encounter.patient?.gender || 'N/A'}</div>
    <div><strong>Phone:</strong> ${encounter.patient?.phone || 'N/A'}</div>
  </div>

  <div class="prescription-content">
    <h3>Chief Complaint</h3>
    <p>${encounter.chiefComplaint || 'Not specified'}</p>

    <h3>Diagnosis/Assessment</h3>
    <p>${encounter.assessment || 'Not specified'}</p>
    ${encounter.icd10Code ? `<p><strong>ICD-10 Code:</strong> ${encounter.icd10Code}</p>` : ''}

    <h3>Treatment Plan / Prescription</h3>
    <p>${encounter.plan || 'No prescription specified'}</p>
  </div>

  <div class="footer">
    <div class="signature">
      <p><strong>Attending Physician</strong></p>
      <div class="signature-line"></div>
      <p>Signature</p>
    </div>
    <div>
      <p><strong>Prescription ID:</strong> ${encounter.id}</p>
      <p><strong>Date Issued:</strong> ${new Date().toLocaleString()}</p>
    </div>
  </div>
</body>
</html>
    `;

    res.setHeader('Content-Type', 'text/html');
    res.send(prescriptionHtml);
  } catch (error) {
    console.error('Prescription generation error:', error);
    res.status(500).json({
      error: 'Failed to generate prescription',
      message: 'An error occurred while generating the prescription',
    });
  }
});

/**
 * POST /api/medical/patients/encounter
 * Create a new encounter (for receptionist check-in)
 */
router.post('/patients/encounter', authenticate, async (req: Request, res: Response) => {
  try {
    const { patientId, nurseId, visitStatus, chiefComplaint, subjective, objective, assessment, plan } = req.body;
    const userId = req.user?.userId;

    console.log('Creating encounter with patientId:', patientId);

    // Verify patient exists
    const patient = await prisma.patient.findUnique({
      where: { id: patientId },
    });

    if (!patient) {
      console.error('Patient not found with ID:', patientId);
      return res.status(404).json({
        error: 'Patient not found',
        message: `No patient exists with ID: ${patientId}`,
      });
    }

    // One patient can only have one open visit at a time.
    // This prevents double check-in and duplicate registration fees.
    const activeEncounter = await prisma.encounter.findFirst({
      where: {
        patientId,
        visitStatus: { not: 'COMPLETED' },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (activeEncounter) {
      return res.status(409).json({
        error: 'Patient already has an active encounter',
        message: 'This patient is already checked in. Complete the current visit first.',
        encounter: activeEncounter,
      });
    }

    const encounter = await prisma.encounter.create({
      data: {
        patientId,
        nurseId: nurseId || null,
        visitStatus: visitStatus || 'TRIAGE',
        chiefComplaint,
        subjective,
        objective,
        assessment,
        plan,
        doctorId: null,
      },
    });

    // Log activity
    await prisma.activityLog.create({
      data: {
        userId: userId || '',
        action: 'CHECK_IN',
        entityType: 'ENCOUNTER',
        entityId: encounter.id,
        details: `Patient checked in and sent to ${visitStatus}`,
      },
    });

    // Log initial registration fee
    try {
      await FeeService.logEncounterFeeOnce(
        encounter.id,
        FeeType.REGISTRATION,
        userId || 'system'
      );
    } catch (feeError) {
      console.error('Failed to log registration fee:', feeError);
      // Don't fail the encounter creation if fee logging fails
    }

    res.json({ encounter });
  } catch (error) {
    console.error('Create encounter error:', error);
    res.status(500).json({
      error: 'Failed to create encounter',
      message: 'An error occurred while creating encounter',
    });
  }
});

/**
 * PATCH /api/medical/patients/encounter/assign-doctor
 * Assign doctor to encounter and update status
 */
router.patch('/patients/encounter/assign-doctor', authenticate, async (req: Request, res: Response) => {
  try {
    const { patientId, doctorId, visitStatus } = req.body;
    const userId = req.user?.userId;

    // Find the most recent encounter for this patient
    const encounter = await prisma.encounter.findFirst({
      where: { patientId },
      orderBy: { createdAt: 'desc' },
    });

    if (!encounter) {
      return res.status(404).json({
        error: 'No active encounter found',
        message: 'No active encounter found for this patient',
      });
    }

    // Resolve doctor staff profile if available
    let resolvedDoctorId = doctorId;
    const staff = await prisma.staffProfile.findUnique({ where: { id: doctorId } }) 
      || await prisma.staffProfile.findUnique({ where: { userId: doctorId } });
    if (staff) {
      resolvedDoctorId = staff.id;
    }

    // Update encounter with doctor and new status
    const updatedEncounter = await prisma.encounter.update({
      where: { id: encounter.id },
      data: {
        doctorId: resolvedDoctorId,
        visitStatus: visitStatus || 'WAITING_FOR_DOCTOR',
      },
    });

    // Idempotent: reassigning the same doctor must not duplicate the card.
    const existingAssignment = await prisma.doctorAssignment.findFirst({
      where: {
        encounterId: encounter.id,
        doctorId: resolvedDoctorId,
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
    });

    if (!existingAssignment) {
      await prisma.doctorAssignment.create({
        data: {
          encounterId: encounter.id,
          doctorId: resolvedDoctorId,
          assignedBy: userId || '',
          status: 'PENDING',
        },
      });
    }

    // Log activity
    await prisma.activityLog.create({
      data: {
        userId: userId || '',
        action: 'ASSIGN_DOCTOR',
        entityType: 'ENCOUNTER',
        entityId: encounter.id,
        details: `Patient assigned to doctor and moved to ${visitStatus}`,
      },
    });

    res.json({ encounter: updatedEncounter });
  } catch (error) {
    console.error('Assign doctor error:', error);
    res.status(500).json({
      error: 'Failed to assign doctor',
      message: 'An error occurred while assigning doctor',
    });
  }
});

/**
 * GET /api/medical/patients/:patientId/encounters
 * Get all encounters for a patient
 */
router.get('/patients/:patientId/encounters', authenticate, async (req: Request, res: Response) => {
  try {
    const { patientId } = req.params;

    const encounters = await prisma.encounter.findMany({
      where: { patientId: Array.isArray(patientId) ? patientId[0] : patientId },
      include: {
        patient: {
          include: {
            allergies: true,
          },
        },
        vitals: true,
        labOrders: {
          include: {
            results: {
              include: {
                labTest: true,
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    res.json({ encounters });
  } catch (error) {
    console.error('Get encounters error:', error);
    res.status(500).json({
      error: 'Failed to fetch encounters',
      message: 'An error occurred while fetching encounters',
    });
  }
});

/**
 * GET /api/medical/encounters/:id
 * Get a specific encounter by ID
 */
router.get('/encounters/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const encounter = await prisma.encounter.findUnique({
      where: { id: Array.isArray(id) ? id[0] : id },
      include: {
        patient: true,
        vitals: true,
        labOrders: {
          include: {
            results: {
              include: {
                labTest: true,
              },
            },
          },
        },
      },
    });

    if (!encounter) {
      return res.status(404).json({
        error: 'Encounter not found',
        message: 'The requested encounter does not exist',
      });
    }

    res.json({ encounter });
  } catch (error) {
    console.error('Get encounter error:', error);
    res.status(500).json({
      error: 'Failed to fetch encounter',
      message: 'An error occurred while fetching the encounter',
    });
  }
});

/**
 * POST /api/medical/encounters/:id/send-to-doctor
 * Send patient back to doctor after lab review (from DOCTOR_REVIEW to DOCTOR_CONSULT)
 */
router.post('/encounters/:id/send-to-doctor', authenticate, authorize('DOCTOR'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const userId = req.user!.userId;

    const encounter = await prisma.encounter.update({
      where: { id: Array.isArray(id) ? id[0] : id },
      data: {
        visitStatus: 'DOCTOR_CONSULT'
      }
    });

    // Log activity
    await prisma.activityLog.create({
      data: {
        userId,
        action: 'SEND_TO_DOCTOR',
        entityType: 'ENCOUNTER',
        entityId: encounter.id,
        details: 'Patient sent back to doctor consultation after lab review'
      }
    });

    res.json({
      message: 'Patient sent back to doctor consultation',
      encounter
    });
  } catch (error) {
    console.error('Send to doctor error:', error);
    res.status(500).json({
      error: 'Failed to send patient to doctor',
      message: 'An error occurred while sending patient to doctor',
    });
  }
});

/**
 * POST /api/medical/encounters/:id/complete-consultation
 * Complete consultation and send to billing (with prescription)
 */
router.post('/encounters/:id/complete-consultation', authenticate, authorize('DOCTOR'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { medications, instructions } = req.body;
    const userId = req.user!.userId;

    const encounterId = Array.isArray(id) ? id[0] : id;

    // A consultation cannot close while ordered lab work is still outstanding:
    // the results would arrive after the visit moved to billing and the doctor
    // would never see them.
    const encounterForCheck = await prisma.encounter.findUnique({
      where: { id: encounterId },
      include: {
        labOrders: {
          include: { results: { select: { value: true } } },
        },
      },
    });

    if (!encounterForCheck) {
      return res.status(404).json({
        error: 'Encounter not found',
        message: 'The requested encounter does not exist',
      });
    }

    if (encounterForCheck.visitStatus === 'COMPLETED') {
      return res.status(409).json({
        error: 'Encounter already completed',
        message: 'This visit has already been completed',
      });
    }

    const pendingLabOrders = encounterForCheck.labOrders.filter(
      (order) => !isLabOrderFinished(order)
    );

    if (pendingLabOrders.length > 0) {
      return res.status(409).json({
        error: 'Lab results are still pending',
        message:
          'Wait for all ordered lab results before completing the consultation, or cancel the outstanding lab orders.',
        pendingLabOrders: pendingLabOrders.map((order) => order.id),
      });
    }

    // Log doctor consultation fee
    try {
      await FeeService.logEncounterFeeOnce(
        encounterId,
        FeeType.DOCTOR_CONSULTATION,
        userId || 'system'
      );
    } catch (consultErr) {
      console.warn('Could not log doctor consultation fee:', consultErr);
    }

    // Create or update prescription
    if (medications) {
      await prisma.prescription.upsert({
        where: { encounterId },
        create: {
          encounterId,
          doctorId: userId || 'system',
          medications,
          instructions
        },
        update: {
          medications,
          instructions
        }
      });

      // Add prescription fee to encounter fees
      try {
        await FeeService.logEncounterFeeOnce(
          encounterId,
          'PRESCRIPTION',
          userId || 'system'
        );
      } catch (rxFeeErr) {
        console.warn('Could not log prescription fee:', rxFeeErr);
      }
    }

    // Update encounter status to BILLING
    const encounter = await prisma.encounter.update({
      where: { id: Array.isArray(id) ? id[0] : id },
      data: {
        visitStatus: 'BILLING',
        signedAt: new Date(),
        signedBy: userId || 'DOCTOR'
      }
    });

    // Complete any active doctor assignment for this encounter
    await prisma.doctorAssignment.updateMany({
      where: {
        encounterId: encounter.id,
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
      },
    });

    // Log activity
    await prisma.activityLog.create({
      data: {
        userId: userId || 'system',
        action: 'COMPLETE_CONSULTATION',
        entityType: 'ENCOUNTER',
        entityId: encounter.id,
        details: 'Consultation completed with prescription - patient sent to billing'
      }
    });

    res.json({
      message: 'Consultation completed and patient sent to billing',
      encounter
    });
  } catch (error) {
    console.error('Complete consultation error:', error);
    res.status(500).json({
      error: 'Failed to complete consultation',
      message: 'An error occurred while completing consultation',
    });
  }
});

/**
 * POST /api/medical/patients/:patientId/encounters
 * Create or update encounter for a specific patient
 */
router.post('/patients/:patientId/encounters', authenticate, async (req: Request, res: Response) => {
  try {
    const { patientId } = req.params;
    const {
      doctorId,
      nurseId,
      chiefComplaint,
      subjective,
      objective,
      assessment,
      plan,
      icd10Code,
      labResultInterpretation
    } = req.body;

    const actualPatientId = Array.isArray(patientId) ? patientId[0] : patientId;
    
    // Resolve doctor ID from payload, staffProfile or user (only for doctors)
    let resolvedDoctorId = doctorId;
    if (!resolvedDoctorId && req.user?.userId && req.user?.role === 'DOCTOR') {
      const staff = await prisma.staffProfile.findUnique({
        where: { userId: req.user.userId },
      });
      resolvedDoctorId = staff ? staff.id : req.user.userId;
    }

    // Check if there's an active encounter in progress for this patient
    // Treat every non-completed visit as active. Limiting this to only three
    // statuses created a second encounter when the doctor saved notes during
    // lab review or after labs were ordered.
    const activeEncounter = await prisma.encounter.findFirst({
      where: {
        patientId: actualPatientId,
        visitStatus: { not: 'COMPLETED' },
      },
      orderBy: { createdAt: 'desc' },
    });

    let encounter;
    if (activeEncounter) {
      encounter = await prisma.encounter.update({
        where: { id: activeEncounter.id },
        data: {
          chiefComplaint: chiefComplaint || undefined,
          subjective: subjective || undefined,
          objective: objective || undefined,
          assessment: assessment || undefined,
          plan: plan || undefined,
          icd10Code: icd10Code || undefined,
          labResultInterpretation: labResultInterpretation || undefined,
          doctorId: resolvedDoctorId || undefined,
          nurseId: nurseId || undefined,
          // Visit status is owned by the routing endpoints; saving notes must
          // never move a patient backwards or close a visit.
        },
      });
    } else {
      encounter = await prisma.encounter.create({
        data: {
          patientId: actualPatientId,
          doctorId: resolvedDoctorId || undefined,
          nurseId: nurseId || undefined,
          chiefComplaint: chiefComplaint || undefined,
          subjective: subjective || undefined,
          objective: objective || undefined,
          assessment: assessment || undefined,
          plan: plan || undefined,
          icd10Code: icd10Code || undefined,
          labResultInterpretation: labResultInterpretation || undefined,
          visitStatus: resolvedDoctorId ? 'DOCTOR_CONSULT' : 'TRIAGE',
        },
      });
    }

    // Update patient last activity
    await prisma.patient.update({
      where: { id: actualPatientId },
      data: { lastActivityAt: new Date() },
    });

    res.status(200).json({
      message: 'Encounter saved successfully',
      encounter,
      id: encounter.id,
    });
  } catch (error) {
    console.error('Save patient encounter error:', error);
    res.status(500).json({
      error: 'Failed to save encounter',
      message: 'An error occurred while saving the encounter',
    });
  }
});

/**
 * POST /api/medical/encounters
 * Create a new encounter
 */
router.post('/encounters', authenticate, async (req: Request, res: Response) => {
  try {
    const {
      patientId,
      doctorId,
      chiefComplaint,
      subjective,
      objective,
      assessment,
      plan,
      icd10Code,
      labResultInterpretation
    } = req.body;

    // Validate required fields
    if (!patientId || !doctorId) {
      return res.status(400).json({
        error: 'Missing required fields',
        message: 'patientId and doctorId are required',
      });
    }

    // One open visit per patient, on every encounter-creation path.
    const activeEncounter = await prisma.encounter.findFirst({
      where: {
        patientId,
        visitStatus: { not: 'COMPLETED' },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (activeEncounter) {
      return res.status(409).json({
        error: 'Patient already has an active encounter',
        message: 'This patient already has an open visit. Use the existing encounter.',
        encounter: activeEncounter,
      });
    }

    const encounter = await prisma.encounter.create({
      data: {
        patientId,
        doctorId,
        chiefComplaint,
        subjective,
        objective,
        assessment,
        plan,
        icd10Code,
        labResultInterpretation,
      },
      include: {
        patient: {
          select: {
            id: true,
            mrn: true,
            firstName: true,
            lastName: true,
          },
        },
      },
    });

    // Update patient last activity
    await prisma.patient.update({
      where: { id: patientId },
      data: { lastActivityAt: new Date() },
    });

    res.status(201).json({
      message: 'Encounter created successfully',
      encounter,
    });
  } catch (error) {
    console.error('Create encounter error:', error);
    res.status(500).json({
      error: 'Failed to create encounter',
      message: 'An error occurred while creating the encounter',
    });
  }
});

/**
 * PATCH /api/medical/encounters/:id
 * Update an encounter
 */
router.patch('/encounters/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { 
      chiefComplaint, 
      subjective, 
      objective, 
      assessment, 
      plan, 
      icd10Code,
      labResultInterpretation,
      signedAt,
      signedBy 
    } = req.body;

    const encounter = await prisma.encounter.update({
      where: { id: Array.isArray(id) ? id[0] : id },
      data: {
        ...(chiefComplaint !== undefined && { chiefComplaint }),
        ...(subjective !== undefined && { subjective }),
        ...(objective !== undefined && { objective }),
        ...(assessment !== undefined && { assessment }),
        ...(plan !== undefined && { plan }),
        ...(icd10Code !== undefined && { icd10Code }),
        ...(labResultInterpretation !== undefined && { labResultInterpretation }),
        ...(signedAt && { signedAt: new Date(signedAt) }),
        ...(signedBy && { signedBy }),
      },
    });

    res.json({
      message: 'Encounter updated successfully',
      encounter,
    });
  } catch (error) {
    console.error('Update encounter error:', error);
    res.status(500).json({
      error: 'Failed to update encounter',
      message: 'An error occurred while updating the encounter',
    });
  }
});

/**
 * POST /api/medical/encounters/:encounterId/vitals
 * Add vitals to an encounter
 */
router.post('/encounters/:encounterId/vitals', authenticate, authorize('DOCTOR', 'NURSE', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const { encounterId } = req.params;
    const actualEncounterId = Array.isArray(encounterId) ? encounterId[0] : encounterId;
    const { 
      temperatureC, 
      systolic, 
      diastolic, 
      pulse, 
      respRate, 
      spo2, 
      weightKg, 
      heightCm 
    } = req.body;

    const encounter = await prisma.encounter.findUnique({
      where: { id: actualEncounterId },
      select: { visitStatus: true },
    });

    if (!encounter) {
      return res.status(404).json({
        error: 'Encounter not found',
        message: 'The requested encounter does not exist',
      });
    }

    if (encounter.visitStatus === 'COMPLETED') {
      return res.status(409).json({
        error: 'Encounter already completed',
        message: 'Vitals cannot be added to a completed visit',
      });
    }

    // Calculate BMI if weight and height are provided
    let bmi = null;
    if (weightKg && heightCm) {
      const heightM = heightCm / 100;
      bmi = weightKg / (heightM * heightM);
    }

    const vital = await prisma.vital.create({
      data: {
        encounterId: actualEncounterId,
        temperatureC,
        systolic,
        diastolic,
        pulse,
        respRate,
        spo2,
        weightKg,
        heightCm,
        bmi,
        recordedBy: req.user?.userId || '',
      },
    });

    // Log activity
    await prisma.activityLog.create({
      data: {
        userId: req.user?.userId || '',
        action: 'RECORD_VITALS',
        entityType: 'VITAL',
        entityId: vital.id,
        details: `Vitals recorded for encounter ${encounterId}`,
      },
    });

    res.status(201).json({
      message: 'Vitals recorded successfully',
      vital,
    });
  } catch (error) {
    console.error('Create vitals error:', error);
    res.status(500).json({
      error: 'Failed to record vitals',
      message: 'An error occurred while recording vitals',
    });
  }
});

/**
 * POST /api/medical/encounters/:encounterId/lab-orders
 * Create lab orders for an encounter
 */
router.post('/encounters/:encounterId/lab-orders', authenticate, async (req: Request, res: Response) => {
  try {
    const { encounterId } = req.params;
    const { patientId, labTestIds } = req.body;

    if (!labTestIds || !Array.isArray(labTestIds) || labTestIds.length === 0) {
      return res.status(400).json({
        error: 'Missing lab test IDs',
        message: 'At least one lab test ID is required',
      });
    }

    const labOrders = await prisma.labOrder.create({
      data: {
        encounterId: Array.isArray(encounterId) ? encounterId[0] : encounterId,
        patientId: Array.isArray(patientId) ? patientId[0] : patientId,
        orderedBy: req.user?.userId || '',
        results: {
          create: labTestIds.map((labTestId: string) => ({
            labTest: {
              connect: { id: labTestId }
            },
            value: '',
            enteredBy: req.user?.userId || '',
          })),
        },
      },
      include: {
        results: {
          include: {
            labTest: true,
          },
        },
      },
    });

    // Log activity
    await prisma.activityLog.create({
      data: {
        userId: req.user?.userId || '',
        action: 'CREATE_LAB_ORDER',
        entityType: 'LAB_ORDER',
        entityId: labOrders.id,
        details: `Lab order created for encounter ${encounterId} with ${labTestIds.length} tests`,
      },
    });

    // AUTOMATED BILLING: Automatically create invoice line items for lab tests
    try {
      await BillingAutomationService.processLabOrderBilling(
        labOrders.id, 
        Array.isArray(encounterId) ? encounterId[0] : encounterId
      );
    } catch (billingError) {
      console.error('Automated billing failed for lab orders:', billingError);
      // Continue with response even if billing fails - log for manual intervention
    }

    res.status(201).json({
      message: 'Lab orders created successfully',
      labOrders,
    });
  } catch (error) {
    console.error('Create lab orders error:', error);
    res.status(500).json({
      error: 'Failed to create lab orders',
      message: 'An error occurred while creating lab orders',
    });
  }
});

/**
 * PATCH /api/medical/lab-results/:id
 * Update lab result
 */
router.patch(
  '/lab-results/:id',
  authenticate,
  authorize('LAB_TECH', 'ADMIN', 'DOCTOR'),
  async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { value, flag, referenceRange } = req.body;

    if (value !== undefined && !isLabResultEntered(value)) {
      return res.status(400).json({
        error: 'Invalid result value',
        message: 'A result cannot be cleared to an empty value',
      });
    }

    const labResult = await prisma.labResult.update({
      where: { id: Array.isArray(id) ? id[0] : id },
      data: {
        value,
        flag,
        referenceRange,
        enteredBy: req.user?.userId,
      },
      include: {
        labTest: true,
      },
    });

    // Recompute order and visit status from the stored results.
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
      message: 'An error occurred while updating the lab result',
    });
  }
  }
);

/**
 * GET /api/medical/lab-tests
 * Get all available lab tests
 */
router.get('/lab-tests', authenticate, async (req: Request, res: Response) => {
  try {
    const labTests = await prisma.labTest.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
    });

    res.json({ labTests });
  } catch (error) {
    console.error('Get lab tests error:', error);
    res.status(500).json({
      error: 'Failed to fetch lab tests',
      message: 'An error occurred while fetching lab tests',
    });
  }
});

export default router;