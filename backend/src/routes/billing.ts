import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, authorize } from '../middleware/auth';
import {
  applyInvoicePayment,
  ensureInvoiceForEncounter,
  recalculateInvoiceTotals,
} from '../lib/invoiceService';

const router = Router();

/**
 * GET /api/billing/fee-configurations
 * Get all fee configurations (pricing) - Admin only
 */
router.get('/fee-configurations', authenticate, authorize('ADMIN'), async (req: Request, res: Response) => {
  try {
    const fees = await prisma.feeConfiguration.findMany({
      where: { isActive: true },
      orderBy: { feeType: 'asc' },
    });

    res.json({ fees });
  } catch (error) {
    console.error('Get fee configurations error:', error);
    res.status(500).json({
      error: 'Failed to fetch fee configurations',
      message: 'An error occurred while fetching fee configurations',
    });
  }
});

/**
 * POST /api/billing/fee-configurations
 * Create or update fee configuration - Admin only
 */
router.post('/fee-configurations', authenticate, authorize('ADMIN'), async (req: Request, res: Response) => {
  try {
    const { feeType, name, description, amount } = req.body;

    const fee = await prisma.feeConfiguration.upsert({
      where: { feeType },
      update: { name, description, amount },
      create: { feeType, name, description, amount },
    });

    res.json({
      message: 'Fee configuration saved successfully',
      fee,
    });
  } catch (error) {
    console.error('Save fee configuration error:', error);
    res.status(500).json({
      error: 'Failed to save fee configuration',
      message: 'An error occurred while saving fee configuration',
    });
  }
});

/**
 * POST /api/billing/invoices
 * Create invoice from encounter fees - Receptionist only
 */
router.post('/invoices', authenticate, authorize('RECEPTIONIST', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const { encounterId } = req.body;
    const userId = req.user?.userId;

    if (!encounterId) {
      return res.status(400).json({
        error: 'Missing encounterId',
        message: 'An encounter is required to create an invoice',
      });
    }

    // Idempotent: returns the encounter's existing invoice and mirrors any
    // fees that are not on it yet. Repeated checkouts cannot duplicate it.
    const ensured = await ensureInvoiceForEncounter(encounterId, userId);

    if (!ensured) {
      return res.status(404).json({ error: 'Encounter not found' });
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id: ensured.id },
      include: { items: true, patient: true },
    });

    res.json({
      message: 'Invoice ready',
      invoice,
    });
  } catch (error) {
    console.error('Create invoice error:', error);
    res.status(500).json({
      error: 'Failed to create invoice',
      message: 'An error occurred while creating invoice',
    });
  }
});

/**
 * GET /api/billing/invoices/:invoiceId
 * Get invoice details for checkout screen
 * Roles: RECEPTIONIST, ADMIN
 */
router.get('/invoices/:invoiceId', authenticate, authorize('RECEPTIONIST', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const { invoiceId } = req.params;

    const invoice = await prisma.invoice.findUnique({
      where: { id: Array.isArray(invoiceId) ? invoiceId[0] : invoiceId },
      include: {
        items: true,
        payments: true,
        encounter: {
          include: {
            patient: true,
          },
        },
      },
    });

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    res.json(invoice);
  } catch (error) {
    console.error('Get invoice error:', error);
    res.status(500).json({
      error: 'Failed to fetch invoice',
      message: 'An error occurred while fetching the invoice',
    });
  }
});

/**
 * POST /api/billing/calculate-total
 * Calculate grand total with discount
 * Roles: RECEPTIONIST, ADMIN
 */
router.post('/calculate-total', authenticate, authorize('RECEPTIONIST', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const { invoiceId, discountAmount } = req.body;

    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { items: true, payments: true },
    });

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    const subtotal = invoice.items.reduce((sum, item) => sum + Number(item.lineTotal), 0);
    const discount = Math.min(Math.max(Number(discountAmount) || 0, 0), subtotal);
    const total = subtotal - discount;

    res.json({
      message: 'Total calculated successfully',
      calculations: { subtotal, discount, total },
    });
  } catch (error) {
    console.error('Calculate total error:', error);
    res.status(500).json({
      error: 'Failed to calculate total',
      message: 'An error occurred while calculating the total',
    });
  }
});

/**
 * POST /api/billing/process-payment
 * Process payment and update invoice status
 * Roles: RECEPTIONIST, ADMIN
 */
