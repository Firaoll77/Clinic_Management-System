import { prisma } from './prisma';
import {
  ensureInvoiceForEncounter,
  recalculateInvoiceTotals,
} from './invoiceService';

/**
 * Prisma Middleware for Database Automation
 *
 * Keeps the automatic side effects in one place. Post-write work runs after
 * `next()` so it sees the row that was just written.
 */
export function setupPrismaMiddleware() {
  prisma.$use(async (params, next) => {
    // Default new encounters to triage before they are written.
    if (params.model === 'Encounter' && params.action === 'create') {
      if (!params.args.data.visitStatus) {
        params.args.data.visitStatus = 'TRIAGE';
      }
    }

    // Capture the status transition before the update is applied.
    let statusChange: { encounterId: string; from: string; to: string } | null = null;

    if (params.model === 'Encounter' && params.action === 'update') {
      const newStatus = params.args.data?.visitStatus;
      const encounterId = params.args.where?.id as string | undefined;

      if (encounterId && newStatus) {
        const oldData = await prisma.encounter.findUnique({
          where: { id: encounterId },
          select: { visitStatus: true },
        });

        if (oldData && oldData.visitStatus !== newStatus) {
          statusChange = {
            encounterId,
            from: oldData.visitStatus,
            to: newStatus,
          };
        }
      }
    }

    const result = await next(params);

    // Side effects that need the committed row.
    if (params.model === 'InvoiceItem' && params.action === 'create') {
      const invoiceId = (result as any)?.invoiceId;
      if (invoiceId) {
        await recalculateInvoiceTotals(invoiceId);
      }
    }

    if (params.model === 'Payment' && params.action === 'create') {
      const invoiceId = (result as any)?.invoiceId;
      if (invoiceId) {
        await recalculateInvoiceTotals(invoiceId);
      }
    }

    if (statusChange) {
      if (statusChange.to === 'BILLING') {
        // The visit is ready for checkout: make sure the one invoice exists
        // and already contains every fee logged during the visit.
        await ensureInvoiceForEncounter(statusChange.encounterId);
      }
    }

    return result;
  });

  console.log('✅ Prisma middleware setup complete');
}
