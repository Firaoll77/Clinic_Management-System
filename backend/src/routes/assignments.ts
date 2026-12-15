import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { FeeService, FeeType } from '../lib/feeService';

const router = Router();

// Middleware to authenticate all routes
router.use(authenticate);

// Get available doctors
router.get('/doctors/available', async (req, res) => {
  try {
    const currentDay = new Date().getDay();
    const currentTime = new Date().toTimeString().slice(0, 5); // HH:MM format

    // First get all doctors with isAvailable = true (simplified check)
    const availableDoctors = await prisma.staffProfile.findMany({
      where: {
        user: {
          role: 'DOCTOR',
          isActive: true,
        },
        isAvailable: true,
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            email: true,
          },
        },
      },
    });

    res.json({ doctors: availableDoctors });
  } catch (error) {
    console.error('Error fetching available doctors:', error);
    res.status(500).json({ error: 'Failed to fetch available doctors' });
  }
});

// Get available lab technicians
router.get('/lab-techs/available', async (req, res) => {
  try {
    const currentDay = new Date().getDay();
    const currentTime = new Date().toTimeString().slice(0, 5); // HH:MM format

    // First get all lab technicians with isAvailable = true (simplified check)
    const availableLabTechs = await prisma.staffProfile.findMany({
      where: {
        user: {
          role: 'LAB_TECH',
          isActive: true,
        },
        isAvailable: true,
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            email: true,
          },
        },
      },
    });

    res.json({ labTechs: availableLabTechs });
  } catch (error) {
    console.error('Error fetching available lab technicians:', error);
    res.status(500).json({ error: 'Failed to fetch available lab technicians' });
  }
});

// Get available nurses
router.get('/nurses/available', async (req, res) => {
  try {
    const currentDay = new Date().getDay();
    const currentTime = new Date().toTimeString().slice(0, 5); // HH:MM format

    // First get all nurses with isAvailable = true (simplified check)
    const availableNurses = await prisma.staffProfile.findMany({
      where: {
        user: {
          role: 'NURSE',
          isActive: true,
        },
        isAvailable: true,
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            email: true,
          },
        },
      },
    });

    res.json({ nurses: availableNurses });
  } catch (error) {
    console.error('Error fetching available nurses:', error);
    res.status(500).json({ error: 'Failed to fetch available nurses' });
  }
});