router.post('/process-payment', authenticate, authorize('RECEPTIONIST', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const { invoiceId, amount, method, reference } = req.body;
    const userId = req.user?.userId;

    const paymentAmount = Number(amount);
    const paymentMethods = ['CASH', 'CARD', 'TRANSFER', 'INSURANCE', 'MOBILE_MONEY', 'BANK_TRANSFER'];

    if (!invoiceId || !Number.isFinite(paymentAmount) || paymentAmount <= 0) {
      return res.status(400).json({
        error: 'Invalid payment',
        message: 'invoiceId and a positive amount are required',
      });
    }

    if (!paymentMethods.includes(method)) {
      return res.status(400).json({
        error: 'Invalid payment method',
        message: `method must be one of: ${paymentMethods.join(', ')}`,
      });
    }

    // Bring the invoice up to date before deciding whether it can take money.
    await recalculateInvoiceTotals(invoiceId);

    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
    });

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    if (invoice.status === 'CANCELLED') {
      return res.status(409).json({
        error: 'Invoice is cancelled',
        message: 'A cancelled invoice cannot accept payments',
      });
    }

    if (invoice.encounterId) {
      const encounter = await prisma.encounter.findUnique({
        where: { id: invoice.encounterId },
        select: { visitStatus: true },
      });

      if (encounter && !['BILLING', 'COMPLETED'].includes(encounter.visitStatus)) {
        return res.status(409).json({
          error: 'Visit is still in progress',
          message: `Payment can only be taken once the visit reaches billing (currently ${encounter.visitStatus})`,
        });
      }
    }

    if (Number(invoice.balance) <= 0) {
      return res.status(409).json({
        error: 'Invoice already paid',
        message: 'This invoice has no outstanding balance',
      });
    }

    if (paymentAmount > Number(invoice.balance)) {
      return res.status(400).json({
        error: 'Payment exceeds balance',
        message: `The outstanding balance is ${invoice.balance}`,
      });
    }

    const result = await applyInvoicePayment({
      invoiceId,
      amount: paymentAmount,
      method: method as 'CASH' | 'CARD' | 'TRANSFER' | 'INSURANCE' | 'MOBILE_MONEY' | 'BANK_TRANSFER',
      reference,
      receivedBy: userId || '',
    });

    const payments = await prisma.payment.findMany({ where: { invoiceId } });
    const totalPaid = payments.reduce((sum, p) => sum + Number(p.amount), 0);

    res.json({
      message: 'Payment processed successfully',
      payment: result?.payment,
      totalPaid,
      status: result?.invoice?.status,
      invoice: result?.invoice,
    });
  } catch (error) {
    console.error('Process payment error:', error);
    res.status(500).json({
      error: 'Failed to process payment',
      message: 'An error occurred while processing the payment',
    });
  }
});

/**
 * POST /api/billing/issue-invoice
 * Issue invoice (change status from DRAFT to ISSUED)
 * Roles: RECEPTIONIST, ADMIN
 */
router.post('/issue-invoice', authenticate, authorize('RECEPTIONIST', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const { invoiceId } = req.body;

    const existing = await prisma.invoice.findUnique({ where: { id: invoiceId } });
    if (!existing) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    if (existing.status === 'CANCELLED') {
      return res.status(409).json({
        error: 'Invoice is cancelled',
        message: 'A cancelled invoice cannot be issued',
      });
    }

    const invoice = await prisma.invoice.update({
      where: { id: invoiceId },
      data: {
        // Keep a paid invoice paid when it is issued again.
        ...(existing.status === 'PAID' ? {} : { status: 'ISSUED' as any }),
        issuedAt: existing.issuedAt ?? new Date(),
      },
    });

    res.json({
      message: 'Invoice issued successfully',
      invoice,
    });
  } catch (error) {
    console.error('Issue invoice error:', error);
    res.status(500).json({
      error: 'Failed to issue invoice',
      message: 'An error occurred while issuing the invoice',
    });
  }
});

/**
 * POST /api/billing/apply-discount
 * Apply discount to invoice
 * Roles: RECEPTIONIST, ADMIN
 */
router.post('/apply-discount', authenticate, authorize('RECEPTIONIST', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const { invoiceId, discountAmount, discountReason } = req.body;
    const discount = Number(discountAmount);

    if (!Number.isFinite(discount) || discount < 0) {
      return res.status(400).json({
        error: 'Invalid discount',
        message: 'discountAmount must be zero or greater',
      });
    }

    const existing = await prisma.invoice.findUnique({ where: { id: invoiceId } });
    if (!existing) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    if (['PAID', 'CANCELLED'].includes(existing.status)) {
      return res.status(409).json({
        error: 'Invoice cannot be discounted',
        message: `A ${existing.status.toLowerCase()} invoice cannot be changed`,
      });
    }

    await prisma.invoice.update({
      where: { id: invoiceId },
      data: {
        discountAmount: discount,
        discountReason,
      },
    });

    // Recalculate total and balance so the discount actually reaches checkout.
    const invoice = await recalculateInvoiceTotals(invoiceId);

    res.json({
      message: 'Discount applied successfully',
      invoice,
    });
  } catch (error) {
    console.error('Apply discount error:', error);
    res.status(500).json({
      error: 'Failed to apply discount',
      message: 'An error occurred while applying the discount',
    });
  }
});

