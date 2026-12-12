import { prisma } from './prisma';
import { Decimal } from '@prisma/client/runtime/library';

/**
 * Invoice Service
 *
 * EncounterFee is the single ledger of what a visit costs. An invoice is a
 * snapshot of those fees (plus any legacy line items) and is never allowed to
 * exist twice for the same encounter.
 */

// No tax is configured anywhere in the system. Keeping the rate at zero makes
// invoice.total equal subtotal - discount, so the checkout screen adds up.
const TAX_RATE = new Decimal(0);

function generateInvoiceNo(patientId: string): string {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 11).toUpperCase()}`;
  return `INV-${suffix}-${patientId.substring(0, 8)}`;
}

/**
 * Recalculate subtotal/tax/total/balance from the invoice's line items and
 * payments. Safe to call repeatedly.
 */
export async function recalculateInvoiceTotals(invoiceId: string) {
  const [items, payments, invoice] = await Promise.all([
    prisma.invoiceItem.findMany({ where: { invoiceId } }),
    prisma.payment.findMany({ where: { invoiceId } }),
    prisma.invoice.findUnique({ where: { id: invoiceId } }),
  ]);

  if (!invoice) return null;

  const subtotal = items.reduce((sum, item) => sum.plus(item.lineTotal), new Decimal(0));
  const discountAmount = invoice.discountAmount ?? new Decimal(0);
  const discountedSubtotal = Decimal.max(subtotal.minus(discountAmount), new Decimal(0));
  const taxAmount = discountedSubtotal.times(TAX_RATE);
  const total = discountedSubtotal.plus(taxAmount);
  const paidAmount = payments.reduce((sum, payment) => sum.plus(payment.amount), new Decimal(0));
  const balance = total.minus(paidAmount);

  let status = invoice.status;
  if (status !== 'CANCELLED') {
    if (total.lessThanOrEqualTo(0)) {
      status = invoice.issuedAt ? 'PAID' : 'DRAFT';
    } else if (balance.lessThanOrEqualTo(0)) {
      status = 'PAID';
    } else if (paidAmount.greaterThan(0)) {
      status = 'PARTIALLY_PAID';
    } else if (invoice.issuedAt) {
      status = 'ISSUED';
    }
  }

  return prisma.invoice.update({
    where: { id: invoiceId },
    data: {
      subtotal,
      taxAmount,
      total,
      balance,
      status,
    },
  });
}

/**
 * Return the one non-cancelled invoice for an encounter, creating it when
 * needed, and mirror any EncounterFee rows that are not billed yet.
 */
export async function ensureInvoiceForEncounter(
  encounterId: string,
  createdBy?: string
) {
  const encounter = await prisma.encounter.findUnique({
    where: { id: encounterId },
    include: {
      encounterFees: true,
      invoices: {
        where: { status: { not: 'CANCELLED' } },
        orderBy: { createdAt: 'asc' },
      },
    },
  });

  if (!encounter) return null;

  // Reuse any live invoice. A PAID invoice is still the invoice for this
  // encounter; creating a second one would duplicate the visit's charges.
  let invoice = encounter.invoices[0];

  if (!invoice) {
    invoice = await prisma.invoice.create({
      data: {
        invoiceNo: generateInvoiceNo(encounter.patientId),
        patientId: encounter.patientId,
        encounterId: encounter.id,
        status: 'DRAFT',
        subtotal: new Decimal(0),
        total: new Decimal(0),
        balance: new Decimal(0),
        createdBy,
      },
    });
  }

  // Mirror encounter fees into the invoice at most once per fee row.
  const existingItems = await prisma.invoiceItem.findMany({
    where: { invoiceId: invoice.id },
    select: { refId: true, itemType: true },
  });
  const billedFeeIds = new Set(
    existingItems
      .filter((item) => item.itemType === 'SERVICE' && item.refId)
      .map((item) => item.refId as string)
  );

  for (const fee of encounter.encounterFees) {
    if (billedFeeIds.has(fee.id)) continue;

    await prisma.invoiceItem.create({
      data: {
        invoiceId: invoice.id,
        itemType: 'SERVICE',
        refId: fee.id,
        description: fee.description,
        quantity: 1,
        unitPrice: fee.amount,
        lineTotal: fee.amount,
      },
    });
  }

  const updated = await recalculateInvoiceTotals(invoice.id);
  return updated ?? invoice;
}

/**
 * Record a payment and let the invoice totals/status follow.
 */
export async function applyInvoicePayment(input: {
  invoiceId: string;
  amount: number | Decimal;
  method: 'CASH' | 'CARD' | 'TRANSFER' | 'INSURANCE' | 'MOBILE_MONEY' | 'BANK_TRANSFER';
  reference?: string | null;
  receivedBy: string;
}) {
  const invoice = await prisma.invoice.findUnique({
    where: { id: input.invoiceId },
  });

  if (!invoice) return null;

  const payment = await prisma.payment.create({
    data: {
      invoiceId: invoice.id,
      amount: new Decimal(input.amount),
      method: input.method,
      reference: input.reference ?? null,
      receivedBy: input.receivedBy,
    },
  });

  const updated = await recalculateInvoiceTotals(invoice.id);

  // Payment settles the encounter ledger as well.
  if (updated && updated.balance.lessThanOrEqualTo(0) && invoice.encounterId) {
    await prisma.encounterFee.updateMany({
      where: { encounterId: invoice.encounterId },
      data: { isPaid: true, paidAt: new Date() },
    });

    const encounter = await prisma.encounter.findUnique({
      where: { id: invoice.encounterId },
      select: { visitStatus: true },
    });

    if (encounter?.visitStatus === 'BILLING') {
      await prisma.encounter.update({
        where: { id: invoice.encounterId },
        data: { visitStatus: 'COMPLETED' },
      });
    }
  }

  return { payment, invoice: updated };
}