// Assign doctor to patient/encounter directly (Receptionist / Nurse / Staff action)
router.post('/doctor/assign', async (req, res) => {
  try {
    const { encounterId, doctorId } = req.body;
    const userId = req.user?.userId;

    if (!encounterId || !doctorId) {
      return res.status(400).json({ error: 'encounterId and doctorId are required' });
    }

    const encounter = await prisma.encounter.findUnique({
      where: { id: encounterId },
      include: { patient: true },
    });

    if (!encounter) {
      return res.status(404).json({ error: 'Encounter not found' });
    }

    // Resolve doctor by staffProfile.id or userId
    let doctor = await prisma.staffProfile.findUnique({
      where: { id: doctorId },
      include: { user: true },
    });

    if (!doctor) {
      doctor = await prisma.staffProfile.findUnique({
        where: { userId: doctorId },
        include: { user: true },
      });
    }

    if (!doctor || doctor.user.role !== 'DOCTOR') {
      return res.status(400).json({ error: 'Doctor not found or not active' });
    }

    // Ensure doctor is marked available
    if (!doctor.isAvailable) {
      await prisma.staffProfile.update({
        where: { id: doctor.id },
        data: { isAvailable: true },
      });
    }

    // Idempotent: repeated assignment must not create duplicate queue cards.
    const existingAssignment = await prisma.doctorAssignment.findFirst({
      where: {
        encounterId,
        doctorId: doctor.id,
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
      include: {
        encounter: {
          include: {
            patient: true,
          },
        },
      },
    });

    const assignment = existingAssignment || await prisma.doctorAssignment.create({
      data: {
        encounterId,
        doctorId: doctor.id,
        assignedBy: userId || '',
        status: 'PENDING',
      },
      include: {
        encounter: {
          include: {
            patient: true,
          },
        },
      },
    });

    // Update encounter status
    await prisma.encounter.update({
      where: { id: encounterId },
      data: {
        doctorId: doctor.id,
        visitStatus: 'WAITING_FOR_DOCTOR',
      },
    });

    res.json({ assignment });
  } catch (error) {
    console.error('Error assigning doctor:', error);
    res.status(500).json({ error: 'Failed to assign doctor' });
  }
});

// Assign nurse to patient (Receptionist action)
router.post('/nurse/assign', async (req, res) => {
  try {
    const { encounterId, nurseId } = req.body;
    const userId = req.user?.userId;

    console.log('Assigning nurse:', { encounterId, nurseId, userId });

    // Verify encounter exists
    const encounter = await prisma.encounter.findUnique({
      where: { id: encounterId },
      include: { patient: true },
    });

    if (!encounter) {
      console.error('Encounter not found:', encounterId);
      return res.status(404).json({ error: 'Encounter not found' });
    }

    // Resolve nurse: support staffProfile.id OR userId
    let nurse = await prisma.staffProfile.findUnique({
      where: { id: nurseId },
      include: { user: true },
    });

    if (!nurse) {
      nurse = await prisma.staffProfile.findUnique({
        where: { userId: nurseId },
        include: { user: true },
      });
    }

    if (!nurse) {
      const user = await prisma.user.findUnique({ where: { id: nurseId } });
      if (user && user.role === 'NURSE') {
        nurse = await prisma.staffProfile.create({
          data: {
            userId: user.id,
            fullName: user.username,
            specialization: 'Triage Nurse',
            isAvailable: true,
          },
          include: { user: true },
        });
      }
    }

    if (!nurse || nurse.user.role !== 'NURSE') {
      console.error('Nurse not available or not found:', { nurse, nurseId });
      return res.status(400).json({ error: 'Nurse is not available or not found' });
    }

    // Auto-mark nurse available if currently false
    if (!nurse.isAvailable) {
      await prisma.staffProfile.update({
        where: { id: nurse.id },
        data: { isAvailable: true },
      });
    }

    // Idempotent: repeated clicks must not create duplicate queue cards.
    const existingAssignment = await prisma.nurseAssignment.findFirst({
      where: {
        encounterId,
        nurseId: nurse.id,
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
      include: {
        encounter: {
          include: {
            patient: true,
          },
        },
      },
    });

    const assignment = existingAssignment || await prisma.nurseAssignment.create({
      data: {
        encounterId,
        nurseId: nurse.id,
        assignedBy: userId || '',
        status: 'PENDING',
      },
      include: {
        encounter: {
          include: {
            patient: true,
          },
        },
      },
    });

    console.log('Assignment ready:', assignment);

    // Update encounter status
    await prisma.encounter.update({
      where: { id: encounterId },
      data: {
        nurseId: nurse.id,
        visitStatus: 'NURSE_EXAMINATION',
      },
    });

    // Log triage fee when nurse is assigned
    try {
      await FeeService.logEncounterFeeOnce(
        encounterId,
        FeeType.TRIAGE,
        userId || 'system'
      );
    } catch (feeError) {
      console.error('Failed to log triage fee:', feeError);
    }

    res.json({ assignment });
  } catch (error) {
    console.error('Error assigning nurse:', error);
    res.status(500).json({ error: 'Failed to assign nurse' });
  }
});

// Get nurse assignments for current nurse
router.get('/nurse/my-assignments', async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    let staffProfile = await prisma.staffProfile.findUnique({
      where: { userId },
    });

    if (!staffProfile) {
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (user && user.role === 'NURSE') {
        staffProfile = await prisma.staffProfile.create({
          data: {
            userId: user.id,
            fullName: user.username,
            specialization: 'Triage Nurse',
            isAvailable: true,
          },
        });
      }
    }

    const nurseIds = [userId];
    if (staffProfile) {
      nurseIds.push(staffProfile.id);
    }

    // 1. Fetch all nurse assignments that are PENDING or ACCEPTED
    const assignments = await prisma.nurseAssignment.findMany({
      where: {
        nurseId: { in: nurseIds },
        status: {
          in: ['PENDING', 'ACCEPTED'],
        },
      },
      include: {
        encounter: {
          include: {
            patient: true,
            vitals: true,
          },
        },
      },
      orderBy: {
        assignedAt: 'desc',
      },
    });

    // 2. Also fetch active encounters assigned directly to this nurse or waiting in TRIAGE without assignment
    const assignedEncounterIds = new Set(assignments.map(a => a.encounterId));

    const directEncounters = await prisma.encounter.findMany({
      where: {
        OR: [
          // Assigned directly to this nurse on encounter table
          { nurseId: { in: nurseIds }, visitStatus: { in: ['TRIAGE', 'NURSE_EXAMINATION'] } },
          // OR general triage queue patients (unassigned) so all nurses on duty can see and attend to them
          { nurseId: null, visitStatus: { in: ['TRIAGE', 'NURSE_EXAMINATION'] } },
        ],
        id: { notIn: Array.from(assignedEncounterIds) },
      },
      include: {
        patient: true,
        vitals: true,
      },
      orderBy: {
        createdAt: 'asc',
      },
    });

    const directAssignments = directEncounters.map(encounter => ({
      id: `enc-${encounter.id}`,
      encounterId: encounter.id,
      nurseId: staffProfile ? staffProfile.id : userId,
      assignedBy: 'System',
      assignedAt: encounter.createdAt,
      acceptedAt: encounter.visitStatus === 'NURSE_EXAMINATION' ? encounter.createdAt : null,
      rejectedAt: null,
      rejectionReason: null,
      completedAt: null,
      status: encounter.visitStatus === 'NURSE_EXAMINATION' ? 'ACCEPTED' : 'PENDING',
      createdAt: encounter.createdAt,
      updatedAt: encounter.updatedAt,
      encounter,
    }));

    const allAssignments = [...assignments, ...directAssignments];
    const validAssignments = allAssignments.filter(a => a.encounter && a.encounter.patient);

    res.json({ assignments: validAssignments });
  } catch (error) {
    console.error('Error fetching nurse assignments:', error);
    res.status(500).json({ error: 'Failed to fetch assignments' });
  }
});