/**
 * POST /api/billing/void-invoice
 * Void invoice
 * Roles: RECEPTIONIST, ADMIN
 */
router.post('/void-invoice', authenticate, authorize('RECEPTIONIST', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const { invoiceId } = req.body;

    const existing = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { payments: true },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    if (existing.payments.length > 0) {
      return res.status(409).json({
        error: 'Invoice has payments',
        message: 'Refund the payments before voiding this invoice',
      });
    }

    const invoice = await prisma.invoice.update({
      where: { id: invoiceId },
      // CANCELLED is the enum value; "VOID" is not a valid InvoiceStatus.
      data: { status: 'CANCELLED' as any },
    });

    res.json({
      message: 'Invoice voided successfully',
      invoice,
    });
  } catch (error) {
    console.error('Void invoice error:', error);
    res.status(500).json({
      error: 'Failed to void invoice',
      message: 'An error occurred while voiding the invoice',
    });
  }
});

/**
 * GET /api/billing/patient/:patientId/invoices
 * Get all invoices for a patient
 */
router.get('/patient/:patientId/invoices', authenticate, authorize('RECEPTIONIST', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const { patientId } = req.params;

    const invoices = await prisma.invoice.findMany({
      where: {
        patientId: Array.isArray(patientId) ? patientId[0] : patientId
      },
      include: {
        items: true,
        payments: true,
        encounter: {
          select: {
            id: true,
            visitStatus: true,
            createdAt: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    res.json({ invoices });
  } catch (error) {
    console.error('Get patient invoices error:', error);
    res.status(500).json({
      error: 'Failed to fetch patient invoices',
      message: 'An error occurred while fetching patient invoices',
    });
  }
});

/**
 * GET /api/billing/invoices
 * Get all invoices - Admin and Receptionist only
 */
router.get('/invoices', authenticate, authorize('ADMIN', 'RECEPTIONIST'), async (req: Request, res: Response) => {
  try {
    const invoices = await prisma.invoice.findMany({
      include: {
        items: true,
        payments: true,
        patient: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            mrn: true,
          },
        },
        encounter: {
          select: {
            id: true,
            visitStatus: true,
            createdAt: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
      take: 50,
    });

    res.json({ invoices });
  } catch (error) {
    console.error('Get all invoices error:', error);
    res.status(500).json({
      error: 'Failed to fetch invoices',
      message: 'An error occurred while fetching invoices',
    });
  }
});

/**
 * PATCH /api/billing/invoices/:invoiceId/mark-paid
 * Mark invoice as paid - Receptionist only
 */
router.patch('/invoices/:invoiceId/mark-paid', authenticate, authorize('RECEPTIONIST'), async (req: Request, res: Response) => {
  try {
    const { invoiceId } = req.params;
    const userId = req.user?.userId;

    const id = Array.isArray(invoiceId) ? invoiceId[0] : invoiceId;

    await recalculateInvoiceTotals(id);

    const invoice = await prisma.invoice.findUnique({
      where: { id },
      include: {
        items: true,
        payments: true,
        encounter: { select: { visitStatus: true } },
      },
    });

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    if (invoice.status === 'CANCELLED') {
      return res.status(409).json({
        error: 'Invoice is cancelled',
        message: 'A cancelled invoice cannot be marked paid',
      });
    }

    if (
      invoice.encounter &&
      !['BILLING', 'COMPLETED'].includes(invoice.encounter.visitStatus)
    ) {
      return res.status(409).json({
        error: 'Visit is still in progress',
        message: `Payment can only be taken once the visit reaches billing (currently ${invoice.encounter.visitStatus})`,
      });
    }

    // Idempotent: a second click must not record a second cash payment.
    if (invoice.status === 'PAID') {
      return res.json({
        message: 'Invoice is already paid',
        invoice,
      });
    }

    const outstanding = Number(invoice.balance);

    if (outstanding > 0) {
      // "Mark as paid" at the desk means the patient paid the full balance in
      // cash. Record the payment so revenue reports and receipts agree.
      await applyInvoicePayment({
        invoiceId: id,
        amount: outstanding,
        method: 'CASH',
        reference: 'Marked paid at reception',
        receivedBy: userId || '',
      });
    } else {
      await prisma.invoice.update({
        where: { id },
        data: {
          status: 'PAID',
          balance: 0,
          issuedAt: invoice.issuedAt ?? new Date(),
        },
      });
    }

    const updatedInvoice = await prisma.invoice.findUnique({
      where: { id },
      include: { items: true, payments: true },
    });

    res.json({
      message: 'Invoice marked as paid successfully',
      invoice: updatedInvoice,
    });
  } catch (error) {
    console.error('Mark invoice as paid error:', error);
    res.status(500).json({
      error: 'Failed to mark invoice as paid',
      message: 'An error occurred while marking invoice as paid',
    });
  }
});

export default router;