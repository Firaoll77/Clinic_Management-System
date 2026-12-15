import { prisma } from './prisma';

/**
 * Shared lab-completion rules.
 *
 * A lab order is only finished when every test ordered on it has a real
 * result. Cancelled orders never block the encounter. These helpers are the
 * single place that decides both, so the result-entry endpoints, the manual
 * "complete" endpoint, and VisitRoutingService cannot disagree.
 */

/** Values that mean "no result recorded yet". */
export function isLabResultEntered(value: unknown): boolean {
  if (value === null || value === undefined) return false;

  const normalized = String(value).trim();
  if (normalized === '') return false;

  // Older rows used the literal text "PENDING" as a placeholder.
  return normalized.toUpperCase() !== 'PENDING';
}

type LabOrderWithResults = {
  status: string;
  results: Array<{ value: string }>;
};

/**
 * Cancelled orders are treated as finished so they do not block the visit.
 * An order that is already COMPLETED is also finished (the manual completion
 * route refuses to set that status while tests are still pending).
 */
export function isLabOrderFinished(order: LabOrderWithResults): boolean {
  if (order.status === 'CANCELLED') return true;
  if (order.status === 'COMPLETED') return true;
  if (order.results.length === 0) return false;

  return order.results.every((result) => isLabResultEntered(result.value));
}

/**
 * Recompute a single order's status from its results.
 * ORDERED -> IN_PROGRESS (some results) -> COMPLETED (all results).
 */
export async function syncLabOrderStatus(labOrderId: string) {
  const order = await prisma.labOrder.findUnique({
    where: { id: labOrderId },
    include: { results: { select: { value: true } } },
  });

  if (!order) return null;
  if (order.status === 'CANCELLED') return order;

  const finished = isLabOrderFinished(order);
  const hasAnyResult = order.results.some((result) => isLabResultEntered(result.value));
  const status = finished ? 'COMPLETED' : hasAnyResult ? 'IN_PROGRESS' : 'ORDERED';

  const updated = await prisma.labOrder.update({
    where: { id: order.id },
    data: {
      status,
      completedAt: finished ? order.completedAt ?? new Date() : null,
    },
  });

  if (finished) {
    await prisma.labAssignment.updateMany({
      where: {
        labOrderId,
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
      },
    });
  }

  return updated;
}

/**
 * Advance the encounter to LAB_RESULTS_READY only once every non-cancelled
 * lab order is finished. Never pulls a patient back out of billing/closure.
 */
export async function recalculateLabCompletion(encounterId: string, userId?: string) {
  const encounter = await prisma.encounter.findUnique({
    where: { id: encounterId },
    include: {
      labOrders: {
        include: { results: { select: { value: true } } },
      },
    },
  });

  if (!encounter) {
    return { allFinished: false, visitStatus: null as string | null, changed: false };
  }

  const relevantOrders = encounter.labOrders.filter((order) => order.status !== 'CANCELLED');
  const allFinished =
    relevantOrders.length > 0 && relevantOrders.every((order) => isLabOrderFinished(order));

  const advanceableStatuses = [
    'TRIAGE',
    'NURSE_EXAMINATION',
    'WAITING_FOR_DOCTOR',
    'DOCTOR_CONSULT',
    'LAB_PENDING',
    'LAB_RESULTS_READY',
  ];

  if (
    allFinished &&
    advanceableStatuses.includes(encounter.visitStatus) &&
    encounter.visitStatus !== 'LAB_RESULTS_READY'
  ) {
    await prisma.encounter.update({
      where: { id: encounterId },
      data: { visitStatus: 'LAB_RESULTS_READY' },
    });

    if (userId) {
      await prisma.activityLog.create({
        data: {
          userId,
          action: 'STATUS_CHANGE',
          entityType: 'ENCOUNTER',
          entityId: encounterId,
          details: 'All lab orders completed - patient routed to doctor review (LAB_RESULTS_READY)',
        },
      });
    }

    return { allFinished: true, visitStatus: 'LAB_RESULTS_READY', changed: true };
  }

  return { allFinished, visitStatus: encounter.visitStatus, changed: false };
}

/**
 * Resolve which test a single-value result entry belongs to.
 * Prefer the caller's explicit test; otherwise fill the next pending test on
 * the order instead of attaching the result to an arbitrary "general" test.
 */
export async function resolveLabResultTarget(
  labOrderId: string,
  providedLabTestId?: string
) {
  const order = await prisma.labOrder.findUnique({
    where: { id: labOrderId },
    include: {
      results: {
        select: { id: true, labTestId: true, value: true },
        orderBy: { enteredAt: 'asc' },
      },
    },
  });

  if (!order) {
    return {
      order: null,
      labTestId: null as string | null,
      existingResultId: null as string | null,
      invalidTest: false,
    };
  }

  if (providedLabTestId) {
    const existing = order.results.find((result) => result.labTestId === providedLabTestId);

    // A test id must belong to this order; otherwise a client could attach
    // results (and their interpretation) to a test that was never ordered.
    if (!existing) {
      return {
        order,
        labTestId: null,
        existingResultId: null,
        invalidTest: true,
      };
    }

    // Re-submitting a test updates its row instead of creating a duplicate.
    return {
      order,
      labTestId: providedLabTestId,
      existingResultId: existing.id,
      invalidTest: false,
    };
  }

  const pendingResult = order.results.find((result) => !isLabResultEntered(result.value));
  if (pendingResult) {
    return {
      order,
      labTestId: pendingResult.labTestId,
      existingResultId: pendingResult.id,
      invalidTest: false,
    };
  }

  // Legacy orders created before pending result rows existed have no tests to
  // fill. Keep the old behaviour of attaching the result to a generic test.
  if (order.results.length === 0) {
    let fallbackTest = await prisma.labTest.findFirst();
    if (!fallbackTest) {
      fallbackTest = await prisma.labTest.create({
        data: {
          code: 'GEN_LAB',
          name: 'General Lab Test',
          department: 'Laboratory',
          price: 0,
        },
      });
    }

    return {
      order,
      labTestId: fallbackTest.id,
      existingResultId: null,
      invalidTest: false,
    };
  }

  return { order, labTestId: null, existingResultId: null, invalidTest: false };
}