// Accept/reject nurse assignment
router.post('/nurse/assignment/:id/respond', async (req, res) => {
  try {
    const { id } = req.params;
    const { action, rejectionReason } = req.body; // action: 'accept' or 'reject'
    const userId = req.user?.userId;

    let staffProfile = null;
    if (userId) {
      staffProfile = await prisma.staffProfile.findUnique({ where: { userId } });
    }

    let encounterId: string | null = null;

    if (id.startsWith('enc-')) {
      encounterId = id.replace('enc-', '');
      if (action === 'accept') {
        await prisma.encounter.update({
          where: { id: encounterId },
          data: {
            nurseId: staffProfile ? staffProfile.id : userId,
            visitStatus: 'NURSE_EXAMINATION',
          },
        });
      }
    } else {
      const assignment = await prisma.nurseAssignment.findUnique({
        where: { id },
        include: { encounter: true },
      });

      if (!assignment) {
        return res.status(404).json({ error: 'Assignment not found' });
      }

      encounterId = assignment.encounterId;

      if (action === 'accept') {
        await prisma.nurseAssignment.update({
          where: { id },
          data: {
            status: 'ACCEPTED',
            acceptedAt: new Date(),
          },
        });
        await prisma.encounter.update({
          where: { id: encounterId },
          data: {
            nurseId: assignment.nurseId,
            visitStatus: 'NURSE_EXAMINATION',
          },
        });
      } else if (action === 'reject') {
        await prisma.nurseAssignment.update({
          where: { id },
          data: {
            status: 'REJECTED',
            rejectedAt: new Date(),
            rejectionReason,
          },
        });

        // Reset encounter status
        await prisma.encounter.update({
          where: { id: assignment.encounterId },
          data: {
            nurseId: null,
            visitStatus: 'TRIAGE',
          },
        });
      }
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Error responding to assignment:', error);
    res.status(500).json({ error: 'Failed to respond to assignment' });
  }
});

// Accept/reject lab technician assignment
router.post('/lab-tech/assignment/:id/respond', async (req, res) => {
  try {
    const { id } = req.params;
    const { action, rejectionReason } = req.body; // action: 'accept', 'reject', or 'complete'
    const userId = req.user?.userId;

    // Orders with no real assignment are exposed to the lab queue with a
    // synthetic id ("order-<labOrderId>"). Responding to one of those must not
    // 404 — accepting it claims the order for this technician.
    if (id.startsWith('order-')) {
      if (!userId) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const labOrderId = id.slice('order-'.length);

      if (action === 'accept') {
        const existing = await prisma.labAssignment.findFirst({
          where: { labOrderId, labTechId: userId },
        });

        if (existing) {
          await prisma.labAssignment.update({
            where: { id: existing.id },
            data: { status: 'ACCEPTED', acceptedAt: new Date() },
          });
        } else {
          await prisma.labAssignment.create({
            data: {
              labOrderId,
              labTechId: userId,
              assignedBy: userId,
              status: 'ACCEPTED',
              acceptedAt: new Date(),
            },
          });
        }
      } else if (action === 'complete') {
        await prisma.labAssignment.updateMany({
          where: { labOrderId, status: { in: ['PENDING', 'ACCEPTED'] } },
          data: { status: 'COMPLETED', completedAt: new Date() },
        });
      }

      return res.json({ success: true });
    }

    const assignment = await prisma.labAssignment.findUnique({
      where: { id },
      include: { labOrder: true },
    });

    if (!assignment) {
      return res.status(404).json({ error: 'Assignment not found' });
    }

    if (action === 'accept') {
      await prisma.labAssignment.update({
        where: { id },
        data: {
          status: 'ACCEPTED',
          acceptedAt: new Date(),
        },
      });
    } else if (action === 'reject') {
      await prisma.labAssignment.update({
        where: { id },
        data: {
          status: 'REJECTED',
          rejectedAt: new Date(),
          rejectionReason,
        },
      });

      // Reset lab order status
      await prisma.labOrder.update({
        where: { id: (assignment as any).labOrderId },
        data: {
          status: 'ORDERED',
        },
      });
    } else if (action === 'complete') {
      await prisma.labAssignment.update({
        where: { id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
        },
      });
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Error responding to lab assignment:', error);
    res.status(500).json({ error: 'Failed to respond to assignment' });
  }
});

// Assign lab technician to lab order (Doctor action)
router.post('/lab-tech/assign', async (req, res) => {
  try {
    const { labOrderId, labTechId } = req.body;
    const userId = req.user?.userId;

    const labOrder = await prisma.labOrder.findUnique({
      where: { id: labOrderId },
    });

    if (!labOrder) {
      return res.status(404).json({ error: 'Lab order not found' });
    }

    let labTech = await prisma.staffProfile.findUnique({
      where: { id: labTechId },
      include: { user: true },
    });

    if (!labTech) {
      labTech = await prisma.staffProfile.findUnique({
        where: { userId: labTechId },
        include: { user: true },
      });
    }

    if (!labTech) {
      const user = await prisma.user.findUnique({ where: { id: labTechId } });
      if (user && user.role === 'LAB_TECH') {
        labTech = await prisma.staffProfile.create({
          data: {
            userId: user.id,
            fullName: user.username,
            specialization: 'Laboratory',
            isAvailable: true,
          },
          include: { user: true },
        });
      }
    }

    if (!labTech || labTech.user?.role !== 'LAB_TECH') {
      return res.status(400).json({ error: 'Lab technician is not available or not found' });
    }

    if (!labTech.isAvailable) {
      await prisma.staffProfile.update({
        where: { id: labTech.id },
        data: { isAvailable: true },
      });
    }

    // Idempotent: repeated assignment must not create duplicate lab queue cards.
    const existingAssignment = await prisma.labAssignment.findFirst({
      where: {
        labOrderId,
        labTechId: labTech.id,
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
      include: {
        labOrder: {
          include: {
            encounter: {
              include: {
                patient: true,
              },
            },
          },
        },
      },
    });

    const assignment = existingAssignment || await prisma.labAssignment.create({
      data: {
        labOrderId,
        labTechId: labTech.id,
        assignedBy: userId || '',
        status: 'PENDING',
      },
      include: {
        labOrder: {
          include: {
            encounter: {
              include: {
                patient: true,
              },
            },
          },
        },
      },
    });

    res.json({ assignment });
  } catch (error) {
    console.error('Error assigning lab technician:', error);
    res.status(500).json({ error: 'Failed to assign lab technician' });
  }
});

// Get lab assignments for current lab technician
router.get('/lab-tech/my-assignments', async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    let staffProfile = await prisma.staffProfile.findUnique({
      where: { userId },
    });

    if (!staffProfile) {
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (user && user.role === 'LAB_TECH') {
        staffProfile = await prisma.staffProfile.create({
          data: {
            userId: user.id,
            fullName: user.username,
            specialization: 'Laboratory',
            isAvailable: true,
          },
        });
      }
    }

    const labTechIds = [userId];
    if (staffProfile) {
      labTechIds.push(staffProfile.id);
    }

    // 1. Fetch assigned lab orders
    const assignments = await prisma.labAssignment.findMany({
      where: {
        labTechId: { in: labTechIds },
        status: {
          in: ['PENDING', 'ACCEPTED'],
        },
      },
      include: {
        labOrder: {
          include: {
            results: {
              include: { labTest: true },
            },
            encounter: {
              include: {
                patient: true,
              },
            },
          },
        },
      },
      orderBy: {
        assignedAt: 'desc',
      },
    });

    // 2. Also fetch unassigned pending lab orders so any technician can see and fulfill them
    const assignedOrderIds = new Set(assignments.map(a => a.labOrderId));

    const unassignedOrders = await prisma.labOrder.findMany({
      where: {
        // Keep partially-entered orders in the queue so a technician can
        // finish the remaining tests.
        status: { in: ['ORDERED', 'IN_PROGRESS'] },
        id: { notIn: Array.from(assignedOrderIds) },
        labAssignments: {
          none: {
            status: { in: ['PENDING', 'ACCEPTED'] },
          },
        },
      },
      include: {
        results: {
          include: { labTest: true },
        },
        encounter: {
          include: {
            patient: true,
          },
        },
      },
      orderBy: {
        createdAt: 'asc',
      },
    });

    const directAssignments = unassignedOrders.map(order => ({
      id: `order-${order.id}`,
      labOrderId: order.id,
      labTechId: staffProfile ? staffProfile.id : userId,
      assignedBy: 'System',
      assignedAt: order.createdAt,
      acceptedAt: null,
      rejectedAt: null,
      rejectionReason: null,
      completedAt: null,
      status: 'PENDING',
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      labOrder: order,
    }));

    const allAssignments: any[] = [...assignments, ...directAssignments];
    const validAssignments = allAssignments.filter(a => a.labOrder && a.labOrder.encounter && a.labOrder.encounter.patient);

    res.json({ assignments: validAssignments });
  } catch (error) {
    console.error('Error fetching lab assignments:', error);
    res.status(500).json({ error: 'Failed to fetch assignments' });
  }
});


// Complete nurse examination and assign to doctor
router.post('/nurse/examination/complete', async (req, res) => {
  try {
    const {
      encounterId,
      doctorId,
      chiefComplaint,
      currentMedications,
      allergies,
      medicalHistory,
      notes,
      subjective,
      objective,
      vitals,
    } = req.body;
    const userId = req.user?.userId;

    if (!encounterId || !doctorId) {
      return res.status(400).json({ error: 'encounterId and doctorId are required' });
    }

    const staffProfile = await prisma.staffProfile.findUnique({
      where: { userId },
    });

    // Find doctor: resolve by staffProfile.id OR userId
    let doctor = await prisma.staffProfile.findUnique({
      where: { id: doctorId },
      include: { user: true },
    });

    if (!doctor) {
      doctor = await prisma.staffProfile.findUnique({
        where: { userId: doctorId },
        include: { user: true },
      });
    }

    if (!doctor || doctor.user.role !== 'DOCTOR' || !doctor.user.isActive) {
      return res.status(400).json({ error: 'Doctor is not available or not found' });
    }

    // Ensure doctor is marked available
    if (!doctor.isAvailable) {
      await prisma.staffProfile.update({
        where: { id: doctor.id },
        data: { isAvailable: true },
      });
    }

    // Fetch existing encounter to preserve prior intake data if not supplied
    const existingEncounter = await prisma.encounter.findUnique({
      where: { id: encounterId },
      include: { patient: true },
    });

    if (!existingEncounter) {
      return res.status(404).json({ error: 'Encounter not found' });
    }

    // Examination completion is only valid while the patient is still with
    // the nurse. It must not pull a patient back from lab or billing.
    if (!['TRIAGE', 'NURSE_EXAMINATION', 'WAITING_FOR_DOCTOR'].includes(existingEncounter.visitStatus)) {
      return res.status(409).json({
        error: 'Encounter is no longer in nursing',
        message: `A visit in ${existingEncounter.visitStatus} cannot be completed by a nurse`,
      });
    }

    // Build structured subjective
    const parts: string[] = [];
    if (chiefComplaint && String(chiefComplaint).trim()) parts.push(`Chief Complaint: ${String(chiefComplaint).trim()}`);
    if (currentMedications && String(currentMedications).trim()) parts.push(`Current Medications: ${String(currentMedications).trim()}`);
    if (allergies && String(allergies).trim()) parts.push(`Allergies: ${String(allergies).trim()}`);
    if (medicalHistory && String(medicalHistory).trim()) parts.push(`Medical History: ${String(medicalHistory).trim()}`);
    if (notes && String(notes).trim()) parts.push(`Nurse Notes: ${String(notes).trim()}`);

    let finalSubjective: string | undefined;
    if (parts.length > 0) {
      finalSubjective = parts.join('\n');
    } else if (subjective && typeof subjective === 'string') {
      const stripped = subjective
        .replace(/Chief Complaint:/gi, '')
        .replace(/Current Medications:/gi, '')
        .replace(/Allergies:/gi, '')
        .replace(/Medical History:/gi, '')
        .replace(/Nurse Notes:/gi, '')
        .trim();
      if (stripped.length > 0) {
        finalSubjective = subjective.trim();
      }
    }

    // Fall back to existing encounter subjective if incoming payload didn't provide new content
    if (!finalSubjective && existingEncounter?.subjective) {
      finalSubjective = existingEncounter.subjective;
    }

    const finalChiefComplaint = (chiefComplaint && String(chiefComplaint).trim()) || existingEncounter?.chiefComplaint || undefined;
    const finalPlan = (notes && String(notes).trim()) || existingEncounter?.plan || undefined;

    // Update encounter with examination data
    await prisma.encounter.update({
      where: { id: encounterId },
      data: {
        chiefComplaint: finalChiefComplaint,
        subjective: finalSubjective,
        objective: objective || undefined,
        plan: finalPlan,
        doctorId: doctor.id,
        visitStatus: 'WAITING_FOR_DOCTOR',
      },
    });

    // Also record allergies in PatientAllergy if provided and non-empty
    if (allergies && String(allergies).trim() && !String(allergies).toLowerCase().includes('none') && existingEncounter?.patientId) {
      try {
        const allergyList = String(allergies).split(/[,;\n]+/).map((s: string) => s.trim()).filter(Boolean);
        for (const substance of allergyList) {
          const existingAllergy = await prisma.patientAllergy.findFirst({
            where: {
              patientId: existingEncounter.patientId,
              substance: { equals: substance, mode: 'insensitive' },
            },
          });
          if (!existingAllergy) {
            await prisma.patientAllergy.create({
              data: {
                patientId: existingEncounter.patientId,
                substance,
                severity: 'Reported',
                notes: 'Recorded during nurse intake',
              },
            });
          }
        }
      } catch (aErr) {
        console.error('Failed to save patient allergies:', aErr);
      }
    }

    // Save vitals if valid numbers provided
    if (vitals && typeof vitals === 'object') {
      const sanitizedVitals: any = {};
      if (typeof vitals.temperatureC === 'number' && !isNaN(vitals.temperatureC)) sanitizedVitals.temperatureC = vitals.temperatureC;
      if (typeof vitals.systolic === 'number' && !isNaN(vitals.systolic)) sanitizedVitals.systolic = vitals.systolic;
      if (typeof vitals.diastolic === 'number' && !isNaN(vitals.diastolic)) sanitizedVitals.diastolic = vitals.diastolic;
      if (typeof vitals.pulse === 'number' && !isNaN(vitals.pulse)) sanitizedVitals.pulse = vitals.pulse;
      if (typeof vitals.respRate === 'number' && !isNaN(vitals.respRate)) sanitizedVitals.respRate = vitals.respRate;
      if (typeof vitals.spo2 === 'number' && !isNaN(vitals.spo2)) sanitizedVitals.spo2 = vitals.spo2;
      if (typeof vitals.weightKg === 'number' && !isNaN(vitals.weightKg)) sanitizedVitals.weightKg = vitals.weightKg;
      if (typeof vitals.heightCm === 'number' && !isNaN(vitals.heightCm)) sanitizedVitals.heightCm = vitals.heightCm;

      if (Object.keys(sanitizedVitals).length > 0) {
        try {
          await prisma.vital.create({
            data: {
              encounterId,
              ...sanitizedVitals,
              recordedBy: userId || 'system',
            },
          });
        } catch (vErr) {
          console.error('Failed to save vitals during route to doctor:', vErr);
        }
      }
    }

    // Log nurse examination fee
    try {
      await FeeService.logEncounterFeeOnce(
        encounterId,
        FeeType.NURSE_EXAMINATION,
        userId || 'system'
      );
    } catch (feeError) {
      console.error('Failed to log nurse examination fee:', feeError);
    }

    // Complete nurse assignment
    if (staffProfile) {
      await prisma.nurseAssignment.updateMany({
        where: {
          encounterId,
          nurseId: staffProfile.id,
          status: { in: ['PENDING', 'ACCEPTED'] },
        },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
        },
      });
    }

    // Idempotent: repeated examination completion must not duplicate the card.
    const existingDoctorAssignment = await prisma.doctorAssignment.findFirst({
      where: {
        encounterId,
        doctorId: doctor.id,
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
      include: {
        encounter: {
          include: {
            patient: true,
          },
        },
      },
    });

    const doctorAssignment = existingDoctorAssignment || await prisma.doctorAssignment.create({
      data: {
        encounterId,
        doctorId: doctor.id,
        assignedBy: userId || '',
        status: 'PENDING',
      },
      include: {
        encounter: {
          include: {
            patient: true,
          },
        },
      },
    });

    res.json({ doctorAssignment });
  } catch (error) {
    console.error('Error completing examination:', error);
    res.status(500).json({ error: 'Failed to complete examination' });
  }
});

// Get doctor assignments for current doctor
router.get('/doctor/my-assignments', async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    let staffProfile = await prisma.staffProfile.findUnique({
      where: { userId },
    });

    if (!staffProfile) {
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (user && user.role === 'DOCTOR') {
        staffProfile = await prisma.staffProfile.create({
          data: {
            userId: user.id,
            fullName: user.username,
            specialization: 'General Practice',
            isAvailable: true,
          },
        });
      }
    }

    const doctorIds = [userId];
    if (staffProfile) {
      doctorIds.push(staffProfile.id);
    }

    // 1. Fetch all doctor assignments that are PENDING or ACCEPTED
    const assignments = await prisma.doctorAssignment.findMany({
      where: {
        doctorId: { in: doctorIds },
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
      include: {
        encounter: {
          include: {
            patient: true,
            vitals: true,
            nurseAssignments: {
              include: {
                encounter: {
                  include: {
                    patient: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: {
        assignedAt: 'desc',
      },
    });

    // 2. Also fetch any active encounters assigned directly to this doctor
    // that don't have a doctorAssignment record yet
    const assignedEncounterIds = new Set(assignments.map(a => a.encounterId));

    const directEncounters = await prisma.encounter.findMany({
      where: {
        doctorId: { in: doctorIds },
        visitStatus: { in: ['WAITING_FOR_DOCTOR', 'DOCTOR_CONSULT', 'LAB_RESULTS_READY'] },
        id: { notIn: Array.from(assignedEncounterIds) },
      },
      include: {
        patient: true,
        vitals: true,
        nurseAssignments: {
          include: {
            encounter: {
              include: {
                patient: true,
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    // Synthesize assignments for direct encounters
    const directAssignments = directEncounters.map(encounter => ({
      id: `enc-${encounter.id}`,
      encounterId: encounter.id,
      doctorId: staffProfile ? staffProfile.id : userId,
      assignedBy: 'System',
      assignedAt: encounter.createdAt,
      acceptedAt: encounter.visitStatus === 'DOCTOR_CONSULT' ? encounter.createdAt : null,
      rejectedAt: null,
      rejectionReason: null,
      completedAt: null,
      status: encounter.visitStatus === 'DOCTOR_CONSULT' ? 'ACCEPTED' : 'PENDING',
      createdAt: encounter.createdAt,
      updatedAt: encounter.updatedAt,
      encounter,
    }));

    const allAssignments = [...assignments, ...directAssignments];
    const validAssignments = allAssignments.filter(a => a.encounter && a.encounter.patientId);

    res.json({ assignments: validAssignments });
  } catch (error) {
    console.error('Error fetching doctor assignments:', error);
    res.status(500).json({ error: 'Failed to fetch assignments' });
  }
});

// Accept/reject doctor assignment
router.post('/doctor/assignment/:id/respond', async (req, res) => {
  try {
    const { id } = req.params;
    const { action, rejectionReason } = req.body; // action: 'accept' or 'reject'
    const userId = req.user?.userId;

    let encounterId: string | null = null;

    if (id.startsWith('enc-')) {
      encounterId = id.replace('enc-', '');
    } else {
      const assignment = await prisma.doctorAssignment.findUnique({
        where: { id },
        include: { encounter: true },
      });

      if (!assignment) {
        return res.status(404).json({ error: 'Assignment not found' });
      }

      encounterId = assignment.encounterId;

      if (action === 'accept') {
        await prisma.doctorAssignment.update({
          where: { id },
          data: {
            status: 'ACCEPTED',
            acceptedAt: new Date(),
          },
        });
      } else if (action === 'reject') {
        await prisma.doctorAssignment.update({
          where: { id },
          data: {
            status: 'REJECTED',
            rejectedAt: new Date(),
            rejectionReason,
          },
        });
      }
    }

    if (action === 'accept' && encounterId) {
      // Update encounter status
      await prisma.encounter.update({
        where: { id: encounterId },
        data: {
          visitStatus: 'DOCTOR_CONSULT',
        },
      });

      // Log doctor consultation fee
      try {
        await FeeService.logEncounterFeeOnce(
          encounterId,
          FeeType.DOCTOR_CONSULTATION,
          userId || 'system'
        );
      } catch (feeError) {
        console.error('Failed to log doctor consultation fee:', feeError);
      }
    } else if (action === 'reject' && encounterId) {
      // Reset encounter status
      await prisma.encounter.update({
        where: { id: encounterId },
        data: {
          doctorId: null,
          visitStatus: 'WAITING_FOR_DOCTOR',
        },
      });
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Error responding to assignment:', error);
    res.status(500).json({ error: 'Failed to respond to assignment' });
  }
});

// Toggle staff availability
router.post('/staff/toggle-availability', async (req, res) => {
  try {
    const userId = req.user?.userId;
    const { isAvailable } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'User ID required' });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, role: true },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Upsert so a missing staff profile does not crash the dashboard toggle.
    const staffProfile = await prisma.staffProfile.upsert({
      where: { userId },
      update: { isAvailable },
      create: {
        userId,
        fullName: user.username,
        specialization: user.role,
        isAvailable,
      },
    });

    res.json({ staffProfile });
  } catch (error) {
    console.error('Error toggling availability:', error);
    res.status(500).json({ error: 'Failed to toggle availability' });
  }
});

export default router;
